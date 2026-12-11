import { describe, expect, test } from "vitest";

import { balancedWidth, headLine } from "./typeset";

describe("balancedWidth", () => {
  test("a last line of one character narrows the title to its even share", () => {
    // 'a Japanese title': two lines, the second one character (17 pt) beside a full first line (300 pt)
    const width = balancedWidth([300, 17], 17);
    expect(width).toBe(Math.ceil(317 / 2 + 8.5));
    expect(width).toBeLessThan(300);
  });

  test("lines that are already even, or a single line, are left alone", () => {
    expect(balancedWidth([300, 140], 17)).toBeUndefined();
    expect(balancedWidth([220], 17)).toBeUndefined();
    expect(balancedWidth([], 17)).toBeUndefined();
  });

  test("it holds for more than two lines", () => {
    expect(balancedWidth([300, 300, 20], 17)).toBe(Math.ceil(620 / 3 + 8.5));
  });
});

describe("headLine", () => {
  test("holds a title's last two words together when they fit a line", () => {
    expect(headLine("Sign in to torontohydro.com?")).toBe("Sign in to\u00a0torontohydro.com?");
  });
  test("lets a long pair part, and a long address break after a dot, never inside a name", () => {
    expect(headLine("Use your torontohydro.com login on accounts.torontohydro.com?")).toBe(
      "Use your torontohydro.com login on accounts.\u200Btorontohydro.\u200Bcom?",
    );
  });
});
