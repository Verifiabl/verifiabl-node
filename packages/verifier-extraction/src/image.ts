import {
  PayloadExtractionError,
  type VerificationResult,
  type Verifier,
} from "@verifiabl/verifier";
import {
  assertSource,
  type DocumentSource,
  extractionLimits,
  fileTooLarge,
  type ReadOptions,
  readDocument,
  validReadOptions,
} from "./read.js";
import { selectQrPayload } from "./select.js";
import {
  assertIdempotencyKey,
  assertVerification,
  assertVerifier,
  type DocumentVerifyOptions,
  inspectSymbol,
  verifyPayload,
} from "./verify.js";

/**
 * The Verifiabl QR code found in an image file.
 *
 * The payload text is encrypted, but treat it as sensitive and keep it out of
 * logs. `toString()` and `util.inspect` omit it. `JSON.stringify` does not.
 */
export class ImagePayload {
  /** The text of the image's Verifiabl QR code, unchanged, or undefined when it has none. */
  readonly qrCode: string | undefined;

  /**
   * Create an instance for an adapter or test fake. This reads nothing.
   *
   * @throws TypeError when `qrCode` is not a string or undefined.
   */
  constructor(qrCode?: string | undefined) {
    if (qrCode !== undefined && typeof qrCode !== "string") {
      throw new TypeError("qrCode must be a string");
    }
    this.qrCode = qrCode;
  }

  /** Whether a QR code was found only, so the object is safe to log. */
  toString(): string {
    return `ImagePayload { hasQrCode: ${this.qrCode !== undefined} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

/** A verified image file and the QR code read from it. */
export class ImageVerificationResult {
  /** The verified payslip data, not an assessment of the image's visible contents. */
  readonly verification: VerificationResult;
  /** The QR code read from the image. */
  readonly payload: ImagePayload;

  /**
   * Create a result for an adapter or test fake. This does not perform verification.
   *
   * @throws TypeError when `payload` holds no QR code.
   */
  constructor(verification: VerificationResult, payload: ImagePayload) {
    assertVerification(verification);
    if (!(payload instanceof ImagePayload) || payload.qrCode === undefined) {
      throw new TypeError("A verified image has a QR code.");
    }
    this.verification = verification;
    this.payload = payload;
  }

  /** The reference and schema only, so the result is safe to log. */
  toString(): string {
    return `ImageVerificationResult { ${String(this.verification)} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

/**
 * Read the Verifiabl QR code in a PNG, JPEG or WebP file, such as a photo or
 * screenshot of a payslip, without verifying it.
 *
 * The file is decoded and its QR codes are read in the WebAssembly sandbox,
 * within {@link ReadOptions.timeoutMs}, with at most one read for each CPU at
 * a time in each thread. Only QR codes shaped like a Verifiabl payload
 * are read; other codes in the image are ignored. Scan links are never
 * fetched, and the text is returned unchanged.
 *
 * @param file The image file's bytes, or a stream of them, of at most
 *   {@link extractionLimits}.maxFileBytes.
 * @returns The QR code found, or an {@link ImagePayload} without one.
 * @throws PayloadExtractionError when the file is too large, cannot be
 *   decoded, shows two different Verifiabl QR codes, or reading took longer
 *   than the time budget.
 */
export async function readImage(
  file: DocumentSource,
  options: ReadOptions = {},
): Promise<ImagePayload> {
  assertSource(file, "file");
  const settings = validReadOptions(options);
  if (file instanceof Uint8Array && file.length > extractionLimits.maxFileBytes) {
    throw fileTooLarge("image");
  }
  const found = (await readDocument(file, "image", "image", settings)) as { codes: string[] };
  return new ImagePayload(selectQrPayload(found.codes));
}

/**
 * Read the Verifiabl QR code in a PNG, JPEG or WebP file and verify it with
 * `verifier.verify`.
 *
 * Each call without `idempotencyKey` is a new verification with a new key.
 * To retry a failed call without a second charge, pass the failure's
 * `idempotencyKey` within 1 hour. Reading takes up to
 * {@link ReadOptions.timeoutMs} and verification up to the client's own
 * timeout, so the call can take their sum.
 *
 * @param verifier Any verifier, including a fake or decorator.
 * @param file The image file's bytes, or a stream of them. A stream is read to
 *   its end, so to retry, pass the bytes again or open the file again.
 * @returns The verified payslip and the QR code it was read from.
 * @throws PayloadExtractionError when no single Verifiabl QR code could be
 *   read. Nothing was sent to Verifiabl. Any error from `verifier.verify`
 *   passes through unchanged.
 */
export async function verifyImage(
  verifier: Verifier,
  file: DocumentSource,
  options: DocumentVerifyOptions = {},
): Promise<ImageVerificationResult> {
  assertVerifier(verifier);
  assertIdempotencyKey(options?.idempotencyKey);
  const payload = await readImage(file, options);
  if (payload.qrCode === undefined) {
    throw new PayloadExtractionError("not_found", "The image has no readable Verifiabl QR code.");
  }
  const verified = await verifyPayload(
    verifier,
    payload.qrCode,
    options.idempotencyKey,
    options.signal,
  );
  return new ImageVerificationResult(verified, payload);
}
