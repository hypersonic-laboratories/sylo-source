/**
 * The header's bar drawn in a real browser at the widths of a small phone to a desktop window, 260 pt included (a 390 pt phone at 150% zoom): from the
 * very `barFit` the header applies (./header-circles.ts) with the sizes the header uses (44 pt circles, an 80 pt bust, a name pill of 14 pt padding
 * that cuts a long status with an ellipsis, and shows no words where its room is less than its padding). The owner's bar:
 *
 *   - the menu, the tasks button and the compose glyph are all there at every width, 44 x 44, inside the bar;
 *   - nothing is drawn over anything else: not a circle over the bust or the pill, not the pill over a circle;
 *   - a name or a status that does not fit is cut, never a circle dropped.
 *
 * `CONTROL` draws the bar as it was (the bust always on the middle and the compose glyph dropped where it would not fit): the browser must find 260 pt
 * short a circle there, or the check could not have come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the numeric
 * guard (./header-fit.test.ts) only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";

import { chrome, measure, REQUIRE } from "../../ui/headlessChrome.ts";
import { pillPlace } from "./avatar-size.ts";
import { barFit } from "./header-circles.ts";

const WIDTHS = [195, 260, 320, 321, 360, 390, 768, 1280];
const BUST = 80;
const STATUS = "Comparing breakfast and cancellation rules on booking.com…";

type Scene = {
  width: number;
  edge: number;
  bust: "centred" | "between" | "none";
  start: number;
  end: number;
  pillMax: number;
  circles: number;
  /** No bust and no readable room on the bar's middle: the pill stands in the gap between the clusters (the header's `inGap`). */
  gap?: { start: number; end: number };
};

function sceneFor(width: number): Scene {
  const f = barFit({ bar: width, bust: BUST, lead: 1, trail: 2, edge: 24, inset: { left: 0, right: 0 }, pillCap: 260 });
  // no bust: the pill alone, in the header's own `pillPlace`: on the bar's middle, or in the free gap where the middle has no readable room
  const p = pillPlace(width, f.edge + 44, width - (f.edge + 2 * 44 + 8), 260);
  return f.bust === "none"
    ? { width, edge: f.edge, bust: f.bust, start: 0, end: 0, pillMax: p.maxW, circles: 3, gap: p.mode === "gap" ? { start: p.start, end: p.end } : undefined }
    : { width, edge: f.edge, bust: f.bust, start: f.start, end: f.end, pillMax: f.pillMax, circles: 3 };
}

/** The bar as it was: the bust always centred, the compose glyph dropped where the bust's room on the right had no room for it. */
function controlScene(width: number): Scene {
  const roomRight = width / 2 - BUST / 2 - 24 - 6;
  const crowded = 2 * 44 + 8 > roomRight;
  return { width, edge: 24, bust: "centred", start: 0, end: 0, pillMax: 260, circles: crowded ? 2 : 3 };
}

