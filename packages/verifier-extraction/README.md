# @verifiabl/verifier-extraction

`@verifiabl/verifier-extraction` finds the Verifiabl payload in a payslip PDF, an image file or pixels that you decoded, and verifies it through any `Verifier`. It is an optional add-on to [`@verifiabl/verifier`](https://www.npmjs.com/package/@verifiabl/verifier).

The package decodes each file in a WebAssembly [sandbox](#sandbox). A hostile file cannot reach the memory of your process, unless V8 also has a bug.

The package finds payload text only. It sends the text, without change, to `verifier.verify`. A verification shows that the payload matches the record that its issuer registered. It does not examine the visible contents of the document.

If you read the payload with your own libraries, you do not need this package. Without it, your application has no WebAssembly module or third-party decoders from Verifiabl.

## Install

Node.js 22 or newer. Install the package with the core, at the same version:

```sh
npm install @verifiabl/verifier @verifiabl/verifier-extraction
```

The package holds the extraction module, `verifiabl-extract.wasm`, which is a WebAssembly module. `extraction-release.json` in the package names the [extraction release](https://github.com/Verifiabl/verifiabl-extraction/releases) that the module came from, and its SHA-256. The package has no runtime dependencies other than `@verifiabl/verifier`.

## Verify a PDF

```ts
import { readFile } from "node:fs/promises";
import { verifyPdf } from "@verifiabl/verifier-extraction";

const result = await verifyPdf(verifier, await readFile("payslip.pdf"), { signal });
const verified = result.verification;
```

`verifier` is a `VerifierClient` from `@verifiabl/verifier`, or any object with its `verify` method. The package reads a PDF in this sequence:

1. It reads the **metadata payload**, which is the XMP property `payload` in the `https://verifiabl.io/ns/` namespace. A value longer than `VerifierClient.maxBarcodeLength` cannot be a payload, so the package ignores it.
2. If the PDF has no metadata payload, it renders the pages with [PDFium](https://pdfium.googlesource.com/pdfium/) and reads their **QR code**. Thus, it finds a code in an image, on a scanned page, or drawn as vector shapes.

A PDF with a metadata payload is never rendered. `readPdf` reads the payload and does not verify it. It sets `metadata` or, if there is none, `qrCode`.

## Verify an image

```ts
import { createReadStream } from "node:fs";
import { verifyImage } from "@verifiabl/verifier-extraction";

const result = await verifyImage(verifier, createReadStream("payslip-qr.jpg"), { signal });
const verified = result.verification;
```

The package decodes a PNG, JPEG or WebP file, such as a photo or a screenshot of a payslip, and reads its QR code with ZXing-C++. `readImage` reads the QR code and does not verify it.

Each function takes the file as a `Uint8Array`, such as a `Buffer`, a Node `Readable`, such as a file stream, or a web `ReadableStream`, such as a `fetch` response body. Wrap another async iterable of chunks with `Readable.from`.

## Read a QR code from pixels

If you decode images with your own imaging library, give the pixels to `readQrCode`:

```ts
import { VerificationRequest } from "@verifiabl/verifier";
import { QrImage, readQrCode } from "@verifiabl/verifier-extraction";

const payload = await readQrCode(QrImage.fromRgba32(pixels, width, height), { signal });

if (payload !== undefined) {
  const verified = await verifier.verify(new VerificationRequest(payload), { signal });
}
```

`QrImage` takes RGBA, BGRA or greyscale pixels, in rows from top to bottom with no padding. The same QR reader reads pixels and image files, so a code reads the same from a file and from its pixels.

The sandbox covers only the QR read of your pixels. Your imaging library decodes the file in your process, and the sandbox does not contain a fault in that library. For a file from outside your organisation, use `verifyImage`, which decodes the file in the sandbox.

## Verifiabl codes

`verifyPdf` and `verifyImage` take any `Verifier`, so they work with your fakes and decorators. Each one sends the payload text to `verify` without change.

The package reads only QR codes that have the shape of a Verifiabl payload:

- a bare `1|…` or `2|…` payload
- a scan link on a `verifiabl.io` host
- a scan link on an issuer's own origin that holds a complete payload (`https://<origin>/v/<reference>#<version>.<ciphertext>`)

It ignores other codes, and it never fetches a scan link. Two different Verifiabl codes in one document give `PayloadExtractionError` with `failure` `ambiguous`. A scan link and a bare payload with the same contents count as one code, as `areSamePayload` in `@verifiabl/verifier` compares them.

## Retries

Each call is a new verification with a new idempotency key. To retry a failed call without a second charge, give the key of the failure in less than 1 hour. A stream is read to its end, so read the file again, or give the same bytes to both calls:

```ts
import { VerifierError } from "@verifiabl/verifier";

try {
  result = await verifyPdf(verifier, pdf, { signal });
} catch (error) {
  if (error instanceof VerifierError && error.isRetryable && error.idempotencyKey !== undefined) {
    // Later, or from a queue: the same key makes this a retry, not a new verification.
    result = await verifyPdf(verifier, pdf, { idempotencyKey: error.idempotencyKey, signal });
  } else {
    throw error;
  }
}
```

To retry after a restart, save a key from `crypto.randomUUID()` before the first attempt and give it to each call. `verifyImage` takes the same `idempotencyKey`.

## Errors

| Error | Meaning |
| --- | --- |
| `PayloadExtractionError` | The package read no single payload, and it sent nothing to Verifiabl. See `failure`: `not_found`, `ambiguous` (two different payloads), `limit_exceeded`, `unreadable` (not a file that can be read) or `timed_out`. Only `timed_out` is retryable: the read can succeed with less load. |
| Other `VerifierError` subclasses | The payload could not be verified, or the verification could not be completed, as for `verify`. They pass through without change. |
| `Error` | The sandbox could not start, such as when the package is incomplete. No file causes this. |
| Your signal's reason | You aborted the call. |

`PayloadExtractionError` is defined in `@verifiabl/verifier` and extends `VerifierError`, so check for it before a general `VerifierError` check. It is not a failed verification: no payload was verified, and its `idempotencyKey` is undefined. `TypeError` and `RangeError` show a programming error, such as a time budget that is not a positive whole number or a pixel buffer of the wrong length.

## Limits and time

Payslip files are untrusted input, so each read has limits. `extractionLimits` holds the values that the package checks:

| Limit | Value |
| --- | --- |
| File size | `extractionLimits.maxFileBytes`, 20 MiB, for a PDF or an image file. The package reads a stream only up to this limit. |
| Image formats | PNG, JPEG and WebP. Other formats, such as GIF and BMP, give `unreadable`. |
| Pixels | `extractionLimits.maxPixels`, 50 megapixels. For an image file, the module checks the header before it decodes pixels. |
| PDF pages | `extractionLimits.maxPdfPages`, 50. The package refuses a longer PDF that has no metadata payload. It does not read a part of it. |
| PDF rendering | 200 dpi. A page has at most `extractionLimits.maxPixels`, and all pages together have at most 200 megapixels. |
| PDF metadata | 64 metadata streams, 4 MiB of decoded metadata and approximately 1 MiB of payload text. More gives `limit_exceeded`. |
| QR codes | Approximately 1 MiB of QR code text. More gives `limit_exceeded`. |
| Memory | 512 MiB for each read, in the sandbox. A read that needs more gives `limit_exceeded`. |
| Time | `timeoutMs` in the options of each function, 30 seconds by default |

A read has its own time budget, and the verification has the timeout of the client (`timeoutMs` in `VerifierClientOptions`). Thus, `verifyPdf` and `verifyImage` can take the sum of the two. The `signal` stops both.

The time budget includes the time to read a stream and to wait for a free read. A read that stops early, because of the time budget, the file limit or your signal, destroys a `Readable` or cancels a `ReadableStream`.

Each function runs at most one read for each CPU (`os.availableParallelism()`) at one time in each thread, and stops each read at its time budget by terminating its worker thread. Each read can use 512 MiB in the sandbox, plus copies of the file, so allow that memory for each CPU, in each worker thread of yours that reads files.

## Sandbox

The decoders never run in the memory of your process. They are compiled to one WebAssembly module that imports nothing. The module cannot open files, use the network or read the memory of your process. Each read gets a new instance of the module on its own worker thread, so one file cannot see a different file, and a decoder that recurses or loops without end is stopped without affecting your event loop.

A hostile file can take control of the module, so the package trusts nothing that the module returns. A file that causes the decoders to crash, or to return something that is not a result, gives `unreadable`, as a damaged file does.

Each Verifiabl verifier SDK uses the same module, so each SDK reads a file in the same way.

## Startup

The first read in a process compiles the module. To prevent this delay for the first file, compile the module at startup:

```ts
import { loadExtractionModule } from "@verifiabl/verifier-extraction";

await loadExtractionModule();
```

Each read waits for the module before its time budget starts. Thus, the time budget applies only to the file.

The package loads `verifiabl-extract.wasm` and its worker script from its own folder. Bundle your application with the package left external, or copy the package's `dist` folder and module with your bundle.

## Licences

The Verifiabl code in this package has the MIT licence. The module contains PDFium, ZXing-C++, Rust image decoders and the C, C++ and Rust runtimes. `THIRD-PARTY-NOTICES.txt` in the package holds their licences.

## Support

Report issues at [github.com/Verifiabl/verifiabl-node](https://github.com/Verifiabl/verifiabl-node/issues). To build and test the SDK, see [DEVELOPMENT.md](https://github.com/Verifiabl/verifiabl-node/blob/main/DEVELOPMENT.md).

## License

MIT. See [LICENSE](https://github.com/Verifiabl/verifiabl-node/blob/main/LICENSE).
