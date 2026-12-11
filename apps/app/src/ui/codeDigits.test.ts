import { describe, expect, test } from "vitest";

import { codeDigits } from "./codeDigits";

describe("codeDigits", () => {
  test("reads a whole code in one change", () => {
    expect(codeDigits("654321")).toBe("654321");
  });
  test("strips the formatting of a pasted code", () => {
    expect(codeDigits("123 456")).toBe("123456");
    expect(codeDigits("123-456")).toBe("123456");
    expect(codeDigits("G-123456")).toBe("123456");
  });
  test("never keeps more than the code is long", () => {
    expect(codeDigits("1234567890")).toBe("123456");
  });
  test("keeps a partial code", () => {
    expect(codeDigits("12")).toBe("12");
  });
});
