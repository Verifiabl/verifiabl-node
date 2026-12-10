import type { Verifier } from "@verifiabl/verifier";
import { readPdf, verifyPdf } from "@verifiabl/verifier-extraction";

export async function readPdfOnly(file: Uint8Array, signal: AbortSignal): Promise<number> {
  const payloads = await readPdf(file, { signal });
  // String(payloads) reports which payload was found and how many pages were
  // rendered, never the payload.
  console.log(`Read: ${payloads}`);
  if (payloads.metadata === undefined && payloads.qrCode === undefined) {
    console.error("No Verifiabl payload was found.");
    return 1;
  }
  console.log("Not verified: read-only mode does not call the API.");
  return 0;
}

export async function verifyPdfFile(
  verifier: Verifier,
  file: Uint8Array,
  signal: AbortSignal,
): Promise<number> {
  const result = await verifyPdf(verifier, file, { signal });
  // String(result) shows only the reference and schema. Employee details are
  // personal information, so this example never prints them.
  console.log(`Verified: ${result}`);
  console.log("The payslip's payload verified.");
  return 0;
}
