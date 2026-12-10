import { createReadStream } from "node:fs";
import { inspect } from "node:util";
import { PayloadExtractionError, VerificationRequest } from "@verifiabl/verifier";
import { ImagePayload, ImageVerificationResult, readImage, verifyImage } from "../index.js";
import { FakeVerifier, fixture, SCAN_LINK, verified } from "./fixtures.js";

describe("readImage", () => {
  it.each(["qr.png", "qr-photo.jpg"])("reads the QR code in %s", async (file) => {
    expect((await readImage(fixture(`extraction/${file}`))).qrCode).toBe(SCAN_LINK);
  });

  it("reads a file stream", async () => {
    const file = createReadStream(new URL("../../fixtures/extraction/qr.png", import.meta.url));

    expect((await readImage(file)).qrCode).toBe(SCAN_LINK);
  });

  it("finds no QR code in a blank image", async () => {
    expect((await readImage(fixture("extraction/blank.webp"))).qrCode).toBeUndefined();
  });

  it("reports a file that is not an image as unreadable", async () => {
    const error = await readImage(fixture("extraction/not-a-file.bin")).catch(
      (caught: unknown) => caught,
    );

    expect((error as PayloadExtractionError).failure).toBe("unreadable");
    expect((error as Error).message).toBe("The image cannot be read.");
  });
});

describe("verifyImage", () => {
  it("verifies the QR code unchanged", async () => {
    const verifier = new FakeVerifier();

    const result = await verifyImage(verifier, fixture("extraction/qr.png"));

    expect(verifier.calls[0]?.request.barcode).toBe(SCAN_LINK);
    expect(result.payload.qrCode).toBe(SCAN_LINK);
  });

  it("throws not_found without calling the verifier when there is no QR code", async () => {
    const verifier = new FakeVerifier();

    const error = await verifyImage(verifier, fixture("extraction/blank.webp")).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(PayloadExtractionError);
    expect((error as PayloadExtractionError).failure).toBe("not_found");
    expect((error as PayloadExtractionError).idempotencyKey).toBeUndefined();
    expect(verifier.calls).toHaveLength(0);
  });
});

describe("ImagePayload and ImageVerificationResult", () => {
  it("keep payload text out of logs", () => {
    const payload = new ImagePayload(SCAN_LINK);
    const result = new ImageVerificationResult(
      verified(new VerificationRequest(SCAN_LINK)),
      payload,
    );

    for (const text of [String(payload), inspect(payload), String(result), inspect(result)]) {
      expect(text).not.toContain("#2.");
      expect(text).not.toContain("Ana Leota");
    }
  });

  it("require a QR code for a verified image", () => {
    expect(
      () =>
        new ImageVerificationResult(
          verified(new VerificationRequest(SCAN_LINK)),
          new ImagePayload(),
        ),
    ).toThrow(TypeError);
  });
});
