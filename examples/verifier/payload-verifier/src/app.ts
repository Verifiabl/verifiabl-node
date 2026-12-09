import { text } from "node:stream/consumers";
import {
  VerificationRequest,
  VerifierAuthError,
  VerifierClient,
  VerifierError,
  VerifierRejectedError,
  VerifierServiceError,
} from "@verifiabl/verifier";

const USAGE = 2;
const NOT_COMPLETED = 1;
const CANCELLED = 130;

async function main(): Promise<number> {
  // The payload comes from stdin, not argv, so it stays out of shell history
  // and process listings.
  if (process.argv.length > 2 || process.stdin.isTTY) {
    console.error("Usage: node dist/app.js < payload.txt");
    return USAGE;
  }

  const clientId = process.env.VERIFIABL_CLIENT_ID;
  const clientSecret = process.env.VERIFIABL_CLIENT_SECRET;
  if (!clientId?.trim() || !clientSecret?.trim()) {
    console.error("Export VERIFIABL_CLIENT_ID and VERIFIABL_CLIENT_SECRET (see .env.example).");
    return USAGE;
  }

  // Drop only the line ending a file or `echo` adds. Pass everything else
  // unchanged; the API parses and validates the payload.
  const payload = (await text(process.stdin)).replace(/[\r\n]+$/, "");

  const verifier = new VerifierClient({
    environment: "sandbox",
    auth: { clientId, clientSecret },
  });

  // Stop the call cleanly instead of letting Ctrl+C kill the process.
  const cancel = new AbortController();
  process.once("SIGINT", () => cancel.abort());

  try {
    // Keep the request to retry it: every send carries the same idempotency key.
    const request = new VerificationRequest(payload);
    const result = await verifier.verify(request, { signal: cancel.signal });

    // String(result) shows only the reference and schema. Employee details are
    // personal information, so this example never prints them.
    console.log(`Verified: ${result}`);
    console.log(`Decrypted at ${result.decryptedAt.toISOString()}`);
    return 0;
  } catch (error) {
    if (cancel.signal.aborted) {
      console.error("Cancelled.");
      return CANCELLED;
    }
    if (!(error instanceof VerifierError)) {
      throw error;
    }
    console.error(failureMessage(error));
    printSupportIds(error);
    return NOT_COMPLETED;
  }
}

function failureMessage(error: VerifierError): string {
  if (error instanceof VerifierRejectedError) {
    return `Not verified (${error.code}): ${error.message}`;
  }
  if (error.isRetryable) {
    return `Verifiabl is unavailable; try again later. ${error.message}`;
  }
  if (error instanceof VerifierAuthError) {
    return `Check VERIFIABL_CLIENT_ID, VERIFIABL_CLIENT_SECRET and their permissions. ${error.message}`;
  }
  if (error instanceof VerifierServiceError) {
    return `Verifiabl returned an error (${error.code}): ${error.message}`;
  }
  // A response the SDK could not read. Retrying would likely get the same
  // answer, and it is not a failed verification, so escalate it.
  return `Could not complete verification: ${error.message}`;
}

function printSupportIds(error: VerifierError): void {
  if (error.requestId !== undefined) {
    console.error(`Quote request ID ${error.requestId} to Verifiabl support.`);
  }
  if (error.idempotencyKey !== undefined) {
    // The verification may have completed even though the call failed.
    console.error(
      `Quote idempotency key ${error.idempotencyKey} when you ask whether it completed or was charged.`,
    );
  }
}

process.exitCode = await main();
