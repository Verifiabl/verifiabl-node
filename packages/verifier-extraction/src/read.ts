import { addAbortSignal, Readable } from "node:stream";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import { PayloadExtractionError } from "@verifiabl/verifier";
import { extract, type FileKind, MAX_FILE_BYTES, type ReadInput } from "./host/extract.js";
import { extractionModule, untilAborted, validSignal } from "./module.js";
import { sharedSlots } from "./slots.js";

/**
 * The limits each read applies. Payslip files are untrusted input, so a read
 * refuses anything larger or more complex than a payslip needs.
 */
export const extractionLimits = Object.freeze({
  /** The largest PDF or image file read: 20 MiB, the same limit as the Verifiabl portal. */
  maxFileBytes: MAX_FILE_BYTES,
  /** The most pixels in an image, or a rendered PDF page: 50 megapixels, more than an A4 page scanned at 600 dpi. */
  maxPixels: 50_000_000,
  /** The most pages rendered. A longer PDF without a metadata payload is refused rather than read in part. */
  maxPdfPages: 50,
});

const DEFAULT_TIMEOUT_MS = 30_000;

/** Node fires a longer timer after 1 ms, so this is the longest time budget. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Options for a read. */
export interface ReadOptions {
  /**
   * Time budget for the read, in whole milliseconds, including reading a
   * stream. Defaults to 30000, and is at most 2147483647, the longest a Node
   * timer can wait. It is separate from the verifier client's
   * `timeoutMs`, which covers the verification call that follows.
   */
  timeoutMs?: number | undefined;
  /**
   * Aborts the read. An abort rejects with the signal's reason, not a
   * `PayloadExtractionError`.
   */
  signal?: AbortSignal | undefined;
}

/**
 * A PDF or image file: its bytes, a Node `Readable` such as
 * `fs.createReadStream`, or a web `ReadableStream` such as a `fetch` response
 * body. A stream is read to its end; a read that stops early destroys a
 * `Readable` or cancels a `ReadableStream`. Wrap another async iterable with
 * `Readable.from`.
 */
export type DocumentSource = Uint8Array | Readable | ReadableStream<Uint8Array>;

/** What a message calls the input. */
export type Subject = "PDF" | "image";

export interface ValidReadOptions {
  timeoutMs: number;
  signal: AbortSignal | undefined;
}

export function validReadOptions(options: unknown): ValidReadOptions {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options must be an object");
  }
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options as ReadOptions;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(
      `timeoutMs must be a positive whole number of milliseconds up to ${MAX_TIMEOUT_MS}`,
    );
  }
  return { timeoutMs, signal: validSignal(signal) };
}

/** The module and the time budget a read runs within. */
export interface Budget {
  module: WebAssembly.Module;
  deadline: AbortSignal;
  signal: AbortSignal | undefined;
}

/**
 * Run `work` within the read's time budget, which starts once the module is
 * compiled, holding one of the thread's read slots. Throws `timed_out` when
 * the budget ends first, and the signal's reason when the caller aborts.
 */
