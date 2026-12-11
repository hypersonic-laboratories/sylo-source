/**
 * The header fade's visual regression guard. Two halves:
 *
 * 1. Source: nothing on the header's path may blur, on any platform (#1566's Android live blur cost +18% on the streaming p90).
 * 2. A real browser: the fade's own gradient (edgeFadeCurve.ts `drawnStops` through `fadeCss`, the list every platform draws) laid over a fixed transcript (bars of
 *    ink on the page's colour, one every 10 px) is drawn by headless Chrome and read back, for a window with no status bar (the web, the desktop) and for a
 *    phone's (a 47 pt strip held, then the ramp). The luminance of the ink down the fade must match the measured curve (`MEASURED_SHOWS`)
 *    within a tolerance, in dark and in light; the page beside the ink must be the page's colour to the pixel (no band, no tint, nothing darker than the page
 *    at the top); none of the ink shows in the strip (the page's colour to the pixel); and no step may be bigger than the smoothness bound. A band, a blur's tint or a too-dark top fails it.
 *
 * The browser half needs a Chrome (ui/headlessChrome.ts says which, and that it is headless always). A machine with none runs the source and numeric guards
 * only and says so; a runner that has one sets SYLO_REQUIRE_CHROME=1, and then no browser fails the test.
 */
import { describe, expect, it } from "vitest";

