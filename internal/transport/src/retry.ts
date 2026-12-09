const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;

/** True for 408, 429 and 5xx: the same call may succeed later. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** The positive delay a `Retry-After` header asks for, in milliseconds. */
export function readRetryAfterMs(headers: Headers): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined || value === "") {
    return undefined;
  }
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return seconds > 0 ? seconds * 1_000 : undefined;
  }
  // Only an HTTP-date names a weekday or month; Date.parse reads "-1" as a year.
  if (!/[A-Za-z]/.test(value)) {
    return undefined;
  }
  const untilMs = Date.parse(value) - Date.now();
  return Number.isFinite(untilMs) && untilMs > 0 ? untilMs : undefined;
}

/** The wait before retry number `attempt`, counting from 1. */
export function backoffDelayMs(attempt: number): number {
  // Exponential backoff with equal jitter: half fixed, half random, so
  // concurrent retries neither thunder together nor collapse to zero.
  const cappedMs = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
  return cappedMs / 2 + (cappedMs / 2) * Math.random();
}

/** Sleeps between retries. A seam so tests can skip real delays. */
export type RetryDelay = (delayMs: number, signal: AbortSignal) => Promise<void>;

export const sleep: RetryDelay = (delayMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
