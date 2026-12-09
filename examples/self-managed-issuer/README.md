# Self-managed issuer example (Node.js)

This executable example prepares one fictional AU2 payslip and one fictional NZ2 payslip, exercises single (AU2) and mixed-schema batch registration in sandbox live mode, and generates matching self-managed SVG barcodes and PDF XMP payloads. Each record uses its jurisdiction's prepared-v2 helper to validate non-PII fields, format and encrypt PII locally, and keep its reference, registration request, and barcode parts together. The NZ example uses `paye`, not the AU `paygw` field. Both payslips include every field that appears on the payslip, including earnings lines and, for AU, superannuation.

## Setup

Requires Node.js 20 or later. Install the published SDK:

```sh
cd examples/self-managed-issuer
pnpm install --ignore-workspace
pnpm add --ignore-workspace @verifiabl/issuer
```

To try an unpublished checkout instead, build and pack the SDK from the repository root and install that package:

```sh
pnpm build
node script/pack.mjs package
cd examples/self-managed-issuer
pnpm install --ignore-workspace
pnpm add --ignore-workspace ../../package/verifiabl-issuer-*.tgz
```

## Run offline

Offline mode uses an ephemeral in-memory encryption key, makes no network requests, and writes example artifacts under `output/`:

```sh
pnpm start -- offline
```

## Run against the sandbox

Export the sandbox credentials and issuer encryption key issued during onboarding. The encryption key must be a canonical Base64-encoded 32-byte key.

```sh
export VERIFIABL_CLIENT_ID='your-sandbox-client-id'
export VERIFIABL_CLIENT_SECRET='your-sandbox-client-secret'
export VERIFIABL_ENCRYPTION_KEY_BASE64='your-base64-encoded-issuer-key'
pnpm start -- live
```

Each run uses a unique output directory. It writes SVG badges, matching v2 XMP payloads, registration manifests, and batch outcomes. Each manifest contains the prepared registration's fixed request fields needed to retry an ambiguous registration result with the same Verifiabl reference. Reuse the persisted request; do not prepare again. The IV and authentication tag use Base64 in the manifest. Plaintext employee PII and the issuer encryption key must remain inside the issuer's trusted infrastructure.

Repository CI installs the packed SDK into a copy of this example, compiles it, and runs it offline, so the complete example is checked as a package consumer without making a sandbox request.
