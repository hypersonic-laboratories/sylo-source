// The web sidebar's hover motion takes each glyph apart (./glyphParts.ts). A regenerated path that no longer comes apart leaves the glyph still
// instead of broken, so this holds the glyphs that move to the parts their motion needs, in both states.
import { describe, expect, it } from "vitest";

import { type NavGlyphId, syloNavGlyphs } from "../../design/glyphs/sylo-nav";
import { glyphParts } from "./glyphParts";

const MOVING: NavGlyphId[] = ["chat", "feed", "today", "things", "library", "ideas", "mepedia", "remote"];

describe("the glyphs that move", () => {
  it.each(MOVING.flatMap((id) => [[id, "idle"] as const, [id, "selected"] as const]))("%s comes apart (%s)", (id, state) => {
    expect(glyphParts(id, syloNavGlyphs[id], state)?.id).toBe(id);
  });

  it("finds the marks on a body, as ink at rest and as holes when solid: the page's three lines, the folder's keyhole, the prompt's chevron and caret", () => {
    for (const state of ["idle", "selected"] as const) {
      const feed = glyphParts("feed", syloNavGlyphs.feed, state);
      expect(feed?.id === "feed" && feed.lines.length === 3 && feed.solid === (state === "selected")).toBe(true);
      const drive = glyphParts("library", syloNavGlyphs.library, state);
      expect(drive?.id === "library" && drive.key.length > 0 && drive.body.holes.length === (state === "selected" ? 0 : 1)).toBe(true);
      const code = glyphParts("remote", syloNavGlyphs.remote, state);
      expect(code?.id === "remote" && code.chevron !== code.caret && code.body.holes.length === (state === "selected" ? 0 : 1)).toBe(true);
    }
    // the solid page keeps its own slit (the fold down its side): only the three lines are taken out of it to move
    const solid = glyphParts("feed", syloNavGlyphs.feed, "selected");
    expect(solid?.id === "feed" && solid.body.holes.length).toBe(1);
  });

  it("finds the bulb's glass and its base apart, and the globe's piece lifting out of the sphere", () => {
    for (const state of ["idle", "selected"] as const) {
      const bulb = glyphParts("ideas", syloNavGlyphs.ideas, state);
      expect(bulb?.id === "ideas" && bulb.base.box[1] > 18 && bulb.bulb.box[3] < 18.5).toBe(true);
      const globe = glyphParts("mepedia", syloNavGlyphs.mepedia, state);
      expect(globe?.id === "mepedia" && globe.globe.length > 0 && globe.piece.box[0] > 10).toBe(true);
    }
  });
});
