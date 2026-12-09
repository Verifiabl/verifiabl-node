#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const packagesDirectory = join(root, "packages");

function packEach(destination) {
  for (const entry of readdirSync(packagesDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const result = spawnSync("pnpm", ["pack", "--pack-destination", destination], {
      cwd: join(packagesDirectory, entry.name),
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (process.argv.length === 3) {
  process.exitCode = packEach(resolve(process.argv[2]));
} else {
  console.error(`Usage: ${process.argv[1]} <destination>`);
  process.exitCode = 2;
}
