# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
