import { describe, expect, it } from "vitest";

import { AVATAR_SIZES, BASE_SCREEN_H, BUST_PT, headerGeometry, PILL_REST_H } from "../features/chat/avatar-size";
import {
  BAR_FOOT,
  fadeHeight as chatFadeHeight,
  DEFAULT_LINE,
  defaultFadeHeight,
  expectedHeaderFoot,
  pillHang,
  REST_CLEAR,
  TOP_PAD_NATIVE,
  TOP_PAD_WEB,
} from "../features/chat/top-edge";
import { expectHeaderFade } from "../ui/edgeFade.guard";
import { alphaAtPoints, BELOW_STRIP, drawnStops, fadeHeight, hasStatusBar, heldStrip } from "../ui/edgeFadeCurve";
import { FRAME } from "./frame-geometry";
import { SCROLL_RAMP, scrollProgress, TITLE_BELOW, tabFadeHeight, tabHeadFadeHeight, tabHeadRoom } from "./tab-edge";

/** Safe-area tops: an island iPhone, an Android status bar, and a window with none (the web, the desktop apps). */
const SAFE_TOPS = [62, 47, 24, 0];
/** Where each platform puts the title row below the safe area (TabTitle's TITLE_TOP). */
const WEB_TITLE_TOP = FRAME.titleTop;
const NATIVE_TITLE_TOP = 12;

/** ChatHeader's fade for a default header on a window `safeTop` tall at the top, written out from the pieces the header is made of (not from defaultFadeHeight). */
function chatDefaultFade(safeTop: number, topPad: number): number {
  const bust = BUST_PT.xlarge;
  const bar = safeTop + topPad + bust - 6 + 32 + 6;
  return chatFadeHeight(safeTop, bar + pillHang(16));
}

describe("a tab page's header fade is the chat header's", () => {
  it("has one definition of height, from ui/edgeFadeCurve: under the status bar on a phone, REST_CLEAR below a header's foot on a window without one", () => {
    expect(chatFadeHeight).toBe(fadeHeight);
    for (const safe of SAFE_TOPS) expect(fadeHeight(safe, safe + 100)).toBe(hasStatusBar(safe) ? safe + BELOW_STRIP : safe + 100 + REST_CLEAR);
  });

  it("reads the chat's default header from the pieces it is made of", () => {
    const geo = headerGeometry("xlarge", 44);
    expect(geo.bust).toBe(BUST_PT.xlarge);
    expect(geo.tuck).toBe(6);
    expect(PILL_REST_H).toBe(32);
    expect(BAR_FOOT).toBe(6);
    expect(DEFAULT_LINE).toBe(16);
    for (const safe of SAFE_TOPS) {
      expect(defaultFadeHeight(safe, TOP_PAD_WEB)).toBe(chatDefaultFade(safe, TOP_PAD_WEB));
      expect(defaultFadeHeight(safe, TOP_PAD_NATIVE)).toBe(chatDefaultFade(safe, TOP_PAD_NATIVE));
    }
  });

  it("on a window with no status bar (the web, the desktop apps) reaches as far down as the chat's does, not a 20 pt strip", () => {
    const chat = chatDefaultFade(0, TOP_PAD_WEB);
    const tab = tabFadeHeight(0, WEB_TITLE_TOP, true);
    // a rejected version: the web tab fade was the status bar's inset (0) plus 20
    expect(tab).toBeGreaterThan(20);
    expect(tab).toBeGreaterThanOrEqual(chat);
    // and no longer than it needs: a page is not faded deeper than the chat is
    expect(tab).toBe(chat);
  });

  it("is never shorter than the chat's on any platform, whatever the safe area", () => {
    for (const safe of SAFE_TOPS) {
      expect(tabFadeHeight(safe, NATIVE_TITLE_TOP, false)).toBeGreaterThanOrEqual(chatDefaultFade(safe, TOP_PAD_NATIVE));
      expect(tabFadeHeight(safe, WEB_TITLE_TOP, true)).toBeGreaterThanOrEqual(chatDefaultFade(safe, TOP_PAD_WEB));
    }
  });

  it("without a status bar covers the whole title row and a breath under it; on a phone it is the status bar's, and the row's buttons float on the page", () => {
    for (const safe of SAFE_TOPS) {
      for (const [top, web] of [
        [NATIVE_TITLE_TOP, false],
        [WEB_TITLE_TOP, true],
      ] as const) {
        const h = tabFadeHeight(safe, top, web);
        if (hasStatusBar(safe)) expect(h).toBe(safe + BELOW_STRIP);
        else expect(h).toBeGreaterThanOrEqual(safe + top + FRAME.titleRow + REST_CLEAR);
        expect(alphaAtPoints(h, h, drawnStops("top", heldStrip(safe), h))).toBe(0);
      }
    }
  });

  it("is drawn, on every status bar, by the rules of the header fade: a held strip, then a smooth ramp with no plateau, no band and nothing darker than the page", () => {
    for (const safe of SAFE_TOPS) {
      for (const [top, web] of [
        [NATIVE_TITLE_TOP, false],
        [WEB_TITLE_TOP, true],
      ] as const) {
        const h = tabFadeHeight(safe, top, web);
        expectHeaderFade(safe, h, `tab ${web ? "web" : "native"}`);
      }
    }
  });

  it("eases the same curve over that length: the web's first row does not slice", () => {
    const h = tabFadeHeight(0, WEB_TITLE_TOP, true);
    // a row 20 points down is still mostly hidden (the old strip was clear by then), and no 20 points of it change by more than a fifth
    expect(alphaAtPoints(20, h)).toBeGreaterThan(0.5);
    for (let y = 0; y + 20 <= h; y += 4) expect(Math.abs(alphaAtPoints(y, h) - alphaAtPoints(y + 20, h))).toBeLessThanOrEqual(0.25);
  });
});

