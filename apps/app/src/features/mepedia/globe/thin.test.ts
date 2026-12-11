// A crowded globe thins itself so its front reads (./scene): the names and links of pages that matter little wait until you turn to them,
// and a name that is shown stays whole instead of fading with its page's depth or weight.
import { describe, expect, it } from "vitest";

import { YOU } from "../types";

import type { GInk, GLink, GModel, GPage } from "./model";
import { LOOKS } from "./nodes";
import { type CamIn, frameOf, type StateIn } from "./scene";
import { arcPoints } from "./sphere";

const look = LOOKS.phone;
const page = (id: string, ring: 0 | 1 | 2 | 3, v: { x: number; y: number; z: number }, dim = 1): GPage => ({
  id,
  you: id === YOU,
  ring,
  kind: "person",
  group: "people",
  ...v,
  r: look.disc[ring],
  label: id,
  lw: 30,
  cw: 30,
  role: "",
  rw: 0,
  hue: "#4A93D6",
  tint: "#223344",
  ink: "#FFFFFF",
  onSolid: "#FFFFFF",
  initial: "A",
  photo: null,
  dim,
});
const CAM: CamIn = { yaw: 0, pitch: 0, zoom: 1, w: 360, h: 380, cx: 180, cy: 190, r0: 150 };
const STILL: StateIn = { sel: -1, selT: 0, back: 1, focus: [], focusT: 0, hover: -1, reveal: 1, light: -1, t: 0 };
/** A point `z` deep on the front, off to the left. */
const deep = (z: number) => ({ x: -Math.sqrt(1 - z * z), y: 0, z });

/** You, one page of `ring` at depth `z` (the one looked at), and `crowd - 2` pages on the far side out of its way, none linked to it. */
function model(crowd: number, ring: 1 | 2 | 3, z: number, dim = 1): GModel {
  const pages = [page(YOU, 0, { x: 0, y: 0, z: 1 }), page("test", ring, deep(z), dim)];
  for (let k = 0; k < crowd - 2; k++) pages.push(page(`far${k}`, 3, { x: Math.cos(k), y: Math.sin(k) * 0.5, z: -0.8 }));
  return { pages, links: [], you: 0, kin: pages.map(() => []), stars: [], ink: { line: "#999999" } as unknown as GInk, look, text: 1, photos: [], quiet: 0 };
}
const nameOf = (m: GModel) => frameOf(m, CAM, STILL).front.find((n) => n.i === 1)?.name ?? 0;

describe("a name on the globe", () => {
  it("stays whole once it is there, whatever its page's depth or weight", () => {
    for (const z of [0.5, 0.7, 0.95]) expect(nameOf(model(9, 1, z, 0))).toBeGreaterThan(0.95);
    expect(nameOf(model(9, 1, 0.45))).toBeGreaterThan(0.95);
  });

  it("is there at once for a page in a small world, and waits in a crowd for one that matters little to face you", () => {
    // a far-side page (ring 3) just round the rim: named in a few pages, not in sixty
    expect(nameOf(model(9, 3, 0.4))).toBeGreaterThan(0.95);
    expect(nameOf(model(60, 3, 0.4))).toBe(0);
    expect(nameOf(model(60, 3, 0.95))).toBeGreaterThan(0.95);
    // the inner rings keep theirs in the crowd
    expect(nameOf(model(60, 1, 0.5))).toBeGreaterThan(0.95);
    expect(nameOf(model(60, 2, 0.5))).toBeGreaterThan(0.95);
    // the second ring sits 0.4 deep at rest: its names are whole there, never half faded
    expect(nameOf(model(60, 2, 0.4))).toBeGreaterThan(0.95);
    expect(nameOf(model(60, 1, 0.4))).toBeGreaterThan(0.95);
  });

  it("is never fainter for the crowd than for a small world once shown", () => {
    for (const ring of [1, 2, 3] as const) {
      const shown = nameOf(model(60, ring, 0.95));
      expect(shown).toBeGreaterThan(0.95);
    }
  });
});

/** You, ring-3 pages and one link between two of them (or from you to one), the pair on the far side or turned to face you. */
function linked(crowd: number, spoke: boolean, facing = false): GModel {
  const m = model(crowd, 3, 0.95);
  const pages = m.pages;
  const [a, b] = spoke ? [0, 2] : [2, 3];
  pages[2] = { ...pages[2], ...(facing ? deep(0.8) : { x: -0.6, y: 0.2, z: -Math.sqrt(1 - 0.4) }), id: "x" };
  pages[3] = { ...pages[3], ...(facing ? { x: 0.5, y: 0.3, z: Math.sqrt(1 - 0.34) } : { x: 0.5, y: 0.3, z: -Math.sqrt(1 - 0.34) }), id: "y" };
  const links: GLink[] = [{ a, b, spoke, pts: arcPoints(pages[a], pages[b]) }];
  return { ...m, links };
}
const dots = (m: GModel) => frameOf(m, CAM, STILL).dots.reduce((n, r) => n + r.pts.length, 0);

describe("a link in a crowd", () => {
  it("is drawn in a small world between any two pages", () => {
    expect(dots(linked(9, false))).toBeGreaterThan(0);
  });

  it("is dropped between pages that matter little while they are round the back, and a link of yours never is", () => {
    expect(dots(linked(60, false))).toBe(0);
    expect(dots(linked(60, true))).toBeGreaterThan(0);
  });

  it("comes back as the pages turn to face you", () => {
    expect(dots(linked(60, false, true))).toBeGreaterThan(0);
  });
});
