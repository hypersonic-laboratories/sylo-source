import { describe, expect, it } from "vitest";

import { percentWords, readFraction } from "./run-progress";

describe("readFraction", () => {
  it("reads the first 80 percent of the run as the whole of the reading", () => {
    expect(readFraction(undefined)).toBeUndefined();
    expect(readFraction(0)).toBe(0);
    expect(readFraction(40)).toBe(0.5);
    expect(readFraction(80)).toBe(1);
    expect(readFraction(99)).toBe(1);
  });

  it("says it in whole percents", () => {
    expect(percentWords(0.384)).toBe("38%");
    expect(percentWords(1)).toBe("100%");
  });
});
