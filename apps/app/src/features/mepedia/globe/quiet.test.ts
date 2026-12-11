// The quiet globe (./quiet): the sphere a small world hangs on, its whisper fading as pages come and its slow turn on the ambient clock;
// and the frames the scene draws (./scene) for a globe of you alone, of you and one page, and of no page at all: never a NaN, you at the
// front, the sphere there and turning only while the clock runs.
import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import { drawnPages } from "../pages/view";
import { YOU } from "../types";

import type { GInk, GModel, GPage } from "./model";
import { LOOKS, labelOf, pairsOf, placeNodes, textWidth } from "./nodes";
import { placeOnGlobe } from "./place";
import { QUIET_ALPHA, QUIET_PAGES, QUIET_PERIOD, quietAlpha, quietTurn } from "./quiet";
import { type CamIn, type Frame, frameOf, type StateIn } from "./scene";
import { arcPoints } from "./sphere";

describe("the quiet globe", () => {
  it("draws the sphere over you alone, fading evenly as pages come, gone from QUIET_PAGES on", () => {
    expect(quietAlpha(0)).toBe(QUIET_ALPHA);
    expect(quietAlpha(1)).toBeCloseTo(QUIET_ALPHA * (1 - 1 / QUIET_PAGES));
    expect(quietAlpha(QUIET_PAGES / 2)).toBeCloseTo(QUIET_ALPHA / 2);
    expect(quietAlpha(QUIET_PAGES)).toBe(0);
    expect(quietAlpha(60)).toBe(0);
    // each page beside yours takes some of it away, never adds
    for (let n = 0; n < QUIET_PAGES; n++) expect(quietAlpha(n + 1)).toBeLessThan(quietAlpha(n));
  });

  it("never draws a sphere of NaN: a world of no pages at all, or a count that isn't one, is you alone", () => {
    expect(quietAlpha(-1)).toBe(QUIET_ALPHA);
    expect(quietAlpha(Number.NaN)).toBe(QUIET_ALPHA);
  });

  it("turns slowly on the ambient clock, and holds still where the clock does (Reduce Motion, out of sight)", () => {
    expect(quietTurn(0)).toBe(0);
    expect(quietTurn(-5)).toBe(0);
    expect(quietTurn(Number.NaN)).toBe(0);
    expect(quietTurn(QUIET_PERIOD / 4)).toBeCloseTo(Math.PI / 2);
    // a whole turn comes back round, and the clock's size never matters (it is the frame clock's seconds)
    expect(quietTurn(QUIET_PERIOD * 1000 + 30)).toBeCloseTo(quietTurn(30));
    // gentle: under 3.1° a second
    expect(quietTurn(1)).toBeLessThan((3.1 * Math.PI) / 180);
  });
});

const INK = { line: "#999999", you: "#4A93D6" } as unknown as GInk;

const page = (id: string, name: string, ring: 1 | 2 | 3, links: string[] = []): PageEntry => ({
  id,
  kind: "person",
  name,
  ring,
  lines: [],
  links: links.map((to) => ({ to })),
  at: 0,
  second: "",
  preview: "",
});

