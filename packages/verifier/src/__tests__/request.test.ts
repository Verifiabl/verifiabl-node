import { inspect } from "node:util";
import { VerificationRequest } from "../request.js";

const REFERENCE = "n5waC35dPCoRtMXW5_gJqw";
const BARE_PAYLOAD = `2|${REFERENCE}|JVSWY3DPO5XXE3DE`;
const SCAN_LINK = `https://v.sandbox.verifiabl.io/v/${REFERENCE}#2.JVSWY3DPO5XXE3DE`;

describe("VerificationRequest", () => {
  it("keeps the barcode unchanged", () => {
    expect(new VerificationRequest(` ${SCAN_LINK}\n`).barcode).toBe(` ${SCAN_LINK}\n`);
  });

  it("omits the barcode when logged", () => {
    const request = new VerificationRequest(SCAN_LINK);

    // oxlint-disable-next-line typescript/restrict-template-expressions -- this tests interpolation.
    for (const text of [String(request), inspect(request), `${request}`]) {
      expect(text).not.toContain(REFERENCE);
      expect(text).toContain(`barcodeLength: ${SCAN_LINK.length}`);
      expect(text).toContain(request.idempotencyKey);
    }
  });

  it("gives each request a new version 4 key", () => {
    const first = new VerificationRequest(BARE_PAYLOAD);
    const second = new VerificationRequest(SCAN_LINK);

    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
    expect(first.idempotencyKey[14]).toBe("4");
  });

  it.each([
    "5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80",
    "01890a5d-ac96-774b-bcce-b302099a8057",
    "5F0C2A7E-8D4B-1C19-AE3A-7B6D1F2C4E80",
  ])("keeps the supplied key %s in lowercase", (key) => {
    const request = new VerificationRequest(BARE_PAYLOAD, { idempotencyKey: key });

    expect(request.idempotencyKey).toBe(key.toLowerCase());
  });

  it.each([
    "00000000-0000-0000-0000-000000000000",
    "ffffffff-ffff-ffff-ffff-ffffffffffff",
    "5f0c2a7e-8d4b-0c19-9e3a-7b6d1f2c4e80",
    "5f0c2a7e-8d4b-9c19-9e3a-7b6d1f2c4e80",
    "5f0c2a7e-8d4b-4c19-7e3a-7b6d1f2c4e80",
    "5f0c2a7e-8d4b-4c19-ce3a-7b6d1f2c4e80",
    "{5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80}",
    "5f0c2a7e8d4b4c199e3a7b6d1f2c4e80",
    "",
  ])("rejects the key %j", (key) => {
    expect(() => new VerificationRequest(BARE_PAYLOAD, { idempotencyKey: key })).toThrow(TypeError);
  });

  it("rejects a barcode that is not a string", () => {
    expect(() => new VerificationRequest(null as never)).toThrow(TypeError);
    expect(() => new VerificationRequest(42 as never)).toThrow(TypeError);
  });
});
