import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  PayloadExtractionError,
  VerifierAuthError,
  VerifierClient,
  VerifierError,
  VerifierRejectedError,
  VerifierServiceError,
} from "@verifiabl/verifier";
import { readImageOnly, verifyImageFile } from "./image.js";
import { readPdfOnly, verifyPdfFile } from "./pdf.js";

const USAGE = 2;
const NOT_COMPLETED = 1;
const CANCELLED = 130;
const COMMANDS = ["pdf", "image"] as const;
type Command = (typeof COMMANDS)[number];

interface Arguments {
  command: Command;
  path: string;
  readOnly: boolean;
}

async function main(): Promise<number> {
  const parsed = parseArguments();
  if (parsed === undefined) {
    printUsage();
    return USAGE;
  }

  let file: Uint8Array;
  try {
    file = await readFile(parsed.path);
  } catch (error) {
    // Missing, a directory, or without read permission.
    console.error(`Could not read ${parsed.path}: ${(error as NodeJS.ErrnoException).code}`);
    return USAGE;
  }

  // Stop the call cleanly instead of letting Ctrl+C kill the process.
  const cancel = new AbortController();
  process.once("SIGINT", () => cancel.abort());

  try {
    return await run(parsed, file, cancel.signal);
  } catch (error) {
    if (cancel.signal.aborted) {
      console.error("Cancelled.");
      return CANCELLED;
    }
    if (!(error instanceof VerifierError)) {
      throw error;
    }
    console.error(failureMessage(error));
    if (error.requestId !== undefined) {
      console.error(`Quote request ID ${error.requestId} to Verifiabl support.`);
    }
    return NOT_COMPLETED;
  }
}

async function run({ command, readOnly }: Arguments, file: Uint8Array, signal: AbortSignal) {
  if (readOnly) {
    return command === "pdf" ? readPdfOnly(file, signal) : readImageOnly(file, signal);
  }
  const verifier = createVerifier();
  if (verifier === undefined) {
    console.error(
      "Export VERIFIABL_CLIENT_ID and VERIFIABL_CLIENT_SECRET (see .env.example), or pass --read-only.",
    );
    return USAGE;
  }
  return command === "pdf"
    ? verifyPdfFile(verifier, file, signal)
    : verifyImageFile(verifier, file, signal);
}

function parseArguments(): Arguments | undefined {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { "read-only": { type: "boolean", default: false } },
    });
    const [command, path, ...extra] = positionals;
    if (!COMMANDS.includes(command as Command) || path === undefined || extra.length > 0) {
      return undefined;
    }
    return { command: command as Command, path, readOnly: values["read-only"] };
  } catch {
    return undefined;
  }
}

function createVerifier(): VerifierClient | undefined {
  const clientId = process.env.VERIFIABL_CLIENT_ID;
  const clientSecret = process.env.VERIFIABL_CLIENT_SECRET;
  if (!clientId?.trim() || !clientSecret?.trim()) {
    return undefined;
  }
  return new VerifierClient({ environment: "sandbox", auth: { clientId, clientSecret } });
}

function failureMessage(error: VerifierError): string {
  // Before the general checks: nothing was sent to Verifiabl, so this is not a
  // failed verification. Only timed_out is retryable.
  if (error instanceof PayloadExtractionError) {
    return `Could not read a payload (${error.failure}): ${error.message}`;
  }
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
  // answer, and the document is not rejected, so escalate it.
  return `Could not complete verification: ${error.message}`;
}

function printUsage(): void {
  console.error("Usage: node dist/app.js <command> <file> [--read-only]");
  console.error("");
  console.error("Commands:");
  console.error(
    "  pdf    A payslip PDF: verifies its metadata payload, or its QR code when it has none.",
  );
  console.error(
    "  image  A PNG, JPEG or WebP image, such as a photo of a payslip: verifies its QR code.",
  );
}

process.exitCode = await main();
