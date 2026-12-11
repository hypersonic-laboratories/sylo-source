import { describe, expect, it } from "vitest";
import { expectHeaderFade } from "../../ui/edgeFade.guard.ts";
import { alphaAtPoints, BELOW_STRIP, drawnStops, FADE_CURVE, hasStatusBar, heldStrip } from "../../ui/edgeFadeCurve.ts";
import { readFileSync } from "../../ui/headlessChrome";
import { BUST_PT, headerGeometry } from "./avatar-size";
import {
  BAR_FOOT,
  DEFAULT_HANG,
  EDGE_MIN,
  expectedHeaderFoot,
  fadeHeight,
  headerFoot,
  pillHang,
  REST_CLEAR,
  restGap,
  restingTop,
  stripHeight,
  TOP_GAP,
} from "./top-edge";

const HIT = 44;
/** ChatHeader's TOP_PAD: 2 on a phone (the safe area already clears the status bar), 14 on the web. */
const PHONE_PAD = 2;
const WEB_PAD = 14;
/** Safe-area tops: an island iPhone, a notch iPhone, an Android status bar, and a window with none (the web). */
const SAFE_TOPS = [62, 59, 47, 24, 0];

describe("Chat's top edge", () => {
  it("is the status bar's strip until the header is measured, never thinner than EDGE_MIN, and floors a fractional safe area", () => {
    for (const safe of [62, 59, 47, 24]) expect(stripHeight(safe)).toBe(safe);
    expect(stripHeight(0)).toBe(EDGE_MIN);
    expect(EDGE_MIN).toBeLessThan(WEB_PAD);
    expect(stripHeight(58.67)).toBe(58);
  });

  it("never reaches the header's controls before the header is measured, whatever the avatar's size", () => {
    for (const safe of SAFE_TOPS) {
      const pad = safe === 0 ? WEB_PAD : PHONE_PAD;
      for (const id of ["small", "medium", "large", "xlarge", "hidden"] as const) {
        const g = headerGeometry(id, HIT);
        expect(stripHeight(safe)).toBeLessThanOrEqual(safe + pad + Math.min(g.buttonTop, 0));
      }
    }
    expect(BUST_PT.xlarge).toBeGreaterThan(0);
  });
});

/** The status line's height at the default text size (caption's 16 pt line) and at the 1.3x cap chrome stops at (ChatHeader's CHROME_CAP). */
const LINE_DEFAULT = 16;
const LINE_CAPPED = Math.ceil(LINE_DEFAULT * 1.3);
const LINES = [0, 12, LINE_DEFAULT, 20, LINE_CAPPED, 30, 60];
const BARS = [88, 120, 150.5];

