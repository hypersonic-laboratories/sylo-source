import { describe, expect, it } from "vitest";

import { GLYPHS, run } from "./make-nav-symbols.mjs";

describe("the iOS tab symbols", () => {
  it("are the drawings in sylo-nav.ts (run `node scripts/brand/make-nav-symbols.mjs` after changing one)", () => {
    expect(run({ check: true, ids: Object.keys(GLYPHS) })).toEqual([]);
  });
});
