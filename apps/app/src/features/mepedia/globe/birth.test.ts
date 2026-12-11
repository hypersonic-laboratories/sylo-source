// The globe being born (./birth), as a timing plan and as the frames the live globe's scene draws from it (./scene): rings in order,
// staggered by score, a spring for each pop and a name a beat after, connections last, the light, the settle, always under four
// seconds, a tap's jump to the end, the turn held still while it's built, and names that never land on each other as they fade up.
import { describe, expect, it } from "vitest";

import { derivedEntries } from "../pages/derived";
import { devNotes, type PagesDevWorld } from "../pages/dev-worlds";
import { drawnPages } from "../pages/view";
import { YOU } from "../types";

import {
  arrivedAt,
  BIRTH_MAX,
  type BirthPlan,
  birthPlan,
  LINK_DUR,
  linkAt,
  meridianAt,
  nameAt,
  POP,
  popAt,
  ringArrived,
  ringsAt,
  sheenAt,
  sparkAt,
  springStep,
  WIRE_PEAK,
  WIRE_REST,
  wireAlpha,
  wireAt,
  yawAt,
} from "./birth";
import type { GInk, GModel, GPage } from "./model";
import { LOOKS, labelOf, pairsOf, placeNodes, textWidth } from "./nodes";
import { placeOnGlobe } from "./place";
import { type CamIn, frameOf, type StateIn } from "./scene";
import { arcPoints } from "./sphere";

const NOW = Date.UTC(2026, 9, 14, 9, 41);

/** The pages a world's notes make, as the globe draws them. */
function world(name: PagesDevWorld) {
  return drawnPages(derivedEntries(devNotes(name, NOW), NOW));
}

const INK: GInk = {
  scheme: "dark",
  space: "#000000",
  line: "#999999",
  strong: "#F4F4F5",
  star: "#FFFFFF",
  starAlpha: 0.5,
  name: "#FFFFFF",
  halo: "#000000",
  card: "#111111",
  cardEdge: "#222222",
  role: "#AAAAAA",
  you: "#4A93D6",
  youMark: "#FFFFFF",
  youHalo: "#4A93D6",
  light: ["#4A93D6", "#E8B7E2", "#FF8A63"],
};

/** The model useGlobeModel makes, without React: the same placement, looks and links; names measured by the model's estimate. */
function modelOf(name: PagesDevWorld): GModel {
  const pages = world(name);
  const pairs = pairsOf(pages);
  const at = placeOnGlobe(placeNodes(pages), pairs);
  const look = LOOKS.phone;
  const gp: GPage[] = pages.map((p) => {
    const you = p.id === YOU;
    const ring = you ? 0 : p.ring;
    const v = at.get(p.id) ?? { x: 0, y: 0, z: 1 };
    const label = labelOf(p);
    return {
      id: p.id,
      you,
      ring,
      kind: p.kind,
      group: "people",
      ...v,
      r: look.disc[ring],
      label,
      lw: textWidth(label, look.label, ring <= 1),
      cw: textWidth(label, look.cardName, true),
      role: p.second,
      rw: textWidth(p.second, look.cardRole),
      hue: "#4A93D6",
      tint: "#223344",
      ink: "#FFFFFF",
      onSolid: "#FFFFFF",
      initial: p.name[0] ?? "?",
      photo: null,
      dim: 1,
    };
  });
  const index = new Map(gp.map((p, i) => [p.id, i]));
  const links = pairs.flatMap((l) => {
    const a = index.get(l.a);
    const b = index.get(l.b);
    return a === undefined || b === undefined ? [] : [{ a, b, spoke: gp[a].you || gp[b].you, pts: arcPoints(gp[a], gp[b]) }];
  });
  const kin: number[][] = gp.map(() => []);
  for (const l of links) {
    kin[l.a].push(l.b);
    kin[l.b].push(l.a);
  }
  return { pages: gp, links, you: gp.findIndex((p) => p.you), kin, stars: [], ink: INK, look, text: 1, photos: [], quiet: 0 };
}

const planOf = (m: GModel) =>
  birthPlan(
    m.pages.map((p) => p.ring),
    m.links.length,
  );

const CAM: CamIn = { yaw: 0, pitch: 0, zoom: 1, w: 390, h: 520, cx: 195, cy: 260, r0: 160 };
const REST: StateIn = { sel: -1, selT: 0, back: 1, focus: [], focusT: 0, hover: -1, reveal: 1, light: -1, t: 0 };
const born = (plan: BirthPlan, t: number, reduced = false): StateIn => ({ ...REST, birth: { t, plan, reduced } });

