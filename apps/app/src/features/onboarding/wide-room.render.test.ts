/**
 * A wide step's column between its two WideRooms (./WideRoom, ./wide `roomAbove`), drawn in a real browser with the very style objects the app ships, against
 * the same column centred by WIDE.scroll alone (as it was before the rooms). Window heights from the Mac window's 600 pt minimum to 1200, columns from
 * short to the Kit with its words shown, and the ways a step's scroll is laid out (Join, Keys and the pairing pages; the Kit; Autonomy and Connect; the
 * where pages, whose column sits in a wrapper that grows, so the rooms go inside it):
 *
 *   - wherever the centred column already sat clear of the title row, it sits exactly where it did: no step moves;
 *   - in the Mac window it never rises under the title row (52 pt): on a short window it holds there, and what doesn't fit scrolls, with the step's own
 *     room under its button as before;
 *   - anywhere else (a browser, full screen) nothing changes at all.
 *
 * `CONTROL` puts the where pages' rooms outside their growing wrapper (as a first draft of this did): the wrapper then takes a third of the free height,
 * and the browser must find a column that was clear of the title row moved, or the checks above could not have come back different.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none skips the drawing and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it, vi } from "vitest";

import { TITLE_ROW_H } from "../../nav/title-row.ts";
import { chrome, measure, REQUIRE } from "../../ui/headlessChrome.ts";

vi.mock("react-native", () => ({ Platform: { OS: "web" }, useWindowDimensions: () => ({ width: 1440, height: 900 }) }));
vi.mock("@/design", () => ({ layout: { breakpoints: { medium: 600 } } }));

const { roomAbove, WIDE } = await import("./wide");

type Style = Record<string, string | number>;
const UNITLESS = new Set(["flexGrow", "flexShrink", "opacity", "zIndex"]);
/** A React Native style object as the CSS react-native-web writes for it (the few properties these boxes use). */
function css(style: Style): string {
  return Object.entries(style)
    .map(([k, v]) => {
      if (k === "paddingVertical") return `padding-top:${v}px;padding-bottom:${v}px`;
      const prop = k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      return `${prop}:${typeof v === "number" && !UNITLESS.has(k) ? `${v}px` : v}`;
    })
    .join(";");
}

/** The where pages' wrapper on a wide window (where/parts.tsx `contentWide`, less its gutters): it takes the free height and centres the column in it. */
const WHERE_WRAPPER = { flexGrow: 1, justifyContent: "center" };
/** How a step's scroll content is padded on a wide window (what the browser ends up with: the step's own top padding wins over WIDE.scroll's). */
const PADS = [
  { name: "Join, Keys, pairing", top: 0, bottom: 24, padded: 0, wrapper: null },
  { name: "the Kit", top: 0, bottom: 16, padded: 0, wrapper: null },
  { name: "Autonomy, Connect", top: WIDE.scroll.paddingVertical, bottom: WIDE.scroll.paddingVertical, padded: WIDE.scroll.paddingVertical, wrapper: null },
  {
    name: "the where pages",
    top: WIDE.scroll.paddingVertical,
    bottom: WIDE.scroll.paddingVertical,
    padded: WIDE.scroll.paddingVertical,
    wrapper: WHERE_WRAPPER,
  },
];
const HEIGHTS = Array.from({ length: 16 }, (_, i) => 600 + i * 40);
/** Column heights: short, the where pages, Keys (612), Join's entry (658), the Kit with its words shown (798). */
const COLUMNS = [300, 450, 612, 658, 798];

type Case = { pad: (typeof PADS)[number]; h: number; c: number; least: number; outside?: boolean };
const CASES: Case[] = PADS.flatMap((pad) => HEIGHTS.flatMap((h) => COLUMNS.flatMap((c) => [TITLE_ROW_H, 0].map((least) => ({ pad, h, c, least })))));
const WHERE = PADS[3] as (typeof PADS)[number];
const CONTROL: Case[] = HEIGHTS.flatMap((h) => COLUMNS.map((c) => ({ pad: WHERE, h, c, least: TITLE_ROW_H, outside: true })));

