import { availableParallelism } from "node:os";
import { Readable } from "node:stream";
import { PayloadExtractionError } from "@verifiabl/verifier";
import { type DocumentSource, readPdf } from "../index.js";
import { sharedSlots } from "../slots.js";
import { BARE_PAYLOAD, fixture } from "./fixtures.js";

// Streams that behave as badly as their interface allows. Every case runs
// against both stream kinds, and no case may leave an unhandled rejection.

/** What the stream's source does: give a chunk, end with `null`, or never settle. */
interface Behaviour {
  pull: () => unknown;
  close?: () => unknown;
}

interface HostileStream {
  source: DocumentSource;
  /** Whether the read destroyed or cancelled the stream. */
  closed: () => boolean;
}

const NEVER = () => new Promise<never>(() => undefined);
const MIB = new Uint8Array(1024 * 1024);

function nodeStream({ pull, close }: Behaviour): HostileStream {
  let closed = false;
  // Object mode passes every chunk through unchanged, including empty and non-byte chunks.
  const source = new Readable({
    objectMode: true,
    read() {
      Promise.resolve(pull()).then(
        (chunk) => this.push(chunk),
        (error: unknown) => this.destroy(error as Error),
      );
    },
    destroy(error, callback) {
      if (this.readableEnded) {
        callback(error);
        return;
      }
      closed = true;
      settleClose(close, error, callback);
    },
  });
  return { source, closed: () => closed };
}

function webStream({ pull, close }: Behaviour): HostileStream {
  let closed = false;
  // Of unknown chunks, so a case can give chunks that are not bytes.
  const source = new ReadableStream<unknown>({
    async pull(controller) {
      const chunk = await pull();
      if (chunk === null) {
        controller.close();
      } else {
        controller.enqueue(chunk);
      }
    },
    // A web stream turns a cancel that throws into a rejection either way.
    async cancel() {
      closed = true;
      await close?.();
    },
  });
  return { source: source as ReadableStream<Uint8Array>, closed: () => closed };
}

/** Run `close` as a `_destroy` callback would, including its failures. */
function settleClose(
  close: (() => unknown) | undefined,
  error: Error | null,
  callback: (error: Error | null) => void,
): void {
  try {
    Promise.resolve(close?.()).then(
      () => callback(error),
      (closeError: unknown) => callback(closeError as Error),
    );
  } catch (closeError) {
    callback(closeError as Error);
  }
}

/** Take every read slot in the thread, so reads wait for one. */
async function takeAllSlots(): Promise<() => void> {
  const never = new AbortController().signal;
  const releases: Array<() => void> = [];
  for (let slot = 0; slot < Math.max(1, availableParallelism()); slot += 1) {
    releases.push(await sharedSlots.acquire(never));
  }
  return () => {
    for (const release of releases) {
      release();
    }
  };
}

/** Chunks from `chunks`, then the end. */
function chunksOf(...chunks: unknown[]): () => unknown {
  let next = 0;
  return () => (next < chunks.length ? chunks[next++] : null);
}

async function failureOf(read: Promise<unknown>): Promise<string | undefined> {
  const error = await read.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(PayloadExtractionError);
  return (error as PayloadExtractionError).failure;
}

describe.each([
  ["Readable", nodeStream],
  ["ReadableStream", webStream],
])("readPdf from a hostile %s", (_, hostile) => {
  const unhandled: unknown[] = [];
  const record = (error: unknown) => unhandled.push(error);

  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", record);
  });

  afterEach(async () => {
    // Late failures surface after the read, so wait past them.
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off("unhandledRejection", record);
    expect(unhandled).toEqual([]);
  });

  it("reads a file to its end", async () => {
    const bytes = fixture("extraction/metadata.pdf");
    const { source } = hostile({ pull: chunksOf(bytes.subarray(0, 100), bytes.subarray(100)) });

    expect((await readPdf(source)).metadata).toBe(BARE_PAYLOAD);
  });

  it("does not read a stream until a read slot is free", async () => {
    const bytes = fixture("extraction/metadata.pdf");
    const chunks = chunksOf(bytes);
    let pulls = 0;
    const { source } = hostile({
      pull: () => {
        pulls += 1;
        return chunks();
      },
    });
    const releaseAll = await takeAllSlots();
    let read: ReturnType<typeof readPdf> | undefined;
    try {
      // A web stream pulls once on its own to fill its queue.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const prefetched = pulls;
      read = readPdf(source);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(pulls).toBe(prefetched);
    } finally {
      releaseAll();
    }

    expect((await read).metadata).toBe(BARE_PAYLOAD);
  });

  it("times out and closes a stream while waiting for a read slot", async () => {
    const stream = hostile({ pull: chunksOf(fixture("extraction/metadata.pdf")) });
    const releaseAll = await takeAllSlots();
    try {
      expect(await failureOf(readPdf(stream.source, { timeoutMs: 50 }))).toBe("timed_out");
      expect(stream.closed()).toBe(true);
    } finally {
      releaseAll();
    }
  });

  it("times out and closes a stream that never yields", async () => {
    const stream = hostile({ pull: NEVER });

    expect(await failureOf(readPdf(stream.source, { timeoutMs: 50 }))).toBe("timed_out");
    expect(stream.closed()).toBe(true);
  });

  it("times out and closes a stream that always has an empty chunk ready", async () => {
    const stream = hostile({ pull: () => new Uint8Array(0) });

    expect(await failureOf(readPdf(stream.source, { timeoutMs: 50 }))).toBe("timed_out");
    expect(stream.closed()).toBe(true);
  });

  it.each([
    ["closes", () => undefined],
    [
      "throws when closed",
      () => {
        throw new Error("close failed");
      },
    ],
    ["rejects when closed", () => Promise.reject(new Error("close failed"))],
    ["never settles a close", NEVER],
  ])("stops at the file limit with a stream that %s", async (_, close) => {
    const stream = hostile({ pull: () => MIB, close });

    expect(await failureOf(readPdf(stream.source))).toBe("limit_exceeded");
    expect(stream.closed()).toBe(true);
  });

  it("rejects with the caller's reason and closes the stream", async () => {
    const caller = new AbortController();
    const reason = new Error("stopped");
    const stream = hostile({ pull: NEVER });
    setTimeout(() => caller.abort(reason), 20);

    await expect(readPdf(stream.source, { signal: caller.signal })).rejects.toBe(reason);
    expect(stream.closed()).toBe(true);
  });

  it("closes the stream when the caller aborts before it is read", async () => {
    const caller = new AbortController();
    const reason = new Error("stopped");
    const stream = hostile({ pull: NEVER });

    const read = readPdf(stream.source, { signal: caller.signal });
    caller.abort(reason);

    await expect(read).rejects.toBe(reason);
    expect(stream.closed()).toBe(true);
  });

  it("keeps the caller's reason when the stream fails after the abort", async () => {
    const caller = new AbortController();
    const reason = new Error("stopped");
    const { source } = hostile({
      pull: () => {
        setTimeout(() => caller.abort(reason), 10);
        return new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 30));
      },
    });

    await expect(readPdf(source, { signal: caller.signal })).rejects.toBe(reason);
  });

  it("passes the stream's own failure through", async () => {
    const failure = new Error("disk failed");
    const { source } = hostile({ pull: () => Promise.reject(failure) });

    await expect(readPdf(source)).rejects.toBe(failure);
  });

  it("refuses chunks that are not bytes and closes the stream", async () => {
    const stream = hostile({ pull: () => "%PDF-1.4" });

    await expect(readPdf(stream.source)).rejects.toThrow(TypeError);
    expect(stream.closed()).toBe(true);
  });
});
