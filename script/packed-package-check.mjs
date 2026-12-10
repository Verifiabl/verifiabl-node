#!/usr/bin/env node

import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const artifactDirectory = resolve(process.argv[2] ?? "package");
const issuerTarball = tarball("verifiabl-issuer", "@verifiabl/issuer");
const verifierTarball = tarball("verifiabl-verifier", "@verifiabl/verifier");
const extractionTarball = tarball("verifiabl-verifier-extraction", "@verifiabl/verifier-extraction");
// The extraction module's fixtures, copied into the package's source; see its fixtures/ folder.
const extractionFixtures = fileURLToPath(
  new URL("../packages/verifier-extraction/fixtures/extraction/", import.meta.url),
);
// The verifier packages support Node.js 22 or newer; @verifiabl/issuer supports 20 or newer.
const verifierSupported = Number(process.versions.node.split(".")[0]) >= 22;

function tarball(prefix, packageName) {
  const names = readdirSync(artifactDirectory).filter(
    (name) => name.startsWith(`${prefix}-`) && /^-\d/.test(name.slice(prefix.length)) && name.endsWith(".tgz"),
  );
  if (names.length !== 1) {
    throw new Error(`Expected one ${packageName} tarball in ${artifactDirectory}, found ${names.length}`);
  }
  return join(artifactDirectory, names[0]);
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const consumer = mkdtempSync(join(tmpdir(), "verifiabl-node-package-"));
try {
  writeFileSync(join(consumer, "package.json"), '{"private":true}\n');
  run("pnpm", ["add", issuerTarball], consumer);
  assertTransportBundled(consumer, "@verifiabl/issuer");
  writeFileSync(join(consumer, "issuer-transport.mjs"), issuerTransportConsumer());
  run(process.execPath, ["issuer-transport.mjs"], consumer);
  run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      'import { generateVerifiablReference, australianPayFrequencies, australianEarningsTypes, newZealandLeaveBalanceUnits } from "@verifiabl/issuer"; if (generateVerifiablReference().length !== 22 || !australianPayFrequencies.includes("monthly") || !australianEarningsTypes.includes("paid_leave") || !newZealandLeaveBalanceUnits.includes("hours")) process.exit(1)',
    ],
    consumer,
  );
  run(
    process.execPath,
    [
      "--eval",
      'const { generateVerifiablReference, australianPayFrequencies, australianEarningsTypes, newZealandLeaveBalanceUnits } = require("@verifiabl/issuer"); if (generateVerifiablReference().length !== 22 || !australianPayFrequencies.includes("monthly") || !australianEarningsTypes.includes("paid_leave") || !newZealandLeaveBalanceUnits.includes("hours")) process.exit(1)',
    ],
    consumer,
  );

  const example = join(consumer, "self-managed-issuer");
  cpSync(new URL("../examples/self-managed-issuer", import.meta.url), example, { recursive: true });
  run("pnpm", ["install", "--frozen-lockfile", "--ignore-workspace"], example);
  run("pnpm", ["add", "--ignore-workspace", issuerTarball], example);
  run("pnpm", ["build"], example);
  run(process.execPath, ["dist/app.js", "offline"], example);
  const [runDirectory] = readdirSync(join(example, "output"));
  assert.ok(runDirectory, "Offline example must produce a run directory");
  const manifest = (group, id) => JSON.parse(readFileSync(
    join(example, "output", runDirectory, group, id, "manifest.json"), "utf8"));
  const { AUSTRALIAN_PAYSLIP, NEW_ZEALAND_PAYSLIP } = await import(
    pathToFileURL(join(example, "dist", "prepared-v2.js")).href);
  for (const [id, schema, expected] of [
    ["PAY-1001", "au.payslip.v2", AUSTRALIAN_PAYSLIP],
    ["PAY-1002", "nz.payslip.v2", NEW_ZEALAND_PAYSLIP],
  ]) {
    const record = manifest("batch", id);
    const request = record.registrationRequest;
    assert.equal(record.verifiablReference, request.verifiablReference);
    assert.equal(readFileSync(
      join(example, "output", runDirectory, "batch", id, "xmp-payload.txt"), "utf8",
    ).startsWith(`2|${record.verifiablReference}|`), true);
    assert.ok(!JSON.stringify(record).includes("Eden Fonua"));
    assert.equal(request.schema, schema);
    assert.deepEqual(request.payslipNonPii, expected);
  }
  const single = manifest("single", "PAY-1001").registrationRequest;
  assert.equal(single.schema, "au.payslip.v2");
  assert.deepEqual(single.payslipNonPii, manifest("batch", "PAY-1001").registrationRequest.payslipNonPii);
  assert.notEqual(single.encryptionMetadata.iv, manifest("batch", "PAY-1001").registrationRequest.encryptionMetadata.iv);

  if (verifierSupported) {
    checkVerifier(consumer);
  } else {
    console.log(
      `Skipped @verifiabl/verifier and @verifiabl/verifier-extraction: they do not support Node.js ${process.versions.node}`,
    );
  }
} finally {
  rmSync(consumer, { recursive: true, force: true });
}