describe("the plan", () => {
  it("is under four seconds for one page, a few, sixty and seventy-two, however many connections", () => {
    for (const name of ["one", "two", "three", "eight", "sixty", "over"] as const) {
      const m = modelOf(name);
      const plan = planOf(m);
      expect(plan.total, name).toBeLessThan(BIRTH_MAX);
      // and with far more connections than any world has
      expect(
        birthPlan(
          m.pages.map((p) => p.ring),
          900,
        ).total,
        `${name} with 900 connections`,
      ).toBeLessThan(BIRTH_MAX);
    }
    // a full globe of sixty with every ring full: the worst case
    const full = [0, ...Array(5).fill(1), ...Array(10).fill(2), ...Array(45).fill(3)];
    expect(birthPlan(full, 2000).total).toBeLessThan(BIRTH_MAX);
  });

  it("scales with what there is: one page is over sooner than a few, a few sooner than sixty", () => {
    const one = planOf(modelOf("one")).total;
    const eight = planOf(modelOf("eight")).total;
    const sixty = planOf(modelOf("sixty")).total;
    expect(one).toBeLessThan(eight);
    expect(eight).toBeLessThan(sixty);
    expect(one).toBeLessThan(2.6);
  });

  it("starts with you, then the sphere, then the meridians, then the pages ring by ring, closest first, then the connections, then the light", () => {
    const m = modelOf("sixty");
    const plan = planOf(m);
    expect(plan.pop[m.you]).toBeLessThan(0.3);
    expect(sparkAt(0.1).a).toBeGreaterThan(0);
    expect(sparkAt(plan.pop[m.you] + POP + 0.3).a).toBe(0);
    // the sphere gathers before the meridians draw, and both before any page but you
    const firstPage = Math.min(...plan.pop.filter((_, i) => i !== m.you));
    expect(wireAt(plan, 0, 0.12)).toBe(0);
    expect(plan.meridianAt[0]).toBeGreaterThan(0.12);
    expect(plan.meridianAt[0]).toBeLessThan(firstPage);
    // every ring after the one inside it, and in score order within it (the model's order)
    for (let ring = 1; ring <= 3; ring++) {
      const times = m.pages.flatMap((p, i) => (p.ring === ring ? [plan.pop[i]] : []));
      expect(
        [...times].sort((a, b) => a - b),
        `ring ${ring} in order`,
      ).toEqual(times);
      if (ring < 3) {
        const next = m.pages.flatMap((p, i) => (p.ring === ring + 1 ? [plan.pop[i]] : []));
        if (next.length) expect(Math.max(...times)).toBeLessThan(Math.min(...next));
      }
    }
    // the connections after every page, the light after them
    const lastPage = Math.max(...plan.pop);
    expect(Math.min(...plan.link)).toBeGreaterThan(lastPage);
    expect(plan.sheen).toBeGreaterThan(Math.min(...plan.link));
    expect(plan.settle).toBeGreaterThan(plan.sheen);
    expect(plan.total).toBeGreaterThan(plan.settle);
  });

  it("staggers a ring's pages evenly, at most 70 ms apart and a ring within its span", () => {
    const full = [0, ...Array(5).fill(1), ...Array(10).fill(2), ...Array(45).fill(3)];
    const plan = birthPlan(full, 0);
    for (const [ring, span] of [
      [1, 0.25],
      [2, 0.35],
      [3, 0.45],
    ] as const) {
      const times = full.flatMap((r, i) => (r === ring ? [plan.pop[i]] : []));
      const gaps = times.slice(1).map((t, k) => t - times[k]);
      for (const gap of gaps) {
        expect(gap).toBeLessThanOrEqual(0.07 + 1e-9);
        expect(gap).toBeCloseTo(gaps[0], 9);
      }
      expect(times[times.length - 1] - times[0]).toBeLessThanOrEqual(span + 1e-9);
    }
    // a ring with one page in it takes no span, and an empty ring no beat at all
    const two = birthPlan([0, 1, 3], 0);
    expect(two.pop[2] - two.pop[1]).toBeCloseTo(0.1, 9);
    expect(two.rings).toHaveLength(2);
  });

  it("marks each ring with pages once (a light haptic each), and counts the pages as they arrive", () => {
    const plan = birthPlan([0, 1, 1, 2, 3, 3], 0);
    expect(plan.rings).toHaveLength(3);
    expect(ringsAt(plan, 0)).toBe(0);
    expect(ringsAt(plan, plan.rings[0])).toBe(1);
    expect(ringsAt(plan, plan.total)).toBe(3);
    expect(arrivedAt(plan, 0)).toBe(0);
    expect(arrivedAt(plan, plan.pop[0])).toBe(1);
    expect(arrivedAt(plan, plan.total)).toBe(6);
    expect(plan.drawn).toBe(6);
  });

  it("feels a ring arrive even when one slow frame passes two rings' starts, and never on the first read or going back", () => {
    const plan = birthPlan([0, 1, 2, 3], 0);
    // a frame of about 200 ms (a slow phone, the first paint) steps from before the first ring to past the second
    const before = ringsAt(plan, plan.rings[0] - 0.01);
    const now = ringsAt(plan, plan.rings[1] + 0.01);
    expect(now - before).toBe(2);
    expect(ringArrived(before, now)).toBe(true);
    expect(ringArrived(0, 1)).toBe(true);
    expect(ringArrived(1, 1)).toBe(false);
    expect(ringArrived(null, 2)).toBe(false);
    expect(ringArrived(3, 0)).toBe(false);
  });

  it("leaves a page the globe doesn't draw out of it", () => {
    const plan = birthPlan([0, 1, -1], 0);
    expect(plan.pop[2]).toBe(-1);
    expect(popAt(plan, 2, plan.total)).toEqual({ s: 0.3, a: 0 });
    expect(plan.drawn).toBe(2);
  });
});

