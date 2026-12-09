// These checks only pick Verifiabl candidates out of a page and tell whether
// two candidates carry the same payload. They do not validate a payload; the
// API does that.

const REFERENCE_LENGTH = 22;
const SCAN_PATH_PREFIX = "/v/";
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const BASE32 = /^[A-Z2-7=]+$/;

/**
 * Whether text is shaped like a Verifiabl payload: a bare `1|…` or `2|…`
 * payload, an https scan link on a `verifiabl.io` host, or an https scan link
 * on any host that carries a complete payload
 * (`/v/<reference>#<version>.<ciphertext>`), as issuers produce with a custom
 * scan origin. Other QR codes on a page, such as an issuer's own, are not.
 * Scan links are never fetched.
 *
 * This does not validate the payload. Send it to {@link Verifier.verify}
 * unchanged and let the API decide.
 *
 * @throws TypeError when `text` is not a string.
 */
export function isVerifiablShaped(text: string): boolean {
  requireString(text, "text");
  return isBarePayload(text) || parseScanLink(text) !== undefined;
}

/**
 * Whether two payload texts carry the same payload, such as two QR codes found
 * on one document. A scan link and a bare payload match when their version,
 * reference and ciphertext agree. Other texts must match exactly.
 *
 * @throws TypeError when either argument is not a string.
 */
export function areSamePayload(first: string, second: string): boolean {
  requireString(first, "first");
  requireString(second, "second");
  return canonical(first) === canonical(second);
}

/** `version|reference|ciphertext` for a scan link, or the text unchanged. */
function canonical(text: string): string {
  const url = parseScanLink(text);
  if (url === undefined) {
    return text;
  }

  // Older scan links carry the bare payload URL-encoded in the path, such as
  // /v/1%7C<reference>%7C<ciphertext>, with no fragment.
  const legacy = unescapeDataString(reference(url));
  if (!hasFragment(text) && isBarePayload(legacy)) {
    return legacy;
  }

  if (!carriesPayload(url, text)) {
    return text;
  }

  // The fragment is "<version>.<ciphertext>", the same ciphertext text the bare form carries.
  const payload = fragment(url);
  return `${payload[0]}|${reference(url)}|${payload.slice(2)}`;
}

function parseScanLink(text: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !url.pathname.startsWith(SCAN_PATH_PREFIX)) {
    return undefined;
  }

  // Issuers may serve scan links from their own origin, so another host counts
  // only when the link carries a complete payload.
  return isVerifiablHost(url.hostname) || carriesPayload(url, text) ? url : undefined;
}

function isBarePayload(text: string): boolean {
  return text.startsWith("1|") || text.startsWith("2|");
}

function isVerifiablHost(host: string): boolean {
  return host === "verifiabl.io" || host.endsWith(".verifiabl.io");
}

/** Whether the link is exactly `/v/<reference>#<1|2>.<Base32 ciphertext>`. */
function carriesPayload(url: URL, text: string): boolean {
  const linkReference = reference(url);
  const payload = fragment(url);
  return (
    !hasQuery(text) &&
    linkReference.length === REFERENCE_LENGTH &&
    BASE64URL.test(linkReference) &&
    payload.length > 2 &&
    (payload[0] === "1" || payload[0] === "2") &&
    payload[1] === "." &&
    BASE32.test(payload.slice(2))
  );
}

function reference(url: URL): string {
  return url.pathname.slice(SCAN_PATH_PREFIX.length);
}

function fragment(url: URL): string {
  return url.hash.replace(/^#/, "");
}

// URL drops an empty "?" or "#" from search and hash, but it is still part of
// the link, so check the parsed href.
function hasQuery(text: string): boolean {
  return new URL(text).href.split("#", 1)[0]?.includes("?") ?? false;
}

function hasFragment(text: string): boolean {
  return new URL(text).href.includes("#");
}

// Like .NET's Uri.UnescapeDataString, leave a malformed escape as it is.
function unescapeDataString(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function requireString(value: unknown, name: string): void {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string`);
  }
}
