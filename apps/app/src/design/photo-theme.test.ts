import { describe, expect, it } from "vitest";

import { parseColor } from "./color";
import { photoColors, skyColors } from "./sky-theme";
import { colors } from "./tokens";

// The filter chips over a striped picture are not transparent on a custom background, which gave poor contrast. Over a
// person's picture the page is clear and every surface is solid.
describe("the colours over a person's picture", () => {
  for (const [scheme, tone] of [
    ["dark", "night"],
    ["light", "ink"],
  ] as const) {
    it(`${scheme}: the page is clear, every surface is the scheme's own and solid, and the words are the sky's for that tone`, () => {
      const c = photoColors(colors[scheme], tone);
      expect(c.bg.canvas).toBe("transparent");
      expect(c.bg.grouped).toBe("transparent");
      for (const key of ["surface", "surfaceRaised", "sunken", "muted", "sheet"] as const) {
        expect(parseColor(c.bg[key]).a, key).toBe(1);
        expect(c.bg[key], key).toBe(colors[scheme].bg[key]);
      }
      // the scheme's chrome is a little see-through over its own page: over a picture it is that same colour, solid
      expect(parseColor(colors[scheme].bg.chrome).a).toBeLessThan(1);
      expect(parseColor(c.bg.chrome).a).toBe(1);
      expect(parseColor(c.bubble.themBg).a).toBe(1);
      expect(c.border).toEqual(colors[scheme].border);
      // the words on the clear page are the ones the picture's treatment was worked out for (a word in a colour is held to them: ./photo-audit.test.ts)
      const sky = skyColors(colors[scheme], tone).text;
      expect([c.text.primary, c.text.secondary, c.text.tertiary]).toEqual([sky.primary, sky.secondary, sky.tertiary]);
    });
  }

  it("the sky itself keeps its glass", () => {
    expect(parseColor(skyColors(colors.dark, "night").bg.surface).a).toBeLessThan(1);
  });
});
