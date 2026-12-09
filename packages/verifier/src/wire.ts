import type { VerifierFieldError } from "./errors.js";
import { isPlainObject, type JsonObject, VerificationResult } from "./result.js";

// Parsing checks the fields this SDK uses and ignores fields the API adds later.

/** A 2xx response that is not the shape the SDK expects. */
export class UnexpectedShapeError extends Error {
  constructor(field: string) {
    super(`Verifiabl verification response had an unexpected shape (field '${field}').`);
    this.name = "UnexpectedShapeError";
  }
}

export interface ErrorBody {
  error: string;
  code: string;
  reason: string | undefined;
  detail: string | undefined;
  fieldErrors: VerifierFieldError[];
}

/** Parse a 200 verification response. Throws {@link UnexpectedShapeError} on an unexpected shape. */
export function resultFromWire(
  value: unknown,
  requestId: string | undefined,
  idempotencyKey: string,
): VerificationResult {
  if (!isPlainObject(value) || value.verified !== true) {
    throw new UnexpectedShapeError("verified");
  }
  const reference = readString(value, "verifiabl_reference");
  if (reference === undefined || reference.trim() === "") {
    throw new UnexpectedShapeError("verifiabl_reference");
  }
  const payslip = readObject(value, "payslip");
  const employee = readObject(value, "employee");
  const decryptedAt = parseTimestamp(readString(value, "decrypted_at"));
  if (decryptedAt === undefined) {
    throw new UnexpectedShapeError("decrypted_at");
  }
  return new VerificationResult({
    verifiablReference: reference,
    schema: readString(payslip, "schema"),
    payslip,
    employee,
    decryptedAt,
    requestId,
    idempotencyKey,
  });
}

export function errorBodyFromWire(value: unknown): ErrorBody | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const error = readString(value, "error");
  const code = readString(value, "code");
  if (error === undefined || code === undefined) {
    return undefined;
  }
  const items = value.field_errors;
  const fieldErrors: VerifierFieldError[] = [];
  if (Array.isArray(items)) {
    for (const item of items) {
      const path = isPlainObject(item) ? readString(item, "path") : undefined;
      const message = isPlainObject(item) ? readString(item, "message") : undefined;
      if (path !== undefined && message !== undefined) {
        fieldErrors.push({ path, message });
      }
    }
  }
  return {
    error,
    code,
    reason: readString(value, "reason"),
    detail: readString(value, "detail"),
    fieldErrors,
  };
}

// A timestamp without a zone is UTC, as the .NET SDK reads it; Date.parse
// would read a date-time without one as local time.
function parseTimestamp(text: string | undefined): Date | undefined {
  if (text === undefined) {
    return undefined;
  }
  const hasZone = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(text);
  const isDateTime = /^\d{4}-\d{2}-\d{2}T/.test(text);
  const milliseconds = Date.parse(isDateTime && !hasZone ? `${text}Z` : text);
  return Number.isFinite(milliseconds) ? new Date(milliseconds) : undefined;
}

function readObject(value: JsonObject, name: string): JsonObject {
  const property = value[name];
  if (isPlainObject(property)) {
    return property;
  }
  throw new UnexpectedShapeError(name);
}

function readString(value: JsonObject, name: string): string | undefined {
  const property = value[name];
  return typeof property === "string" ? property : undefined;
}
