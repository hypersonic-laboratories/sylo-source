import { describe, expect, test } from "vitest";
import { DEFAULT_GLYPH_ID, GLYPH_PACK, glyphsByCategory, isGlyphId, searchGlyphs } from "./glyph-pack.ts";

describe("the glyph pack's ids", () => {
  test("ids are unique kebab-case words and the default is one of them", () => {
    const ids = GLYPH_PACK.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) && id.length <= 40)).toBe(true);
    expect(isGlyphId(DEFAULT_GLYPH_ID)).toBe(true);
    expect(ids.length).toBeGreaterThanOrEqual(250);
  });

  test("coverage: every kind of app the guide names has a glyph", () => {
    for (const id of [
      "check-circle",
      "timer",
      "cloud-rain",
      "chart-bar",
      "notebook",
      "wallet",
      "heartbeat",
      "list-checks",
      "calendar",
      "music-note",
      "camera",
      "map-pin",
      "chat-circle",
      "code",
      "house",
    ]) {
      expect(isGlyphId(id), id).toBe(true);
    }
  });

  test("a search finds the closest glyph first and nothing for a nonsense word", () => {
    expect(searchGlyphs("habits")[0]?.id).toBeDefined();
    expect(searchGlyphs("weather").map((entry) => entry.id)).toContain("cloud-rain");
    expect(searchGlyphs("timer")[0]?.id).toBe("timer");
    expect(searchGlyphs("zzzzqq")).toEqual([]);
    expect(searchGlyphs("   ")).toEqual([]);
  });

  test("categories cover every id once", () => {
    const grouped = [...glyphsByCategory().values()].flat();
    expect(grouped.length).toBe(GLYPH_PACK.length);
  });

  test("a made-up id is not in the pack", () => {
    expect(isGlyphId("my-own-picture")).toBe(false);
    expect(isGlyphId("<svg>")).toBe(false);
  });
});
