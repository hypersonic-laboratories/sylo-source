/**
 * The tab glyphs taken apart, for the web sidebar's hover motion (the founder: "their icons make the
 * movement of what the icon represents"). The paths stay the generator's (design/glyphs/sylo-nav.ts,
 * never hand-edited): each is split into its contours (absolute M/L/C/Z), every hole goes with the
 * smallest shape around it, and the shapes are named by where they sit, so a part can move on its
 * own while the glyph at rest draws exactly as the one path did.
 *
 *   const p = glyphParts('chat', paths, 'idle');   // { chat: { body, dots } } … or null
 *
 * Where a glyph's parts can't be found (a regenerated path with a new shape), this returns null and
 * the glyph simply doesn't move: never a broken drawing.
 */
import type { NavGlyphId, NavGlyphPaths } from "@/design/glyphs/sylo-nav";

export type Box = [number, number, number, number];
/** One closed contour: its path, its box, its winding (the sign of its area, y down). */
type Contour = { d: string; box: Box; area: number };
/** A filled shape: its outline and the holes inside it, drawn as one path (nonzero keeps the holes). */
export type Shape = { d: string; box: Box; holes: string[] };

export type Parts =
  | { id: "chat"; body: Shape; dots: string[] }
  | { id: "today"; rays: string[]; sun: Shape; sea: Shape; horizonY: number; split: boolean; horizon?: Shape }
  | { id: "things"; edges: string[]; card: Shape; check: string }
  | { id: "ideas"; bulb: Shape; base: Shape }
  | { id: "mepedia"; globe: Shape[]; piece: Shape }
  // a body with marks on it: ink on the outline at rest, holes in the solid one (`solid`), where they move inside a mask
  | { id: "feed"; body: Shape; lines: string[]; solid: boolean }
  | { id: "library"; body: Shape; key: string; solid: boolean }
  | { id: "remote"; body: Shape; chevron: string; caret: string; solid: boolean };

