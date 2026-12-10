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
import { selectMetadataPayload, selectQrPayload } from "./select.js";
import {
  assertIdempotencyKey,
  assertVerification,
  assertVerifier,
  type DocumentVerifyOptions,
  inspectSymbol,
  verifyPayload,
} from "./verify.js";

/** The values of a {@link PdfPayloads}. */
export interface PdfPayloadsInit {
  /** The payload in the PDF's XMP metadata. */
  metadata?: string | undefined;
  /** The text of the Verifiabl QR code on the PDF's pages. */
  qrCode?: string | undefined;
  /** How many pages were rendered to look for a QR code. Defaults to 0. */
  renderedPages?: number | undefined;
}

/**
 * The Verifiabl payload found in a PDF.
 *
 * {@link readPdf} reads the metadata payload first, and renders the pages
 * for a QR code only when there is none, so it sets at most one of
 * {@link PdfPayloads.metadata} and {@link PdfPayloads.qrCode}.
 *
 * The payload text is encrypted, but treat it as sensitive and keep it out of
 * logs. `toString()` and `util.inspect` omit it. `JSON.stringify` does not.
 */
export class PdfPayloads {
  /** The payload in the PDF's XMP metadata, or undefined. */
  readonly metadata: string | undefined;
  /**
   * The text of the Verifiabl QR code on the PDF's pages, unchanged, or
   * undefined. {@link readPdf} leaves it undefined when it found
   * {@link PdfPayloads.metadata}.
   */
  readonly qrCode: string | undefined;
  /** How many pages were rendered to look for a QR code: 0 when the PDF has a metadata payload. */
  readonly renderedPages: number;

  /**
   * Create an instance for an adapter or test fake. This reads nothing.
   *
   * @throws TypeError when a payload is not a string, or RangeError when
   *   `renderedPages` is not a whole number of 0 or more.
   */
  constructor(init: PdfPayloadsInit = {}) {
    const { metadata, qrCode, renderedPages = 0 } = init;
    for (const value of [metadata, qrCode]) {
      if (value !== undefined && typeof value !== "string") {
        throw new TypeError("metadata and qrCode must be strings");
      }
    }
    if (!Number.isSafeInteger(renderedPages) || renderedPages < 0) {
      throw new RangeError("renderedPages must be a whole number of 0 or more");
    }
    this.metadata = metadata;
    this.qrCode = qrCode;
    this.renderedPages = renderedPages;
  }

  /** Which payloads were found and the page count only, so the object is safe to log. */
  toString(): string {
    return `PdfPayloads { hasMetadata: ${this.metadata !== undefined}, hasQrCode: ${this.qrCode !== undefined}, renderedPages: ${this.renderedPages} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

/** The metadata payload, or the QR code when there is none. */
function payloadOf(payloads: PdfPayloads): string | undefined {
  return payloads.metadata ?? payloads.qrCode;
}

/** A verified PDF and the payload found in it. */
export class PdfVerificationResult {
  /** The verified payslip data, not an assessment of the PDF's visible contents. */
  readonly verification: VerificationResult;
  /** The payloads found in the PDF. */
  readonly payloads: PdfPayloads;

  /**
   * Create a result for an adapter or test fake. This does not perform verification.
   *
   * @throws TypeError when `payloads` holds no payload.
   */
  constructor(verification: VerificationResult, payloads: PdfPayloads) {
    assertVerification(verification);
    if (!(payloads instanceof PdfPayloads) || payloadOf(payloads) === undefined) {
      throw new TypeError("A verified PDF has a payload.");
    }
    this.verification = verification;
    this.payloads = payloads;
  }

  /** The reference and schema only, so the result is safe to log. */
  toString(): string {
    return `PdfVerificationResult { ${this.verification} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

/**
 * Read the Verifiabl payload in a payslip PDF, without verifying it: its
 * metadata payload, or its QR code when it has none.
 *
 * The metadata payload is the XMP property `payload` in the
 * `https://verifiabl.io/ns/` namespace. Only when the PDF has none are its
 * pages rendered and read for a QR code, so a code drawn as vector shapes is
 * found as well as one in an image. The payload is returned unchanged.
 *
 * The PDF is read in the WebAssembly sandbox, within
 * {@link ReadOptions.timeoutMs}, with at most one read for each CPU at a time
 * in each thread. The budget starts once the module is compiled, which
 * the first read in a process waits for; see {@link loadExtractionModule}.
 *
 * @param pdf The PDF's bytes, or a stream of them, of at most
 *   {@link extractionLimits}.maxFileBytes.
 * @returns The payload found: the metadata payload, the QR code, or neither.
 * @throws PayloadExtractionError when the PDF is too large, cannot be read,
 *   holds two different metadata payloads, has no metadata payload and has
 *   too many pages or two different QR codes, or reading took longer than the
 *   time budget.
 */
export async function readPdf(
  pdf: DocumentSource,
  options: ReadOptions = {},
): Promise<PdfPayloads> {
  assertSource(pdf, "pdf");
  const settings = validReadOptions(options);
  if (pdf instanceof Uint8Array && pdf.length > extractionLimits.maxFileBytes) {
    throw fileTooLarge("PDF");
  }
  const found = (await readDocument(pdf, "pdf", "PDF", settings)) as PdfResult;
  const metadata = selectMetadataPayload(found.metadata);
  if (metadata !== undefined) {
    return new PdfPayloads({ metadata });
  }
  return new PdfPayloads({ qrCode: selectQrPayload(found.codes), renderedPages: found.pages });
}

// The result the host checked: values within maxPayloadLength, at most maxPdfPages pages.
interface PdfResult {
  metadata: string[];
  codes: string[];
  pages: number;
}

/**
 * Read a payslip PDF's metadata payload, or its QR code when it has none,
 * and verify it with `verifier.verify`. The PDF's pages are rendered only
 * when there is no metadata payload.
 *
 * Each call without `idempotencyKey` is a new verification with a new key.
 * To retry a failed call without a second charge, pass the failure's
 * `idempotencyKey` within 1 hour. Reading takes up to
 * {@link ReadOptions.timeoutMs} and verification up to the client's own
 * timeout, so the call can take their sum.
 *
 * @param verifier Any verifier, including a fake or decorator.
 * @param pdf The PDF's bytes, or a stream of them. A stream is read to its
 *   end, so to retry, pass the bytes again or open the file again.
 * @returns The verified payslip and the payload it was read from.
 * @throws PayloadExtractionError when no single payload could be read.
 *   Nothing was sent to Verifiabl. Any error from `verifier.verify` passes
 *   through unchanged.
 */
export async function verifyPdf(
  verifier: Verifier,
  pdf: DocumentSource,
  options: DocumentVerifyOptions = {},
): Promise<PdfVerificationResult> {
  assertVerifier(verifier);
  assertIdempotencyKey(options?.idempotencyKey);
  const payloads = await readPdf(pdf, options);
  const payload = payloadOf(payloads);
  if (payload === undefined) {
    throw new PayloadExtractionError(
      "not_found",
      "The PDF has no Verifiabl payload in its metadata or on its pages.",
    );
  }
  const verified = await verifyPayload(verifier, payload, options.idempotencyKey, options.signal);
  return new PdfVerificationResult(verified, payloads);
}