/** The private shared transport must be inside the bundle, never a dependency. */
function assertTransportBundled(directory, packageName) {
  const packageDirectory = join(directory, "node_modules", packageName);
  const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
  assert.equal(manifest.dependencies?.["@verifiabl/internal-transport"], undefined);
  for (const file of readdirSync(join(packageDirectory, "dist"))) {
    const text = readFileSync(join(packageDirectory, "dist", file), "utf8");
    assert.ok(!text.includes("@verifiabl/internal-transport"), `${packageName} dist/${file} imports the internal transport`);
  }
}

/** Registers through a fake fetch that rate-limits once, so the bundled transport runs on this Node.js. */
function issuerTransportConsumer() {
  return `import assert from "node:assert/strict";
import { VerifiablClient } from "@verifiabl/issuer";
let apiCalls = 0;
const fetch = async (url) => {
  if (String(url).endsWith("/oauth/token")) {
    return Response.json({ access_token: "token-1", token_type: "Bearer", expires_in: 3600 });
  }
  apiCalls += 1;
  if (apiCalls === 1) {
    return new Response("", { status: 429, headers: { "retry-after": "1" } });
  }
  return Response.json({ verifiabl_reference: "AbCdEfGhIjKlMnOpQrStUv" }, { status: 201 });
};
const client = new VerifiablClient({ environment: "sandbox", auth: { clientId: "id", clientSecret: "secret" }, fetch });
const response = await client.registerNonPii({
  schema: "au.payslip.v2",
  issuedAt: "2026-06-11T00:00:00Z",
  payslipNonPii: {
    periodStart: "2026-05-01",
    periodEnd: "2026-05-31",
    paymentDate: "2026-06-04",
    currency: "AUD",
    gross: "9000.00",
    paygw: "2250.00",
    net: "6750.00",
    ytdGross: "9000.00",
    ytdPaygw: "2250.00",
  },
  encryptionMetadata: { iv: new Uint8Array(12), tag: new Uint8Array(16) },
});
assert.equal(response.verifiablReference, "AbCdEfGhIjKlMnOpQrStUv");
assert.equal(apiCalls, 2);
assert.throws(() => new VerifiablClient({ auth: { clientId: "id", clientSecret: "secret" }, timeoutMs: 1000.5 }), RangeError);
`;
}

function checkVerifier(directory) {
  run("pnpm", ["add", verifierTarball], directory);
  assertTransportBundled(directory, "@verifiabl/verifier");
  const installed = JSON.parse(
    readFileSync(join(directory, "node_modules/@verifiabl/verifier/package.json"), "utf8"),
  );
  assert.deepEqual(installed.dependencies ?? {}, {}, "@verifiabl/verifier has no runtime dependencies");
  writeFileSync(join(directory, "verifier-consumer.mjs"), verifierConsumer("import"));
  writeFileSync(join(directory, "verifier-consumer.cjs"), verifierConsumer("require"));
  run(process.execPath, ["verifier-consumer.mjs"], directory);
  run(process.execPath, ["verifier-consumer.cjs"], directory);
  checkPayloadVerifierExample(directory);
  checkExtraction(directory);
}

