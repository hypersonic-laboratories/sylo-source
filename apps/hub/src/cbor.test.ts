import { describe, expect, test } from "vitest";
import { decode, encode } from "./cbor.ts";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

describe("canonical CBOR", () => {
  test("integers take their shortest head", () => {
    expect(hex(encode(0))).toBe("00");
    expect(hex(encode(23))).toBe("17");
    expect(hex(encode(24))).toBe("1818");
    expect(hex(encode(255))).toBe("18ff");
    expect(hex(encode(256))).toBe("190100");
    expect(hex(encode(65_536))).toBe("1a00010000");
    expect(hex(encode(2 ** 32))).toBe("1b0000000100000000");
    expect(hex(encode(Number.MAX_SAFE_INTEGER))).toBe("1b001fffffffffffff");
  });

  test("refuses what a head never holds", () => {
    expect(() => encode(-1)).toThrow();
    expect(() => encode(1.5)).toThrow();
    expect(() => encode(Number.MAX_SAFE_INTEGER + 1)).toThrow();
  });

  test("map members go in the bytewise order of their encoded keys, whatever order they were written in", () => {
    expect(hex(encode({ bb: 1, a: 2, ccc: 3 }))).toBe(hex(encode({ ccc: 3, a: 2, bb: 1 })));
    // "a" is 61 61 and "bb" is 62 62 62: the keys are compared as bytes, so "a" comes first.
    expect(hex(encode({ bb: 1, a: 2 }))).toBe("a2616102626262" + "01");
  });

  test("a value reads back as it was written", () => {
    const value = { v: 1, text: "héllo", bytes: Uint8Array.of(1, 2, 3), list: [0, 24, 70_000, "x", [Uint8Array.of(9)]], nested: { a: 2 ** 40 } };
    expect(decode(encode(value))).toEqual(value);
  });
});
