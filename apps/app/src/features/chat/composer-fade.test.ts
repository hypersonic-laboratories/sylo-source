import { describe, expect, it } from "vitest";

import { alphaAtPoints, drawnStops, fadeGradient, MAX_STEP_PER_PERCENT } from "../../ui/edgeFadeCurve.ts";
import { readFileSync } from "../../ui/headlessChrome";
import { COMPOSER_CLEAR, COMPOSER_FADE, COMPOSER_TOP_PAD, composerFadeOpacity } from "./composer-fade.ts";
import { ROW_GAP } from "./row-gap.ts";

// No solid band above the capsule and no gradient that tapers off too fast: one long
// soft fade into the content. The numbers below are written here on purpose: raising or shrinking them in composer-fade.ts must turn this red.
const MIN_FADE = 32;
const MAX_FADE = 64;
/** The most of the ramp's top (the content end) and its foot that may be solid page colour, in points: a band is a plateau, and a plateau is what a reader saw. */
const MAX_BAND = 2;

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const code = (file: string) =>
  read(file)
    .split("\n")
    .filter((line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

/** How much of the page's colour covers the message `up` points above the capsule's top, as the composer draws it (EdgeFade, edge "bottom"). */
function covered(up: number): number {
  const height = COMPOSER_FADE;
  // the drawn list runs strong end first; the capsule's edge is the strong end
  return alphaAtPoints(up, height, drawnStops("bottom", 0, height));
}

describe("the composer's fade (no solid band, one long soft gradient)", () => {
  it("is long enough to read as a fade and short enough to leave the messages sharp", () => {
    expect(COMPOSER_FADE).toBeGreaterThanOrEqual(MIN_FADE);
    expect(COMPOSER_FADE).toBeLessThanOrEqual(MAX_FADE);
  });

  it("has no bare page above the capsule: the fade ends on its top edge", () => {
    expect(COMPOSER_TOP_PAD).toBe(0);
  });

  it("rests the last message one message gap above the capsule, the same every time", () => {
    expect(COMPOSER_CLEAR).toBe(ROW_GAP.break);
  });

  it("draws the fade only while content is under it, following the scroll", () => {
    expect(composerFadeOpacity(0), "at rest nothing is thinned").toBe(0);
    expect(composerFadeOpacity(COMPOSER_CLEAR / 2)).toBeCloseTo(0.5);
    expect(composerFadeOpacity(COMPOSER_CLEAR), "content at the capsule's edge: whole").toBe(1);
    expect(composerFadeOpacity(500)).toBe(1);
    expect(composerFadeOpacity(-3)).toBe(0);
  });

  it("is wired to the scroll on both transcripts", () => {
    for (const file of ["./Transcript.tsx", "./Transcript.web.tsx"]) {
      const src = read(file);
      expect(src, file).toMatch(/followFade\(gap\)/);
      expect(src, file).toMatch(/<EdgeFade\s+edge="bottom"[^>]*progress=\{/);
    }
  });

  it("covers the message whole at the capsule's edge and not at all at its top, with no band at either end", () => {
    expect(covered(0)).toBe(1);
    expect(covered(COMPOSER_FADE)).toBe(0);
    // a band: the page's colour whole (or the message untouched) over more than MAX_BAND points
    expect(covered(MAX_BAND), "solid band above the capsule").toBeLessThan(0.995);
    expect(covered(COMPOSER_FADE - MAX_BAND), "the fade starts late").toBeGreaterThan(0.005);
  });

  it("falls steadily and gently: always rising toward the capsule, never steeper than the header's curve", () => {
    let prev = -1;
    for (let up = COMPOSER_FADE; up >= 0; up -= 0.5) {
      expect(covered(up), `at ${up} pt above the capsule`).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = covered(up);
    }
    const stops = drawnStops("bottom", 0, COMPOSER_FADE);
    for (let i = 1; i < stops.length; i++) {
      const perPercent = Math.abs(stops[i].alpha - stops[i - 1].alpha) / ((stops[i].at - stops[i - 1].at) * 100);
      expect(perPercent).toBeLessThanOrEqual(MAX_STEP_PER_PERCENT);
    }
  });

  it("is not a quick taper: a quarter of the way up it still shows half the message, and the last third of the ramp is no solid wall", () => {
    // the old fade was 90% covered 5 pt up and solid after that
    expect(covered(COMPOSER_FADE / 4)).toBeLessThan(0.85);
    expect(covered(COMPOSER_FADE / 2)).toBeLessThan(0.65);
    expect(covered(COMPOSER_FADE / 3)).toBeLessThan(0.8);
    expect(covered(4)).toBeLessThan(0.97);
  });

  it("is drawn as the page's colour only, from clear to whole (the gradient's end stops)", () => {
    const g = fadeGradient("#101010", "bottom", drawnStops("bottom", 0, COMPOSER_FADE));
    expect(g[0].color).toBe("rgba(16,16,16,0)");
    expect(g[g.length - 1].color).toMatch(/^(#101010|rgba\(16,16,16,1\))$/);
  });
});

describe("both transcripts draw it, and nothing else, above the composer", () => {
  for (const file of ["Transcript.tsx", "Transcript.web.tsx"]) {
    it(`${file} uses EdgeFade's bottom edge and draws no gradient of its own`, () => {
      const src = code(file);
      expect(src).toMatch(/<EdgeFade[^>]*edge="bottom"/);
      expect(src).not.toMatch(/LinearGradient/);
      expect(src).not.toMatch(/locations=\{\[0, 0\.45, 1\]\}/);
    });

    it(`${file} sizes the fade and the rest room from composer-fade.ts and puts no padding over the capsule`, () => {
      const src = code(file);
      // the web's ramp is COMPOSER_FADE above the capsule; a phone's is its own, short, and on the iPhone ends under the capsule (`phoneFade`, `composerUnder`)
      expect(src).toMatch(file.endsWith(".web.tsx") ? /height: COMPOSER_FADE/ : /height: phoneFade\(Platform\.OS\)/);
      // the rest room under the last message: native's list padding (and what runs under the capsule), the web's list padding over the dock
      expect(src).toMatch(file.endsWith(".web.tsx") ? /paddingBottom: composerH \+ COMPOSER_CLEAR/ : /roomBelow = COMPOSER_CLEAR \+ under/);
      expect(src).toMatch(/paddingTop: COMPOSER_TOP_PAD/);
      // no padding of its own above the composer (the old `paddingTop: 8`)
      const pad = src.match(/(composerPad|composerDock):\s*\{[^}]*\}/)?.[0] ?? "";
      expect(pad, file).not.toBe("");
      expect(pad, file).not.toMatch(/paddingTop:\s*[1-9]/);
    });
  }
});

// The fade on Android was reported shorter than the web's. Measured on the rendered pixels (a bubble's fill read down the fade, the capsule's top
// edge as zero; web in a headless browser at 2x, Android on an x86_64 emulator at 2.75x): the page's colour covers 90% at 3.4 pt (web) and 3.6 pt (Android)
// above the capsule, 50% at 17.5 and 16.4, 10% at 29.0 and 29.5. One recipe, one length. These bounds are those measurements, written down here.
describe("the fade is one recipe on every platform, and it renders where it was measured", () => {
  it("covers 90% within 5 pt of the capsule, about half at 15 to 19 pt, and is down to 10% by 27 to 33 pt", () => {
    const up = (pt: number) => covered(pt);
    expect(up(5)).toBeGreaterThan(0.85);
    expect(up(3.5)).toBeGreaterThan(0.85);
    expect(up(15)).toBeGreaterThan(0.45);
    expect(up(19)).toBeLessThan(0.55);
    expect(up(27)).toBeGreaterThan(0.1);
    expect(up(33)).toBeLessThan(0.1);
  });

  it("is drawn by one EdgeFade path: the phone and the web take the same stops from drawnStops, with no platform branch around them", () => {
    const src = code("../../ui/EdgeFade.tsx");
    expect(src.match(/fadeGradient\(/g)?.length).toBe(1);
    expect(src.match(/drawnStops\(/g)?.length).toBe(1);
    // the stops line is not inside a Platform.OS condition (the one Platform use is the web's scroll listener)
    const line = src.split("\n").find((l: string) => /fadeGradient\(/.test(l)) ?? "";
    expect(line).not.toMatch(/Platform\.OS/);
    // each transcript sizes its ramp from composer-fade.ts, never a number of its own
    expect(code("Transcript.web.tsx")).toMatch(/height: COMPOSER_FADE/);
    expect(code("Transcript.tsx")).toMatch(/height: phoneFade\(Platform\.OS\)/);
  });
});

describe("a phone's edge at the composer (the fade above the capsule came too early)", () => {
  it("runs the iPhone's transcript on under the capsule's glass, and nowhere else", async () => {
    const { composerUnder, PHONE_UNDER_IOS } = await import("./composer-fade");
    expect(composerUnder("ios")).toBe(PHONE_UNDER_IOS);
    expect(PHONE_UNDER_IOS).toBeGreaterThanOrEqual(16);
    expect(composerUnder("android")).toBe(0);
    expect(composerUnder("web")).toBe(0);
  });

  it("runs it on behind the bottom bar too: the composer's own padding under the capsule is added, so the list reaches the window's foot", async () => {
    const { composerUnder, PHONE_UNDER_IOS } = await import("./composer-fade");
    expect(composerUnder("ios", 83)).toBe(PHONE_UNDER_IOS + 83);
    expect(composerUnder("android", 83)).toBe(0);
    const src = code("Transcript.tsx");
    expect(src).toContain("const dockPad = bottomInset || 12;");
    expect(src).toContain("const under = composerUnder(Platform.OS, dockPad);");
    // the composer's padding and the list's run under it are the one figure
    expect(src).toContain("useComposerPad(dockPad, dockPad - (bottomInset - COMPOSER_GAP))");
  });

  it("leaves the iPhone's messages whole behind the glass: its ramp is the last of what runs under the capsule, and none of it is above the capsule", async () => {
    const { composerUnder, PHONE_FOOT, phoneFade } = await import("./composer-fade");
    expect(phoneFade("ios")).toBe(PHONE_FOOT);
    // the ramp is measured up from the list's end, which is `composerUnder` under the capsule's top: all of it is behind the glass, and most of the glass has whole messages behind it
    expect(PHONE_FOOT).toBeLessThanOrEqual(composerUnder("ios") / 2);
    expect(PHONE_FOOT).toBeGreaterThanOrEqual(8);
  });

  it("starts Android's ramp only a little above the capsule, far later than the web's 36", async () => {
    const { COMPOSER_FADE, PHONE_LEAD, phoneFade } = await import("./composer-fade");
    expect(phoneFade("android")).toBe(PHONE_LEAD);
    expect(PHONE_LEAD).toBeLessThanOrEqual(12);
    expect(PHONE_LEAD).toBeLessThan(COMPOSER_FADE / 3);
  });

  it("keeps the last message resting where it did: the list's own room grows by what runs under the capsule, and the circle stays on the capsule's top", () => {
    const src = code("Transcript.tsx");
    expect(src).toContain("const roomBelow = COMPOSER_CLEAR + under;");
    expect(src).toContain("viewport: { flex: 1, marginBottom: -under }, jump: { bottom: under }");
    // the empty chat stays centred above the composer: its box gives the same room back
    expect(src).toContain("paddingBottom: EMPTY_CLEAR + under }");
  });

  it("draws the fade as the sky itself on the Sylo sky, where the page has no colour of its own", () => {
    expect(code("Transcript.tsx")).toContain("const canvas = sky ? undefined : colors.bg.canvas;");
  });
});
