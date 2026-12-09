const inspectSymbol = Symbol.for("nodejs.util.inspect.custom");

/** A JSON value as the API returns it. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

/** A JSON object as the API returns it. */
export interface JsonObject {
  [key: string]: JsonValue;
}

/** The values of a {@link VerificationResult}. */
export interface VerificationResultInit {
  /** The payslip's Verifiabl reference. */
  verifiablReference: string;
  /** The payslip schema, such as `au.payslip.v2`, when the API sends one. */
  schema?: string | undefined;
  /** The registered payslip record. */
  payslip: JsonObject;
  /** The employee details decrypted from the barcode. */
  employee: JsonObject;
  /** When Verifiabl decrypted the barcode. */
  decryptedAt: Date;
  /** The successful response's `X-Request-Id`. */
  requestId?: string | undefined;
  /** The idempotency key sent for this verification. */
  idempotencyKey?: string | undefined;
}

/**
 * The data the issuer registered, returned for a verified payload. It is not
 * an assessment of a document.
 *
 * {@link VerificationResult.employee} holds personal information. Keep it out
 * of logs. `toString()` and `util.inspect` omit it and the payslip values.
 * `JSON.stringify` does not.
 */
export class VerificationResult {
  /** The payslip's Verifiabl reference. */
  readonly verifiablReference: string;
  /** The payslip schema, such as `au.payslip.v2`, when the API sends one. */
  readonly schema: string | undefined;
  /**
   * The registered payslip record: `schema`, `issued_at` and
   * `payslip_non_pii`, as the API returns them. Money values are decimal
   * strings. Unknown schemas and fields are kept.
   */
  readonly payslip: JsonObject;
  /** The employee details decrypted from the barcode, as the API returns them. */
  readonly employee: JsonObject;
  /** When Verifiabl decrypted the barcode. */
  readonly decryptedAt: Date;
  /**
   * The successful response's `X-Request-Id`. Keep it so Verifiabl support
   * can find this verification.
   */
  readonly requestId: string | undefined;
  /**
   * The {@link VerificationRequest.idempotencyKey} sent for this verification.
   * Store it with your decision. Use it to ask Verifiabl about this
   * verification or its charge.
   */
  readonly idempotencyKey: string | undefined;

  /**
   * Create a result for an adapter or test fake. This does not perform
   * verification. The JSON objects and date are copied, so the result does not
   * share them with the caller. No verifier-specific mapping is applied.
   *
   * @throws TypeError when the reference is blank, `payslip` or `employee` is
   *   not a plain object, or `decryptedAt` is not a valid `Date`.
   */
  constructor(init: VerificationResultInit) {
    if (typeof init.verifiablReference !== "string" || init.verifiablReference.trim() === "") {
      throw new TypeError("verifiablReference is required");
    }
    if (!isPlainObject(init.payslip) || !isPlainObject(init.employee)) {
      throw new TypeError("payslip and employee must be JSON objects");
    }
    if (!(init.decryptedAt instanceof Date) || Number.isNaN(init.decryptedAt.getTime())) {
      throw new TypeError("decryptedAt must be a valid Date");
    }
    this.verifiablReference = init.verifiablReference;
    this.schema = init.schema;
    this.payslip = structuredClone(init.payslip);
    this.employee = structuredClone(init.employee);
    this.decryptedAt = new Date(init.decryptedAt.getTime());
    this.requestId = init.requestId;
    this.idempotencyKey = init.idempotencyKey;
  }

  /** The reference and schema only, so the result is safe to log. */
  toString(): string {
    return `VerificationResult { verifiablReference: ${this.verifiablReference}, schema: ${this.schema ?? "unknown"} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

export function isPlainObject(value: unknown): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
