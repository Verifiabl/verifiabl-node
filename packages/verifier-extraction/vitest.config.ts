import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const core = new URL("../verifier/", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", core), "utf8"));

export default defineConfig({
  // Test against the core's source, as typechecking does, so it need not be built first.
  define: { __VERIFIABL_VERIFIER_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: { "@verifiabl/verifier": fileURLToPath(new URL("src/index.ts", core)) },
  },
  test: {
    // Reads compile the module and start worker threads.
    testTimeout: 60_000,
  },
});
