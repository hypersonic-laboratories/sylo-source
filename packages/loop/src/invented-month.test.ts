import { describe, expect, test } from "vitest";
import { withoutInventedMonth } from "./invented-month.ts";

describe("withoutInventedMonth", () => {
  test("cuts a month the sources never gave and keeps the day", () => {
    expect(withoutInventedMonth("Sign it by 12 December.", "signed by the 12th")).toBe("Sign it by the 12th.");
    expect(withoutInventedMonth("Sign it by December 12th.", "the 12th")).toBe("Sign it by the 12th.");
    expect(withoutInventedMonth("Sign it by the 12th of December.", "the 12th")).toBe("Sign it by the 12th.");
    expect(withoutInventedMonth("Sign it by May 12 please.", "the 12th")).toBe("Sign it by the 12th please.");
    expect(withoutInventedMonth("Dec. 3 and 21 Nov", "nothing")).toBe("the 3rd and the 21st");
  });

  test("keeps a month a source holds, by name, abbreviation or numeric date", () => {
    expect(withoutInventedMonth("By 12 December.", "due 12 December")).toBe("By 12 December.");
    expect(withoutInventedMonth("By 12 December.", "due dec 12")).toBe("By 12 December.");
    expect(withoutInventedMonth("By 12 December.", "sent 2026-12-01")).toBe("By 12 December.");
    expect(withoutInventedMonth("By 12 December.", "on 12/12")).toBe("By 12 December.");
    expect(withoutInventedMonth("By 12 December and 3 January.", "december")).toBe("By 12 December and the 3rd.");
  });

  test("leaves other text alone: may as a verb, a year after the date, no day number", () => {
    const same = "It may 3 times rain; due 12 May 2027, in December, March 2026, or at 12:30.";
    expect(withoutInventedMonth(same, "")).toBe(same);
  });
});
