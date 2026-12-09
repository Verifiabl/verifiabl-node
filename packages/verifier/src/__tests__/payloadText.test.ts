import { areSamePayload, isVerifiablShaped } from "../payloadText.js";

const REFERENCE = "n5waC35dPCoRtMXW5_gJqw";

describe("isVerifiablShaped", () => {
  it.each([
    ["https://verifiabl.io/v/abc", true],
    ["https://v.sandbox.verifiabl.io/v/abc#2.AB", true],
    ["1|ref|ct", true],
    ["2|ref|ct", true],
    ["http://v.verifiabl.io/v/abc", false],
    ["https://evilverifiabl.io/v/abc", false],
    ["https://v.verifiabl.io.example.com/v/abc", false],
    ["https://v.verifiabl.io/other/abc", false],
    [`https://verify.example.com/v/${REFERENCE}#2.JVSWY3DP`, true],
    [`https://verify.example.com/v/${REFERENCE}#1.JVSWY3DP`, true],
    ["https://verify.example.com/v/abc#2.JVSWY3DP", false],
    [`https://verify.example.com/v/${REFERENCE}`, false],
    [`https://verify.example.com/v/${REFERENCE}#3.JVSWY3DP`, false],
    [`https://verify.example.com/v/${REFERENCE}#2.jvswy3dp`, false],
    [`https://verify.example.com/v/${REFERENCE}?utm=1#2.JVSWY3DP`, false],
    [`https://verify.example.com/v/${REFERENCE}?#2.JVSWY3DP`, false],
    [`https://verify.example.com/v/${REFERENCE}/extra#2.JVSWY3DP`, false],
    [`http://verify.example.com/v/${REFERENCE}#2.JVSWY3DP`, false],
    ["https://shop.example.com/products/123", false],
    ["3|ref|ct", false],
    ["", false],
  ])("%j is %s", (text, expected) => {
    expect(isVerifiablShaped(text)).toBe(expected);
  });

  it("rejects arguments that are not strings", () => {
    expect(() => isVerifiablShaped(null as never)).toThrow(TypeError);
  });
});

describe("areSamePayload", () => {
  it.each([
    [`https://v.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`, `2|${REFERENCE}|JVSWY3DP`, true],
    [`https://v.sandbox.verifiabl.io/v/${REFERENCE}#1.JVSWY3DP`, `1|${REFERENCE}|JVSWY3DP`, true],
    [
      `https://v.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`,
      `https://v.sandbox.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`,
      true,
    ],
    [`https://verify.example.com/v/${REFERENCE}#2.JVSWY3DP`, `2|${REFERENCE}|JVSWY3DP`, true],
    [`2|${REFERENCE}|JVSWY3DP`, `2|${REFERENCE}|JVSWY3DP`, true],
    [`https://v.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`, `1|${REFERENCE}|JVSWY3DP`, false],
    [`https://v.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`, `2|${REFERENCE}|AAAAAAAA`, false],
    [
      `https://v.verifiabl.io/v/${REFERENCE}#2.JVSWY3DP`,
      "2|AAAAAAAAAAAAAAAAAAAAAA|JVSWY3DP",
      false,
    ],
    [`https://example.com/v/${REFERENCE}?x=1#2.JVSWY3DP`, `2|${REFERENCE}|JVSWY3DP`, false],
    [`https://v.verifiabl.io/v/1%7C${REFERENCE}%7CYWJj`, `1|${REFERENCE}|YWJj`, true],
    [`https://v.verifiabl.io/v/1%7C${REFERENCE}%7CYWJj`, `1|${REFERENCE}|AAAA`, false],
    ["https://v.verifiabl.io/v/%E0%A4%A", "https://v.verifiabl.io/v/%E0%A4%A", true],
  ])("%j and %j match: %s", (first, second, expected) => {
    expect(areSamePayload(first, second)).toBe(expected);
    expect(areSamePayload(second, first)).toBe(expected);
  });

  it("rejects arguments that are not strings", () => {
    expect(() => areSamePayload(null as never, "x")).toThrow(TypeError);
    expect(() => areSamePayload("x", undefined as never)).toThrow(TypeError);
  });
});