import { colors } from "../design/tokens.ts";
import { holdPoints } from "./edgeFade.guard.ts";
import { MEASURED_SHOWS, PHONE_STRIP_SHOWS, SHOWS_OVER_TOLERANCE, SHOWS_UNDER_TOLERANCE } from "./edgeFade.measured.ts";
import { alphaAtPoints, drawnStops, fadeCss, MAX_STEP_PER_PERCENT } from "./edgeFadeCurve.ts";
import { chrome, existsSync, lum, REQUIRE, readFileSync, shoot } from "./headlessChrome.ts";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
/** Code only: comments and strings that explain what is absent may say "blur". */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// The one blur on the path is an iPhone's header (EdgeBlur.ios.tsx, behind EdgeFade's `haze`). Android, the web and the desktop apps
// blur nothing, as before: a live blur cost a streaming reply +27% to +71% on an Android phone (#1566), and iOS composites its own outside the app.
describe("the header's path blurs nothing, but under an iPhone's header", () => {
  const FILES = [
    "EdgeFade.tsx",
    "edgeFadeCurve.ts",
    "../features/chat/ChatHeader.tsx",
    "../features/chat/top-edge.ts",
    "../features/chat/Transcript.tsx",
    "../features/chat/Transcript.web.tsx",
    "../app/(app)/chat/index.tsx",
    "../nav/TabTitle.tsx",
    "../nav/TabHeader.tsx",
    "../nav/TabButtons.tsx",
    "../nav/tab-edge.ts",
    "../nav/useScrollEdge.ts",
    "../features/sylo/YourSyloScreen.tsx",
  ];

  it("has no blur view, no backdrop filter, no blur radius in any file it is drawn from: EdgeFade only names EdgeBlur, whose iPhone twin alone blurs", () => {
    for (const f of FILES) {
      const text = code(src(f));
      expect(text, f).not.toMatch(/expo-blur|BlurView|BlurTarget|backdrop-?filter|backdropFilter|blur\s*\(|blurRadius|blurRamp/i);
      if (f !== "EdgeFade.tsx") expect(text, f).not.toMatch(/EdgeBlur/);
    }
    // what every platform but iOS loads draws nothing
    const plain = code(src("EdgeBlur.tsx"));
    expect(plain).toMatch(/return null;/);
    expect(plain).not.toMatch(/expo-blur|BlurView|backdrop/i);
    // the iPhone's: still blur views under the colour, never one whose opacity moves, and only where the header asks and Reduce Transparency is off
    const ios = code(src("EdgeBlur.ios.tsx"));
    expect(ios).toMatch(/from "expo-blur"/);
    expect(ios).not.toMatch(/Animated|opacity|useAnimatedStyle/);
    const fade = code(src("EdgeFade.tsx"));
    expect(fade).toMatch(/const blurred = haze && Platform\.OS === "ios" && edge === "top" && strip > 0 && height > 0 && !reduce;/);
    expect(fade).toMatch(/\{blurred \? <EdgeBlur height=\{height \+ BLUR_BELOW\} \/> : null\}/);
  });

  it("is drawn by one component for every platform: no native or web twin that could differ, and no blur but the iPhone's", () => {
    for (const twin of [
      "EdgeFade.web.tsx",
      "EdgeFade.android.tsx",
      "EdgeFade.ios.tsx",
      "EdgeFade.native.tsx",
      "EdgeBlur.web.tsx",
      "EdgeBlur.android.tsx",
      "EdgeBlur.native.tsx",
      "blurRamp.ts",
    ]) {
      expect(existsSync(new URL(twin, import.meta.url)), twin).toBe(false);
    }
  });

  it("gives every page that draws its own title one fade, as long as the chat's and scroll-driven: no screen sizes its own, none draws it from the inset", () => {
    // a tab's root draws the fade through TabHeader (with a phone's header row over it); a pushed page draws it bare
    const ROOTS = [
      "../features/feed/FeedScreen.tsx",
      "../features/ideas/IdeasScreen.tsx",
      "../features/library/LibraryScreen.tsx",
      "../features/mepedia/tab/MepediaTab.tsx",
      "../features/things/ThingsScreen.tsx",
      "../features/today/TodayScreen.tsx",
    ];
    for (const f of ROOTS) {
      const text = code(src(f));
      expect(text, f).toMatch(/<TabHeader progress=\{\w+\.progress\}[^>]*\/>/);
      expect(text, f).not.toMatch(/<ScrollEdge\b/);
      expect(text, f).toMatch(/useScrollEdge\(/);
    }
    for (const f of ["../features/mepedia/HistoryScreen.tsx", "../features/mepedia/PageScreen.tsx"]) {
      const text = code(src(f));
      expect(text, f).toMatch(/<ScrollEdge progress=\{\w+\.progress\} \/>/);
      expect(text, f).toMatch(/useScrollEdge\(/);
    }
    // TabHeader hands the page's progress straight to that one fade, and only a page with a strip of its own pinned at the top (`fade`) leaves it out
    const tabHeader = code(src("../nav/TabHeader.tsx"));
    expect(tabHeader).toMatch(/\{fade \? <ScrollEdge progress=\{progress\} color=\{color\} room=\{rail \? undefined : room\} \/> : null\}/);
    expect(tabHeader).toMatch(/fade = true/);
    expect(code(src("../features/mepedia/tab/MepediaTab.tsx"))).toMatch(/<TabHeader progress=\{edge\.progress\} fade=\{!folded\}/);
    const title = code(src("../nav/TabTitle.tsx"));
    expect(title).toMatch(/tabFadeHeight\(/);
    // the old strip: the status bar's inset plus a few points, which is nothing on a window with no status bar
    expect(title).not.toMatch(/insets\.top\s*\+\s*\d+\s*}/);
  });

  it("draws the page's colour over the messages, nothing else: the gradient is built from the theme's canvas", () => {
    const text = code(src("EdgeFade.tsx"));
    expect(text).toMatch(/colors\.bg\.canvas/);
    expect(text).toMatch(/fadeGradient\(/);
    // the stops are the ones the guards read (`drawnStops`), with the status bar's height and the box's own: a component that drew its own list would escape them
    expect(text).toMatch(/drawnStops\(edge, strip, height\)/);
    // a header holds the part of the status bar's strip the clock sits in (edgeFadeCurve `heldStrip`), and eases away from there
    for (const file of ["../features/chat/ChatHeader.tsx", "../nav/TabTitle.tsx"])
      expect(code(src(file)), file).toMatch(/<EdgeFade[^>]*strip=\{heldStrip\(insets\.top\)\}[^>]*height=\{/);
  });
});

/** The fixed transcript: HEIGHT px of header fade over bars of ink, one every PITCH px, on the page's colour. */
const HEADER = 160;
const PITCH = 10;
const BAR = 6;
const INK_X = 100;
const PAGE_X = 20;
const WIDTH = 400;
const HEIGHT = 240;

function page(canvas: string, ink: string, strip: number): string {
  const bars = Array.from({ length: Math.ceil(HEIGHT / PITCH) }, (_, i) => `<i style="top:${i * PITCH + (PITCH - BAR) / 2}px"></i>`).join("");
  return `<!doctype html><meta charset=utf-8><style>
html,body{margin:0;padding:0;background:${canvas};width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}
i{position:absolute;left:${INK_X}px;width:200px;height:${BAR}px;background:${ink}}
b{position:absolute;left:0;top:0;width:${WIDTH}px;height:${HEADER}px;background-image:${fadeCss(canvas, "top", drawnStops("top", strip, HEADER))}}
</style>${bars}<b></b>`;
}

describe("the header fade, drawn by a real browser over a fixed transcript", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  // no status bar (the web, the desktop), an Android phone's 47 pt strip and an island iPhone's 62 pt one, held, then the ramp over the rest
  for (const strip of [0, 47, 62]) {
    for (const scheme of ["dark", "light"] as const) {
      it(`${scheme}, ${strip === 0 ? "no status bar" : `a ${strip} pt status bar`}: the ink's luminance down the fade follows the curve, and the page beside it is the page's colour to the pixel`, () => {
        const canvas = colors[scheme].bg.canvas;
        const ink = scheme === "dark" ? "#F2F2F4" : "#101012";
        const stops = drawnStops("top", strip, HEADER);
        // the strip is held and nothing more: written here, so a hold that grew would draw a slab the pixels below show (and this fails)
        const hold = Math.min(strip, 0.6 * HEADER);
        expect(holdPoints(stops, HEADER)).toBeCloseTo(hold, 1);
        const rest = HEADER - hold;
        const shot = chrome ? shoot(chrome, page(canvas, ink, strip)) : null;
        if (!shot) {
          // no Chrome here, or one that would not draw: the numbers and the source guards above still ran. A runner that has one says so (SYLO_REQUIRE_CHROME=1).
          expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
          console.warn(`edgeFade.render: no browser drew the ${scheme} page; the pixel check was skipped`);
          return;
        }
        const [pr0, pg0, pb0] = shot.at(WIDTH - 10, HEIGHT - 5);
        const pageLum = lum(shot.at(WIDTH - 10, HEIGHT - 5));
        const inkLum = lum(shot.at(INK_X + 100, HEIGHT - PITCH + (PITCH - BAR) / 2 + BAR / 2 - 1));
        // how much of the ink shows on the bar whose centre is at y (0 = the page's colour, 1 = the ink at full)
        const shows = (y: number) => (lum(shot.at(INK_X + 100, y)) - pageLum) / (inkLum - pageLum);
        const centre = (i: number) => i * PITCH + PITCH / 2;
        const bars = Array.from({ length: HEADER / PITCH }, (_, i) => ({ y: centre(i), shows: shows(centre(i)) }));

        // 1. the shape: the curve as drawn, to a browser's rounding
        for (const b of bars) expect(b.shows, `y=${b.y}`).toBeCloseTo(1 - alphaAtPoints(b.y, HEADER, stops), 1);
        // the ink below the fade (the centre of the bar 5 px under it) shows whole
        expect(shows(HEADER + 45)).toBeCloseTo(1, 1);
        // 2. in the strip: none of the ink shows, measured on the screen: the bar's pixels are the page's colour to the pixel (within one level of rounding), not a 4% ghost
        for (const b of bars.filter((x) => x.y <= hold)) expect(b.shows, `strip bar at y=${b.y}`).toBeLessThanOrEqual(PHONE_STRIP_SHOWS + 0.004);
        // every pixel of the strip, ink columns included, is the page's colour (the ink is not readable under the clock, not even faintly)
        for (let y = 0; y < Math.floor(hold); y++) {
          for (const x of [INK_X + 5, INK_X + 100, INK_X + 190]) {
            const [r, g, b] = shot.at(x, y);
            expect(Math.abs(r - pr0) + Math.abs(g - pg0) + Math.abs(b - pb0), `strip pixel ${x},${y}`).toBeLessThanOrEqual(1);
          }
        }
        // 3. measured from the strip's foot: never more of the message in view than measured at the same depth of the ramp, never so little it is a band
        for (const m of MEASURED_SHOWS) {
          const y = Math.min(HEADER, Math.max(0, hold + m.at * rest));
          const s = 1 - alphaAtPoints(y, HEADER, stops);
          const near = bars.reduce((a, b) => (Math.abs(b.y - y) < Math.abs(a.y - y) ? b : a));
          expect(near.shows).toBeLessThanOrEqual(m.shows + SHOWS_OVER_TOLERANCE + 0.05);
          expect(near.shows).toBeGreaterThanOrEqual(m.shows - SHOWS_UNDER_TOLERANCE - 0.05);
          expect(s).toBeLessThanOrEqual(m.shows + SHOWS_OVER_TOLERANCE);
        }
        // 4. smooth and falling below the strip: no band (a flat run), no edge (a step bigger than the bound between neighbouring bars); in the strip, flat is the rule
        for (let i = 1; i < bars.length; i++) {
          const step = bars[i].shows - bars[i - 1].shows;
          const inStrip = bars[i].y <= hold;
          if (inStrip) expect(Math.abs(step), `strip bar ${i}`).toBeLessThanOrEqual(0.03);
          else if (bars[i - 1].y > hold) expect(step, `bar ${i}`).toBeGreaterThan(0);
          else expect(step, `bar ${i}`).toBeGreaterThanOrEqual(-0.03);
          expect(step, `bar ${i}`).toBeLessThanOrEqual(((MAX_STEP_PER_PERCENT * 100) / rest) * PITCH + 0.03);
        }
        // 5. the page beside the ink is the page's colour from the window's top to its foot: no tint, no dark band, nothing darker than the page at the top
        const [pr, pg, pb] = [shot.at(WIDTH - 10, HEIGHT - 5)[0], shot.at(WIDTH - 10, HEIGHT - 5)[1], shot.at(WIDTH - 10, HEIGHT - 5)[2]];
        for (let y = 0; y < HEIGHT; y++) {
          for (const x of [PAGE_X, WIDTH - 20]) {
            const [r, g, b] = shot.at(x, y);
            expect(Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb), `page at ${x},${y}`).toBeLessThanOrEqual(3);
          }
        }
        // the top of the fade is the page's colour over the ink whole: the first bar (5 px down) shows nothing under a status bar, and with none only the ramp's first few percent
        expect(bars[0].shows).toBeLessThanOrEqual(hold >= PITCH ? PHONE_STRIP_SHOWS + 0.004 : 0.06);
      }, 120_000);
    }
  }
});