/** Verifies through a fake fetch, so no request leaves the machine. */
function verifierConsumer(loader) {
  const load =
    loader === "import"
      ? 'import assert from "node:assert/strict";\nimport * as sdk from "@verifiabl/verifier";'
      : 'const assert = require("node:assert/strict");\nconst sdk = require("@verifiabl/verifier");';
  return `${load}
const reference = "n5waC35dPCoRtMXW5_gJqw";
const payload = "2|" + reference + "|JVSWY3DPO5XXE3DE";
const fetch = async (url, init) => {
  if (String(url).endsWith("/oauth/token")) {
    return Response.json({ access_token: "token-1", token_type: "Bearer", expires_in: 3600 });
  }
  assert.equal(JSON.parse(init.body).barcode, payload);
  return Response.json(
    { verified: true, verifiabl_reference: reference, payslip: { schema: "au.payslip.v2" }, employee: {}, decrypted_at: "2026-06-09T09:10:11Z" },
    { headers: { "x-request-id": "request-1" } },
  );
};
const client = new sdk.VerifierClient({ environment: "sandbox", auth: { clientId: "id", clientSecret: "secret" }, fetch });
(async () => {
  const request = new sdk.VerificationRequest(payload);
  const result = await client.verify(request);
  assert.equal(result.verifiablReference, reference);
  assert.equal(result.requestId, "request-1");
  assert.equal(result.idempotencyKey, request.idempotencyKey);
  assert.ok(sdk.isVerifiablShaped(payload));
  const empty = await client.verify(new sdk.VerificationRequest("")).catch((error) => error);
  assert.ok(empty instanceof sdk.VerifierRejectedError && empty instanceof sdk.VerifierError);
  assert.equal(empty.code, sdk.VerifierErrorCodes.NotVerified);
  assert.equal(new sdk.PayloadExtractionError("timed_out", "Timed out.").isRetryable, true);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`;
}

/** Exit codes and messages of the payload verifier example's offline paths. No request is sent. */
function checkPayloadVerifierExample(directory) {
  const example = join(directory, "payload-verifier");
  cpSync(new URL("../examples/verifier/payload-verifier", import.meta.url), example, { recursive: true });
  run("pnpm", ["install", "--frozen-lockfile", "--ignore-workspace"], example);
  run("pnpm", ["add", "--ignore-workspace", verifierTarball], example);
  run("pnpm", ["build"], example);
  const credentials = { VERIFIABL_CLIENT_ID: "example-id", VERIFIABL_CLIENT_SECRET: "example-secret" };
  const runExample = (args, env) =>
    spawnSync(process.execPath, ["dist/app.js", ...args], {
      cwd: example,
      env: { PATH: process.env.PATH, ...env },
      input: "",
      encoding: "utf8",
    });

  assert.equal(runExample(["extra"], credentials).status, 2);
  assert.equal(runExample([], {}).status, 2);
  const empty = runExample([], credentials);
  assert.equal(empty.status, 1, empty.stderr);
  assert.match(empty.stderr, /Not verified \(NOT_VERIFIED\)/);
  assert.doesNotMatch(empty.stderr, /idempotency key/);
}

function checkExtraction(directory) {
  run("pnpm", ["add", extractionTarball], directory);
  const packageDirectory = join(directory, "node_modules/@verifiabl/verifier-extraction");
  const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
  const core = JSON.parse(
    readFileSync(join(directory, "node_modules/@verifiabl/verifier/package.json"), "utf8"),
  );
  assert.deepEqual(manifest.dependencies ?? {}, {}, "@verifiabl/verifier-extraction has no runtime dependencies");
  assert.deepEqual(
    manifest.peerDependencies,
    { "@verifiabl/verifier": core.version },
    "@verifiabl/verifier-extraction requires the core of its own version",
  );
  // The shipped module must be the one the extraction release published.
  const record = JSON.parse(readFileSync(join(packageDirectory, "extraction-release.json"), "utf8"));
  const sha256 = createHash("sha256")
    .update(readFileSync(join(packageDirectory, "verifiabl-extract.wasm")))
    .digest("hex");
  assert.equal(sha256, record.sha256, "verifiabl-extract.wasm matches extraction-release.json");
  assert.match(readFileSync(join(packageDirectory, "THIRD-PARTY-NOTICES.txt"), "utf8"), /PDFium/i);

  writeFileSync(join(directory, "extraction-consumer.mjs"), extractionConsumer("import"));
  writeFileSync(join(directory, "extraction-consumer.cjs"), extractionConsumer("require"));
  run(process.execPath, ["extraction-consumer.mjs"], directory);
  run(process.execPath, ["extraction-consumer.cjs"], directory);
  checkDocumentVerifierExample(directory);
}

