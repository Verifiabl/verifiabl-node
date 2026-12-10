import { PayloadExtractionError } from "@verifiabl/verifier";
import { untilAborted } from "../module.js";
import { failureFor } from "../read.js";
import { selectMetadataPayload, selectQrPayload } from "../select.js";
import { ReadSlots } from "../slots.js";
import { BARE_PAYLOAD, CIPHERTEXT, OTHER_PAYLOAD, SCAN_LINK } from "./fixtures.js";

describe("selectQrPayload", () => {
  it("ignores codes that are not Verifiabl payloads", () => {
    expect(selectQrPayload(["https://example.com/menu", SCAN_LINK])).toBe(SCAN_LINK);
    expect(selectQrPayload(["https://example.com/menu"])).toBeUndefined();
  });

  it("counts a scan link and a bare payload with the same contents once", () => {
    expect(selectQrPayload([SCAN_LINK, BARE_PAYLOAD])).toBe(SCAN_LINK);
  });

  it("reports two different payloads as ambiguous", () => {
    expect(() => selectQrPayload([BARE_PAYLOAD, OTHER_PAYLOAD])).toThrow(
      expect.objectContaining({ failure: "ambiguous" }),
    );
  });

  it("ignores text too long to be a payload", () => {
    expect(selectQrPayload([`${BARE_PAYLOAD}${"A".repeat(13_000)}`])).toBeUndefined();
  });
});

describe("selectMetadataPayload", () => {
  it("reports two different metadata payloads as ambiguous, without payload text", () => {
    let error: unknown;
    try {
      selectMetadataPayload([BARE_PAYLOAD, OTHER_PAYLOAD]);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(PayloadExtractionError);
    expect((error as Error).message).not.toContain(CIPHERTEXT);
  });
});

describe("failureFor", () => {
  it.each([
    ["unreadable", "unreadable"],
    ["tooManyPixels", "limit_exceeded"],
    ["outOfMemory", "limit_exceeded"],
    ["tooManyPages", "limit_exceeded"],
    ["tooMuchMetadata", "limit_exceeded"],
    ["resultTooLarge", "limit_exceeded"],
    ["fileTooLarge", "limit_exceeded"],
    ["a status the interface lacks", "unreadable"],
  ])("maps %s to %s", (status, failure) => {
    expect(failureFor(status, "PDF").failure).toBe(failure);
  });
});

describe("ReadSlots", () => {
  it("shares one limiter between copies of the module, as the ESM and CommonJS bundles are", async () => {
    const first = await import("../slots.js");
    vi.resetModules();
    const second = await import("../slots.js");

    expect(second).not.toBe(first);
    expect(second.sharedSlots).toBe(first.sharedSlots);
  });

  it("runs at most its limit at once and hands a released slot to the next caller", async () => {
    const slots = new ReadSlots(1);
    const never = new AbortController().signal;
    const release = await slots.acquire(never);
    let second = false;
    const waiting = slots.acquire(never).then((releaseSecond) => {
      second = true;
      return releaseSecond;
    });

    await Promise.resolve();
    expect(second).toBe(false);
    release();
    (await waiting)();
    expect(second).toBe(true);
  });

  it("gives up a wait when its signal aborts, without taking the slot", async () => {
    const slots = new ReadSlots(1);
    const release = await slots.acquire(new AbortController().signal);
    const caller = new AbortController();
    const waiting = slots.acquire(caller.signal);

    caller.abort(new Error("stopped"));
    await expect(waiting).rejects.toThrow("stopped");
    release();
    const again = await slots.acquire(AbortSignal.timeout(1_000));
    again();
  });
});

describe("untilAborted", () => {
  it("observes the work's rejection when the signal has already aborted", async () => {
    const reason = new Error("stopped");
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", record);
    try {
      const work = Promise.reject(new Error("stream cancelled"));

      await expect(untilAborted(work, AbortSignal.abort(reason))).rejects.toBe(reason);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", record);
    }

    expect(unhandled).toEqual([]);
  });
});
