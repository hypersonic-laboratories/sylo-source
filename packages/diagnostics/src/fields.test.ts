import { describe, expect, test } from "vitest";
import { isCode, isFieldName, isFieldValue } from "./fields.ts";

describe("the field rule", () => {
  test.for(["network", "web.read", "ECONNRESET", "40001", "sylo.alarm", "a:b-c_d"])("%s is a code", (value) => {
    expect(isCode(value)).toBe(true);
  });

  test.for(["", "two words", "line\nbreak", "a?b=c", "x".repeat(65), "ünïcode"])("%j is not a code", (value) => {
    expect(isCode(value)).toBe(false);
  });

  test("a field holds a finite number, a flag or a code, nothing else", () => {
    for (const value of [0, -1.5, true, false, "turn"]) {
      expect(isFieldValue(value)).toBe(true);
    }
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, "a sentence", null, undefined, {}, ["a"]]) {
      expect(isFieldValue(value)).toBe(false);
    }
  });

  test("field names are snake_case", () => {
    expect(isFieldName("error_code")).toBe(true);
    expect(isFieldName("site")).toBe(true);
    expect(isFieldName("errorCode")).toBe(false);
    expect(isFieldName("_hidden")).toBe(false);
    expect(isFieldName("x".repeat(65))).toBe(false);
  });
});
