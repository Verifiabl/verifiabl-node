// Instantiates the module for one read and posts the outcome to the parent.
// It imports only types from extract.ts, so Node can run it from source.
import { parentPort } from "node:worker_threads";
import type { ExtractionOutcome, PixelFormat, ReadInput, ReadKind } from "./extract.js";

const ABI_VERSION = 3;
const MAX_PIXELS = 50_000_000;
const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_PDF_PAGES = 50;
const STATUS_NAMES = [
  "ok",
  "partial",
  "unreadable",
  "tooManyPixels",
  "outOfMemory",
  "tooManyPages",
  "tooMuchMetadata",
  "resultTooLarge",
];
const PIXEL_FORMATS: Record<PixelFormat, number> = { gray8: 0, rgba32: 1, bgra32: 2 };
const EXPORT_FOR: Record<ReadKind, string> = {
  image: "vf_read_image",
  pdf: "vf_read_pdf",
  pixels: "vf_read_pixels",
};
const FUNCTIONS = [
  "vf_abi_version",
  "vf_alloc",
  "vf_read_image",
  "vf_read_pdf",
  "vf_read_pixels",
  "vf_result_ptr",
  "vf_result_len",
  "vf_out_of_memory",
];

interface Exports {
  memory: WebAssembly.Memory;
  [name: string]: unknown;
}

function call(exports: Exports, name: string, ...args: number[]): number {
  return (exports[name] as (...values: number[]) => number)(...args) >>> 0;
}

// A module without the interface is a fault in this host's setup, not in the file.
function checkInterface(exports: Exports): void {
  for (const name of FUNCTIONS) {
    if (typeof exports[name] !== "function")
      throw new Error(`The extraction module has no export named ${name}.`);
  }
  if (!(exports.memory instanceof WebAssembly.Memory))
    throw new Error("The extraction module exports no memory.");
  const version = call(exports, "vf_abi_version");
  if (version !== ABI_VERSION)
    throw new Error(
      `The extraction module implements ABI ${version}; this host needs ${ABI_VERSION}.`,
    );
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((text) => typeof text === "string");
}

// No more pages than the module renders.
function isPageCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_PDF_PAGES;
}

// The documented result for this kind of read, rebuilt from its own fields, or
// undefined for any other JSON. Nothing else the module wrote is passed on:
// deeply nested JSON parses, but cannot be posted to the parent.
function shaped(kind: ReadKind, parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { codes, metadata, pages } = parsed as Record<string, unknown>;
  if (!isTexts(codes)) return undefined;
  if (kind !== "pdf") return { codes };
  if (!isTexts(metadata) || !isPageCount(pages)) return undefined;
  return { metadata, codes, pages };
}

// The module's output is untrusted. The length is checked before anything is
// read; the fault names a result outside the memory, over the limit, not JSON
// or not the documented result, or a module that fails when asked where its
// result is.
function readResult(exports: Exports, kind: ReadKind): { result: unknown } | { fault: string } {
  let pointer: number;
  let length: number;
  try {
    pointer = call(exports, "vf_result_ptr");
    length = call(exports, "vf_result_len");
  } catch {
    return { fault: "the module failed when asked for its result" };
  }
  const memory = new Uint8Array(exports.memory.buffer);
  if (length > MAX_RESULT_BYTES) return { fault: `a result of ${length} bytes is over the limit` };
  if (pointer + length > memory.length) return { fault: "the result is outside the memory" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(memory.subarray(pointer, pointer + length)),
    );
  } catch {
    return { fault: "the result is not JSON" };
  }
  const result = shaped(kind, parsed);
  return result === undefined ? { fault: "the result is not the documented one" } : { result };
}

function ranOutOfMemory(exports: Exports): boolean {
  try {
    return call(exports, "vf_out_of_memory") !== 0;
  } catch {
    return false;
  }
}

function broken(fault: string): ExtractionOutcome {
  return { status: "unreadable", fault };
}

// What the read export takes after the input's address and length.
function readArguments(input: ReadInput): number[] {
  if (input.kind !== "pixels") return [MAX_PIXELS];
  return [input.width, input.height, PIXEL_FORMATS[input.format], MAX_PIXELS];
}

// Anything the module does wrong while reading reports the input as unreadable:
// the input may have taken the module over, and the host must not fail with it.
function run(module: WebAssembly.Module, input: ReadInput): ExtractionOutcome {
  const exports = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
  checkInterface(exports);

  const { kind, bytes } = input;
  let status: number;
  try {
    const address = call(exports, "vf_alloc", bytes.length);
    if (address + bytes.length > exports.memory.buffer.byteLength)
      return broken("vf_alloc returned a buffer outside the memory");
    new Uint8Array(exports.memory.buffer, address, bytes.length).set(bytes);
    status = call(exports, EXPORT_FOR[kind], address, bytes.length, ...readArguments(input));
  } catch (error) {
    // A trap, or V8's RangeError for an exhausted stack: how a decoder gives up on a damaged file.
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) {
      return { status: ranOutOfMemory(exports) ? "outOfMemory" : "unreadable" };
    }
    if (error instanceof WebAssembly.Exception)
      return broken("an exception left the module uncaught");
    throw error;
  }

  const name = STATUS_NAMES[status];
  if (name === undefined) return broken(`status ${status} is not in the interface`);
  if (name !== "ok" && name !== "partial") return { status: name };
  const read = readResult(exports, kind);
  return "fault" in read ? broken(read.fault) : { status: name, result: read.result };
}

parentPort?.once(
  "message",
  ({ module, input }: { module: WebAssembly.Module; input: ReadInput }) => {
    parentPort?.postMessage(run(module, input));
  },
);