/** The model useGlobeModel makes for these pages, without React (the same placement, links and sphere). */
function modelOf(entries: readonly PageEntry[]): GModel {
  const pages = drawnPages(entries);
  const pairs = pairsOf(pages);
  const at = placeOnGlobe(placeNodes(pages), pairs);
  const look = LOOKS.phone;
  const gp: GPage[] = pages.map((p) => {
    const you = p.id === YOU;
    const ring = you ? 0 : p.ring;
    const label = labelOf(p);
    return {
      id: p.id,
      you,
      ring,
      kind: p.kind,
      group: "people",
      ...(at.get(p.id) ?? { x: 0, y: 0, z: 1 }),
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
  return { pages: gp, links, you: gp.findIndex((p) => p.you), kin, stars: [], ink: INK, look, text: 1, photos: [], quiet: quietAlpha(gp.length - 1) };
}

const CAM: CamIn = { yaw: 0, pitch: 0, zoom: 1, w: 390, h: 520, cx: 195, cy: 260, r0: 160 };
const STILL: StateIn = { sel: -1, selT: 0, back: 1, focus: [], focusT: 0, hover: -1, reveal: 1, light: -1, t: 0 };

/** Every number a frame hands the painters, so a NaN anywhere shows. */
function numbersOf(f: Frame): number[] {
  return [
    f.cx,
    f.cy,
    f.R,
    f.edge,
    f.alpha,
    ...f.stars,
    ...[...f.front, ...f.back].flatMap((n) => [n.x, n.y, n.z, n.r, n.a, n.name, n.card, n.bx, n.by, n.bw, n.bh]),
    ...f.dots.flatMap((d) => [d.a, ...d.pts]),
    ...(f.sphere?.strokes ?? []).flatMap((s) => [s.a, ...s.pts]),
    f.glow.breath,
    f.glow.ring,
  ];
}

describe("a small world's globe, as the scene draws it", () => {
  const alone = modelOf([page(YOU, "You", 1)]);
  const one = modelOf([page(YOU, "You", 1), page("ana", "Ana", 1)]);
  const nothing = modelOf([]);

  it("draws you at the front and centre of a globe of you alone, with the sphere round you, and nothing NaN", () => {
    const f = frameOf(alone, CAM, STILL);
    expect(alone.pages.map((p) => p.you)).toEqual([true]);
    expect(alone.quiet).toBe(QUIET_ALPHA);
    expect(f.front).toHaveLength(1);
    const you = f.front[0]!;
    expect([you.x, you.y]).toEqual([CAM.cx, CAM.cy]);
    expect(you.a).toBeGreaterThan(0.9);
    expect(f.sphere?.strokes.length).toBeGreaterThan(0);
    expect(numbersOf(f).every(Number.isFinite)).toBe(true);
  });

  it("draws you alone where the pages have no page of yours (the sample pages' empty set), and nothing NaN", () => {
    const f = frameOf(nothing, CAM, STILL);
    expect(nothing.you).toBe(0);
    expect(f.front.map((n) => n.i)).toEqual([0]);
    expect(numbersOf(f).every(Number.isFinite)).toBe(true);
  });

  it("draws you and one page, the sphere a little fainter, and nothing NaN", () => {
    const f = frameOf(one, CAM, STILL);
    expect(one.pages).toHaveLength(2);
    expect(one.quiet).toBeLessThan(QUIET_ALPHA);
    expect(one.quiet).toBeGreaterThan(0);
    expect(f.front.length + f.back.length).toBe(2);
    expect(numbersOf(f).every(Number.isFinite)).toBe(true);
  });

  it("turns the sphere on the ambient clock while you stay at the front, and holds it still at 0 (Reduce Motion)", () => {
    const still = frameOf(alone, CAM, STILL);
    const later = frameOf(alone, CAM, { ...STILL, t: 12 });
    expect(later.front[0]!.x).toBe(still.front[0]!.x);
    expect(later.front[0]!.y).toBe(still.front[0]!.y);
    const pts = (f: Frame) => (f.sphere?.strokes ?? []).flatMap((s) => s.pts);
    expect(pts(later)).not.toEqual(pts(still));
    expect(pts(frameOf(alone, CAM, { ...STILL, t: 0 }))).toEqual(pts(still));
  });

  it("draws no sphere once the pages carry the globe on their own", () => {
    const many = modelOf([page(YOU, "You", 1), ...Array.from({ length: QUIET_PAGES }, (_, i) => page(`p${i}`, `P${i}`, i < 5 ? 1 : 2))]);
    expect(many.quiet).toBe(0);
    expect(frameOf(many, CAM, STILL).sphere).toBeNull();
  });

  it("draws a page of little importance fainter, until it is hovered", () => {
    const dimmed: GModel = { ...one, pages: one.pages.map((p) => (p.you ? p : { ...p, dim: 0.4 })) };
    const alpha = (f: Frame) => [...f.front, ...f.back].find((n) => !dimmed.pages[n.i].you)?.a ?? Number.NaN;
    const whole = alpha(frameOf(one, CAM, STILL));
    expect(alpha(frameOf(dimmed, CAM, STILL))).toBeCloseTo(whole * 0.4, 5);
    const at = dimmed.pages.findIndex((p) => !p.you);
    expect(alpha(frameOf(dimmed, CAM, { ...STILL, hover: at }))).toBeCloseTo(whole, 5);
    const you = (f: Frame) => [...f.front, ...f.back].find((n) => dimmed.pages[n.i].you)?.a;
    expect(you(frameOf(dimmed, CAM, STILL))).toBe(you(frameOf(one, CAM, STILL)));
  });
});
