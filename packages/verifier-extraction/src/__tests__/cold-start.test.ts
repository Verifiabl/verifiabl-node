import { createReadStream } from "node:fs";
import { readPdf } from "../index.js";

// Vitest gives each file its own modules, so the read here is the first and
// waits for the module to compile, as an application's first read does.
describe("the first read", () => {
  it("rejects with a stream's error raised while the module compiles", async () => {
    const missing = createReadStream(new URL("../../fixtures/missing.pdf", import.meta.url));

    await expect(readPdf(missing)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
