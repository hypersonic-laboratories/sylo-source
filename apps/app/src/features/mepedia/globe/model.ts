/**
 * The globe's model: everything about the drawing that doesn't change while you turn it, made once
 * per set of pages, theme, look and text size (never per frame). A new list of the same pages, alike in all the globe draws, is the
 * same set (./steady), so the model keeps its identity while the pages' other parts move. The scene (scene.ts) reads it every
 * frame with the camera; both renderers paint from that.
 *
 *   const model = useGlobeModel(pages, 'phone')
 *
 * Plain numbers and strings only, so the native canvas's worklet can carry it to the UI thread.
 */
import { t } from "@lingui/core/macro";
import { useMemo, useState } from "react";

import { type Scheme, useTheme } from "@/design";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useFontScale } from "../../../ui/useFontScale";
import type { PageEntry } from "../pages/source";
import { EDGE, type Group, groupOf, kindColor, kindInk, kindMarkOnSolid, kindTint } from "../palette";
import { type Kind, YOU } from "../types";
import { type Face, useFaces } from "./faces";
import { measureText } from "./measure";
import { type GlobeLook, LOOKS, type LookSpec, labelOf, pairsOf, placeNodes } from "./nodes";
import { placeOnGlobe } from "./place";
import { quietAlpha } from "./quiet";
import { arcPoints, seeded } from "./sphere";
import { steadyPages } from "./steady";
import { dimOf } from "./weight";

// the looks and the placement's inputs are plain functions of the pages (./nodes): handed on from here, where the screens find them
export { type GlobeLook, LOOKS, type LookSpec, labelOf, pairsOf, textWidth } from "./nodes";

/** Names on the globe grow with the text up to this (a map is chrome-dense: the chips' cap, LifeMap's). */
export const LABEL_MAX = 1.2;

/** One page as the globe draws it. */
export type GPage = {
  id: string;
  you: boolean;
  ring: number;
  kind: Kind;
  group: Group;
  /** Where it sits (a unit vector, world space). */
  x: number;
  y: number;
  z: number;
  /** Disc radius at the front (pt). */
  r: number;
  /** The name on the globe and its width (pt, measured in the canvas's own font). */
  label: string;
  lw: number;
  /** The zoomed card: its name's width, and what the page is to you with its width (pt). */
  cw: number;
  role: string;
  rw: number;
  /** Its colours: the kind's hue, the disc's tint, the mark on the tint, the mark on the solid hue. */
  hue: string;
  tint: string;
  ink: string;
  onSolid: string;
  /** Its mark: a person's initial (no picture), else its kind's glyph (marks.ts), or its picture. */
  initial: string;
  photo: number | null;
  /** How whole its disc is drawn by how much the page matters (./weight): 1 for You and for pages with no importance yet. */
  dim: number;
};

export type GLink = { a: number; b: number; spoke: boolean; pts: number[] };

/** The globe's colours in this theme (dark gets its own numbers). */
export type GInk = {
  scheme: Scheme;
  /** The space the constellation hangs in (the page's canvas). */
  space: string;
  line: string;
  strong: string;
  star: string;
  starAlpha: number;
  /** Names: the ink, and the halo that keeps them clear of lines (the space's own colour). */
  name: string;
  halo: string;
  /** The zoomed cards. */
  card: string;
  cardEdge: string;
  role: string;
  /** You: your blue, the mark on it, and the glow round you. */
  you: string;
  youMark: string;
  youHalo: string;
  /** The light from you to a page (Sylo Light: blue at you, lilac, coral at the page). */
  light: [string, string, string];
};

export type GModel = {
  pages: GPage[];
  links: GLink[];
  /** Index of You (−1 when your page isn't there). */
  you: number;
  /** Each page's linked pages (indices). */
  kin: number[][];
  /** Stars on the sky's sphere: x, y, z, size, brightness. */
  stars: number[];
  ink: GInk;
  look: LookSpec;
  /** The names' text scale (capped). */
  text: number;
  /** The pictures (bundled image modules, or data addresses), by GPage.photo. */
  photos: Face[];
  /** The quiet globe's sphere: its opacity for a world this small (./quiet), 0 where the pages carry the globe on their own. */
  quiet: number;
};