function contours(d: string): Contour[] {
  return d
    .split(/(?=M)/)
    .filter((c) => c.trim())
    .map((c) => {
      const n = (c.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
      const xs = n.filter((_, i) => i % 2 === 0);
      const ys = n.filter((_, i) => i % 2 === 1);
      let area = 0;
      for (let i = 0; i < xs.length; i++) {
        const j = (i + 1) % xs.length;
        area += xs[i] * ys[j] - xs[j] * ys[i];
      }
      return { d: c.trim(), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as Box, area: area / 2 };
    });
}

const inside = (a: Box, b: Box) => a[0] >= b[0] - 0.01 && a[1] >= b[1] - 0.01 && a[2] <= b[2] + 0.01 && a[3] <= b[3] + 0.01;
const sizeOf = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/** Outlines (the outermost winding) with their holes (the other winding), each hole in the smallest outline around it. */
function shapes(cs: Contour[]): Shape[] {
  if (!cs.length) return [];
  const outerSign = Math.sign(cs.reduce((m, c) => (sizeOf(c.box) > sizeOf(m.box) ? c : m)).area);
  const outers = cs.filter((c) => Math.sign(c.area) === outerSign);
  const out: Shape[] = outers.map((o) => ({ d: o.d, box: o.box, holes: [] }));
  for (const h of cs.filter((c) => Math.sign(c.area) !== outerSign)) {
    const home = out.filter((o) => inside(h.box, o.box)).sort((a, b) => sizeOf(a.box) - sizeOf(b.box))[0];
    home?.holes.push(h.d);
  }
  return out;
}

export const pathOf = (s: Shape) => [s.d, ...s.holes].join("");
const w = (b: Box) => b[2] - b[0];
const h = (b: Box) => b[3] - b[1];

/** The parts of one state of a glyph, or null when they can't be told apart. */
export function glyphParts(id: NavGlyphId, paths: NavGlyphPaths, state: "idle" | "selected"): Parts | null {
  const cs = contours(paths[state]);
  const all = shapes(cs);
  if (id === "chat") {
    // the bubble is the biggest shape; the dots are small (filled in idle, holes in the solid one)
    const body = all.reduce((m, s) => (sizeOf(s.box) > sizeOf(m.box) ? s : m));
    const small = (s: string) => {
      const b = contours(s)[0].box;
      return w(b) < 4 && h(b) < 4;
    };
    const dots = state === "idle" ? all.filter((s) => s !== body).map((s) => s.d) : body.holes.filter(small);
    if (dots.length !== 3) return null;
    const ring = { ...body, holes: state === "idle" ? body.holes : body.holes.filter((x) => !small(x)) };
    return { id, body: ring, dots: [...dots].sort((a, b) => contours(a)[0].box[0] - contours(b)[0].box[0]) };
  }
  if (id === "today") {
    // four rays up top, a line of sea at the foot; idle: the dome and the horizon are one outline
    const rays = all.filter((s) => h(s.box) < 5 && w(s.box) < 5 && s.box[1] < 10).map((s) => s.d);
    const sea = all.find((s) => s.box[1] > 17);
    const rest = all.filter((s) => !rays.includes(s.d) && s !== sea);
    if (rays.length !== 4 || !sea) return null;
    if (state === "selected") {
      const dome = rest.find((s) => s.box[3] < 14.6);
      const horizon = rest.find((s) => s.box[1] > 14.5 && w(s.box) > 15);
      if (!dome || !horizon) return null;
      return { id, rays, sun: dome, sea, horizon, horizonY: horizon.box[1], split: false };
    }
    const sunAndLine = rest.find((s) => w(s.box) > 15);
    if (!sunAndLine) return null;
    // the horizon's upper edge: the lowest point of the dome's inner hole (its arc stands on it)
    const inner = sunAndLine.holes.map((x) => contours(x)[0].box);
    const horizonY = inner.length ? Math.max(...inner.map((b) => b[3])) : 14.75;
    return { id, rays, sun: sunAndLine, sea, horizonY, split: true };
  }
  if (id === "things") {
    // two thin edges peek above the card; the check sits inside it (filled in idle, a hole when solid)
    const edges = all.filter((s) => h(s.box) < 2.5).map((s) => s.d);
    const card = all.find((s) => w(s.box) > 15 && h(s.box) > 10);
    if (edges.length !== 2 || !card) return null;
    if (state === "idle") {
      const check = all.find((s) => s !== card && !edges.includes(s.d) && inside(s.box, card.box));
      if (!check) return null;
      return { id, edges, card, check: check.d };
    }
    if (card.holes.length !== 1) return null;
    return { id, edges, card: { ...card, holes: [] }, check: card.holes[0] };
  }
  if (id === "ideas") {
    // the glass (a hole in the solid one for its glint) and the bar of base a seam below it
    const base = all.find((s) => s.box[1] > 18);
    const bulb = all.find((s) => s !== base && h(s.box) > 10);
    if (!base || !bulb) return null;
    return { id, bulb, base };
  }
  if (id === "feed" || id === "library" || id === "remote") {
    // the biggest shape is the body (the page, the folder, the bubble); its marks are shapes of their own at rest, and its holes when solid
    const body = all.reduce((m, s) => (sizeOf(s.box) > sizeOf(m.box) ? s : m));
    const solid = state === "selected";
    const boxed = (solid ? body.holes : all.filter((s) => s !== body).map((s) => s.d)).map((d) => ({ d, box: contours(d)[0].box }));
    // the page's lines, the folder's keyhole and the prompt's two strokes are small and sit inside the body; the solid page's long slit is its own
    const marks = boxed.filter((m) => inside(m.box, body.box) && h(m.box) < 9 && w(m.box) < 9).sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    const rest = { ...body, holes: solid ? body.holes.filter((x) => !marks.some((m) => m.d === x)) : body.holes };
    if (id === "feed") return marks.length === 3 ? { id, body: rest, lines: marks.map((m) => m.d), solid } : null;
    if (id === "library") return marks.length === 1 ? { id, body: rest, key: marks[0].d, solid } : null;
    // the prompt: a tall chevron and a flat caret after it
    const chevron = marks.find((m) => h(m.box) > 4);
    const caret = marks.find((m) => h(m.box) < 3);
    return marks.length === 2 && chevron && caret ? { id, body: rest, chevron: chevron.d, caret: caret.d, solid } : null;
  }
  if (id === "mepedia") {
    // the piece lifting out sits up and to the right, apart from the sphere
    const piece = all.find((s) => s.box[0] > 10 && s.box[3] < 11.5);
    const globe = all.filter((s) => s !== piece);
    if (!piece || !globe.length) return null;
    return { id, globe, piece };
  }
  return null;
}

/** The glyph's own box (all its points), where its ink gradient spans, as one path's would. */
export function boxOf(d: string): Box {
  const bs = contours(d).map((c) => c.box);
  return [Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))];
}
