/** A row with an act at its end (Remote's Unarchive) and the web's hover ⋯: the ⋯ sits past the act, never over it (the act's pill was cut to "Unarchiv" when it did). */

import { describe, expect, it } from "vitest";
import { readFileSync } from "../../ui/headlessChrome.ts";

import { MORE_INSET, moreEnd, ROW_INSET } from "./sidebar-layout.ts";

describe("the ⋯ beside an act at the row's end", () => {
  it("keeps its old place on a row with no act", () => {
    expect(moreEnd(0)).toBe(MORE_INSET);
  });

  it("sits clear of the act, whatever the act's width", () => {
    for (const width of [60, 96, 140]) expect(moreEnd(width)).toBeGreaterThanOrEqual(ROW_INSET + width);
  });

  it("is what parts.tsx uses for a row that has an act", () => {
    const source = readFileSync(new URL("./parts.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/styles\.moreAt, end \? \{ end: moreEnd\(endW\) \} : null/u);
  });
});
