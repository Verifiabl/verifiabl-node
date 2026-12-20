// Option checks that both packages apply before any request. They throw
// TypeError or RangeError, never quoting a value that can hold a credential.

const VERIFIABL_AUTH_HOSTS = new Set([
  "auth.verifiabl.io",
  "auth.sandbox.verifiabl.io",
  "auth.staging.verifiabl.io",
  "token.verifiabl.io",
  "token.sandbox.verifiabl.io",
  "token.staging.verifiabl.io",
]);

/** Node fires a longer timer after 1 ms, so this is the longest deadline. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** Throw unless `timeoutMs` is a whole number of milliseconds that a Node timer can hold. */
export function assertTimeoutMs(timeoutMs: unknown): asserts timeoutMs is number {
  // AbortSignal.timeout rejects a fractional delay on every call, so reject it once here.
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new RangeError(`timeoutMs must be a positive integer up to ${MAX_TIMEOUT_MS}`);
  }
}

/** Throw unless `maxRetries` is a non-negative integer. */
export function assertMaxRetries(maxRetries: unknown): asserts maxRetries is number {
  if (typeof maxRetries !== "number" || !Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError("maxRetries must be a non-negative integer");
  }
}

/** The origin of an API base URL: https, or http for localhost. */
export function apiOrigin(value: string, name: string): string {
  const url = parseUrl(value, name);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname)))) {
    throw new TypeError(`${name} must use https, or http for localhost`);
  }
  return url.origin;
}

/** A token endpoint on a Verifiabl auth host over https, or on localhost. */
export function tokenEndpoint(value: string): string {
  const url = parseUrl(value, "tokenUrl");
  const verifiablHost = url.protocol === "https:" && VERIFIABL_AUTH_HOSTS.has(url.hostname);
  const loopbackDevelopment =
    (url.protocol === "http:" || url.protocol === "https:") && isLoopbackHost(url.hostname);
  if (!verifiablHost && !loopbackDevelopment) {
    throw new TypeError("tokenUrl must use a Verifiabl auth host, or localhost for development");
  }
  return url.toString();
}

function parseUrl(value: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`${name} must be an absolute URL`);
  }
  // fetch rejects such a URL with an error that quotes it, credentials included.
  if (url.username !== "" || url.password !== "") {
    throw new TypeError(`${name} must not contain credentials`);
  }
  return url;
}

// RFC 6761 reserves .localhost names for loopback, as local development proxies use them.
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]"
  );
}
