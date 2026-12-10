import { VerificationRequest, type VerificationResult, type Verifier } from "@verifiabl/verifier";
import type { ReadOptions } from "./read.js";

/** Options for {@link verifyPdf} and {@link verifyImage}. */
export interface DocumentVerifyOptions extends ReadOptions {
  /**
   * The key of an earlier attempt to verify this document: a failure's
   * `idempotencyKey`, or one you saved before the first attempt. Leave unset
   * for a new verification. See `VerificationRequest.idempotencyKey`.
   *
   * The signal in these options aborts both the read and the verification.
   */
  idempotencyKey?: string | undefined;
}

export const inspectSymbol = Symbol.for("nodejs.util.inspect.custom");

export function assertVerifier(verifier: unknown): asserts verifier is Verifier {
  if (
    typeof verifier !== "object" ||
    verifier === null ||
    typeof Reflect.get(verifier, "verify") !== "function"
  ) {
    throw new TypeError("verifier must have a verify(request, options) method");
  }
}

/**
 * Throw the `TypeError` that `VerificationRequest` throws for an invalid key,
 * before a document is read rather than after.
 */
export function assertIdempotencyKey(idempotencyKey: string | undefined): void {
  if (idempotencyKey !== undefined) {
    new VerificationRequest("", { idempotencyKey });
  }
}

/** Send the payload unchanged. Verification failures pass through unchanged. */
export function verifyPayload(
  verifier: Verifier,
  payload: string,
  idempotencyKey: string | undefined,
  signal: AbortSignal | undefined,
): Promise<VerificationResult> {
  const request = new VerificationRequest(payload, { idempotencyKey });
  return verifier.verify(request, { signal });
}

/** Throw unless `verification` is an object, so a result always wraps one. */
export function assertVerification(
  verification: unknown,
): asserts verification is VerificationResult {
  if (typeof verification !== "object" || verification === null) {
    throw new TypeError("verification must be a VerificationResult");
  }
}
