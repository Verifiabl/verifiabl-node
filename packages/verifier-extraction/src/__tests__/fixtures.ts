import { readFileSync } from "node:fs";
import {
  type VerificationRequest,
  VerificationResult,
  type Verifier,
  type VerifyOptions,
} from "@verifiabl/verifier";

const FIXTURES = new URL("../../fixtures/", import.meta.url);

/** A file from the extraction module's fixtures or stand-ins, which the package copies unchanged. */
export function fixture(name: string): Buffer {
  return readFileSync(new URL(name, FIXTURES));
}

export const REFERENCE = "n5waC35dPCoRtMXW5_gJqw";

/** The scan link in the QR fixtures. */
export const SCAN_LINK = (
  JSON.parse(fixture("extraction/expected.json").toString("utf8")) as Array<{
    file: string;
    codes?: string[];
  }>
).find(({ file }) => file === "qr.png")?.codes?.[0] as string;

/** A bare payload with the same reference and ciphertext as the scan link. */
export const BARE_PAYLOAD = `2|${REFERENCE}|${SCAN_LINK.split("#2.")[1]}`;

/** The ciphertext of the payload, which no message or log may contain. */
export const CIPHERTEXT = BARE_PAYLOAD.split("|")[2] as string;

export const OTHER_PAYLOAD = `2|${REFERENCE}|KRUGS4ZANFZSAYJAORSXG5A`;

export function verified(request: VerificationRequest): VerificationResult {
  return new VerificationResult({
    verifiablReference: REFERENCE,
    schema: "au.payslip.v2",
    payslip: { schema: "au.payslip.v2" },
    employee: { name: "Ana Leota" },
    decryptedAt: new Date("2026-06-09T09:10:11Z"),
    requestId: "request-1",
    idempotencyKey: request.idempotencyKey,
  });
}

/** A verifier that records each call and answers with `answer`. */
export class FakeVerifier implements Verifier {
  readonly calls: Array<{ request: VerificationRequest; options: VerifyOptions | undefined }> = [];

  readonly #answer: (request: VerificationRequest) => Promise<VerificationResult>;

  constructor(
    answer: (request: VerificationRequest) => Promise<VerificationResult> = (request) =>
      Promise.resolve(verified(request)),
  ) {
    this.#answer = answer;
  }

  verify(request: VerificationRequest, options?: VerifyOptions): Promise<VerificationResult> {
    this.calls.push({ request, options });
    return this.#answer(request);
  }
}

/** A valid one-page PDF with no metadata payload and nothing on its page. */
export function blankPdf(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
