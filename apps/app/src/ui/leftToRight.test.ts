import { describe, expect, it } from "vitest";

import { leftToRight } from "./leftToRight";

const LRO = "\u202d";
const PDF = "\u202c";

describe("leftToRight", () => {
  it("wraps text in a left-to-right override and its end, and changes nothing else", () => {
    const text = "mv ב א";
    expect(leftToRight(text)).toBe(`${LRO}${text}${PDF}`);
    expect(leftToRight(text).replaceAll(LRO, "").replaceAll(PDF, "")).toBe(text);
    expect(leftToRight("cat ב>א")).toBe(`${LRO}cat ב>א${PDF}`);
  });

  it("puts one in every line, because an override ends with its paragraph", () => {
    const text = "echo a\n\nא > ב\r\nrm x\ry";
    expect(leftToRight(text)).toBe(`${LRO}echo a${PDF}\n\n${LRO}א > ב${PDF}\r\n${LRO}rm x${PDF}\r${LRO}y${PDF}`);
    expect(leftToRight("a\u0085b c")).toBe(`${LRO}a${PDF}\u0085${LRO}b${PDF} ${LRO}c${PDF}`);
  });

  it("leaves nothing to wrap in empty text", () => {
    expect(leftToRight("")).toBe("");
    expect(leftToRight("\n\n")).toBe("\n\n");
  });
});
