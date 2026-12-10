// The host rules in the extraction module's abi/README.md, against the
// package's copies of its fixtures and stand-in modules.
import {
  compileModule,
  extract,
  MAX_FILE_BYTES,
  MAX_PIXEL_BYTES,
  type PixelShape,
  type ReadInput,
  type ReadKind,
} from "../host/extract.js";
import { fixture } from "./fixtures.js";

interface Expectation {
  file: string;
  read: ReadKind;
  pixels?: PixelShape;
  status: string;
  codes?: string[];
  metadata?: string[];
  pages?: number;
}

interface StandIn {
  module: string;
  status: string;
}

const TIMEOUT_MS = 30_000;
// Long enough for every stand-in that returns, short for the one that never does.
const STAND_IN_TIMEOUT_MS = 2_000;
const ONE_PIXEL: PixelShape = { width: 1, height: 1, format: "gray8" };

const expectations = JSON.parse(
  fixture("extraction/expected.json").toString("utf8"),
) as Expectation[];
const standIns = JSON.parse(fixture("stand-ins/expected.json").toString("utf8")) as StandIn[];
const module = compileModule(fixture("../verifiabl-extract.wasm"));

function inputFor(kind: ReadKind, bytes: Uint8Array, shape?: PixelShape): ReadInput {
  if (kind !== "pixels") {
    return { kind, bytes };
  }
  return { kind, bytes, ...(shape ?? { width: bytes.length, height: 1, format: "gray8" }) };
}

function within(timeoutMs: number) {
  return { deadline: AbortSignal.timeout(timeoutMs) };
}

describe("the V8 host", () => {
  it.each(expectations.map((expectation) => [describeRead(expectation), expectation] as const))(
    "reads %s as expected",
    async (_, { file, read, pixels, status, ...result }) => {
      const outcome = await extract(
        module,
        inputFor(read, fixture(`extraction/${file}`), pixels),
        within(TIMEOUT_MS),
      );

      expect(outcome.status).toBe(status);
      if (status === "ok") {
        expect(outcome.result).toEqual(result);
      }
    },
  );

  it("refuses a file over maxFileBytes itself, and passes one at the limit to the module", async () => {
    expect(
      await extract(
        module,
        inputFor("image", new Uint8Array(MAX_FILE_BYTES + 1)),
        within(TIMEOUT_MS),
      ),
    ).toEqual({ status: "fileTooLarge" });
    expect(
      await extract(module, inputFor("image", new Uint8Array(MAX_FILE_BYTES)), within(TIMEOUT_MS)),
    ).toEqual({ status: "unreadable" });
  });

  it("refuses pixels over maxPixelBytes itself", async () => {
    const oversized = inputFor("pixels", new Uint8Array(MAX_PIXEL_BYTES + 1), ONE_PIXEL);
    expect(await extract(module, oversized, within(TIMEOUT_MS))).toEqual({
      status: "tooManyPixels",
    });
    const largest = inputFor("pixels", new Uint8Array(MAX_PIXEL_BYTES), ONE_PIXEL);
    expect(await extract(module, largest, within(TIMEOUT_MS))).toEqual({ status: "unreadable" });
  });

  it("stops a decode at the time budget", async () => {
    const outcome = await extract(
      module,
      inputFor("image", fixture("extraction/qr-photo.jpg")),
      within(1),
    );

    expect(outcome.status).toBe("timedOut");
  });

  it("rejects with the caller's reason when the caller aborts", async () => {
    const caller = new AbortController();
    const reason = new Error("stopped");
    const reading = extract(module, inputFor("image", fixture("extraction/qr-photo.jpg")), {
      ...within(TIMEOUT_MS),
      signal: caller.signal,
    });
    caller.abort(reason);

    await expect(reading).rejects.toBe(reason);
  });

  it("fails for a module without the interface, a fault in its setup", async () => {
    const empty = new WebAssembly.Module(
      new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    );

    await expect(
      extract(empty, inputFor("image", fixture("extraction/not-a-file.bin")), within(TIMEOUT_MS)),
    ).rejects.toThrow(/no export named vf_abi_version/);
  });

  describe.each(standIns)("with the stand-in $module", ({ module: name, status }) => {
    const standIn = compileModule(fixture(`stand-ins/${name}`));
    // A file small enough for every stand-in's single page of memory.
    const small = fixture("extraction/not-a-file.bin");

    it.each(["image", "pdf", "pixels"] as const)(
      `reports ${status} for a %s read`,
      async (kind) => {
        const outcome = await extract(standIn, inputFor(kind, small), within(STAND_IN_TIMEOUT_MS));

        expect({ status: outcome.status, result: outcome.result }).toEqual({
          status,
          result: undefined,
        });
      },
    );
  });
});

function describeRead({ file, read, pixels }: Expectation): string {
  return pixels
    ? `${file} (${pixels.width}x${pixels.height} ${pixels.format})`
    : `${file} (${read})`;
}
