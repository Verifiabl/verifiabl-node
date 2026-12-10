import { defineConfig } from "tsdown";

// Without tsconfig.json's path to the core's source: the build takes the
// core's published types, so the declarations import it rather than copy it.
const tsconfig = "tsconfig.build.json";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    platform: "node",
    target: "node22",
    fixedExtension: false,
    tsconfig,
    // The CommonJS bundle finds the worker and the module from its own file.
    shims: true,
  },
  {
    // The worker thread's entry, next to the bundles that start it.
    entry: { worker: "src/host/worker.ts" },
    format: ["esm"],
    dts: false,
    // The bundles' build cleans dist/ first.
    clean: false,
    tsconfig,
    platform: "node",
    target: "node22",
    fixedExtension: false,
  },
]);