describe("a pop, a name, a stroke", () => {
  it("pops on a spring: from 30%, over once by about a tenth, and whole once it has settled", () => {
    let peak = 0;
    for (let tau = 0; tau <= POP; tau += 0.002) peak = Math.max(peak, springStep(tau));
    expect(peak).toBeGreaterThan(1.07);
    expect(peak).toBeLessThan(1.12);
    expect(Math.abs(springStep(POP) - 1)).toBeLessThan(0.005);
    const plan = birthPlan([0, 1], 0);
    expect(popAt(plan, 1, plan.pop[1] - 0.01)).toEqual({ s: 0.3, a: 0 });
    expect(popAt(plan, 1, plan.pop[1] + 0.001).s).toBeGreaterThanOrEqual(0.3);
    expect(popAt(plan, 1, plan.pop[1] + POP + 1e-9)).toEqual({ s: 1, a: 1 });
  });

  it("fades a name up a beat after its disc, on ease-out (faster at first)", () => {
    const plan = birthPlan([0, 1], 0);
    const start = plan.pop[1];
    expect(nameAt(plan, 1, start + 0.1)).toBe(0);
    const a = nameAt(plan, 1, start + 0.14 + 0.07);
    const b = nameAt(plan, 1, start + 0.14 + 0.14);
    expect(a).toBeGreaterThan(0.5 * b);
    expect(nameAt(plan, 1, start + 0.6)).toBe(1);
  });

  it("draws a connection as one stroke on ease-out, and the meridians the same way", () => {
    const plan = birthPlan([0, 1, 1], 3);
    let before = -1;
    for (let t = plan.link[0]; t <= plan.link[0] + LINK_DUR; t += 0.01) {
      const now = linkAt(plan, 0, t);
      expect(now).toBeGreaterThanOrEqual(before);
      before = now;
    }
    expect(linkAt(plan, 0, plan.link[0])).toBe(0);
    expect(linkAt(plan, 0, plan.link[0] + LINK_DUR / 2)).toBeGreaterThan(0.75);
    expect(linkAt(plan, 0, plan.link[0] + LINK_DUR)).toBe(1);
    expect(plan.link[1]).toBeGreaterThan(plan.link[0]);
    expect(meridianAt(plan, 0, plan.meridianAt[0])).toBe(0);
    expect(meridianAt(plan, 0, plan.total)).toBe(1);
  });

  it("brings the wire up to its peak and down to a whisper as it settles, and passes the light once", () => {
    const plan = birthPlan([0, 1, 2], 1);
    expect(wireAlpha(plan, 1)).toBe(WIRE_PEAK);
    expect(wireAlpha(plan, plan.settle)).toBe(WIRE_REST);
    expect(wireAlpha(plan, plan.total + 20)).toBe(WIRE_REST);
    expect(sheenAt(plan, plan.sheen - 0.01)).toBe(-1);
    expect(sheenAt(plan, plan.sheen + 0.3)).toBeGreaterThan(0);
    expect(sheenAt(plan, plan.settle + 0.01)).toBe(-1);
    for (let j = 0; j < plan.wire.length / 6; j++) expect(wireAt(plan, j, plan.settle)).toBe(1);
  });

  it("holds the globe still while it's built, then sways slowly from still; never under Reduce Motion", () => {
    const plan = birthPlan([0, 1, 2], 1);
    expect(yawAt(plan, plan.total, false)).toBe(0);
    expect(Math.abs(yawAt(plan, plan.total + 0.1, false))).toBeLessThan(0.001);
    expect(Math.abs(yawAt(plan, plan.total + 8, false))).toBeGreaterThan(0.15);
    // never faster than a slow turn (rad/s)
    for (let t = plan.total; t < plan.total + 40; t += 0.25) expect(Math.abs(yawAt(plan, t + 0.25, false) - yawAt(plan, t, false)) / 0.25).toBeLessThan(0.08);
    expect(yawAt(plan, plan.total + 8, true)).toBe(0);
  });
});

