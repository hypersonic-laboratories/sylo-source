/**
 * Connectors' Featured cards, drawn in a real browser at every column width from a small phone to a tablet (320 to 430 pt in steps of 10, then 440 and wider) and at the
 * system's text sizes 1.0, 1.3 and 2.0. Each card is built from the very style objects the app ships (./featured-layout.ts, what `FeaturedConnectors` applies) with the words of
 * the three connectors it features (./look). The invariants are the bar for a reported defect (the Slack tile was clipped in Featured at 390):
 *
 *   - every card lies inside its column: not one pt past the right edge, not left of it, and nothing scrolls sideways;
 *   - a card's words are never cut (no ellipsis, no clipped overflow) and the card is tall enough for them; no word breaks inside itself.
 *
 * `CONTROL` draws the strip as it was (cards 156 wide in a row that scrolls sideways, the next one peeking): the browser must find it clipped at 390, or the check
 * above could not have come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the source guard only and says so
 * (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";
import { chrome, measure, REQUIRE, readFileSync } from "../../ui/headlessChrome.ts";
import { lookOf } from "../onboarding/connect/look.ts";
import { FEATURED_GAP, FEATURED_PLATE, featuredLayout, lieAcross, SIDE_BY_SIDE_FROM } from "./featured-layout.ts";

/** The connectors a build features, by the rank their look gives them: the three the page shows. */
const FEATURED = [
  ["google-drive", "Google Drive"],
  ["google-calendar", "Google Calendar"],
  ["slack", "Slack"],
  ["notion", "Notion"],
  ["github", "GitHub"],
] as const;
const CARDS = FEATURED.map(([id, name]) => ({ title: name, line: lookOf(id, name).covers }));

const WIDTHS = [320, 330, 340, 350, 360, 370, 375, 380, 390, 400, 410, 420, 430, 440, 480, 600, 768];
const SCALES = [1, 1.3, 2];
/** Matches `STACK_AT` in ./parts: the text size from which cards stack whatever the width. */
const LARGE_FROM = 1.35;

type Fail = { mode: string; scale: number; width: number; what: string };
type Result = { drawn: number; fails: Fail[] };

