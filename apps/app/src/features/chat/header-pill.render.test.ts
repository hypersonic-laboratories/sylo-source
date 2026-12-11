/**
 * The name pill with the bust hidden, drawn in a real browser beside the round buttons, at a phone's width and a desktop's, with the clusters the screens
 * really have (main chat: menu + 1 or 2 circles; a coding session or a Remote thread: menu + 2, a crowded end: menu + 4; Settings' menu alone):
 *
 *   - the pill's centre is the bar's centre, to the pixel, whatever stands at either edge (it once moved into the gap between unequal clusters);
 *   - its height is the round buttons' height and its top their top: one row;
 *   - a long name is cut inside the room the larger cluster leaves, never pushed off the middle;
 *   - where a crowded end reaches the middle (no readable room there: a phone's 1 + 4), the pill stands in the free gap, never under a circle: 8 pt clear of each.
 *
 * The page is built from the header's own functions (./avatar-size.ts `headerGeometry`, `pillPlace`; ./name-pill.ts `pillSize`, `pillPadV`) and the
 * layout ChatHeader gives the pill (a column that centres it, and a start and end margin only for the gap: ./header-pill.guard.test.ts holds the source to that). `CONTROL`
 * draws the pocket, the old margins that moved the pill into the gap: the browser must find it off the middle, or the check could not have come back different.
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the numeric and source guards only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";

import { chrome, measure, REQUIRE } from "../../ui/headlessChrome.ts";
import { headerGeometry, PILL_MIN_W, PILL_SIDE_GAP, type PillPlace, pillPlace } from "./avatar-size.ts";
import { pillPadV } from "./name-pill.ts";

const HIT = 44;
const GAP = 8;
const NAME = "A long session name that has to be cut to fit";
const PAD_H = 14;
const CAP = 260;

type Cluster = { name: string; lead: number; trail: number };
const CLUSTERS: Cluster[] = [
  { name: "main chat, 1 + 1", lead: 1, trail: 1 },
  { name: "session, 1 + 2", lead: 1, trail: 2 },
  { name: "crowded end, 1 + 4", lead: 1, trail: 4 },
  { name: "trailing only", lead: 0, trail: 1 },
  { name: "leading only", lead: 1, trail: 0 },
];
const WIDTHS = [320, 390, 1280];
const EDGE = 20;

type Scene = {
  label: string;
  width: number;
  lead: number;
  trail: number;
  place: PillPlace;
  minH: number;
  padV: number;
  pocket: { start: number; end: number } | null;
};

function scene(width: number, c: Cluster, pocket = false): Scene {
  const geo = headerGeometry("hidden", HIT);
  const leadRight = c.lead > 0 ? EDGE + c.lead * HIT : 0;
  const trailLeft = c.trail > 0 ? width - EDGE - (c.trail * HIT + (c.trail - 1) * GAP) : 0;
  return {
    label: `${c.name} at ${width}`,
    width,
    lead: c.lead,
    trail: c.trail,
    place: pillPlace(width, leadRight, trailLeft, CAP),
    minH: geo.pillMinH,
    padV: pillPadV(18, { v: 7, minH: geo.pillMinH }),
    // the old placement: the room kept at each end (the cluster's extent plus 8), the pill stretched between them
    pocket: pocket ? { start: leadRight + GAP, end: trailLeft > 0 ? width - trailLeft + GAP : GAP } : null,
  };
}

function page(scenes: Scene[]): string {
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Helvetica,Arial,sans-serif;font-size:13px}
.bar{position:relative;height:60px;margin-bottom:8px}
.c{position:absolute;top:0;width:${HIT}px;height:${HIT}px;border-radius:22px}
.mid{display:flex;flex-direction:column;align-items:center}
.pill{display:flex;align-items:center;justify-content:center;border-radius:99px;font-weight:600}
.pill span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style><body><pre id="out"></pre><script>
const scenes = ${JSON.stringify(scenes)};
for (const s of scenes) {
  const bar = document.createElement("div"); bar.className = "bar"; bar.style.width = s.width + "px"; bar.dataset.label = s.label;
  for (let i = 0; i < s.lead; i++) { const c = document.createElement("div"); c.className = "c lead"; c.style.left = ${EDGE} + i * (${HIT} + ${GAP}) + "px"; bar.appendChild(c); }
  for (let i = 0; i < s.trail; i++) { const c = document.createElement("div"); c.className = "c trail"; c.style.right = ${EDGE} + (s.trail - 1 - i) * (${HIT} + ${GAP}) + "px"; bar.appendChild(c); }
  const mid = document.createElement("div"); mid.className = "mid"; bar.appendChild(mid);
  const pill = document.createElement("div"); pill.className = "pill"; pill.style.minHeight = s.minH + "px"; pill.style.maxWidth = s.place.maxW + "px";
  // in the gap: the room kept at each end as margins, the pill centred between them (ChatHeader's inGap)
  if (s.place.mode === "gap") { pill.style.marginLeft = s.place.start + "px"; pill.style.marginRight = s.place.end + "px"; }
  pill.style.paddingTop = pill.style.paddingBottom = s.padV + "px";
  if (s.pocket) { mid.style.alignItems = "stretch"; pill.style.marginLeft = s.pocket.start + "px"; pill.style.marginRight = s.pocket.end + "px"; pill.style.maxWidth = "none"; }
  const t = document.createElement("span"); t.textContent = ${JSON.stringify(NAME)}; t.style.margin = "0 ${PAD_H}px"; pill.appendChild(t); mid.appendChild(pill);
  document.body.appendChild(bar);
}
document.fonts.ready.then(() => {
  const out = [];
  for (const bar of document.querySelectorAll(".bar")) {
    const b = bar.getBoundingClientRect(), p = bar.querySelector(".pill").getBoundingClientRect(), c = bar.querySelector(".c");
    const cr = c ? c.getBoundingClientRect() : null;
    out.push({ label: bar.dataset.label, barCentre: (b.left + b.right) / 2, pillCentre: (p.left + p.right) / 2, pillW: p.width, pillH: p.height, pillTop: p.top - b.top, circleH: cr ? cr.height : 0, circleTop: cr ? cr.top - b.top : 0,
      pillL: p.left - b.left, pillR: p.right - b.left,
      leadR: Math.max(0, ...[...bar.querySelectorAll(".lead")].map((e) => e.getBoundingClientRect().right - b.left)),
      trailL: Math.min(Number.POSITIVE_INFINITY, ...[...bar.querySelectorAll(".trail")].map((e) => e.getBoundingClientRect().left - b.left)) });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

type Drawn = {
  label: string;
  barCentre: number;
  pillCentre: number;
  pillW: number;
  pillH: number;
  pillTop: number;
  circleH: number;
  circleTop: number;
  pillL: number;
  pillR: number;
  leadR: number;
  trailL: number;
};
const draw = (scenes: Scene[]) => (chrome ? (measure(chrome, page(scenes), 1400, 900) as Drawn[] | null) : null);

describe("the name pill with the bust hidden, in a real browser, beside the round buttons", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome).not.toBeNull();
  });

  it.skipIf(!chrome)(
    "stands on the bar's middle wherever a readable pill fits there, and is the circles' height from their top, whatever stands at either edge",
    () => {
      const scenes = WIDTHS.flatMap((w) => CLUSTERS.map((c) => scene(w, c)));
      const drawn = draw(scenes);
      expect(drawn, "the page did not run").not.toBeNull();
      let centred = 0;
      for (const [i, d] of (drawn ?? []).entries()) {
        if (scenes[i]?.place.mode === "centred") {
          centred++;
          expect(Math.abs(d.pillCentre - d.barCentre), `${d.label}: pill centre off the bar's by`).toBeLessThanOrEqual(0.5);
        }
        expect(d.pillH, `${d.label}: pill height`).toBe(d.circleH);
        expect(d.pillTop, `${d.label}: pill top`).toBe(d.circleTop);
      }
      expect(centred).toBeGreaterThan(scenes.length / 2);
    },
  );

  it.skipIf(!chrome)("never stands under a circle: PILL_SIDE_GAP clear of each cluster, on the middle or in the gap, at 320 pt too", () => {
    const scenes = WIDTHS.flatMap((w) => CLUSTERS.map((c) => scene(w, c)));
    for (const [i, d] of (draw(scenes) ?? []).entries()) {
      const sc = scenes[i] as Scene;
      if (sc.lead > 0) expect(d.pillL - d.leadR, `${d.label}: clear of the leading cluster`).toBeGreaterThanOrEqual(PILL_SIDE_GAP - 0.5);
      if (sc.trail > 0) expect(d.trailL - d.pillR, `${d.label}: clear of the trailing cluster`).toBeGreaterThanOrEqual(PILL_SIDE_GAP - 0.5);
    }
  });

  it.skipIf(!chrome)(
    "cuts a long name inside the room it has: on the middle in the larger cluster's room, in the gap where a crowded end reaches the middle",
    () => {
      const crowdedScene = scene(390, CLUSTERS[2] as Cluster);
      const lightScene = scene(390, CLUSTERS[0] as Cluster);
      const [crowded, light] = draw([crowdedScene, lightScene]) ?? [];
      // 1 + 4 at 390: the circles reach the middle, so the pill is in the gap, as wide as the gap leaves it
      expect(crowdedScene.place.mode).toBe("gap");
      expect(crowded?.pillW).toBe(crowdedScene.place.maxW);
      // 1 + 1: a centred pill, as wide as the larger cluster leaves it
      expect(lightScene.place).toEqual(pillPlace(390, EDGE + HIT, 390 - EDGE - HIT, CAP));
      expect(light?.pillW).toBe(lightScene.place.maxW);
      expect((crowded?.pillW ?? CAP) < (light?.pillW ?? 0)).toBe(true);
      // the centred room is never under the readable minimum
      expect(lightScene.place.maxW).toBeGreaterThanOrEqual(PILL_MIN_W);
    },
  );

  it.skipIf(!chrome)("CONTROL: the old pocket puts the pill off the middle between unequal clusters", () => {
    const d = draw([scene(390, CLUSTERS[2] as Cluster, true)])?.[0];
    expect(d && Math.abs(d.pillCentre - d.barCentre)).toBeGreaterThan(1);
  });
});
