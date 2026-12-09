import { randomUUID } from "node:crypto";

const inspectSymbol = Symbol.for("nodejs.util.inspect.custom");

// The API also accepts the nil and max UUIDs. The SDK rejects them because one
// fixed key cannot identify different verifications.
const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Options for {@link VerificationRequest}. */
export interface VerificationRequestOptions {
  /**
   * The key of an earlier attempt at this verification, such as one saved
   * before a restart. Leave unset for a new verification. Must be a version 1
   * to 8 UUID, such as one from `crypto.randomUUID()`.
   */
  idempotencyKey?: string | undefined;
}

/**
 * What to verify: an extracted payload and its idempotency key.
 *
 * To retry a verification later, keep the request and send the same instance
 * again. It sends the same {@link VerificationRequest.idempotencyKey}, so
 * Verifiabl charges the verification once.
 *
 * The barcode is encrypted, but treat it as sensitive and keep it out of logs.
 * `toString()` and `util.inspect` omit it. `JSON.stringify` does not.
 */
export class VerificationRequest {
  /** The extracted barcode text, sent to Verifiabl unchanged. */
  readonly barcode: string;

  /**
   * The key that identifies this verification to Verifiabl, as a lowercase
   * UUID. Each new request gets a new key. Every attempt sends it in the
   * `Idempotency-Key` header.
   *
   * A retry with the same key and payslip within 1 hour of the key's first use
   * is not charged again. Pass a key to the constructor only to retry a
   * verification from a new request, such as after a restart. Save the key
   * before the first attempt. Do not use one key for different verifications.
   * A key used for a different payslip, or first used more than 1 hour ago,
   * causes `IDEMPOTENCY_KEY_REUSED`.
   *
   * Store the key with your decision. Use it to ask Verifiabl about this
   * verification or its charge.
   */
  readonly idempotencyKey: string;

  /**
   * Create a request for barcode text extracted from a QR code or PDF metadata.
   *
   * @param barcode A scan link such as `https://v.verifiabl.io/v/…#2.…`, or a
   *   bare payload such as `2|…|…`. Pass it unchanged; do not trim, decode or
   *   fetch the link. Empty or over-long text is rejected by
   *   {@link Verifier.verify}, not here, because extracted text is untrusted
   *   input rather than a programming error.
   * @throws TypeError when `barcode` is not a string, or `idempotencyKey` is
   *   not a version 1 to 8 UUID.
   */
  constructor(barcode: string, options: VerificationRequestOptions = {}) {
    if (typeof barcode !== "string") {
      throw new TypeError("barcode must be a string");
    }
    this.barcode = barcode;
    this.idempotencyKey = validIdempotencyKey(options.idempotencyKey ?? randomUUID());
  }

  /** A description without the barcode, so the request is safe to log. */
  toString(): string {
    return `VerificationRequest { idempotencyKey: ${this.idempotencyKey}, barcodeLength: ${this.barcode.length} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

function validIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new TypeError(
      "idempotencyKey must be a version 1 to 8 UUID, such as one from crypto.randomUUID()",
    );
  }
  return value.toLowerCase();
}
