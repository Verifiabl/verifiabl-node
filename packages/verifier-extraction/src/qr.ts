import type { PixelFormat } from "./host/extract.js";
import {
  extractionLimits,
  type ReadOptions,
  runRead,
  validReadOptions,
  withinBudget,
} from "./read.js";
import { selectQrPayload } from "./select.js";
import { inspectSymbol } from "./verify.js";

const BYTES_PER_PIXEL: Record<PixelFormat, number> = { gray8: 1, rgba32: 4, bgra32: 4 };

// Set once by QrImage's static block, so a read can take the pixels without
// making them a public property.
let pixelsOf: (image: QrImage) => Uint8Array;

/**
 * An image's pixels, for reading its Verifiabl QR code with {@link readQrCode}.
 *
 * Decode the image file with your own imaging library, then pass its pixels
 * here: rows from top to bottom, tightly packed with no row padding. Alpha is
 * not premultiplied; transparent pixels read as white. The image keeps a
 * reference to the array, so do not change it while it is being read.
 * `toString()` and `util.inspect` show only the size and format.
 */
export class QrImage {
  /** The image's width in pixels. */
  readonly width: number;
  /** The image's height in pixels. */
  readonly height: number;
  /** How each pixel is stored. */
  readonly format: PixelFormat;
  readonly #pixels: Uint8Array;

  static {
    pixelsOf = (image) => image.#pixels;
  }

  private constructor(pixels: Uint8Array, width: number, height: number, format: PixelFormat) {
    this.#pixels = pixels;
    this.width = width;
    this.height = height;
    this.format = format;
  }

  /**
   * Pixels with 4 bytes each, in red, green, blue, alpha order.
   *
   * @throws TypeError when `pixels` is not a Uint8Array, or RangeError when
   *   the size is out of range or does not match the buffer.
   */
  static fromRgba32(pixels: Uint8Array, width: number, height: number): QrImage {
    return QrImage.#create(pixels, width, height, "rgba32");
  }

  /**
   * Pixels with 4 bytes each, in blue, green, red, alpha order, as Windows
   * and Skia often store them.
   *
   * @throws TypeError when `pixels` is not a Uint8Array, or RangeError when
   *   the size is out of range or does not match the buffer.
   */
  static fromBgra32(pixels: Uint8Array, width: number, height: number): QrImage {
    return QrImage.#create(pixels, width, height, "bgra32");
  }

  /**
   * Greyscale pixels with 1 byte each.
   *
   * @throws TypeError when `pixels` is not a Uint8Array, or RangeError when
   *   the size is out of range or does not match the buffer.
   */
  static fromGray8(pixels: Uint8Array, width: number, height: number): QrImage {
    return QrImage.#create(pixels, width, height, "gray8");
  }

  static #create(pixels: Uint8Array, width: number, height: number, format: PixelFormat): QrImage {
    if (!(pixels instanceof Uint8Array)) {
      throw new TypeError("pixels must be a Uint8Array");
    }
    const { maxPixels } = extractionLimits;
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width * height > maxPixels
    ) {
      throw new RangeError(`The image must be between 1 and ${maxPixels} pixels.`);
    }
    const expected = width * height * BYTES_PER_PIXEL[format];
    if (pixels.length !== expected) {
      throw new RangeError(
        `Expected ${expected} bytes for a ${width}x${height} image, got ${pixels.length}.`,
      );
    }
    return new QrImage(pixels, width, height, format);
  }

  /** The size and format only, so the image is safe to log. */
  toString(): string {
    return `QrImage { width: ${this.width}, height: ${this.height}, format: ${this.format} }`;
  }

  [inspectSymbol](): string {
    return this.toString();
  }
}

/**
 * Read the Verifiabl QR code in pixels that you decoded with your own imaging
 * library, within {@link ReadOptions.timeoutMs}.
 *
 * The pixels are read in the WebAssembly sandbox with ZXing-C++, as an image
 * file is, so a code reads the same from a file and from its pixels. Only QR
 * codes shaped like a Verifiabl payload are read; other codes are ignored.
 * Scan links are never fetched, and the text is returned unchanged. Copies of
 * the same payload count once.
 *
 * The sandbox covers only the QR read. Your imaging library decodes the file
 * in your process, where the sandbox does not contain it. To decode an
 * untrusted file in the sandbox too, use {@link readImage}.
 *
 * The pixels are copied into the sandbox when the read starts, after any wait
 * for a free slot, so do not change the array until the call ends.
 *
 * @returns The QR code text, unchanged, or undefined when the image has no
 *   readable Verifiabl QR code.
 * @throws PayloadExtractionError when the image has two different Verifiabl
 *   QR codes, reading it needs more memory or finds more QR code text than a
 *   payslip needs, or reading took longer than the time budget.
 */
export async function readQrCode(
  image: QrImage,
  options: ReadOptions = {},
): Promise<string | undefined> {
  if (!(image instanceof QrImage)) {
    throw new TypeError("image must be a QrImage");
  }
  const settings = validReadOptions(options);
  const { width, height, format } = image;
  const found = await withinBudget("image", settings, async (budget) => {
    const input = { kind: "pixels" as const, bytes: pixelsOf(image), width, height, format };
    return (await runRead(input, "image", budget)) as { codes: string[] };
  });
  return selectQrPayload(found.codes);
}
