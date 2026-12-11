// The egg reads on its canvas: in light mode its outline holds 3:1 against white (the egg is the control, and a cream shell lit from the
// upper left had almost no edge there), and its rim turns away from the light all round; in dark mode the cream shell is its own edge.
import { describe, expect, it } from "vitest";
import { BOT_SET } from "../../../presence/looks";
import { SHAPES } from "../../../presence/plush/shapes";
import { SPECIES } from "../../../presence/rig/species";
import { alphaFor, contrast, EDGE_CONTRAST, eggColors, eggLook, mixHex } from "./palette";

const LIGHT = "#FFFFFF";
const DARK = "#0B0B0C";

describe("the egg against its canvas", () => {
  it("light: every creature's egg has an outline at 3:1 or more against the canvas, and a shaded rim", () => {
    for (const sp of SPECIES) {
      const look = eggLook(sp, false, LIGHT);
      expect(contrast(mixHex(LIGHT, look.edge, look.edgeAlpha), LIGHT), sp.id).toBeGreaterThanOrEqual(EDGE_CONTRAST);
      expect(look.edgeAlpha, sp.id).toBeLessThanOrEqual(0.8);
      expect(look.rimShadeAlpha, sp.id).toBeGreaterThan(0.3);
      expect(contrast(mixHex(look.shellHi, look.rimShade, look.rimShadeAlpha), LIGHT), sp.id).toBeGreaterThan(1.3);
    }
  });

  it("dark: the shell itself stands well clear of the canvas, with no outline or rim shade needed", () => {
    for (const sp of SPECIES) {
      const look = eggLook(sp, true, DARK);
      expect(contrast(look.shellHi, DARK), sp.id).toBeGreaterThan(7);
      expect(look.rimShadeAlpha).toBe(0);
    }
  });

  it("the outline's opacity is the least that reaches the ratio", () => {
    const a = alphaFor("#5A3A20", LIGHT, 3);
    expect(contrast(mixHex(LIGHT, "#5A3A20", a), LIGHT)).toBeGreaterThanOrEqual(3);
    expect(contrast(mixHex(LIGHT, "#5A3A20", a - 0.02), LIGHT)).toBeLessThan(3);
  });
});

describe("a shape bot's egg", () => {
  it("is made from the bot's own colour; a creature's from its art", () => {
    for (const id of BOT_SET) {
      const c = eggColors(id, SPECIES[0]);
      expect(c.body, id).toBe(SHAPES[id].color);
      expect(c.light, id).toBe(mixHex(SHAPES[id].color, "#FFFFFF", 0.6));
    }
    for (const sp of SPECIES) expect(eggColors(null, sp)).toEqual({ body: sp.body, light: sp.light });
  });

  it("reads on its canvas as a creature's does: an outline at 3:1 in light mode, a shell well clear of the dark canvas", () => {
    for (const id of BOT_SET) {
      const light = eggLook(eggColors(id, SPECIES[0]), false, LIGHT);
      expect(contrast(mixHex(LIGHT, light.edge, light.edgeAlpha), LIGHT), id).toBeGreaterThanOrEqual(EDGE_CONTRAST);
      expect(contrast(eggLook(eggColors(id, SPECIES[0]), true, DARK).shellHi, DARK), id).toBeGreaterThan(7);
    }
  });
});