/** Reads the extraction module's fixtures with the packed host, and verifies through a fake verifier. */
function extractionConsumer(loader) {
  const load =
    loader === "import"
      ? 'import assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nimport * as sdk from "@verifiabl/verifier";\nimport * as extraction from "@verifiabl/verifier-extraction";'
      : 'const assert = require("node:assert/strict");\nconst { readFileSync } = require("node:fs");\nconst sdk = require("@verifiabl/verifier");\nconst extraction = require("@verifiabl/verifier-extraction");';
  return `${load}
const fixtures = ${JSON.stringify(extractionFixtures)};
const read = (name) => readFileSync(fixtures + name);
const verifier = {
  verify: async (request) =>
    new sdk.VerificationResult({
      verifiablReference: "n5waC35dPCoRtMXW5_gJqw",
      payslip: {},
      employee: {},
      decryptedAt: new Date(),
      idempotencyKey: request.idempotencyKey,
    }),
};
(async () => {
  await extraction.loadExtractionModule();
  const metadata = await extraction.readPdf(read("metadata.pdf"));
  assert.ok(sdk.isVerifiablShaped(metadata.metadata));
  const rendered = await extraction.readPdf(read("vector-qr.pdf"));
  assert.equal(rendered.renderedPages, 1);
  const pixels = await extraction.readQrCode(extraction.QrImage.fromGray8(read("qr.gray8"), 123, 123));
  assert.ok(sdk.isVerifiablShaped(pixels));
  const image = await extraction.verifyImage(verifier, read("qr.png"));
  assert.equal(image.payload.qrCode, pixels);
  const missing = await extraction.verifyImage(verifier, read("blank.webp")).catch((error) => error);
  assert.ok(missing instanceof sdk.PayloadExtractionError, "the core's error class");
  assert.equal(missing.failure, "not_found");
  const late = await extraction.readImage(read("qr-photo.jpg"), { timeoutMs: 1 }).catch((error) => error);
  assert.equal(late.failure, "timed_out");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`;
}

/** Exit codes and messages of the document verifier example's offline paths. No request is sent. */
function checkDocumentVerifierExample(directory) {
  const example = join(directory, "document-verifier");
  cpSync(new URL("../examples/verifier/document-verifier", import.meta.url), example, { recursive: true });
  run("pnpm", ["install", "--frozen-lockfile", "--ignore-workspace"], example);
  run("pnpm", ["add", "--ignore-workspace", verifierTarball, extractionTarball], example);
  run("pnpm", ["build"], example);
  const credentials = { VERIFIABL_CLIENT_ID: "example-id", VERIFIABL_CLIENT_SECRET: "example-secret" };
  const runExample = (args, env = {}) =>
    spawnSync(process.execPath, ["dist/app.js", ...args], {
      cwd: example,
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
    });
  const pdf = join(extractionFixtures, "metadata.pdf");

  assert.equal(runExample([]).status, 2);
  assert.equal(runExample(["pdf", pdf, "extra"]).status, 2);
  assert.equal(runExample(["pdf", join(example, "missing.pdf"), "--read-only"]).status, 2);
  assert.equal(runExample(["pdf", pdf]).status, 2);

  const metadata = runExample(["pdf", pdf, "--read-only"], credentials);
  assert.equal(metadata.status, 0, metadata.stderr);
  assert.match(metadata.stdout, /hasMetadata: true/);
  assert.doesNotMatch(metadata.stdout + metadata.stderr, /2\|n5waC35dPCoRtMXW5_gJqw/);

  const blank = runExample(["image", join(extractionFixtures, "blank.webp"), "--read-only"]);
  assert.equal(blank.status, 1, blank.stderr);
  assert.match(blank.stderr, /No Verifiabl QR code was found/);

  const notImage = runExample(["image", join(extractionFixtures, "not-a-file.bin"), "--read-only"]);
  assert.equal(notImage.status, 1, notImage.stderr);
  assert.match(notImage.stderr, /Could not read a payload \(unreadable\)/);
}
