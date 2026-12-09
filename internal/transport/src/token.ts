/** Maximum time before expiry that an OAuth token is treated as stale. */
const MAX_TOKEN_REFRESH_BUFFER_MS = 60_000;

export interface CachedToken {
  accessToken: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

/**
 * Read an OAuth client-credentials token response. Undefined when it is not a
 * usable bearer token.
 */
export function tokenFromWire(value: unknown, issuedAtMs: number): CachedToken | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const accessToken = ownProperty(value, "access_token");
  const tokenType = ownProperty(value, "token_type");
  const expiresIn = ownProperty(value, "expires_in");
  if (
    typeof accessToken !== "string" ||
    // Printable ASCII only: fetch rejects other header values with an error
    // that quotes the token.
    !/^[\x21-\x7E]+$/.test(accessToken) ||
    // RFC 6749 §7.1: token_type is case-insensitive.
    typeof tokenType !== "string" ||
    tokenType.toLowerCase() !== "bearer" ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    return undefined;
  }
  return { accessToken, issuedAtMs, expiresAtMs: issuedAtMs + expiresIn * 1_000 };
}

/** True until the token enters its refresh window: the last minute, or half its life. */
export function isTokenReusable(token: CachedToken): boolean {
  const ttlMs = token.expiresAtMs - token.issuedAtMs;
  const refreshBufferMs = Math.min(MAX_TOKEN_REFRESH_BUFFER_MS, ttlMs / 2);
  return token.expiresAtMs - Date.now() > refreshBufferMs;
}

function ownProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