function page(mode: "app" | "control"): string {
  const data = {
    mode,
    cards: CARDS,
    widths: WIDTHS,
    scales: SCALES,
    layout: featuredLayout,
    gap: FEATURED_GAP,
    plate: FEATURED_PLATE,
    across: Object.fromEntries(WIDTHS.flatMap((w) => SCALES.map((s) => [`${w}:${s}`, lieAcross(w, s >= LARGE_FROM)]))),
  };
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block;overflow-wrap:normal}
</style><body><script>
const data = ${JSON.stringify(data)};
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const css = (s = {}) => Object.entries(s).map(([k, v]) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k)).join(";");
const div = (style, role) => { const e = document.createElement("div"); e.style.cssText = css(style); if (role) e.dataset.role = role; return e; };
const text = (s, font, weight, scale, role) => {
  const e = document.createElement("span"); e.className = "t"; e.dataset.role = role; e.textContent = s;
  e.style.cssText = "font-size:" + font * scale + "px;line-height:" + Math.round(font * 1.3 * scale) + "px;font-weight:" + weight + ";flex-shrink:1;min-width:0";
  return e;
};
const card = (c, scale, across, fixed) => {
  const L = data.layout;
  const hit = div(fixed ? { width: fixed } : across ? L.equal : {}, "hit");
  const face = div({ ...L.card, ...(across ? L.cardAcross : L.cardLine), borderRadius: 16, background: "#eee" }, "card");
  if (!fixed) face.style.flex = across ? "1" : "none";
  face.append(div({ width: data.plate, height: data.plate, borderRadius: 11, background: "#bbb", flexShrink: 0 }, "plate"));
  const words = div(L.words, "words");
  words.append(text(c.title, 15, 600, scale, "title"), text(c.line, 13, 400, scale, "line"));
  face.append(words); hit.append(face);
  return hit;
};
const fails = []; let drawn = 0;
for (const scale of data.scales) for (const width of data.widths) {
  const across = data.across[width + ":" + scale];
  const screen = div({ width }, "screen"); screen.style.marginBottom = "8px";
  const column = div({}, "column");
  let rail = column;
  if (data.mode === "control") {
    // the strip as it was: cards 156 wide (232 at large text) in a row that scrolls sideways, the next one peeking
    const big = scale >= ${LARGE_FROM};
    rail = div({ flexDirection: "row", gap: data.gap, alignItems: "stretch" }, "rail"); rail.style.overflowX = "auto";
    for (const c of data.cards.slice(0, 3)) rail.append(card(c, scale, false, big ? 232 : 156));
    column.append(rail);
  } else {
    const row = div(across ? data.layout.together : data.layout.stacked, "row");
    for (const c of data.cards.slice(0, 3)) row.append(card(c, scale, across));
    column.append(row);
  }
  screen.append(column); document.body.append(screen); drawn++;
  const edge = screen.getBoundingClientRect();
  const fail = (what) => fails.push({ mode: data.mode, scale, width, what });
  for (const el of screen.querySelectorAll("[data-role]")) {
    const r = el.getBoundingClientRect(); const role = el.dataset.role;
    if (role !== "rail" && r.right > edge.right + 0.5) fail(role + " runs " + Math.round(r.right - edge.right) + "px past the column's edge");
    if (r.left < edge.left - 0.5) fail(role + " starts left of the column");
    if (role === "rail" && el.scrollWidth > el.clientWidth + 1) fail("the strip scrolls sideways: a card is cut at the edge");
    if (role === "card") {
      const w = el.querySelector('[data-role="words"]').getBoundingClientRect();
      if (w.bottom > r.bottom + 0.5) fail("a card is shorter than its words");
      if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) fail("a card clips what is in it");
    }
    if (role === "title" || role === "line") {
      if (el.scrollWidth > el.clientWidth + 1) fail("the " + role + " is cut: " + el.textContent);
      const probe = document.createElement("span"); probe.className = "t"; probe.style.cssText = el.style.cssText + ";white-space:nowrap;position:absolute;visibility:hidden";
      for (const word of el.textContent.split(" ")) { probe.textContent = word; document.body.append(probe); const ww = probe.getBoundingClientRect().width; probe.remove(); if (ww > r.width + 1) fail("a word is broken inside itself: " + word); }
    }
  }
  screen.remove();
}
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify({ drawn, fails }); document.body.append(o);
</script>`;
}

const run = (mode: "app" | "control") => (chrome ? (measure(chrome, page(mode), 800, 600) as Result | null) : null);

describe("Featured cards, in a real browser, from 320 to 768 pt at 1.0, 1.3 and 2.0", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("draws every card whole and inside its column, with nothing to scroll sideways", () => {
    const result = run("app");
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("featured.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBe(WIDTHS.length * SCALES.length);
    expect(result.fails.slice(0, 12)).toEqual([]);
  });

  it("finds the strip as it was clipped at 390 (the check can come back different)", () => {
    const result = run("control");
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const at390 = result.fails.filter((f) => f.width === 390 && f.scale === 1);
    expect(at390.length, "the old strip should be cut at the edge at 390").toBeGreaterThan(0);
  });
});

describe("the cards stack under the side-by-side width and at large text", () => {
  it("shares a row from 440 pt only, and never at large text", () => {
    for (const w of WIDTHS) {
      expect(lieAcross(w, false), `${w} pt`).toBe(w >= SIDE_BY_SIDE_FROM);
      expect(lieAcross(w, true), `${w} pt at large text`).toBe(false);
    }
  });
});

describe("FeaturedConnectors applies the shared layout", () => {
  const source = readFileSync(new URL("./FeaturedConnectors.tsx", import.meta.url), "utf8");
  it("is built from the layout the drawing above uses, and does not scroll sideways", () => {
    expect(source).toContain("featuredLayout.stacked");
    expect(source).toContain("featuredLayout.words");
    expect(source).toContain("lieAcross(");
    expect(source).not.toMatch(/ScrollView/);
    expect(source).not.toMatch(/numberOfLines/);
  });
});