function page(cases: Case[]): string {
  const box = (style: string, kids = "", attrs = "") => `<div ${attrs} style="${style}">${kids}</div>`;
  const scroller = (h: number, content: string) => box(`height:${h}px;overflow:auto;width:300px`, content, 'class="scroller"');
  const content = (pad: Case["pad"], kids: string) => box(`${css(WIDE.scroll)};padding-top:${pad.top}px;padding-bottom:${pad.bottom}px`, kids);
  const column = (c: number) => box(`height:${c}px`, "", 'class="column"');
  const wrap = (pad: Case["pad"], kids: string) => (pad.wrapper ? box(css(pad.wrapper), kids) : kids);
  const cells = cases
    .map(({ pad, h, c, least, outside }) => {
      const above = box(css(roomAbove(least, pad.padded)));
      const below = box(css(WIDE.roomBelow));
      const before = scroller(h, content(pad, wrap(pad, column(c))));
      const after = scroller(h, content(pad, outside ? above + wrap(pad, column(c)) + below : wrap(pad, above + column(c) + below)));
      return box("display:flex;flex-direction:row;gap:8px", before + after, 'class="case"');
    })
    .join("");
  return `<!doctype html><html><head><style>
  /* react-native-web's View: a flex column that doesn't shrink, its box its own size */
  div { display: flex; flex-direction: column; flex-shrink: 0; flex-basis: auto; box-sizing: border-box; min-width: 0; min-height: 0; position: relative; margin: 0; padding: 0; }
  body { margin: 0; }
</style></head><body>${cells}<script>
const out = [...document.querySelectorAll(".case")].map((cell) => [...cell.querySelectorAll(".scroller")].map((s) => {
  const col = s.querySelector(".column").getBoundingClientRect();
  const top = col.top - s.getBoundingClientRect().top;
  return { top, scroll: s.scrollHeight, below: s.scrollHeight - top - col.height };
}));
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify(out); document.body.append(o);
</script></body></html>`;
}

type Drawn = { top: number; scroll: number; below: number };
const draw = (cases: Case[]) => (chrome ? (measure(chrome, page(cases), 800, 600) as [Drawn, Drawn][] | null) : null);
const drawn = draw(CASES);
const each = (check: (k: Case, before: Drawn, after: Drawn) => void) => {
  if (!drawn) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
    console.warn("wide-room.render: no browser ran the page; the real-layout check was skipped");
    return;
  }
  expect(drawn.length).toBe(CASES.length);
  CASES.forEach((k, i) => {
    const [before, after] = drawn[i] as [Drawn, Drawn];
    check(k, before, after);
  });
};
const label = (k: Case) => `${k.pad.name}, ${k.h} pt window, ${k.c} pt column, ${k.least ? "Mac window" : "browser"}`;

describe("roomAbove", () => {
  it("keeps the least room from the top, less what the scroll keeps already, and never asks for less than none", () => {
    expect(roomAbove(52, 0)).toEqual({ flexGrow: 1, minHeight: 52 });
    expect(roomAbove(52, 24)).toEqual({ flexGrow: 1, minHeight: 28 });
    expect(roomAbove(0, 24)).toEqual({ flexGrow: 1, minHeight: 0 });
  });
});

describe("a wide step's column between its rooms, in a real browser", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("sits exactly where WIDE.scroll centred it wherever that was clear of the title row, and changes nothing at all outside the Mac window", () => {
    each((k, before, after) => {
      if (k.least === 0 || before.top >= k.least) {
        expect(Math.abs(after.top - before.top), label(k)).toBeLessThan(0.5);
        expect(after.scroll, label(k)).toBe(before.scroll);
      }
    });
  });

  it("never rises under the Mac window's title row: a short window holds it there and scrolls the rest, with the step's own room under it", () => {
    each((k, before, after) => {
      if (k.least === 0) return;
      expect(after.top, label(k)).toBeGreaterThanOrEqual(TITLE_ROW_H - 0.5);
      if (before.top < k.least) {
        expect(Math.abs(after.top - TITLE_ROW_H), label(k)).toBeLessThan(0.5);
        const fits = TITLE_ROW_H + k.c + k.pad.bottom <= k.h;
        expect(after.scroll, label(k)).toBe(fits ? k.h : TITLE_ROW_H + k.c + k.pad.bottom);
        if (!fits) expect(Math.abs(after.below - k.pad.bottom), label(k)).toBeLessThan(0.5);
      }
    });
  });

  it("finds columns that rose under the title row before (the check can come back different)", () => {
    each(() => {});
    if (!drawn) return;
    const under = CASES.filter((k, i) => k.least > 0 && (drawn[i] as [Drawn, Drawn])[0].top < TITLE_ROW_H);
    expect(under.length).toBeGreaterThan(0);
    expect(
      under.some((k) => k.h === 600 && k.c === 658 && k.pad.bottom === 24),
      "Join at the Mac window's 600 pt",
    ).toBe(true);
  });

  it("finds the where pages moved with their rooms outside the wrapper that grows (CONTROL)", () => {
    const control = draw(CONTROL);
    if (!control) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const moved = CONTROL.filter((_, i) => {
      const [before, after] = control[i] as [Drawn, Drawn];
      return before.top >= TITLE_ROW_H && Math.abs(after.top - before.top) >= 0.5;
    });
    expect(moved.length, "a column clear of the title row should move when the wrapper takes a third of the room").toBeGreaterThan(0);
  });
});
