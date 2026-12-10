# Document verifier example (Node.js)

A command-line app that verifies a payslip document with `@verifiabl/verifier-extraction`, the optional `@verifiabl/verifier` add-on, against the sandbox API. Each type of document is one command. For already-extracted QR or metadata text, use the [payload verifier example](../payload-verifier/) instead.

| Command | Function | Reads |
| --- | --- | --- |
| `pdf` | `verifyPdf` | A payslip PDF's metadata payload, or the QR code on its pages when it has none. |
| `image` | `verifyImage` | The QR code in a PNG, JPEG or WebP file, such as a photo or screenshot of a payslip. |

Both commands read files in the add-on's WebAssembly sandbox, so a damaged or hostile file cannot reach the process.

## Setup

Requires Node.js 22 or later. Until the packages are published, build and pack the SDK from the repository root, then install the example against those packages:

```sh
pnpm build
node script/pack.mjs package
cd examples/verifier/document-verifier
pnpm install --ignore-workspace
pnpm add --ignore-workspace ../../../package/verifiabl-verifier-0*.tgz ../../../package/verifiabl-verifier-extraction-*.tgz
```

## Run

Export the sandbox credentials issued during verifier onboarding (see `.env.example`), then run:

```sh
export VERIFIABL_CLIENT_ID='your-sandbox-client-id'
export VERIFIABL_CLIENT_SECRET='your-sandbox-client-secret'
pnpm build
node dist/app.js pdf payslip.pdf
node dist/app.js image payslip-qr.jpg
```

Add `--read-only` to read the document without credentials or calling the API. It reports whether a metadata payload or QR code was found.

It prints the payslip's Verifiabl reference and schema, never payloads or employee details. Failures print the request ID to quote to Verifiabl support when the response carried one. Press Ctrl+C to cancel.

| Exit code | Meaning |
| --- | --- |
| 0 | Verified, or read with `--read-only` |
| 1 | Not verified (no readable payload or a payload that could not be verified), or verification could not be completed. The message says which |
| 2 | Usage error, a file that is missing or cannot be read, or missing credentials |
| 130 | Cancelled |

## Add a command

Each type of document gets a `src/<name>.ts` with a read-only and a verify function, called from `src/app.ts`. Error handling, credentials and exit codes stay in `src/app.ts`.

CI installs the packed packages into a copy of this example and runs its offline checks: usage errors, a missing file, missing credentials, `--read-only` on a PDF with a metadata payload, and `--read-only` on an image without a QR code and on a file that is not an image.
