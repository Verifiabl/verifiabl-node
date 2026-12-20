# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0-rc.2] - 2026-12-21

### Changed

- `@verifiabl/verifier-extraction` ships
  [extraction module v0.1.1](https://github.com/Verifiabl/verifiabl-extraction/releases/tag/v0.1.1).
  It is rebuilt on updated dependencies; extraction behaves the same.
- `auth.tokenUrl` also accepts `token.verifiabl.io`,
  `token.sandbox.verifiabl.io` and `token.staging.verifiabl.io`. The default
  token URL is unchanged.

## [0.1.0-rc.1] - 2026-12-10

### Added

- `@verifiabl/verifier`, the verifier SDK for Node.js 22 and later. It
  verifies a payload that the caller read from a payslip QR code or PDF
  metadata. It returns the payslip data that the issuer registered. It holds no
  keys, does not parse documents, does not fetch scan links and has no runtime
  dependencies.
  - `VerifierClient.verify` sends the payload text unchanged, with OAuth client
    credentials. It reuses the token and refreshes it once after a 401. It
    retries 408, 429, 5xx and network faults on the token endpoint and the API,
    within one `maxRetries` limit. One deadline applies to each call.
  - Concurrent calls share one token request. The request runs for a maximum
    of 10 seconds, also after all waiting calls end. The client caches the
    token that the request gets.
  - If a token response has no usable token, the call rejects with
    `VerifierAuthError`, which has the response status. The client does not
    retry it.
  - `auth.tokenUrl` accepts only Verifiabl auth hosts, including
    `auth.staging.verifiabl.io`. For development, it also accepts localhost
    and `*.localhost` names. The base URL can use http on these names.
  - `VerificationRequest` has an `idempotencyKey`. Every attempt sends it, so
    Verifiabl charges a retried verification only once.
  - Results and `VerifierError` subclasses have `requestId` and
    `idempotencyKey`. Errors also have `retryAfterMs`.
  - `PayloadExtractionError` and its failure values, for extraction packages.
  - `isVerifiablShaped` recognises Verifiabl payload text. `areSamePayload`
    compares two payloads.
- `@verifiabl/verifier-extraction`, an optional add-on to `@verifiabl/verifier`
  for Node.js 22 and later. It reads the Verifiabl payload in a document in a
  WebAssembly sandbox, and verifies it through any `Verifier`.
  - `verifyPdf` and `readPdf` read a PDF's metadata payload, and render its
    pages for a QR code only when it has none.
  - `verifyImage` and `readImage` read the QR code in a PNG, JPEG or WebP file.
  - `readQrCode` and `QrImage` read the QR code in gray8, RGBA or BGRA pixels
    that you decoded.
  - Each read has a time budget of its own, 30 seconds by default, obeys
    `AbortSignal`, and runs on a new worker thread with at most one read for
    each CPU at a time.
  - No single payload gives the core's `PayloadExtractionError`. Verification
    failures pass through unchanged.
  - The package ships extraction module v0.1.0, its third-party notices and
    `extraction-release.json`.
