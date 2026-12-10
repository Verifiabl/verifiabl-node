import { availableParallelism } from "node:os";

/**
 * Limits how many reads run at once. Each read can use the sandbox's whole
 * 512 MiB memory cap, so a thread runs at most one for each CPU.
 */
export class ReadSlots {
  readonly #max: number;
  #running = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(max: number) {
    this.#max = max;
  }

  /**
   * Wait for a free slot and return the function that releases it. Rejects
   * with the signal's reason if it aborts first; the slot is then not taken.
   */
  acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.#running < this.#max) {
      this.#running += 1;
      return Promise.resolve(this.#releaser());
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        this.#running += 1;
        resolve(this.#releaser());
      };
      const onAbort = () => {
        this.#waiting.splice(this.#waiting.indexOf(grant), 1);
        reject(signal.reason);
      };
      this.#waiting.push(grant);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  #releaser(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.#running -= 1;
      this.#waiting.shift()?.();
    };
  }
}

// A global, so the ESM and CommonJS bundles, and other copies of the package,
// share one limit within a thread. Bump the version if ReadSlots changes.
const SHARED_SLOTS = Symbol.for("@verifiabl/verifier-extraction.readSlots.v1");

/** The thread's reads: one at a time for each CPU. */
export const sharedSlots = threadSlots();

function threadSlots(): ReadSlots {
  const global = globalThis as { [SHARED_SLOTS]?: ReadSlots };
  global[SHARED_SLOTS] ??= new ReadSlots(Math.max(1, availableParallelism()));
  return global[SHARED_SLOTS];
}
