/**
 * The members of an AbortSignal the transport uses. The issuer accepts
 * signal-like objects, so this is not `AbortSignal` itself.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(
    type: "abort",
    listener: () => void,
    options?: { once?: boolean } | boolean,
  ): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface LinkedSignal {
  signal: AbortSignal;
  /** Remove the listeners on the caller's signal. Call it when the call ends. */
  release: () => void;
}

/**
 * One signal that aborts with the caller's signal or the deadline. Not
 * `AbortSignal.any`: Node.js 20.0 to 20.2 lack it, and it accepts only native
 * signals.
 */
export function linkSignals(
  caller: AbortSignalLike | undefined,
  deadline: AbortSignal,
  callerReason: (reason: unknown) => unknown = (reason) => reason,
): LinkedSignal {
  if (caller === undefined) {
    return { signal: deadline, release: () => {} };
  }
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(callerReason(caller.reason));
  const abortFromDeadline = () => controller.abort(deadline.reason);
  const release = () => {
    caller.removeEventListener("abort", abortFromCaller);
    deadline.removeEventListener("abort", abortFromDeadline);
  };

  if (caller.aborted) {
    abortFromCaller();
    return { signal: controller.signal, release };
  }
  if (deadline.aborted) {
    abortFromDeadline();
    return { signal: controller.signal, release };
  }
  caller.addEventListener("abort", abortFromCaller, { once: true });
  deadline.addEventListener("abort", abortFromDeadline, { once: true });
  return { signal: controller.signal, release };
}

/** Wait for `promise`, or reject with the signal's reason when it aborts first. */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** True for an AbortError or TimeoutError, from a signal or a custom fetch. */
export function isAbortLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const name = Reflect.get(value, "name");
  return name === "AbortError" || name === "TimeoutError";
}

/** An abort reason as an Error, so fetch implementations see an AbortError. */
export function abortError(reason: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  return new DOMException(abortMessage(reason), "AbortError");
}

function abortMessage(reason: unknown): string {
  if (reason === undefined) {
    return "The operation was aborted";
  }
  try {
    // oxlint-disable-next-line typescript/no-base-to-string -- the message is whatever the reason prints as.
    return String(reason);
  } catch {
    // A reason such as Object.create(null) has no string form.
    return "The operation was aborted";
  }
}
