import { describe, expect, it } from "vitest";

import { parseColor } from "../color";
import { photoColors } from "../sky-theme";
import { colors } from "../tokens";
import { hardestGround, TARGETS } from "./derive";
import { contrastOf, luminanceOf, over } from "./luma";
import { atAlpha, DEFAULT_PANELS, FRAME_BLUR, frameFilter, hardGrounds, MAX_CLEAR, panelAlpha, panelChoiceOf, seeThrough, tinted, wordsRead } from "./panels";

// On a computer the panels over a person's picture used to stay black whatever the picture; a person now has a say over their tint and transparency,
// with the edge cases handled. The promise these hold: whatever the picture's colour and whatever is chosen, every word on a panel still reads at the
// page's own targets, and nothing a phone draws changes.

/** A steady run of picture colours: every hue, from grey to strong, dark to light (no Math.random: the same run every time). */
function pictures(n: number): string[] {
  const out: string[] = [];
  let seed = 7;
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < n; i++) {
    const c = [next(), next(), next()].map((v) => Math.round(v * 255));
    out.push(`#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`);
  }
  return [...out, "#808080", "#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00"];
}

const RGB = (c: string) => parseColor(c).rgb as [number, number, number];
const lum = (c: string) => {
  const [r, g, b] = RGB(c);
  return luminanceOf(r, g, b);
};
const CHOICES = [0, 0.25, 0.5, 0.75, 1];

describe("the panels' tint", () => {
  it("takes the picture's hue and never its lightness, and leaves a panel alone for a grey picture or no tint", () => {
    const panel = colors.dark.bg.surface;
    const words = [colors.dark.text.primary, colors.dark.text.secondary, colors.dark.text.tertiary];
    expect(tinted(panel, "#3A7BD5", 0, words)).toBe(panel);
    expect(tinted(panel, "#777777", 1, words)).toBe(panel);
    for (const pic of pictures(60)) {
      const washed = tinted(panel, pic, 1, words);
      // the luminance moves a little with the colour, never far: the words' contrast is what is held, below
      expect(Math.abs(lum(washed) - lum(panel)), pic).toBeLessThan(0.02);
    }
  });

  it("keeps every word on every surface readable over any picture, in both looks, at every tint", () => {
    for (const [tone, scheme] of [
      ["night", "dark"],
      ["ink", "light"],
    ] as const) {
      const base = colors[scheme];
      for (const hue of pictures(40)) {
        for (const tint of CHOICES) {
          const c = photoColors(base, tone, { hue, choice: { tint, clear: 0 } });
          const words = [c.text.primary, c.text.secondary, c.text.tertiary];
          for (const ground of [c.bg.surface, c.bg.surfaceRaised, c.bg.sunken, c.bg.muted, c.bg.chrome, c.bubble.themBg]) {
            expect(parseColor(ground).a, `${scheme} ${hue} ${tint}`).toBe(1);
            // a tinted surface reads at least as well as the solid one did, or at the targets
            const solid = photoColors(base, tone);
            const before = [solid.bg.surface, solid.bg.surfaceRaised, solid.bg.sunken, solid.bg.muted, solid.bg.chrome, solid.bubble.themBg];
            const was = before[[c.bg.surface, c.bg.surfaceRaised, c.bg.sunken, c.bg.muted, c.bg.chrome, c.bubble.themBg].indexOf(ground)] ?? ground;
            if (wordsRead(words, RGB(was))) expect(wordsRead(words, RGB(ground)), `${scheme} ${hue} ${tint} ${ground}`).toBe(true);
          }
        }
      }
    }
  });

  it("changes nothing with no choice given (a phone's, and a layer floating over the page)", () => {
    expect(photoColors(colors.dark, "night")).toEqual(photoColors(colors.dark, "night", null));
    expect(photoColors(colors.dark, "night", { hue: "#3A7BD5", choice: { tint: 0, clear: 1 } })).toEqual(photoColors(colors.dark, "night"));
  });
});

describe("the rail and the sidebar seen through", () => {
  it("are tried over the hardest ground a treated picture may be, as a grey and as six strong colours of its luminance", () => {
    for (const look of ["dark", "light"] as const) {
      const grounds = hardGrounds(look);
      expect(grounds).toHaveLength(7);
      const target = luminanceOf(hardestGround(look), hardestGround(look), hardestGround(look));
      for (const g of grounds.slice(1)) expect(Math.abs(luminanceOf(g[0], g[1], g[2]) - target)).toBeLessThan(0.005);
    }
  });

  it("are as see-through as asked where the words allow, never more than MAX_CLEAR, and solid with none asked", () => {
    for (const [tone, scheme, look] of [
      ["night", "dark", "dark"],
      ["ink", "light", "light"],
    ] as const) {
      for (const hue of pictures(20)) {
        for (const tint of CHOICES) {
          const c = photoColors(colors[scheme], tone, { hue, choice: { tint, clear: 1 } });
          const words = [c.text.primary, c.text.secondary, c.text.tertiary];
          expect(panelAlpha(c.bg.surface, 0, look, words)).toBe(1);
          for (const clear of CHOICES) {
            const alpha = panelAlpha(c.bg.surface, clear, look, words);
            expect(alpha).toBeGreaterThanOrEqual(1 - clear * MAX_CLEAR - 1e-9);
            expect(alpha).toBeLessThanOrEqual(1);
            // the words read over the panel laid on every hard ground
            for (const g of hardGrounds(look)) {
              const seen = over(RGB(c.bg.surface), alpha, g) as [number, number, number];
              for (const [i, w] of words.entries()) {
                const { rgb, a } = parseColor(w);
                const ink = over([rgb[0], rgb[1], rgb[2]], a, seen);
                const ratio = contrastOf(luminanceOf(ink[0], ink[1], ink[2]), luminanceOf(seen[0], seen[1], seen[2]));
                expect(ratio, `${scheme} ${hue} t${tint} c${clear} word ${i}`).toBeGreaterThanOrEqual(TARGETS.normal[i] ?? 3);
              }
            }
          }
        }
      }
    }
  });

  it("blur what they cover only where they are see-through", () => {
    expect(frameFilter(colors.dark.bg.surface)).toBe("none");
    expect(frameFilter(atAlpha(colors.dark.bg.surface, 0.6))).toBe(FRAME_BLUR);
    expect(seeThrough(atAlpha("#123456", 1))).toBe(false);
    expect(atAlpha("#123456", 1)).toBe("#123456");
    expect(atAlpha("#123456", 0.5)).toBe("rgba(18,52,86,0.5)");
  });
});

describe("the choice as kept", () => {
  it("is each in 0 to 1, and a missing or broken one is the default", () => {
    expect(panelChoiceOf(null, null)).toEqual(DEFAULT_PANELS);
    expect(panelChoiceOf(undefined, "x")).toEqual(DEFAULT_PANELS);
    expect(panelChoiceOf(Number.NaN, Number.POSITIVE_INFINITY)).toEqual(DEFAULT_PANELS);
    expect(panelChoiceOf(2, -1)).toEqual({ tint: 1, clear: 0 });
    expect(panelChoiceOf(0.3, 0.7)).toEqual({ tint: 0.3, clear: 0.7 });
  });
});
