import { DEFAULT_GLYPH_ID, GLYPH_PACK } from "@sylo/bundle/glyph-pack";
import { describe, expect, it } from "vitest";

import { hasPodGlyph, podPackGlyphs } from "./pod-glyph";
import { POD_PACK } from "./pod-pack";
import { POD_FIRST } from "./pod-pack-first";
import { syloNavGlyphs } from "./sylo-nav";

describe("the pod apps' glyph pack", () => {
  // breaks when a first glyph's copy drifts from the pack (a regenerated pack): the web's first frame would draw another shape than the one after the pack comes
  it("draws its first glyphs (the default and Music's note) from exact copies of the pack's", () => {
    expect(Object.keys(POD_FIRST).sort()).toEqual([DEFAULT_GLYPH_ID, "music-note"].sort());
    for (const [id, drawn] of Object.entries(POD_FIRST)) {
      expect(drawn, id).toEqual(POD_PACK[id]);
    }
  });

  it("has a drawing for every id the bundle standard names, and names every drawing", () => {
    // every id the standard lists has its own drawing: Sylo's own in the house glyphs, every other one in the pack (named here when one is missing)
    const undrawn = GLYPH_PACK.filter((entry) =>
      entry.id.startsWith("sylo-") ? !Object.hasOwn(syloNavGlyphs, entry.id.slice("sylo-".length)) : !Object.hasOwn(POD_PACK, entry.id),
    );
    expect(undrawn.map((entry) => entry.id)).toEqual([]);
    expect(GLYPH_PACK.filter((entry) => !hasPodGlyph(entry.id)).map((entry) => entry.id)).toEqual([]);
    const named = new Set(GLYPH_PACK.map((entry) => entry.id));
    expect(Object.keys(POD_PACK).filter((id) => !named.has(id))).toEqual([]);
  });

  it("draws every glyph on a square crop at the house weight and near the tab glyphs' size, so they sit alike on the 24 box", () => {
    for (const [id, [box, , , thicken]] of Object.entries(POD_PACK)) {
      const [, , w, h] = box.split(" ").map(Number) as [number, number, number, number];
      expect(w, id).toBeCloseTo(h as number, 1);
      // the outline is the font's 16-unit weight plus the thickening, which is 1.75 of the 24 box
      expect(((16 + Number(thicken)) * 24) / (w as number), id).toBeCloseTo(1.75, 1);
      // the crop is the glyph's long side over 20 to 21.5 of the box (a scale between 0.9 and 1.15 of the source)
      expect((w as number) / (256 / 24), id).toBeGreaterThan(24 / 1.16);
      expect((w as number) / (256 / 24), id).toBeLessThan(24 / 0.89);
    }
  });

  it("answers an outline and a solid form, one ink, and the default for an id it does not hold or none", () => {
    const timer = podPackGlyphs("timer");
    expect(timer.idle).not.toBe(timer.selected);
    expect(timer.idle.match(/currentColor/g)?.length).toBe(2);
    expect(timer.selected.match(/currentColor/g)?.length).toBe(1);
    expect(podPackGlyphs("not-in-the-pack")).toEqual(podPackGlyphs(DEFAULT_GLYPH_ID));
    expect(podPackGlyphs(undefined)).toEqual(podPackGlyphs(DEFAULT_GLYPH_ID));
    expect(podPackGlyphs(`<svg onload="x">`)).toEqual(podPackGlyphs(undefined));
    // an id that is also a property every object has draws the default, never a crash or a garbled path
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty", "sylo-constructor", "sylo-toString", "sylo-__proto__"]) {
      expect(podPackGlyphs(id), id).toEqual(podPackGlyphs(undefined));
      expect(hasPodGlyph(id), id).toBe(false);
    }
  });

  it("keeps the idle silhouette when selected: an open line is drawn in the bold weight, not Phosphor's boxed cutout; a closed shape is its fill", () => {
    // checks' fill is a rounded square with the ticks cut out; its bold is the same two ticks, heavier
    const checks = podPackGlyphs("checks");
    expect(checks.selected).not.toContain("M224,48H32");
    expect(POD_PACK.checks?.[2]).toContain("a12,12");
    expect(POD_PACK["list-checks"]?.[2]).not.toBe(POD_PACK["list-checks"]?.[1]);
    // an open plot's fill is the whole tile with the plot cut out; its box matches the outline, so the generator names these
    for (const id of ["chart-line", "chart-line-up", "chart-scatter"]) expect(POD_PACK[id]?.[2], id).not.toMatch(/^M216,40H40A16/);
    expect(podPackGlyphs("check-circle").selected).toContain("M128,24A104,104,0,1,0,232,128");
  });

  it("draws a Sylo id as the tab bar's own glyph on its 24 box", () => {
    const chat = podPackGlyphs("sylo-chat");
    expect(chat.idle).toContain(`viewBox="0 0 24 24"`);
    expect(chat.idle).toContain(syloNavGlyphs.chat.idle);
    expect(chat.selected).toContain(syloNavGlyphs.chat.selected);
  });
});
