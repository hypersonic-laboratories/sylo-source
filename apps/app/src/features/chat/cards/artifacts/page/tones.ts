/**
 * A page's colours: its tone's accent for words (held to 4.5:1 on the canvas in both themes) and three art colours for the head's drawing.
 * A page that names no tone gets one from its title, so two pages in a list are not the same colour by default.
 */
import { type PageTone, pageTones } from "@sylo/protocol/client/doc-page";

import type { Scheme } from "@/design";

export type Tone = {
  /** The accent for words: the title's last words, the kicker, the numbers. */
  text: string;
  /** The art: a ground, a second and a third colour. */
  a: string;
  b: string;
  c: string;
  /** The ink the art's dots and edges are drawn in. */
  ink: string;
  /** The page's paper on a card or a tile: a wash of the tone, light in the light theme and deep in the dark. */
  paper: string;
};

const LIGHT: Record<PageTone, Tone> = {
  coral: { text: "#C4401F", a: "#F27855", b: "#F5C451", c: "#E8537A", ink: "#2A1A1A", paper: "#FBEEE6" },
  ocean: { text: "#1F64A3", a: "#2F7EC0", b: "#6DBBE5", c: "#F5C451", ink: "#10243A", paper: "#E9F1F8" },
  forest: { text: "#1F7A53", a: "#3FB67F", b: "#F5C451", c: "#2F7EC0", ink: "#10281D", paper: "#E8F3EC" },
  plum: { text: "#7A3FA8", a: "#8F63C9", b: "#E8B7E2", c: "#F27855", ink: "#241433", paper: "#F1EAF7" },
  gold: { text: "#8A5600", a: "#F5A524", b: "#F5C451", c: "#C2332E", ink: "#2E1D05", paper: "#FAF0DC" },
  slate: { text: "#3F4A5A", a: "#6B7A90", b: "#A1ADBD", c: "#F27855", ink: "#161B24", paper: "#ECEFF3" },
};

const DARK: Record<PageTone, Tone> = {
  coral: { text: "#FF8A63", a: "#E5603E", b: "#F5C451", c: "#E8537A", ink: "#0B0B0C", paper: "#2B1913" },
  ocean: { text: "#7CBCF0", a: "#2A70B8", b: "#6DBBE5", c: "#F5C451", ink: "#0B0B0C", paper: "#12202D" },
  forest: { text: "#43C187", a: "#23845A", b: "#F5C451", c: "#2F7EC0", ink: "#0B0B0C", paper: "#12261D" },
  plum: { text: "#C79BF0", a: "#7F56BD", b: "#E8B7E2", c: "#F27855", ink: "#0B0B0C", paper: "#221730" },
  gold: { text: "#FAAD40", a: "#C98A12", b: "#F5C451", c: "#C2332E", ink: "#0B0B0C", paper: "#2A200C" },
  slate: { text: "#A8B3C4", a: "#56637A", b: "#A1ADBD", c: "#F27855", ink: "#0B0B0C", paper: "#1B2029" },
};

/** A small stable number from words (FNV-1a), for a page's own tone and drawing. */
export function seedOf(words: string): number {
  let h = 2166136261;
  for (const ch of words) {
    h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619);
  }
  return h >>> 0;
}

export const toneOf = (tone: PageTone | undefined, title: string): PageTone => tone ?? pageTones[seedOf(title) % pageTones.length] ?? "coral";

export const paletteOf = (scheme: Scheme, tone: PageTone): Tone => (scheme === "dark" ? DARK : LIGHT)[tone];