describe("your point of light", () => {
  it("gives way to your disc: brightest as it gathers, fading while your disc pops, gone after", () => {
    expect(sparkAt(0)).toEqual({ k: 0, a: 0 });
    const peak = Math.max(...[0.1, 0.2, 0.25, 0.3].map((t) => sparkAt(t).a));
    expect(peak).toBeGreaterThan(0.8);
    expect(sparkAt(0.55).a).toBeLessThan(peak * 0.6);
    expect(sparkAt(0.68).a).toBeLessThan(0.15);
    for (let t = 0.32; t < 0.75; t += 0.02) expect(sparkAt(t + 0.02).a).toBeLessThanOrEqual(sparkAt(t).a + 1e-9);
  });
});

describe("the frames it makes", () => {
  it("pops each disc on its spring in the frame (over its size once, then whole) and holds its name back a beat", () => {
    const m = modelOf("eight");
    const plan = planOf(m);
    const i = m.pages.findIndex((p) => !p.you && p.ring === 1);
    const at = (t: number) => frameOf(m, CAM, born(plan, t)).front.find((n) => n.i === i);
    const whole = at(plan.total)?.r ?? 0;
    const start = plan.pop[i];
    expect(at(start + 0.02)?.r).toBeLessThan(whole * 0.8);
    const over = Math.max(...[0.1, 0.12, 0.14, 0.16, 0.18].map((d) => at(start + d)?.r ?? 0));
    expect(over).toBeGreaterThan(whole * 1.05);
    // the disc is there before its name is
    expect(at(start + 0.1)?.a).toBeGreaterThan(0.9);
    expect(at(start + 0.1)?.name).toBe(0);
    expect(at(start + 0.5)?.name).toBeGreaterThan(0.5);
  });

  it("keeps the name that arrived first where a later, nearer one would land on it", () => {
    // You, a first-ring page, and a third-ring page placed nearer the front right where the first one's name sits
    const m = modelOf("two");
    const first = m.pages.findIndex((p) => !p.you);
    const pages = [...m.pages, { ...m.pages[first], id: "late", ring: 3, label: "A later page", lw: 80, z: m.pages[first].z }];
    const a = pages[first];
    // nudged nearer you than the first (a higher z), with its name over the first's
    const n = Math.hypot(a.x, a.y + 0.012, a.z + 0.05);
    pages[pages.length - 1] = { ...pages[pages.length - 1], x: a.x / n, y: (a.y + 0.012) / n, z: (a.z + 0.05) / n };
    const model: GModel = { ...m, pages, kin: [...m.kin, []], links: [] };
    const plan = birthPlan(
      pages.map((p) => p.ring),
      0,
    );
    let firstUp = 0;
    for (let t = 0; t <= plan.total; t += 1 / 60) {
      const f = frameOf(model, CAM, born(plan, t));
      const name = f.front.find((o) => o.i === first)?.name ?? 0;
      if (firstUp > 0.9) expect(name, `taken back at ${t.toFixed(2)}s`).toBeGreaterThan(0.85);
      firstUp = Math.max(firstUp, name);
    }
    expect(firstUp).toBeGreaterThan(0.9);
  });

  it("draws nothing but your light at the start, and at its end every page as the live globe draws it", () => {
    const m = modelOf("eight");
    const plan = planOf(m);
    const start = frameOf(m, CAM, born(plan, 0.05));
    expect([...start.front, ...start.back].every((n) => n.a === 0)).toBe(true);
    expect(start.birth?.spark).not.toBeNull();
    const end = frameOf(m, CAM, born(plan, plan.total));
    const live = frameOf(m, CAM, REST);
    for (const n of live.front) {
      const same = end.front.find((o) => o.i === n.i);
      expect(same?.a, m.pages[n.i].label).toBeCloseTo(n.a, 9);
      expect(same?.r).toBeCloseTo(n.r, 9);
      expect(same?.x).toBeCloseTo(n.x, 9);
    }
    expect(end.birth?.spark).toBeNull();
    expect(end.birth?.heads).toEqual([]);
    expect(live.birth).toBeNull();
  });

  it("draws a connection's dots only as far as its stroke has come, with a bright tip while it's drawn", () => {
    const m = modelOf("three");
    const plan = planOf(m);
    expect(m.links.length).toBeGreaterThan(0);
    const dotsAt = (t: number) =>
      frameOf(m, CAM, born(plan, t))
        .dots.filter((d) => d.kind !== "wire")
        .reduce((n, d) => n + d.pts.length, 0);
    expect(dotsAt(plan.link[0] - 0.01)).toBe(0);
    const mid = plan.link[0] + LINK_DUR * 0.15;
    expect(dotsAt(mid)).toBeGreaterThan(0);
    expect(dotsAt(mid)).toBeLessThan(dotsAt(plan.total));
    expect(frameOf(m, CAM, born(plan, mid)).birth?.heads.length).toBeGreaterThan(0);
  });

  it("gathers the sphere's points from beyond the globe onto it, and draws the meridians on", () => {
    const m = modelOf("one");
    const plan = planOf(m);
    const wire = (t: number) => frameOf(m, CAM, born(plan, t)).dots.filter((d) => d.kind === "wire");
    const far = (t: number) => {
      const xy = wire(t).flatMap((d) => d.pts);
      return xy.flatMap((v, i) => (i % 2 ? [] : [Math.hypot(v - CAM.cx, xy[i + 1] - CAM.cy) / CAM.r0]));
    };
    expect(Math.max(...far(0.3))).toBeGreaterThan(1.2);
    expect(Math.max(...far(plan.settle))).toBeLessThanOrEqual(1.0001);
    expect(frameOf(m, CAM, born(plan, 0.3)).birth?.strokes).toEqual([]);
    expect(frameOf(m, CAM, born(plan, plan.total)).birth?.strokes.length).toBeGreaterThan(6);
  });

  it("never lets a name fade up onto one already there, and never takes one back once it's up", () => {
    for (const name of ["sixty", "over", "eight"] as const) {
      const m = modelOf(name);
      const plan = planOf(m);
      const best = new Map<number, number>();
      for (let t = 0; t <= plan.total; t += 1 / 60) {
        const f = frameOf(m, CAM, born(plan, t));
        const shown = f.front.filter((n) => n.name > 0.35);
        for (let a = 0; a < shown.length; a++)
          for (let b = a + 1; b < shown.length; b++) {
            const p = shown[a];
            const q = shown[b];
            const ox = Math.min(p.bx + p.bw, q.bx + q.bw) - Math.max(p.bx, q.bx);
            const oy = Math.min(p.by + p.bh, q.by + q.bh) - Math.max(p.by, q.by);
            const over = ox > 0 && oy > 0 ? (ox * oy) / Math.min(p.bw * p.bh, q.bw * q.bh) : 0;
            expect(over, `${name} at ${t.toFixed(2)}s: ${m.pages[p.i].label} on ${m.pages[q.i].label}`).toBeLessThan(0.2);
          }
        for (const n of f.front) {
          const was = best.get(n.i) ?? 0;
          if (was > 0.9) expect(n.name, `${name}: ${m.pages[n.i].label} taken back at ${t.toFixed(2)}s`).toBeGreaterThan(0.85);
          best.set(n.i, Math.max(was, n.name));
        }
      }
    }
  });

  it("turns with its own clock only once it's over, and not at all under Reduce Motion", () => {
    const m = modelOf("eight");
    const plan = planOf(m);
    const youAt = (t: number, reduced: boolean) => frameOf(m, CAM, born(plan, t, reduced)).front.find((n) => n.i === m.you)?.x;
    expect(youAt(plan.total, false)).toBeCloseTo(CAM.cx, 6);
    expect(youAt(plan.total + 10, false)).not.toBeCloseTo(CAM.cx, 0);
    expect(youAt(plan.total + 10, true)).toBeCloseTo(CAM.cx, 6);
  });
});
