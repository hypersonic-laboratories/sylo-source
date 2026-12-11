/**
 * What the globe's placement is worked out from, as plain functions of the pages: each page's ring and the room its name needs, and
 * every connected pair once. Nothing here knows a theme, a window or a renderer (model.ts adds those), so the placement can be worked
 * out, and checked, from pages alone.
 *
 *   placeOnGlobe(placeNodes(pages), pairsOf(pages))   // where each page sits (place.ts)
 */
import type { PageEntry } from "../pages/source";
import { YOU } from "../types";

import type { PlaceNode } from "./place";

/** The globe's two looks: a phone's (and the narrow web's), and the wide web's stage. */
export type GlobeLook = "phone" | "wide";

export type LookSpec = {
  /** Disc radius by ring at the globe's front (pt): you, then rings 1–3. */
  disc: readonly [number, number, number, number];
  /** Name size (pt), its line, and its gap under the disc. */
  label: number;
  line: number;
  gap: number;
  /** The zoomed card's name and role sizes (pt). */
  cardName: number;
  cardRole: number;
  /** The inner rings' names, a weight heavier. */
  strong: "500" | "600";
};
export const LOOKS: Record<GlobeLook, LookSpec> = {
  phone: { disc: [23, 18, 15, 14], label: 12, line: 16, gap: 4, cardName: 13, cardRole: 12, strong: "500" },
  wide: { disc: [28, 22, 18, 16], label: 13, line: 18, gap: 5, cardName: 14, cardRole: 12, strong: "600" },
};

/** Every related pair once (a link is listed on both pages), you first when you're in it. */
export function pairsOf(pages: readonly Pick<PageEntry, "id" | "links">[]): { a: string; b: string }[] {
  const ids = new Set(pages.map((p) => p.id));
  const seen = new Set<string>();
  const out: { a: string; b: string }[] = [];
  for (const p of pages) {
    for (const l of p.links) {
      if (!ids.has(l.to) || l.to === p.id) continue;
      const [a, b] = l.to === YOU ? [l.to, p.id] : [p.id, l.to];
      const key = [a, b].sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ a, b });
    }
  }
  return out;
}

/**
 * A name's width (pt) at this size: computed, never measured, so nothing waits on
 * layout. The system sans by letter shape, in ems (LifeMap's estimate, which set "Home" right).
 */
export function textWidth(s: string, size: number, strong = false): number {
  let em = 0;
  for (const c of s)
    em += /[il.,'’ |!]/.test(c) ? 0.27 : /[ftjr]/.test(c) ? 0.36 : /[mwMW]/.test(c) ? 0.86 : /[A-Z]/.test(c) ? 0.68 : /[0-9]/.test(c) ? 0.6 : 0.55;
  return Math.ceil(em * size * (strong ? 1.06 : 1));
}

/** The name a page shows on the globe (You; a short name when the full one is long). */
export function labelOf(p: Pick<PageEntry, "id" | "name" | "short">): string {
  return p.short ?? p.name;
}

/** Each page as the placement reads it: spread for a phone's names at the default size (the widest a name is relative to its globe). */
export function placeNodes(pages: readonly Pick<PageEntry, "id" | "name" | "short" | "ring">[]): PlaceNode[] {
  return pages.map((p) => {
    const ring = (p.id === YOU ? 0 : p.ring) as 0 | 1 | 2 | 3;
    return { id: p.id, ring, w: Math.max(2 * LOOKS.phone.disc[ring], textWidth(labelOf(p), LOOKS.phone.label, ring <= 1)) + 8 };
  });
}
