// A layer that floats over the page on the Sylo sky (Settings' card, a menu, a dialog, search, a sheet, a toast) has its own solid ground, so the page
// under it never shows through, and its words read on that ground at every hour.
import { describe, expect, it } from "vitest";

import { parseColor } from "./color";
import type { SkyTone } from "./sky";
import { skyColors, skyFloatColors } from "./sky-theme";
import { colors } from "./tokens";

const TONES: readonly SkyTone[] = ["ink", "dusk", "night"];
const scheme = (tone: SkyTone) => colors[tone === "ink" ? "light" : "dark"];

/** WCAG relative luminance of an opaque colour. */
function luminance([r, g, b]: readonly number[]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}

/** A colour with alpha laid over an opaque ground. */
function over(color: string, ground: string): number[] {
  const c = parseColor(color);
  const g = parseColor(ground).rgb;
  return c.rgb.map((x, i) => x * c.a + g[i]! * (1 - c.a));
}

function contrast(text: string, ground: string): number {
  const a = luminance(over(text, ground));
  const b = luminance(parseColor(ground).rgb);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("a floating layer on the Sylo sky", () => {
  it.each(TONES)("stands on solid grounds, never the clear page the sky's own colours give (%s)", (tone) => {
    const page = skyColors(scheme(tone), tone).bg;
    const float = skyFloatColors(scheme(tone), tone).bg;
    // the page is clear over the sky: that is what made Settings' card see-through
    expect(page.grouped).toBe("transparent");
    for (const key of ["canvas", "grouped", "surface", "surfaceRaised", "sheet", "sheetWell", "sunken", "muted"] as const) {
      expect(parseColor(float[key]).a, `${tone} ${key}`).toBe(1);
    }
    // a frosted shape inside it (a menu's card, a close button) is nearly solid too
    expect(parseColor(float.chrome).a).toBeGreaterThanOrEqual(0.9);
  });

  it.each(TONES)("reads: its words hold 4.5:1 on every ground a row sits on, and the quietest word 3:1 (%s)", (tone) => {
    const c = skyFloatColors(scheme(tone), tone);
    for (const ground of [c.bg.canvas, c.bg.grouped, c.bg.surface, c.bg.surfaceRaised, c.bg.sheet]) {
      expect(contrast(c.text.primary, ground), `${tone} primary on ${ground}`).toBeGreaterThanOrEqual(7);
      expect(contrast(c.text.secondary, ground), `${tone} secondary on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.text.tertiary, ground), `${tone} tertiary on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(TONES)("keeps a row apart from the card it sits on (%s)", (tone) => {
    const { bg } = skyFloatColors(scheme(tone), tone);
    // the Settings card's ground and its rows: a visible step, as the flat themes' grouped and surface are
    expect(contrast(bg.surface, bg.grouped)).toBeGreaterThan(1.05);
  });

  it("dims the page under it in the hour's own tint, lighter by day than at night", () => {
    const day = parseColor(skyColors(colors.light, "ink").bg.scrim);
    const night = parseColor(skyColors(colors.dark, "night").bg.scrim);
    expect(day.a).toBeLessThan(night.a);
    // a blue dim, not the flat themes' near black, so a bright sky dims to a soft blue rather than a slate grey
    expect(day.rgb[2]).toBeGreaterThan(day.rgb[0]!);
  });

  it("lifts coloured words (a link, Tasks' Now and To Do, a warning) so they read on a rose or violet sky", () => {
    // golden hour's middle and dusk's: the sky behind Tasks' heads on a phone. On the palest band even white is about 3:1, so a coloured word
    // keeps most of white's contrast there (it was about half), and reads at 4.5:1 where the sky is deeper
    const c = skyColors(colors.dark, "dusk");
    for (const sky of ["#a289b8", "#8a6fa8", "#5a4f93"]) {
      for (const word of [c.accent.text, c.status.successText, c.status.warningText, c.status.dangerText]) {
        expect(contrast(word, sky) / contrast("#FFFFFF", sky), `${word} on ${sky}`).toBeGreaterThanOrEqual(0.62);
      }
    }
    for (const word of [c.accent.text, c.status.successText, c.status.warningText, c.status.dangerText]) {
      expect(contrast(word, "#5a4f93"), word).toBeGreaterThanOrEqual(4.5);
    }
  });
});
