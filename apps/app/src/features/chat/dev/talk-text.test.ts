import { describe, expect, it } from "vitest";

import { arrivalText, sameLine } from "./talk-text";

describe("the shared conversation of the main chat's and Remote's ?same=1 threads", () => {
  it("is the same words every time, you first, with short and long messages, lists and code", () => {
    const first = Array.from({ length: 200 }, (_, i) => sameLine(i));
    expect(Array.from({ length: 200 }, (_, i) => sameLine(i))).toEqual(first);
    expect(first.every((line, i) => line.from === (i % 2 === 0 ? "person" : "sylo"))).toBe(true);
    const lengths = first.map((line) => line.text.length);
    expect(Math.min(...lengths)).toBeLessThan(150);
    expect(Math.max(...lengths)).toBeGreaterThan(1000);
    expect(first.some((line) => line.text.includes("\n- "))).toBe(true);
    expect(first.some((line) => line.text.includes("```"))).toBe(true);
    // a line is one record to the host: the person's words carry no line break
    expect(first.filter((line) => line.from === "person").every((line) => !line.text.includes("\n"))).toBe(true);
  });

  it("says what arrives next as one short sentence", () => {
    expect(arrivalText(1001)).toBe(arrivalText(1001));
    expect(arrivalText(1001)).toMatch(/\.$/);
  });
});
