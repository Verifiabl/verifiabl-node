import {
  areSamePayload,
  isVerifiablShaped,
  PayloadExtractionError,
  VerifierClient,
} from "@verifiabl/verifier";

/**
 * The Verifiabl payload among the QR code texts the module read, unchanged,
 * or undefined when no text is shaped like one. Other codes are ignored, and
 * copies of one payload count once.
 *
 * @throws PayloadExtractionError `ambiguous` when the texts hold two different payloads.
 */
export function selectQrPayload(texts: readonly string[]): string | undefined {
  const candidates = texts.filter((text) => isCandidate(text) && isVerifiablShaped(text));
  return single(
    candidates,
    "The image has more than one different Verifiabl QR code. Verify each payslip separately.",
  );
}

/**
 * The PDF's metadata payload, or undefined. A value too long to be a payload
 * is ignored, and copies of one payload count once.
 *
 * @throws PayloadExtractionError `ambiguous` when the metadata holds two different payloads.
 */
export function selectMetadataPayload(values: readonly string[]): string | undefined {
  // An edited PDF can keep an earlier metadata stream. Do not guess which is current.
  return single(
    values.filter(isCandidate),
    "The PDF metadata holds more than one different Verifiabl payload. Verify its QR code instead.",
  );
}

function isCandidate(text: string): boolean {
  return text.length <= VerifierClient.maxBarcodeLength;
}

function single(candidates: readonly string[], ambiguous: string): string | undefined {
  const [first, ...others] = candidates;
  if (first !== undefined && others.some((other) => !areSamePayload(first, other))) {
    throw new PayloadExtractionError("ambiguous", ambiguous);
  }
  return first;
}
