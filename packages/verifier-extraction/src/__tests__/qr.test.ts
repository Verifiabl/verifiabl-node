import { inspect } from "node:util";
import { QrImage, readQrCode } from "../index.js";
import { fixture, SCAN_LINK } from "./fixtures.js";

const SIZE = 123;

describe("readQrCode", () => {
  it.each([
    ["qr.gray8", QrImage.fromGray8],
    ["qr-transparent.rgba32", QrImage.fromRgba32],
    ["qr-blue.bgra32", QrImage.fromBgra32],
  ] as const)("reads the QR code in %s", async (file, create) => {
    const image = create(fixture(`extraction/${file}`), SIZE, SIZE);

    expect(await readQrCode(image)).toBe(SCAN_LINK);
  });

  it("leaves the caller's pixels unchanged", async () => {
    const pixels = fixture("extraction/qr.gray8");
    const copy = Buffer.from(pixels);

    await readQrCode(QrImage.fromGray8(pixels, SIZE, SIZE));

    expect(pixels.equals(copy)).toBe(true);
  });

  it("rejects an argument that is not a QrImage", async () => {
    await expect(readQrCode({} as never)).rejects.toThrow(TypeError);
  });
});

describe("QrImage", () => {
  it.each([
    [0, 1],
    [1, 0],
    [1.5, 2],
    [50_000, 1_001],
  ])("rejects a %ix%i image", (width, height) => {
    expect(() => QrImage.fromGray8(new Uint8Array(1), width, height)).toThrow(RangeError);
  });

  it("rejects a buffer of the wrong length", () => {
    expect(() => QrImage.fromRgba32(new Uint8Array(15), 2, 2)).toThrow(
      "Expected 16 bytes for a 2x2 image, got 15.",
    );
  });

  it("logs its size and format, not its pixels", () => {
    const image = QrImage.fromGray8(new Uint8Array([7, 7, 7, 7]), 2, 2);

    expect(String(image)).toBe("QrImage { width: 2, height: 2, format: gray8 }");
    expect(inspect(image)).toBe(String(image));
  });
});