export async function withinBudget<T>(
  subject: Subject,
  { timeoutMs, signal }: ValidReadOptions,
  work: (budget: Budget) => Promise<T>,
): Promise<T> {
  const module = await untilAborted(extractionModule(), signal);
  // Not AbortSignal.timeout: its timer does not keep the process alive, so a
  // read waiting on a stalled stream could end the process instead of timing out.
  const budget = new AbortController();
  const expired = new Error("The time budget ran out.");
  const timer = setTimeout(() => budget.abort(expired), timeoutMs);
  try {
    return await inReadSlot({ module, deadline: budget.signal, signal }, work);
  } catch (error) {
    if (error !== expired) {
      throw error;
    }
    // When both ended, the caller's abort wins, as it does everywhere else.
    throw signal?.aborted ? signal.reason : timedOut(subject, timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `work` once a slot is free, at most one read for each CPU at a time.
 * The slot covers reading a stream too, so reads that wait hold no file bytes.
 */
async function inReadSlot<T>(budget: Budget, work: (budget: Budget) => Promise<T>): Promise<T> {
  const { deadline, signal } = budget;
  const waitUntil = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
  const release = await sharedSlots.acquire(waitUntil);
  try {
    return await work(budget);
  } finally {
    // After the worker has ended, so a timed-out read holds its slot until then.
    release();
  }
}

/** Read `input` in the sandbox. Call it within {@link withinBudget}. */
export async function runRead(
  input: ReadInput,
  subject: Subject,
  budget: Budget,
): Promise<unknown> {
  const { module, deadline, signal } = budget;
  const outcome = await extract(module, input, { deadline, signal });
  if (outcome.status === "timedOut") {
    throw deadline.reason;
  }
  if (outcome.status === "ok" || outcome.status === "partial") {
    return outcome.result;
  }
  throw failureFor(outcome.status, subject);
}

/** What a read that ended with `status` throws. */
export function failureFor(status: string, subject: Subject): PayloadExtractionError {
  switch (status) {
    case "fileTooLarge":
      return fileTooLarge(subject);
    case "tooManyPixels":
      return new PayloadExtractionError(
        "limit_exceeded",
        `The image has more than ${extractionLimits.maxPixels} pixels.`,
      );
    case "outOfMemory":
      return new PayloadExtractionError(
        "limit_exceeded",
        "Reading needed more memory than the sandbox allows.",
      );
    case "tooManyPages":
      return new PayloadExtractionError(
        "limit_exceeded",
        `The PDF has more than ${extractionLimits.maxPdfPages} pages and no metadata payload.`,
      );
    case "tooMuchMetadata":
      return new PayloadExtractionError(
        "limit_exceeded",
        "The PDF holds more metadata than a payslip needs. Verify its QR code instead.",
      );
    case "resultTooLarge":
      return new PayloadExtractionError(
        "limit_exceeded",
        "The QR codes hold more text than a payslip needs.",
      );
    default:
      // "unreadable", and any status a module that broke its interface gave.
      return new PayloadExtractionError("unreadable", `The ${subject} cannot be read.`);
  }
}

export function fileTooLarge(subject: Subject): PayloadExtractionError {
  const file = subject === "PDF" ? "PDF" : "image file";
  return new PayloadExtractionError(
    "limit_exceeded",
    `The ${file} is larger than ${extractionLimits.maxFileBytes} bytes.`,
  );
}

function timedOut(subject: Subject, timeoutMs: number): PayloadExtractionError {
  return new PayloadExtractionError(
    "timed_out",
    `Reading the ${subject} did not complete within ${timeoutMs / 1000} seconds.`,
  );
}

/** Throw unless `source` is bytes or a stream the package reads. */
export function assertSource(source: unknown, name: string): asserts source is DocumentSource {
  if (
    source instanceof Uint8Array ||
    source instanceof Readable ||
    source instanceof ReadableStream
  ) {
    return;
  }
  throw new TypeError(`${name} must be a Uint8Array, a Node Readable or a web ReadableStream`);
}

/**
 * Read the file `source` and extract from it within the time budget. The read
 * takes charge of a stream at once, before it waits for the module to compile.
 */
export async function readDocument(
  source: DocumentSource,
  kind: FileKind,
  subject: Subject,
  options: ValidReadOptions,
): Promise<unknown> {
  const file = new DocumentFile(source, subject);
  try {
    return await withinBudget(subject, options, async (budget) => {
      const bytes = await file.read(budget);
      return runRead({ kind, bytes }, subject, budget);
    });
  } finally {
    file.closeUnread();
  }
}

/** A file the read has taken charge of. */
class DocumentFile {
  readonly #source: DocumentSource;
  readonly #subject: Subject;
  #started = false;

  constructor(source: DocumentSource, subject: Subject) {
    this.#source = source;
    this.#subject = subject;
    if (source instanceof Readable) {
      // A stream that fails before it is read, such as a missing file while
      // the module compiles, would otherwise raise an uncaught `error` event.
      // `for await` rethrows the error. Kept after the read, which owns the
      // stream and also leaves a failure to destroy it unhandled.
      source.on("error", ignore);
    }
  }

  read(budget: Budget): Promise<Uint8Array> {
    this.#started = true;
    return readSource(this.#source, this.#subject, budget);
  }

  /** Close a stream the read stopped before reading, as on an abort while the module compiles. */
  closeUnread(): void {
    if (this.#started) {
      return;
    }
    if (this.#source instanceof Readable) {
      this.#source.destroy();
    } else if (this.#source instanceof ReadableStream && !this.#source.locked) {
      this.#source.cancel().catch(ignore);
    }
  }
}

function ignore(): void {}

/**
 * The bytes of `source`, read only up to the file limit, so an oversized
 * upload is never held in full.
 */
async function readSource(
  source: DocumentSource,
  subject: Subject,
  { deadline, signal }: Budget,
): Promise<Uint8Array> {
  if (source instanceof Uint8Array) {
    return source;
  }
  const stop = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
  const file = new FileBytes(subject);
  const reading =
    source instanceof ReadableStream
      ? readWebStream(source, file, stop)
      : readNodeStream(source, file, stop);
  // The budget ends the read even when a stream never settles a read or a close.
  await untilAborted(reading, stop);
  return file.bytes();
}

async function readNodeStream(source: Readable, file: FileBytes, stop: AbortSignal): Promise<void> {
  // Node destroys the stream when the read stops, and `for await` destroys it
  // when the read fails.
  addAbortSignal(stop, source);
  for await (const chunk of source) {
    file.add(chunk);
    await yieldToTimers();
  }
}

/**
 * Not `for await` or `Readable.fromWeb`: on an abort, neither cancels a
 * stream that is waiting for its source, and `fromWeb` can wait forever for a
 * failed cancel.
 */
async function readWebStream(
  source: ReadableStream<Uint8Array>,
  file: FileBytes,
  stop: AbortSignal,
): Promise<void> {
  const reader = source.getReader();
  // cancel() always returns a promise, and a pending read() resolves as done.
  const cancel = () => {
    reader.cancel(stop.reason).catch(ignore);
  };
  if (stop.aborted) {
    // The read can start after the stop, when the module was ready at once.
    cancel();
  } else {
    stop.addEventListener("abort", cancel, { once: true });
  }
  let done = false;
  try {
    while (true) {
      const next = await reader.read();
      stop.throwIfAborted();
      if (next.done) {
        done = true;
        return;
      }
      file.add(next.value);
      await yieldToTimers();
    }
  } finally {
    stop.removeEventListener("abort", cancel);
    if (done) {
      reader.releaseLock();
    } else if (!stop.aborted) {
      reader.cancel().catch(ignore);
    }
  }
}

/**
 * A stream whose chunks are always ready resumes only through microtasks,
 * which would starve the budget's timer.
 */
function yieldToTimers(): Promise<void> {
  return nextMacrotask();
}

/** A stream's chunks, up to the file limit. */
class FileBytes {
  readonly #subject: Subject;
  readonly #chunks: Uint8Array[] = [];
  #length = 0;

  constructor(subject: Subject) {
    this.#subject = subject;
  }

  add(chunk: unknown): void {
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError("A stream must yield Uint8Array chunks, not strings or objects");
    }
    this.#length += chunk.length;
    if (this.#length > extractionLimits.maxFileBytes) {
      throw fileTooLarge(this.#subject);
    }
    if (chunk.length > 0) {
      // Not copied: a Node or web stream hands over a chunk once given it, and
      // reads ahead, so a source that refills a given chunk breaks any reader.
      this.#chunks.push(chunk);
    }
  }

  bytes(): Uint8Array {
    const bytes = new Uint8Array(this.#length);
    let offset = 0;
    for (const chunk of this.#chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }
}
