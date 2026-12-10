import type { Verifier } from "@verifiabl/verifier";
import { readImage, verifyImage } from "@verifiabl/verifier-extraction";

export async function readImageOnly(file: Uint8Array, signal: AbortSignal): Promise<number> {
  const payload = await readImage(file, { signal });
  // String(payload) reports whether a QR code was found, never its text.
  console.log(`Read: ${payload}`);
  if (payload.qrCode === undefined) {
    console.error("No Verifiabl QR code was found.");
    return 1;
  }
  console.log("Not verified: read-only mode does not call the API.");
  return 0;
}

export async function verifyImageFile(
  verifier: Verifier,
  file: Uint8Array,
  signal: AbortSignal,
): Promise<number> {
  const result = await verifyImage(verifier, file, { signal });
  // String(result) shows only the reference and schema. Employee details are
  // personal information, so this example never prints them.
  console.log(`Verified: ${result}`);
  console.log("The payslip's payload verified.");
  return 0;
}
