# Development

Each package is in `packages/<name>/`. `internal/transport/` holds the OAuth, retry and deadline transport that both packages bundle from source at build time; it is private, never packed, and adds no runtime dependency. Run these commands from the repository root; each runs in every package. `internal/transport/` has only `typecheck` and `test`; it is built and export-checked as part of each package's bundle. `@verifiabl/issuer` supports Node.js 20+ and `@verifiabl/verifier` supports Node.js 22+, but building and testing from source requires Node.js 26 and the pnpm version that `packageManager` in `package.json` pins. The build toolchain uses tsdown, which requires Node.js 22.18 or newer. CI and releases use Node.js 26 and test the resulting package separately on every supported runtime.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm check:exports
```

Repository CI packs every package with `node script/pack.mjs package`. `node script/packed-package-check.mjs package` then installs each tarball into a consumer project and into a copy of its example, the [issuer example](examples/self-managed-issuer/) or the [payload verifier example](examples/verifier/payload-verifier/), and runs their offline paths, without a sandbox request. It checks the verifier only on Node.js 22 or newer.

## Generated API reference

The public API reference is generated from each package's `src/index.ts` exports and source comments with the pinned [TypeDoc](https://typedoc.org/) toolchain. Generate the deterministic catalogues with:

```sh
node script/api-reference.mjs
```

The command replaces `generated/api/node.json` for `@verifiabl/issuer` and `generated/api/node-verifier.json` for `@verifiabl/verifier`. The catalogues are checked in so the customer docs can import an exact SDK revision without running Node.js or accessing this repository at build time. The TypeDoc tooling uses its own supported TypeScript compiler under `docs/`; the packages build with the compiler pinned in their own `package.json`.

TypeDoc 0.28.20 still requires vulnerable minimatch 10. The workspace overrides only TypeDoc's minimatch to 11.0.1 for GHSA-g3hv-75wg-m249 and patches its directory traversal to use the public partial-match API instead of the removed `matchOne` method. Remove both the override and patch when TypeDoc supports patched minimatch upstream. The glob regression test and reference freshness check cover this compatibility boundary. CI runs the non-mutating freshness check, which can also be run directly:

```sh
node script/api-reference.mjs --check
```
