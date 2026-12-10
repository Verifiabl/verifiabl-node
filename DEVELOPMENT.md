# Development

Each package is in `packages/<name>/`. `internal/transport/` holds the OAuth, retry and deadline transport that both packages bundle from source at build time; it is private, never packed, and adds no runtime dependency. Run these commands from the repository root; each runs in every package. `internal/transport/` has only `typecheck` and `test`; it is built and export-checked as part of each package's bundle. `@verifiabl/issuer` supports Node.js 20+, and `@verifiabl/verifier` and `@verifiabl/verifier-extraction` support Node.js 22+, but building and testing from source requires Node.js 26 and the pnpm version that `packageManager` in `package.json` pins. The build toolchain uses tsdown, which requires Node.js 22.18 or newer. CI and releases use Node.js 26 and test the resulting package separately on every supported runtime.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm check:exports
```

Repository CI packs every package with `node script/pack.mjs package`. `node script/packed-package-check.mjs package` then installs each tarball into a consumer project and into a copy of its example, the [issuer example](examples/self-managed-issuer/), the [payload verifier example](examples/verifier/payload-verifier/) or the [document verifier example](examples/verifier/document-verifier/), and runs their offline paths, without a sandbox request. For `@verifiabl/verifier-extraction` it also checks that `verifiabl-extract.wasm` has the SHA-256 in `extraction-release.json`, and reads the extraction fixtures with the packed host. It checks the verifier packages only on Node.js 22 or newer.

`@verifiabl/verifier-extraction` typechecks and tests against the source of `@verifiabl/verifier` (see its `tsconfig.json` and `vitest.config.ts`), so neither step needs the core built first.

## Extraction package contract

`@verifiabl/verifier-extraction` reads a document and gives one payload to `Verifier.verify`. It works with any `Verifier`, including fakes and decorators. It obeys these rules:

- **Failures.** `verifyPdf` and `verifyImage` throw `PayloadExtractionError` for a document with no single readable payload, never `VerifierRejectedError`: only Verifiabl decides that a payload could not be verified. The read functions return an empty result for a readable document with no payload, and throw only for ambiguous, unreadable or over-limit input. Verification failures pass through without change.
- **Retries.** Each verify call takes an optional `idempotencyKey`, so a caller can retry with the `idempotencyKey` of a failure, not start a new verification that is charged.
- **One verification for each document.** When a document has a payload in its metadata and in a QR code, the package verifies the metadata payload. It reads the QR code only when there is no metadata payload.
- **Results.** Results wrap `VerificationResult` with the payload that the package read.
- **Bounds.** Input size, decoding work and time have limits separate from the client's `timeoutMs`. Each read has a time budget, 30 seconds by default, and at most one read for each CPU runs at a time in each thread, shared by the ESM and CommonJS bundles. The package obeys `AbortSignal`.
- **Isolation.** The package decodes and renders documents only in its WebAssembly sandbox, which has no access to files, the network or the host process. Each read gets a new instance on its own worker thread, which is terminated at the time budget.
- **Privacy.** Payload text and document images never occur in messages, logs, `toString()` or `util.inspect`.

Verifier-specific mapping runs after extraction and verification, in the application.

`verifiabl-extract.wasm`, `THIRD-PARTY-NOTICES.txt` and `fixtures/` come from the [extraction release](https://github.com/Verifiabl/verifiabl-extraction/releases) that `extraction-release.json` names; do not edit them. The package's tests run the module's conformance fixtures and its stand-in modules, which test the host rules.

## Generated API reference

The public API reference is generated from each package's `src/index.ts` exports and source comments with the pinned [TypeDoc](https://typedoc.org/) toolchain. Generate the deterministic catalogues with:

```sh
node script/api-reference.mjs
```

The command replaces `generated/api/node.json` for `@verifiabl/issuer`, `generated/api/node-verifier.json` for `@verifiabl/verifier` and `generated/api/node-verifier-extraction.json` for `@verifiabl/verifier-extraction`. The catalogues are checked in so the customer docs can import an exact SDK revision without running Node.js or accessing this repository at build time. The TypeDoc tooling uses its own supported TypeScript compiler under `docs/`; the packages build with the compiler pinned in their own `package.json`.

TypeDoc 0.28.20 still requires vulnerable minimatch 10. The workspace overrides only TypeDoc's minimatch to 11.0.1 for GHSA-g3hv-75wg-m249 and patches its directory traversal to use the public partial-match API instead of the removed `matchOne` method. Remove both the override and patch when TypeDoc supports patched minimatch upstream. The glob regression test and reference freshness check cover this compatibility boundary. CI runs the non-mutating freshness check, which can also be run directly:

```sh
node script/api-reference.mjs --check
```
