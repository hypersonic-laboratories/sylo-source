/**
 * The seven die-cut shapes a sticker is cut in, one per pack (the catalog's STICKER_PACK_SHAPES): Hello a circle, Everyday a rounded square,
 * Together a speech bubble, Memory a dog-eared page, Connections a ticket stub, Rhythm a scalloped badge, Secret a star. Each is one closed SVG path in the sticker's
 * 120-unit box, kept 6 units in from the edge so the white rim (drawn as a 12-unit stroke of the same path) and the shadow under it fit.
 * The page and the ticket each have a detail drawn over the face: the page's folded corner, the ticket's tear line.
 *
 * Pure strings, made once at import: StickerArt draws them, model.test.ts checks they stay inside the box.
 */
import type { StickerShape } from "@sylo/protocol/client/stickers";

/** A shape's outline, and the detail drawn over its face, if it has one. */
export type ShapePath = { readonly d: string; readonly detail?: string };

/** A number for a path: two decimals at most, no trailing zeros. */
const n = (value: number): string => String(Math.round(value * 100) / 100);

/** A scalloped badge: `count` small arcs round a circle of radius `radius` about (60, 60), bulging out. */
function scallops(count: number, radius: number, bump: number): string {
  const at = (i: number) => {
    const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
    return [60 + radius * Math.cos(angle), 60 + radius * Math.sin(angle)];
  };
  const [x0, y0] = at(0);
  let d = `M${n(x0)} ${n(y0)}`;
  for (let i = 1; i <= count; i++) {
    const [x, y] = at(i);
    d += ` A${bump} ${bump} 0 0 1 ${n(x)} ${n(y)}`;
  }
  return `${d} Z`;
}

/** A five-pointed star about (60, 64): points `outer` out, the valleys between them `inner` out, the first point straight up. */
function star(outer: number, inner: number): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = (i / 10) * Math.PI * 2 - Math.PI / 2;
    points.push(`${n(60 + radius * Math.cos(angle))} ${n(64 + radius * Math.sin(angle))}`);
  }
  return `M${points.join(" L")} Z`;
}

const SHAPES: Readonly<Record<StickerShape, ShapePath>> = Object.freeze({
  circle: { d: "M60 8 A52 52 0 1 1 60 112 A52 52 0 1 1 60 8 Z" },
  "rounded-square": { d: "M32 10 H88 A22 22 0 0 1 110 32 V88 A22 22 0 0 1 88 110 H32 A22 22 0 0 1 10 88 V32 A22 22 0 0 1 32 10 Z" },
  // a rounded bubble, its tail at the lower left
  "speech-bubble": { d: "M32 10 H88 A22 22 0 0 1 110 32 V74 A22 22 0 0 1 88 96 H50 L30 112 L34 96 H32 A22 22 0 0 1 10 74 V32 A22 22 0 0 1 32 10 Z" },
  // the top right corner folded down toward the reader
  "dog-eared-page": {
    d: "M20 8 H82 L106 32 V106 A6 6 0 0 1 100 112 H20 A6 6 0 0 1 14 106 V14 A6 6 0 0 1 20 8 Z",
    detail: "M82 8 V26 A6 6 0 0 0 88 32 H106 Z",
  },
  // a notch either side, and the tear line near the right end
  "ticket-stub": {
    d: "M16 18 H104 A8 8 0 0 1 112 26 V51 A9 9 0 0 0 112 69 V94 A8 8 0 0 1 104 102 H16 A8 8 0 0 1 8 94 V69 A9 9 0 0 0 8 51 V26 A8 8 0 0 1 16 18 Z",
    detail: "M92 24 V96",
  },
  "scalloped-badge": { d: scallops(16, 47, 10) },
  star: { d: star(54, 28) },
});

/** The outline (and detail) of `shape`, in the 120-unit box. */
export function shapePath(shape: StickerShape): ShapePath {
  return SHAPES[shape];
}
