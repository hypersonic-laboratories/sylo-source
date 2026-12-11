import { DEFAULT_GLYPH_ID } from "@sylo/bundle/glyph-pack";
import { describe, expect, it } from "vitest";

import { inferGlyphId } from "./infer-glyph";
import { hasPodGlyph } from "./pod-glyph";

describe("the glyph an app with none is given", () => {
  it("fits the name: usage is a chart, eats a fork and knife, receipts a receipt", () => {
    expect(inferGlyphId("Claude usage")).toBe("chart-bar");
    expect(["fork-knife", "bowl-food"]).toContain(inferGlyphId("Eats"));
    expect(inferGlyphId("Receipts")).toBe("receipt");
    expect(inferGlyphId("Gym")).toBe("barbell");
  });

  it("reads the description when the name says nothing", () => {
    expect(inferGlyphId("Zeppelin", "Charts your usage, week by week.")).toBe("chart-bar");
  });

  it("is the same answer every time, always a glyph the pack draws, and the default when nothing fits", () => {
    expect(inferGlyphId("Claude usage")).toBe(inferGlyphId("Claude usage"));
    expect(inferGlyphId("Zeppelin")).toBe(DEFAULT_GLYPH_ID);
    expect(inferGlyphId("", "")).toBe(DEFAULT_GLYPH_ID);
    for (const name of ["Eats", "Trips", "Habits", "Weather", "Mail", "Sparks"]) expect(hasPodGlyph(inferGlyphId(name)), name).toBe(true);
  });
});
