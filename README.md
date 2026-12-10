# Verifiabl Node.js SDKs

This repository holds the Verifiabl Node.js SDKs. Each package is in `packages/`.

- [`@verifiabl/issuer`](packages/issuer): the issuer SDK, published as [@verifiabl/issuer](https://www.npmjs.com/package/@verifiabl/issuer) on npm.
- [`@verifiabl/verifier`](packages/verifier): the verifier SDK, which verifies already-extracted QR or PDF metadata payloads. Not yet published on npm.
- [`@verifiabl/verifier-extraction`](packages/verifier-extraction): an optional add-on to the verifier SDK that reads the payload in a payslip PDF or image in a WebAssembly sandbox and verifies it. Not yet published on npm.
- [`examples/self-managed-issuer`](examples/self-managed-issuer): a runnable issuer example.
- [`examples/verifier/payload-verifier`](examples/verifier/payload-verifier): a runnable example that verifies extracted payload text.
- [`examples/verifier/document-verifier`](examples/verifier/document-verifier): a runnable example that verifies a payslip PDF or image.

Documentation is at [docs.verifiabl.io](https://docs.verifiabl.io/issuer-sdk?lang=node). To build and test the packages, see [DEVELOPMENT.md](DEVELOPMENT.md).

## Security

[SECURITY.md](SECURITY.md) tells you how to report a vulnerability.

## License

MIT. See [LICENSE](LICENSE).
