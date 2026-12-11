// A book, film or song page is marked on the globe with the open book; the Mepedia tab itself wears the globe, so the two are different drawings.
import { describe, expect, it } from "vitest";

import { syloNavGlyphs } from "../../design/glyphs/sylo-nav";
import { OPEN_BOOK_GLYPH } from "../../design/glyphs/sylo-open-book";
import { KIND_MARK } from "./globe/marks";

describe("the work kind's mark", () => {
  it("is the open book, not a briefcase and not the tab's globe", () => {
    expect(KIND_MARK.work).toBe(OPEN_BOOK_GLYPH);
    expect(KIND_MARK.work).not.toBe(KIND_MARK.project);
    expect(OPEN_BOOK_GLYPH).not.toBe(syloNavGlyphs.mepedia.selected);
  });

  it("leaves every other kind's mark as it was", () => {
    for (const kind of Object.keys(KIND_MARK).filter((kind) => kind !== "work")) {
      expect(KIND_MARK[kind as keyof typeof KIND_MARK]).not.toBe(OPEN_BOOK_GLYPH);
    }
  });
});
