import { inspect } from "node:util";
import { PayloadExtractionError, VerifierRejectedError } from "@verifiabl/verifier";
import {
  extractionLimits,
  PdfPayloads,
  PdfVerificationResult,
  readPdf,
  verifyPdf,
} from "../index.js";
import {
  BARE_PAYLOAD,
  blankPdf,
  CIPHERTEXT,
  FakeVerifier,
  fixture,
  SCAN_LINK,
  verified,
} from "./fixtures.js";

const KEY = "5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80";

describe("readPdf", () => {
  it("reads the metadata payload without rendering the pages", async () => {
    const payloads = await readPdf(fixture("extraction/metadata.pdf"));

    expect(payloads.metadata).toBe(BARE_PAYLOAD);
    expect(payloads.qrCode).toBeUndefined();
    expect(payloads.renderedPages).toBe(0);
  });

  it("reads the QR code on the pages when there is no metadata payload", async () => {
    const payloads = await readPdf(fixture("extraction/vector-qr.pdf"));

    expect(payloads.metadata).toBeUndefined();
    expect(payloads.qrCode).toBe(SCAN_LINK);
    expect(payloads.renderedPages).toBe(1);
  });

  it("ignores metadata too long to be a payload and reads the QR code", async () => {
    const payloads = await readPdf(fixture("extraction/long-metadata-qr.pdf"));

    expect(payloads.qrCode).toBe(SCAN_LINK);
  });

  it("refuses a buffer over the file limit before reading it", async () => {
    const failure = await readPdf(new Uint8Array(extractionLimits.maxFileBytes + 1)).catch(
      (error: unknown) => error,
    );

    expect((failure as PayloadExtractionError).failure).toBe("limit_exceeded");
  });

  it.each([
    ["not-a-file.bin", "unreadable"],
    ["nested-metadata.pdf", "limit_exceeded"],
    ["long-path.pdf", "limit_exceeded"],
  ])("reports %s as %s", async (file, failure) => {
    const error = await readPdf(fixture(`extraction/${file}`)).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PayloadExtractionError);
    expect((error as PayloadExtractionError).failure).toBe(failure);
  });

  it("reports timed_out when the time budget runs out", async () => {
    const error = await readPdf(fixture("extraction/vector-qr.pdf"), { timeoutMs: 1 }).catch(
      (caught: unknown) => caught,
    );

    expect((error as PayloadExtractionError).failure).toBe("timed_out");
    expect((error as PayloadExtractionError).isRetryable).toBe(true);
  });

  it("rejects with the signal's reason when aborted", async () => {
    const reason = new Error("stopped");

    await expect(
      readPdf(fixture("extraction/vector-qr.pdf"), { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
  });

  it.each([
    [{ timeoutMs: 0 }, RangeError],
    [{ timeoutMs: 1.5 }, RangeError],
    [{ timeoutMs: 2_147_483_648 }, RangeError],
    [{ signal: "soon" }, TypeError],
  ])("rejects the invalid options %o", async (options, type) => {
    await expect(readPdf(fixture("extraction/metadata.pdf"), options as never)).rejects.toThrow(
      type,
    );
  });

  it.each([
    ["a path", "payslip.pdf"],
    ["an async iterable that is not a stream", (async function* () {})()],
  ])("rejects %s as input", async (_, input) => {
    await expect(readPdf(input as never)).rejects.toThrow(TypeError);
  });
});

describe("verifyPdf", () => {
  it("verifies the metadata payload unchanged", async () => {
    const verifier = new FakeVerifier();
    const signal = new AbortController().signal;

    const result = await verifyPdf(verifier, fixture("extraction/metadata.pdf"), { signal });

    expect(verifier.calls).toHaveLength(1);
    expect(verifier.calls[0]?.request.barcode).toBe(BARE_PAYLOAD);
    expect(verifier.calls[0]?.options?.signal).toBe(signal);
    expect(result.payloads.metadata).toBe(BARE_PAYLOAD);
    expect(result.verification.idempotencyKey).toBe(verifier.calls[0]?.request.idempotencyKey);
  });

  it("sends the idempotency key of an earlier attempt", async () => {
    const verifier = new FakeVerifier();

    await verifyPdf(verifier, fixture("extraction/metadata.pdf"), { idempotencyKey: KEY });

    expect(verifier.calls[0]?.request.idempotencyKey).toBe(KEY);
  });

  it("rejects an invalid key before reading", async () => {
    const verifier = new FakeVerifier();

    await expect(
      verifyPdf(verifier, new Uint8Array(extractionLimits.maxFileBytes + 1), {
        idempotencyKey: "not-a-key",
      }),
    ).rejects.toThrow(TypeError);
  });

  it("throws not_found without calling the verifier when the PDF has no payload", async () => {
    const verifier = new FakeVerifier();

    const error = await verifyPdf(verifier, blankPdf()).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PayloadExtractionError);
    expect((error as PayloadExtractionError).failure).toBe("not_found");
    expect(verifier.calls).toHaveLength(0);
  });

  it("passes a verification failure through unchanged", async () => {
    const rejection = new VerifierRejectedError("NOT_VERIFIED", "Not verified.");
    const verifier = new FakeVerifier(() => Promise.reject(rejection));

    await expect(verifyPdf(verifier, fixture("extraction/metadata.pdf"))).rejects.toBe(rejection);
  });

  it("rejects a verifier without a verify method", async () => {
    await expect(verifyPdf({} as never, fixture("extraction/metadata.pdf"))).rejects.toThrow(
      TypeError,
    );
  });
});

describe("PdfPayloads and PdfVerificationResult", () => {
  it("keep payload text out of logs", () => {
    const payloads = new PdfPayloads({ metadata: BARE_PAYLOAD });
    const result = new PdfVerificationResult(verified(fakeRequest()), payloads);

    for (const text of [String(payloads), inspect(payloads), String(result), inspect(result)]) {
      expect(text).not.toContain(CIPHERTEXT);
      expect(text).not.toContain("Ana Leota");
    }
    expect(String(payloads)).toBe(
      "PdfPayloads { hasMetadata: true, hasQrCode: false, renderedPages: 0 }",
    );
  });

  it("require a payload for a verified PDF", () => {
    expect(() => new PdfVerificationResult(verified(fakeRequest()), new PdfPayloads())).toThrow(
      TypeError,
    );
  });

  it("reject a negative page count", () => {
    expect(() => new PdfPayloads({ renderedPages: -1 })).toThrow(RangeError);
  });
});

function fakeRequest() {
  return { barcode: BARE_PAYLOAD, idempotencyKey: KEY } as never;
}