function page(scenes: Scene[]): string {
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Helvetica,Arial,sans-serif;font-size:13px}
.bar{position:relative;height:130px;margin-bottom:8px}
.c{position:absolute;top:30px;width:44px;height:44px;border-radius:22px}
.mid{position:absolute;top:0;left:0;right:0;display:flex;flex-direction:column;align-items:center}
.bust{width:${BUST}px;height:${BUST}px;border-radius:40px;flex-shrink:0}
.pill{margin-top:-6px;padding:7px 0;border-radius:99px;display:flex;flex-direction:column;align-items:center;min-width:0;overflow:hidden}
.pill span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:0 14px;max-width:calc(100% - 28px)}
</style><body><pre id="out"></pre><script>
const scenes = ${JSON.stringify(scenes)};
const STATUS = ${JSON.stringify(STATUS)};
for (const s of scenes) {
  const bar = document.createElement("div"); bar.className = "bar"; bar.style.width = s.width + "px"; bar.dataset.w = s.width;
  const mk = (cls, css) => { const e = document.createElement("div"); e.className = cls; Object.assign(e.style, css); bar.appendChild(e); return e; };
  mk("c menu", { left: s.edge + "px" });
  const trailing = s.circles - 1;
  for (let i = 0; i < trailing; i++) mk("c trail", { right: s.edge + (trailing - 1 - i) * 52 + "px" });
  const mid = mk("mid", s.bust === "between" ? { paddingLeft: s.start + "px", paddingRight: s.end + "px" } : {});
  if (s.bust !== "none") { const b = document.createElement("div"); b.className = "bust"; mid.appendChild(b); }
  const pill = document.createElement("div"); pill.className = "pill";
  pill.style.maxWidth = s.pillMax + "px";
  // no bust: one row with the circles (the same top, their height), on the bar's middle
  if (s.bust === "none") Object.assign(pill.style, { marginTop: "30px", minHeight: "44px", justifyContent: "center", paddingTop: "0", paddingBottom: "0" });
  // in the gap: the room kept at each end as margins, the pill centred between them
  if (s.gap) Object.assign(pill.style, { marginLeft: s.gap.start + "px", marginRight: s.gap.end + "px" });
  pill.innerHTML = "<span>Sylo</span><span>" + STATUS + "</span>"; mid.appendChild(pill);
  document.body.appendChild(bar);
}
document.fonts.ready.then(() => {
  const out = [];
  for (const bar of document.querySelectorAll(".bar")) {
    const rect = (e) => { const r = e.getBoundingClientRect(), b = bar.getBoundingClientRect(); return { l: r.left - b.left, r: r.right - b.left, t: r.top - b.top, b: r.bottom - b.top }; };
    out.push({
      width: Number(bar.dataset.w),
      menu: [...bar.querySelectorAll(".menu")].map(rect),
      trail: [...bar.querySelectorAll(".trail")].map(rect),
      bust: [...bar.querySelectorAll(".bust")].map(rect),
      pill: [...bar.querySelectorAll(".pill")].map(rect),
      cut: [...bar.querySelectorAll(".pill span")].map((e) => e.scrollWidth > e.clientWidth),
    });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

type Rect = { l: number; r: number; t: number; b: number };
type Drawn = { width: number; menu: Rect[]; trail: Rect[]; bust: Rect[]; pill: Rect[]; cut: boolean[] };

/** The pill keeps its air from each circle (avatar-size.ts PILL_SIDE_GAP) wherever it stands. */
const clear = (c: Rect, m: Rect) => c.r <= m.l - 8 + 0.5 || m.r <= c.l - 8 + 0.5;
const overlaps = (a: Rect, b: Rect) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

function problems(d: Drawn): string[] {
  const found: string[] = [];
  const circles = [...d.menu, ...d.trail];
  if (circles.length !== 3) found.push(`${circles.length} circles drawn, 3 wanted`);
  for (const c of circles) if (c.l < -0.5 || c.r > d.width + 0.5) found.push("a circle is outside the bar");
  const mid = [...d.bust, ...d.pill];
  for (const c of circles) for (const m of mid) if (overlaps(c, m)) found.push("a circle is under the bust or the pill");
  for (const c of circles) for (const m of d.pill) if (c.t < m.b && m.t < c.b && !clear(c, m)) found.push("the pill is closer than its air to a circle");
  for (const m of mid) if (m.l < -0.5 || m.r > d.width + 0.5) found.push("the bust or the pill is outside the bar");
  return found;
}

const draw = (scenes: Scene[]) => (chrome ? (measure(chrome, page(scenes), 1400, 900) as Drawn[] | null) : null);

describe("the header's bar, in a real browser, from a small phone's zoom to a desktop", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome).not.toBeNull();
  });

  it.skipIf(!chrome)("keeps the menu, the tasks button and compose at every width, over nothing", () => {
    const drawn = draw(WIDTHS.map(sceneFor));
    expect(drawn, "the page did not run").not.toBeNull();
    for (const d of drawn ?? []) expect(problems(d), `${d.width} pt`).toEqual([]);
  });

  it.skipIf(!chrome)("at 260 pt the status is cut and the circles are all there", () => {
    const d = draw([sceneFor(260)])?.[0];
    expect(d?.trail.length).toBe(2);
    expect(d?.cut.some(Boolean)).toBe(true);
  });

  it.skipIf(!chrome)("CONTROL: the bar as it was is short a circle at 260 pt", () => {
    const d = draw([controlScene(260)])?.[0];
    expect(d && problems(d).length).toBeGreaterThan(0);
  });
});
