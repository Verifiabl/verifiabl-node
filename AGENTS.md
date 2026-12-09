# Verifiabl Node SDK

## Layout

Each npm package lives in `packages/<name>/`, with its source and tests in `src/`, its README and its changelog. The pnpm workspace root holds the shared lint, API reference and packed-package tooling. Private source that both packages bundle lives in `internal/<name>/`; it is never published. Examples live in `examples/`.

## Rules

- Keep issuer and verifier code apart. `@verifiabl/issuer` holds no verifier clients or reader-side helpers, and `@verifiabl/verifier` holds no issuer code. Neither package depends on the other.
- Both packages send API calls through `internal/transport`: OAuth tokens, retries and the deadline. Change that behaviour there, with tests there, not in a package. Each package maps its outcomes to its own errors through `TransportErrors`. It is a dev dependency that tsdown bundles, so keep its types out of each package's public declarations, and keep issuer- or verifier-only behaviour in the package as a `post` option.
- `@verifiabl/verifier` holds no keys, never decrypts, parses no PDFs or images, never fetches scan links and has no runtime dependencies. It sends payload text to the API unchanged and leaves validation to the API.
- Keep the `Verifier` interface to one method. Add per-verification inputs as `VerificationRequest` options, and only fields the API accepts. Extraction add-ons use only the core's public API and report "no single payload" with its `PayloadExtractionError`.
- Keep wire contracts compatible with the other SDKs.
- Keep this exported repository self-contained. Do not reference external development paths or tools.
- Use synthetic data. Do not log payslip values, keys or credentials.
- Regenerate profiles, fixtures and API references from source. Do not edit generated output.

## Checks

Use Node.js 26 and the pnpm version that `packageManager` in `package.json` pins for development. `@verifiabl/issuer` supports Node.js 20+ and `@verifiabl/verifier` supports Node.js 22+.
Test packed output on Node.js 20, 22, 24 and 26; the check skips the verifier on Node.js 20. The build tool does not run on Node.js 20.
Run commands from this ecosystem root. Root scripts run in every package:

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs Biome, typecheck, the API reference check and tests without changing files. `pnpm fix` applies Biome fixes.
For code or package changes, also run `pnpm build`, `pnpm check:exports`, `node script/pack.mjs package` and `node script/packed-package-check.mjs package`.
Report checks not run.

## Required reading

Read the relevant documents before edits.

| Task | Read |
| --- | --- |
| API, validation or wire contracts | [Issuer SDK guide](https://docs.verifiabl.io/issuer-sdk?lang=node), [verifier README](packages/verifier/README.md) |
| Development or API reference | [Development](DEVELOPMENT.md), `package.json` |
| Examples | [Issuer example](examples/self-managed-issuer/README.md), [verifier example](examples/verifier/payload-verifier/README.md) |
| Packages or releases | Local `.github/workflows/` files and export checks |
