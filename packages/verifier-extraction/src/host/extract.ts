// Runs the extraction module under V8 on a worker thread: a new instance for
// each read, with no imports. The module's declared maximum caps its memory,
// and the worker is terminated at the time budget or an abort.
//
// This file and worker.ts import only Node built-ins and types, so Node can
// run them from source as well as from the bundle.
import { Worker } from "node:worker_threads";

export type FileKind = "image" | "pdf";
export type ReadKind = FileKind | "pixels";
// pixelFormats in the extraction module's abi/extraction-abi.json.
export type PixelFormat = "gray8" | "rgba32" | "bgra32";

export interface PixelShape {
  width: number;
  height: number;
  format: PixelFormat;
}

// What a read is given: a file, or pixels that the caller decoded.
export type ReadInput =
  | { kind: FileKind; bytes: Uint8Array }
  | ({ kind: "pixels"; bytes: Uint8Array } & PixelShape);

export interface ExtractionOutcome {
  status: string;
  result?: unknown;
  // How the module broke its interface, when it did; the status is then
  // "unreadable". The real module never should.
  fault?: string;
}

export interface ExtractOptions {
  // The time budget. When it aborts, the read reports "timedOut".
  deadline: AbortSignal;
  // The caller's abort. When it aborts, the read rejects with its reason.
  signal?: AbortSignal | undefined;
}

// maxFileBytes and maxPixelBytes in abi/extraction-abi.json.
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PIXEL_BYTES = 200_000_000;

// The bundle names the worker worker.js, next to it; from source it is worker.ts.
const WORKER = new URL(
  import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
  import.meta.url,
);

// The status of an input over its size limit. Pixels over maxPixelBytes are
// more than maxPixels pixels in every format.
function refusal(input: ReadInput): string | undefined {
  if (input.kind === "pixels") {
    return input.bytes.length > MAX_PIXEL_BYTES ? "tooManyPixels" : undefined;
  }
  return input.bytes.length > MAX_FILE_BYTES ? "fileTooLarge" : undefined;
}

export function compileModule(bytes: Uint8Array): WebAssembly.Module {
  // A copy, so the bytes are in an ArrayBuffer rather than possibly shared memory.
  return new WebAssembly.Module(new Uint8Array(bytes));
}

/**
 * Read one input in a new instance of `module`. Resolves with the module's
 * status, or "timedOut" when `deadline` aborts first. Rejects with the
 * caller's abort reason, or with an Error for a fault in this host's setup,
 * such as a module with another ABI version. Never rejects because of the
 * input or the module's output.
 */
export async function extract(
  module: WebAssembly.Module,
  input: ReadInput,
  { deadline, signal }: ExtractOptions,
): Promise<ExtractionOutcome> {
  signal?.throwIfAborted();
  // Before a worker starts: posting the input copies it outside the module's memory cap.
  const refused = refusal(input);
  if (refused !== undefined) {
    return { status: refused };
  }
  if (deadline.aborted) {
    return { status: "timedOut" };
  }
  // A copy that the worker owns: the caller may reuse its array once the
  // call ends, and a view must not send the rest of its buffer. Not slice():
  // on a Buffer it returns a view.
  const bytes = new Uint8Array(input.bytes);
  // No inherited flags: an application's loaders and --input-type do not apply to the worker.
  const worker = new Worker(WORKER, { execArgv: [] });
  try {
    return await new Promise<ExtractionOutcome>((resolve, reject) => {
      // V8 has no epoch interruption, so stopping a decode means ending its thread.
      const onDeadline = () => resolve({ status: "timedOut" });
      const onAbort = () => reject(signal?.reason);
      deadline.addEventListener("abort", onDeadline, { once: true });
      signal?.addEventListener("abort", onAbort, { once: true });
      const settle = () => {
        deadline.removeEventListener("abort", onDeadline);
        signal?.removeEventListener("abort", onAbort);
      };
      worker.once("message", (outcome: ExtractionOutcome) => {
        settle();
        resolve(outcome);
      });
      worker.once("error", (error) => {
        settle();
        reject(error);
      });
      // Ignored once settled; otherwise a worker that died without replying
      // would wait out the budget.
      worker.once("exit", (code) => {
        settle();
        reject(new Error(`The extraction worker exited with code ${code} before replying.`));
      });
      worker.postMessage({ module, input: { ...input, bytes } }, [bytes.buffer]);
    });
  } finally {
    await worker.terminate();
  }
}