export function useGlobeModel(drawn: readonly PageEntry[], lookName: GlobeLook): GModel {
  // the same list while nothing the globe draws has changed (./steady): an article read is never a new globe
  useLanguageUpdates();
  // the card says "Your own page" in the language on screen, so a change of language makes the model again
  const locale = i18n.locale;
  const pages = useSteadyPages(drawn);
  const faces = useFaces(pages);
  const { colors, scheme } = useTheme();
  const text = Math.min(useFontScale(), LABEL_MAX);
  // where pages sit depends on the pages alone (not the size, the theme or the text)
  const placed = useMemo(() => {
    const links = pairsOf(pages);
    return { links, at: placeOnGlobe(placeNodes(pages), links) };
  }, [pages]);

  const ink = useMemo<GInk>(() => {
    const dark = scheme === "dark";
    const edge = EDGE[scheme];
    const stops = dark ? ["#4A93D6", "#E8B7E2", "#FF8A63"] : ["#2F7EC0", "#D99BD2", "#F27855"];
    return {
      scheme,
      space: colors.bg.canvas,
      line: edge.line,
      strong: edge.strong,
      star: dark ? "#FFFFFF" : "#111217",
      starAlpha: dark ? 0.55 : 0.2,
      name: colors.text.primary,
      halo: colors.bg.canvas,
      card: colors.bg.surface,
      cardEdge: dark ? "rgba(255,255,255,0.10)" : "rgba(17,18,23,0.10)",
      role: colors.text.secondary,
      you: colors.bubble.meBg,
      youMark: colors.bubble.meText,
      youHalo: colors.accent.solid,
      light: [stops[0], stops[1], stops[2]],
    };
  }, [scheme, colors]);

  return useMemo<GModel>(() => {
    const look = LOOKS[lookName];
    const index = new Map(pages.map((p, i) => [p.id, i]));
    const photos: Face[] = [];
    const gp: GPage[] = pages.map((p, i) => {
      const you = p.id === YOU;
      const face = faces[i] ?? null;
      const ring = you ? 0 : p.ring;
      const v = placed.at.get(p.id) ?? { x: 0, y: 0, z: 1 };
      const label = labelOf(p);
      const role = you ? t`Your own page` : (p.role ?? p.second);
      const hue = you ? colors.bubble.meBg : kindColor(p.kind, scheme);
      return {
        id: p.id,
        you,
        ring,
        kind: p.kind,
        group: groupOf(p),
        x: v.x,
        y: v.y,
        z: v.z,
        r: look.disc[ring],
        label,
        lw: measureText(label, look.label * text, ring <= 1 ? look.strong : "400"),
        cw: measureText(label, look.cardName * text, "600"),
        // the zoomed card's line: what the page is to you, or where a source doesn't say, its own second line
        role,
        rw: measureText(role, look.cardRole * text, "400"),
        hue,
        tint: you ? hue : kindTint(p.kind, scheme),
        ink: you ? colors.bubble.meText : kindInk(p.kind, scheme),
        onSolid: you ? colors.bubble.meText : kindMarkOnSolid(p.kind, scheme),
        initial: (p.name.trim()[0] ?? "?").toUpperCase(),
        photo: face === null ? null : photos.push(face) - 1,
        dim: you ? 1 : dimOf(p.importance),
      };
    });
    const links: GLink[] = [];
    for (const l of placed.links) {
      const a = index.get(l.a);
      const b = index.get(l.b);
      if (a === undefined || b === undefined) continue;
      links.push({ a, b, spoke: gp[a].you || gp[b].you, pts: arcPoints(gp[a], gp[b]) });
    }
    const kin: number[][] = gp.map(() => []);
    for (const l of links) {
      kin[l.a].push(l.b);
      kin[l.b].push(l.a);
    }
    const youAt = gp.findIndex((p) => p.you);
    return {
      pages: gp,
      links,
      you: youAt,
      kin,
      stars: STARS,
      ink,
      look,
      text,
      photos,
      quiet: quietAlpha(gp.filter((p) => !p.you).length),
    };
  }, [pages, faces, placed, lookName, text, ink, colors, scheme, locale]);
}

/** The pages kept while they draw the same globe: a new list only where something the globe draws changed (./steady). */
function useSteadyPages(pages: readonly PageEntry[]): readonly PageEntry[] {
  const [kept, setKept] = useState(pages);
  const steady = steadyPages(kept, pages);
  // adjusting state to a prop (React's own pattern): the next render keeps the new list
  if (steady !== kept) setKept(steady);
  return steady;
}

/** The sky: seeded stars on a sphere, a few bright and most faint (never twinkling: they move only with your hand). */
const STARS: number[] = (() => {
  const out: number[] = [];
  const n = 220;
  for (let i = 0; i < n; i++) {
    const id = `star-${i}`;
    // uniform on the sphere
    const u = seeded(id, 1) * 2 - 1;
    const t = seeded(id, 2) * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const mag = Math.pow(seeded(id, 3), 3);
    out.push(s * Math.cos(t), u, s * Math.sin(t), 0.5 + mag * 1.1, 0.18 + 0.82 * mag);
  }
  return out;
})();
