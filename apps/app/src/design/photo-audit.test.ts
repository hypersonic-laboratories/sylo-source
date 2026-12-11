import { describe, expect, it } from "vitest";

import { hardestGround, type Look, type Strictness, TARGETS, WORDS } from "./backdrop/derive";
import { contrastOf, luminanceOf, over } from "./backdrop/luma";
import type { Pixels } from "./backdrop/measure";
import { PICTURES, randomPicture } from "./backdrop/pictures";
import { plan } from "./backdrop/plan";
import { softened, tinted, veil } from "./backdrop/treat";
import { parseColor } from "./color";
import { photoColors } from "./sky-theme";
import { type Colors, colors } from "./tokens";

// The audit of real screens over a person's picture, as a test. It was run by hand in a browser on 2026-11-26 (every text node's colour against the
// pixels behind it) and found two colours the floors had not been worked out for: a link at 3.7:1 and a see-through chosen chip. The floors are
// planned for the page's three word tones (./backdrop/derive.ts `WORDS`); this holds EVERY colour of word the clear page draws to them, so a new token
// or a changed one cannot slip under a picture unread.

const TONE = { dark: "night", light: "ink" } as const;
const LOOKS: readonly Look[] = ["dark", "light"];

/** The colours of word drawn straight on the clear page, with the place in `TARGETS` each is held to: the main words, then every softer or coloured one. */
function pageWords(c: Colors): readonly (readonly [name: string, color: string, target: 0 | 1 | 2])[] {
  return [
    ["text.primary", c.text.primary, 0],
    ["text.secondary", c.text.secondary, 1],
    ["text.tertiary", c.text.tertiary, 2],
    ["text.link", c.text.link, 1],
    ["accent.text", c.accent.text, 1],
    ["status.successText", c.status.successText, 1],
    ["status.warningText", c.status.warningText, 1],
    ["status.dangerText", c.status.dangerText, 1],
  ];
}

/** A word's contrast over an opaque ground, the word laid over it first where it is see-through. */
function ratio(word: string, ground: readonly [number, number, number]): number {
  const { rgb, a } = parseColor(word);
  const seen = over([rgb[0], rgb[1], rgb[2]], a, ground);
  return contrastOf(luminanceOf(seen[0], seen[1], seen[2]), luminanceOf(ground[0], ground[1], ground[2]));
}

/** The colour of a treated picture's hardest patch for `look`: the one the floors are measured at (the 2nd percentile from its hard end). */
function hardestPatch(px: Pixels, look: Look): [number, number, number] {
  const page = look === "dark" ? 0 : 255;
  const patches: { l: number; c: [number, number, number] }[] = [];
  for (let i = 0; i < px.width * px.height; i++) {
    const alpha = (px.data[i * 4 + 3] ?? 255) / 255;
    const c = [0, 1, 2].map((k) => (px.data[i * 4 + k] ?? 0) * alpha + page * (1 - alpha)) as [number, number, number];
    patches.push({ l: luminanceOf(c[0], c[1], c[2]), c });
  }
  patches.sort((a, z) => a.l - z.l);
  const cut = Math.round(0.02 * (patches.length - 1));
  return (look === "dark" ? patches[patches.length - 1 - cut] : patches[cut])?.c ?? [page, page, page];
}

describe("the page's words over a person's picture", () => {
  it("the three tones the floors are planned for are the theme's own", () => {
    for (const look of LOOKS) {
      const c = photoColors(colors[look], TONE[look]);
      expect([c.text.primary, c.text.secondary, c.text.tertiary], look).toEqual([...WORDS[look]]);
    }
  });

  it("every colour of word on the clear page reaches its target over every ground the floors leave", () => {
    const short: string[] = [];
    for (const look of LOOKS) {
      const c = photoColors(colors[look], TONE[look]);
      const hardest = hardestGround(look);
      // from the page's own end (black under a dimmed picture, white under a lightened one) to the hardest ground
      const [from, to] = look === "dark" ? [0, hardest] : [hardest, 255];
      for (const [name, color, target] of pageWords(c)) {
        let least = Number.POSITIVE_INFINITY;
        for (let grey = from; grey <= to; grey += 0.5) least = Math.min(least, ratio(color, [grey, grey, grey]));
        least = Math.min(least, ratio(color, [hardest, hardest, hardest]));
        // a thousandth off the bare figure is the search's own step, not a colour that is short
        if (least < TARGETS.normal[target] - 0.005) short.push(`${look} ${name} ${color}: ${least.toFixed(2)} of ${TARGETS.normal[target]}`);
      }
    }
    expect(short).toEqual([]);
  });

  it("a coloured word keeps its own hue: it is moved, never replaced by the page's main colour", () => {
    for (const look of LOOKS) {
      const c = photoColors(colors[look], TONE[look]);
      for (const color of [c.text.link, c.accent.text, c.status.successText, c.status.warningText, c.status.dangerText]) {
        const { rgb } = parseColor(color);
        expect(Math.max(...rgb) - Math.min(...rgb), `${look} ${color}`).toBeGreaterThan(24);
      }
    }
  });

  /** Every word over the hardest patch of one treated picture, in its real colours; what is short, named. */
  function audit(name: string, px: Pixels, strict: Strictness, opts: Parameters<typeof plan>[1] = {}): string[] {
    const short: string[] = [];
    const p = plan(px, { ...opts, strict });
    const soft = softened(tinted(px, opts.tint ?? null), p.dark.blur);
    for (const look of LOOKS) {
      const treatment = look === "dark" ? p.dark : p.light;
      if (treatment === null) continue;
      const c = photoColors(colors[look], TONE[look]);
      // as it is drawn: the tinted, softened picture under its veil
      const ground = hardestPatch(veil(soft, treatment.dim, look), look);
      for (const [word, color, target] of pageWords(c)) {
        // the three planned tones are held to the device's strictness; a coloured word to the plain figure, which it only passes further when the veil is stronger
        const want = target === 1 && word !== "text.secondary" ? TARGETS.normal[1] : TARGETS[strict][target];
        // 0.97: a coloured ground lifts a see-through word a little differently from the grey the floors are measured as (the same allowance as ./backdrop/backdrop.test.ts)
        const got = ratio(color, ground);
        if (got < want * 0.97) short.push(`${name} ${look} ${strict} ${word}: ${got.toFixed(2)} of ${want}`);
      }
    }
    return short;
  }

  it("over each test picture, in its real colours, at both strictnesses", () => {
    const short: string[] = [];
    for (const [name, px] of Object.entries(PICTURES)) {
      short.push(...audit(name, px, "normal"), ...audit(name, px, "more"));
    }
    expect(short).toEqual([]);
  });

  it("over 200 random pictures, each with a random tint and softening; a failure names its seed", () => {
    const short: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const tint =
        seed % 3 === 0 ? { color: ["#FF2D55", "#0A84FF", "#FFD60A", "#FFFFFF", "#101014"][seed % 5] ?? "#FFFFFF", strength: ((seed * 7) % 36) / 100 } : null;
      short.push(...audit(`seed ${seed}`, randomPicture(seed), seed % 4 === 0 ? "more" : "normal", { tint, blur: ((seed * 13) % 45) / 1000 }));
    }
    expect(short).toEqual([]);
  }, 240_000);
});
