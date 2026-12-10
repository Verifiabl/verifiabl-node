import { readFile } from "node:fs/promises";

// The package root, from src/ and from the bundle in dist/.
const MODULE_FILE = new URL("../verifiabl-extract.wasm", import.meta.url);

let compiling: Promise<WebAssembly.Module> | undefined;

/** The compiled extraction module, compiled once for the process. */
export function extractionModule(): Promise<WebAssembly.Module> {
  compiling ??= readFile(MODULE_FILE)
    // Off the main thread, so a first read does not block the event loop.
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((error: unknown) => {
      // A later call tries again, such as after a file system fault.
      compiling = undefined;
      throw new Error("The extraction module could not be loaded.", { cause: error });
    });
  return compiling;
}

/** Options for {@link loadExtractionModule}. */
export interface LoadOptions {
  /** Ends the wait. Compiling continues, so a later call finds it done. */
  signal?: AbortSignal | undefined;
}

/**
 * Compile the extraction module now, instead of during the first read.
 *
 * The first read in a process compiles the module. Later calls return at
 * once. Each read waits for this before its time budget starts, so the budget
 * covers only the file. Call it at startup so the first file does not wait.
 *
 * Rejects with the signal's reason when it aborts, and with an `Error` when
 * the module cannot be loaded, such as when the package is incomplete. No
 * file causes that.
 */
export async function loadExtractionModule(options: LoadOptions = {}): Promise<void> {
  const signal = validSignal(options.signal);
  await untilAborted(extractionModule(), signal);
}

/** Wait for `work`, or reject with the signal's reason as soon as it aborts. */
export async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) {
    return work;
  }
  if (signal.aborted) {
    // Observe the work's own failure, which nothing else waits for.
    work.catch(() => undefined);
    throw signal.reason;
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export function validSignal(signal: unknown): AbortSignal | undefined {
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new TypeError("signal must be an AbortSignal");
  }
  return signal;
}
