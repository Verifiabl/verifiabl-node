# Payload verifier example (Node.js)

A command-line app that verifies an already-extracted payslip payload with `@verifiabl/verifier` against the sandbox API. It reads the text from a payslip's QR code or PDF metadata on stdin: a scan link or a bare `2|…|…` payload. Reading stdin keeps the payload out of shell history and process listings.

## Setup

Requires Node.js 22 or later. Until `@verifiabl/verifier` is published, build and pack the SDK from the repository root, then install the example against that package:

```sh
pnpm build
node script/pack.mjs package
cd examples/verifier/payload-verifier
pnpm install --ignore-workspace
pnpm add --ignore-workspace ../../../package/verifiabl-verifier-*.tgz
```

## Run

Export the sandbox credentials issued during verifier onboarding (see `.env.example`), then run:

```sh
export VERIFIABL_CLIENT_ID='your-sandbox-client-id'
export VERIFIABL_CLIENT_SECRET='your-sandbox-client-secret'
pnpm build
node dist/app.js < payload.txt
```

`payload.txt` holds the extracted text. Trailing line endings are ignored; everything else is sent unchanged.

It prints the payslip's Verifiabl reference and schema, never the employee details. Failures print the request ID to quote to Verifiabl support when the response carried one, and the idempotency key when a verification call started. Press Ctrl+C to cancel a call in progress.

| Exit code | Meaning |
| --- | --- |
| 0 | Verified |
| 1 | Not verified, or verification could not be completed. The message says which, and whether to try again. Empty stdin is not verified, without a request |
| 2 | Unexpected arguments, stdin from a terminal, or missing credentials |
| 130 | Cancelled |

CI installs the packed package into a copy of this example and runs its offline checks: usage errors, missing credentials and the local empty-payload rejection, which needs no network.