describe("the fade comes in as the page scrolls under it", () => {
  it("is nothing at rest and when pulled past the top, so the title stands on the page", () => {
    expect(scrollProgress(0)).toBe(0);
    expect(scrollProgress(-40)).toBe(0);
  });

  it("rises smoothly with the scroll and is whole once a title row has gone", () => {
    let last = 0;
    for (let y = 0; y <= SCROLL_RAMP * 2; y += 4) {
      const p = scrollProgress(y);
      expect(p).toBeGreaterThanOrEqual(last);
      last = p;
    }
    expect(scrollProgress(SCROLL_RAMP)).toBe(1);
    expect(scrollProgress(SCROLL_RAMP * 3)).toBe(1);
    expect(SCROLL_RAMP).toBe(FRAME.titleRow);
  });
});

// Every tab's top is Chat's header (nav/TabHeader.tsx), the bust at the size Appearance gives Chat's, over its name pill, never the
// small face of the old row. The page's title stands under the room that header takes, and the fade under it is the chat's own.
describe("a phone's tab header is Chat's header", () => {
  it("takes the room the transcript leaves under Chat's header, at every avatar size and on every screen height", () => {
    for (const { id } of AVATAR_SIZES) {
      for (const h of [BASE_SCREEN_H, 874, 956]) {
        const geo = headerGeometry(id, 44, h);
        for (const pad of [TOP_PAD_NATIVE, TOP_PAD_WEB]) {
          expect(tabHeadRoom(id, h, pad), `${id} ${h}`).toBe(expectedHeaderFoot(0, pad, geo));
          for (const safe of SAFE_TOPS) expect(safe + tabHeadRoom(id, h, pad)).toBe(expectedHeaderFoot(safe, pad, geo));
        }
      }
    }
  });

  it("is taller than the old 56 pt row, by the bust and the pill under it", () => {
    const room = tabHeadRoom("xlarge", BASE_SCREEN_H, TOP_PAD_NATIVE);
    // the bust (80), less the pill's tuck, then the pill, the bar's foot and the open status line's room
    expect(room).toBe(TOP_PAD_NATIVE + BUST_PT.xlarge - 6 + PILL_REST_H + BAR_FOOT + 6);
    expect(room).toBeGreaterThan(NATIVE_TITLE_TOP + FRAME.titleRow);
    // the bust grows with a taller screen, as Chat's does
    expect(tabHeadRoom("xlarge", 956, TOP_PAD_NATIVE)).toBeGreaterThan(room);
  });

  it("fades exactly as the chat does at the default avatar, and past a larger header's foot", () => {
    for (const safe of SAFE_TOPS) {
      for (const [pad, web] of [
        [TOP_PAD_NATIVE, false],
        [TOP_PAD_WEB, true],
      ] as const) {
        expect(tabHeadFadeHeight(safe, tabHeadRoom("xlarge", BASE_SCREEN_H, pad), web)).toBe(chatDefaultFade(safe, pad));
        const big = tabHeadRoom("xlarge", 1000, pad);
        const h = tabHeadFadeHeight(safe, big, web);
        if (hasStatusBar(safe)) expect(h).toBe(safe + BELOW_STRIP);
        else expect(h).toBe(safe + big + REST_CLEAR);
        expectHeaderFade(safe, h, `tab head ${web ? "web" : "native"}`);
      }
    }
    // the title row's fade (a pushed page, a rail's window) keeps the air under its row
    expect(TITLE_BELOW).toBe(8);
  });
});