describe("the header's fade (no blur, one smooth gradient to the page's colour)", () => {
  it("is the strip until the header has been measured, and when its foot is no lower than the strip", () => {
    for (const safe of SAFE_TOPS) {
      expect(fadeHeight(safe)).toBe(stripHeight(safe));
      expect(fadeHeight(safe, 0)).toBe(stripHeight(safe));
      expect(fadeHeight(safe, stripHeight(safe))).toBe(stripHeight(safe));
    }
  });

  it("once measured: a window with no status bar is covered down to REST_CLEAR below the open pill's foot; a phone's fade is the status bar's and a short way under it", () => {
    for (const safe of [62, 47, 24, 0]) {
      for (const bar of BARS) {
        for (const line of LINES) {
          const foot = safe + bar + pillHang(line);
          expect(fadeHeight(safe, foot)).toBe(hasStatusBar(safe) ? safe + BELOW_STRIP : Math.ceil(foot) + REST_CLEAR);
        }
      }
    }
  });

  it("ends at the page's colour exactly: nothing over the first resting message, whatever the bar or the status line", () => {
    for (const line of LINES) {
      const hang = line > 0 ? pillHang(line) : DEFAULT_HANG;
      for (const safe of SAFE_TOPS) {
        for (const bar of BARS) {
          const foot = safe + headerFoot(bar, hang);
          const h = fadeHeight(safe, foot);
          const stops = drawnStops("top", safe, h);
          expect(alphaAtPoints(h, h, stops)).toBe(0);
          expect(alphaAtPoints(restingTop(foot), h, stops)).toBe(0);
        }
      }
    }
  });

  /** Every height the chat's header fade is drawn at, on every status bar: the pre-measure strip, and the measured header at each bar, status line and text size. */
  function* chatFades(): Generator<[safe: number, height: number, label: string]> {
    for (const safe of SAFE_TOPS) {
      yield [safe, stripHeight(safe), "before the header is measured"];
      for (const bar of BARS) {
        for (const line of LINES) yield [safe, fadeHeight(safe, safe + bar + pillHang(line)), `bar ${bar}, status line ${line}`];
      }
    }
  }

  it("is, as drawn on a phone and on the web (the stops EdgeFade hands its gradient, for the status bar and height ChatHeader gives it), the page's colour whole (alpha 1) held over the status bar only, then easing down: monotone, no plateau below the strip, no band, smooth at every point", () => {
    let seen = 0;
    for (const [safe, h, label] of chatFades()) {
      expectHeaderFade(safe, h, `chat ${label}`);
      seen += 1;
    }
    expect(seen).toBeGreaterThan(100);
  });

  it("draws the stops of the status bar it is given: the hold is the part of the strip the clock sits in, and the top of the fade is the page's colour whole with or without one", () => {
    for (const safe of [62, 59, 47, 24]) {
      const h = fadeHeight(safe, safe + BARS[1] + pillHang(LINE_DEFAULT));
      const stops = drawnStops("top", heldStrip(safe), h);
      // the held strip is the flat part: the first stop below 1 comes at its foot (the ramp's first fine step follows it)
      expect(stops.findIndex((s) => s.alpha < FADE_CURVE[0].alpha)).toBe(2);
      expect(stops[1].at * h).toBeCloseTo(heldStrip(safe), 6);
    }
    expect(drawnStops("top", 0, 160)[0]).toEqual({ at: 0, alpha: FADE_CURVE[0].alpha });
  });

  it("on a window with no status bar leaves what is behind the bust, the pill and the buttons at most half in view where the bust sits", () => {
    for (const safe of SAFE_TOPS.filter((s) => !hasStatusBar(s))) {
      for (const bar of BARS) {
        const h = fadeHeight(safe, safe + bar);
        // the buttons are level with the bust's centre, about a third of the way down the bar
        expect(1 - alphaAtPoints(safe + bar * 0.3, h, drawnStops("top", heldStrip(safe), h)), `safe ${safe}, bar ${bar}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("on a phone fades at the status bar, not under the header: nothing reads under the clock, a line is coming back by the strip's foot, and is whole a short way under it", () => {
    for (const safe of SAFE_TOPS.filter(hasStatusBar)) {
      for (const bar of BARS) {
        const h = fadeHeight(safe, safe + bar);
        const stops = drawnStops("top", heldStrip(safe), h);
        const shows = (y: number) => 1 - alphaAtPoints(y, h, stops);
        // the clock and the indicators sit in the strip's upper part: the page's colour whole over it
        expect(shows(safe * 0.5), `safe ${safe}`).toBe(0);
        // by the strip's foot a line is on its way back, half way under it it is more in view than not, and it is whole BELOW_STRIP under it: under the bust,
        // the name and the buttons it is read as it is
        expect(shows(safe), `safe ${safe}`).toBeGreaterThanOrEqual(0.4);
        expect(shows(safe + BELOW_STRIP / 2), `safe ${safe}`).toBeGreaterThanOrEqual(0.7);
        // and the whole fade is over before a header button begins (the owner, the same day: "header still fades too low")
        expect(BELOW_STRIP).toBeLessThanOrEqual(12);
        expect(shows(safe + BELOW_STRIP), `safe ${safe}`).toBe(1);
        expect(shows(safe + bar * 0.5), `safe ${safe}, bar ${bar}`).toBe(1);
      }
    }
  });

  it("is the same whether the pill is at rest or at work: the foot already holds the status line's room", () => {
    const foot = 118;
    expect(fadeHeight(0, foot)).toBe(foot + REST_CLEAR);
  });
});

describe("the list's top room", () => {
  it("is the header's height plus the gap, so the first message rests below the header", () => {
    for (const h of [0, 120, 163.5, 200]) {
      expect(restingTop(h)).toBe(h + TOP_GAP);
      expect(restingTop(h)).toBeGreaterThan(h);
    }
  });
});

describe("the header's real foot: the status line hanging from the pill", () => {
  it("hangs by the line's height less the bar's own foot, and is nothing until the line is measured", () => {
    expect(pillHang(LINE_DEFAULT)).toBe(LINE_DEFAULT - BAR_FOOT);
    expect(DEFAULT_HANG).toBe(pillHang(LINE_DEFAULT));
    expect(pillHang(0)).toBe(0);
    expect(pillHang(BAR_FOOT - 1)).toBe(0);
  });

  it("keeps the first resting message REST_CLEAR below the open pill's foot at every text size the chrome allows, idle or working", () => {
    for (const line of LINES) {
      const hang = pillHang(line);
      for (const bar of BARS) {
        const pillFoot = bar + hang;
        const firstLine = restingTop(headerFoot(bar, hang));
        expect(firstLine - pillFoot).toBeGreaterThanOrEqual(REST_CLEAR);
        // and never lower than it has to be
        expect(firstLine).toBe(bar + Math.max(TOP_GAP, hang + REST_CLEAR));
        // the idle pill's foot is the bar's own, BAR_FOOT higher: more air still
        expect(firstLine - (bar - BAR_FOOT)).toBeGreaterThan(firstLine - pillFoot);
      }
    }
  });

  it("does not depend on whether the pill is open: the room is for the open pill (a turn starting never moves the messages)", () => {
    const hang = pillHang(LINE_DEFAULT);
    expect(restGap(hang)).toBe(hang + REST_CLEAR);
    for (const bar of BARS) expect(headerFoot(bar, hang)).toBe(bar + hang + REST_CLEAR - TOP_GAP);
  });
});

describe("a home Sylo's header is a cloud Sylo's", () => {
  it("ChatHeader sizes the fade and the transcript's top room from the bar and the pill's hang alone, with nothing under the pill", () => {
    const src = readFileSync(new URL("./ChatHeader.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/fadeHeight\(insets\.top, barH > 0 \? barH \+ pillHang\(hang\) : 0\)/);
    expect(src).toMatch(/headerFoot\(box\.height, hang\)/);
    expect(src).not.toMatch(/HomeLine|withCapsule|capsuleH/);
  });

  describe("the header's foot before it is measured", () => {
    it("is the foot ChatHeader reports for an idle bar: a window 860 tall draws 138, one 844 tall 136 (measured in the browser)", () => {
      expect(expectedHeaderFoot(0, WEB_PAD, headerGeometry("xlarge", HIT, 860))).toBe(138);
      expect(expectedHeaderFoot(0, WEB_PAD, headerGeometry("xlarge", HIT, 844))).toBe(136);
      expect(expectedHeaderFoot(0, WEB_PAD, headerGeometry("xlarge", HIT, 800))).toBe(132);
    });

    it("adds the safe area and follows the avatar's size, and a hidden bust is the pill's row alone", () => {
      const geo = headerGeometry("xlarge", HIT, 844);
      expect(expectedHeaderFoot(59, PHONE_PAD, geo) - expectedHeaderFoot(0, PHONE_PAD, geo)).toBe(59);
      expect(expectedHeaderFoot(0, WEB_PAD, headerGeometry("small", HIT, 800))).toBeLessThan(
        expectedHeaderFoot(0, WEB_PAD, headerGeometry("xlarge", HIT, 800)),
      );
      // ChatHeader reports 70 for a hidden bust on the web: 14 above, the pill as tall as the 44 pt buttons it shares a row with, the bar's 6 foot, and the hanging line's 6 (the buttons float over it)
      expect(expectedHeaderFoot(0, WEB_PAD, headerGeometry("hidden", HIT))).toBe(70);
    });

    it("is what Chat's header state starts from, not a number guessed apart from the header: a bar measured later moves nothing", () => {
      const src = readFileSync(new URL("../../app/(app)/chat/index.tsx", import.meta.url), "utf8");
      expect(src).toMatch(/useState\(\(\) => expectedHeaderFoot\(insets\.top, TOP_PAD, headerGeo\)\)/);
      expect(src).not.toMatch(/useState\(insets\.top \+ 86\)/);
    });
  });
});
