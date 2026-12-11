// The nav glyph pack's ids (docs/specs/bundle/v1.md, rule 47): an app names one in `app.glyph` and every device draws that glyph, in the house outline and solid forms, on
// the tab bar and the sidebar. The drawings are the app's (apps/app/src/design/glyphs/pod-pack.ts); this is the part a Worker or the command line needs: which ids exist and
// which words find them. The Sylo ids are the tab bar's own glyphs.
import { GLYPH_PACK_INDEX } from "./glyph-pack-index.ts";

/** What an app that names no glyph, or one this build does not know, draws: a plain grid of tiles. */
export const DEFAULT_GLYPH_ID = "squares-four";

const SYLO_GLYPHS: readonly (readonly [string, string])[] = [
  ["sylo-chat", "chat,message,messages,sylo,conversation"],
  ["sylo-feed", "feed,posts,news,updates,sylo"],
  ["sylo-ideas", "ideas,idea,light bulb,sylo"],
  ["sylo-today", "today,day,sunrise,morning,sylo"],
  ["sylo-things", "things,tasks,todo,cards,sylo"],
  ["sylo-library", "library,files,books,sylo"],
  ["sylo-mepedia", "mepedia,memories,about me,sylo"],
  ["sylo-remote", "remote,computer,desktop,sylo"],
  ["sylo-search", "search,find,lens,sylo"],
];

export interface GlyphEntry {
  readonly id: string;
  readonly category: string;
  readonly words: readonly string[];
}

export const GLYPH_PACK: readonly GlyphEntry[] = Object.freeze([
  ...GLYPH_PACK_INDEX.map(([id, category, words]) => ({ id, category, words: words.split(",") })),
  ...SYLO_GLYPHS.map(([id, words]) => ({ id, category: "Sylo", words: words.split(",") })),
]);

const IDS: ReadonlySet<string> = new Set(GLYPH_PACK.map((entry) => entry.id));

export const isGlyphId = (id: string): boolean => IDS.has(id);

/** How well one word fits an entry: the id itself 4, a part of the id 3, a search word 2, a prefix of either 1 (of at least three letters), else 0. */
function wordScore(entry: GlyphEntry, word: string): number {
  const own = entry.id.split("-");
  if (entry.id === word) {
    return 4;
  }
  if (own.includes(word)) {
    return 3;
  }
  if (entry.words.some((each) => each.split(/[^a-z0-9]+/).includes(word))) {
    return 2;
  }
  return word.length >= 3 && (own.some((part) => part.startsWith(word)) || entry.words.some((each) => each.startsWith(word))) ? 1 : 0;
}

/** The entries that match any of the words, the best first: more of the words and closer matches (an id that is the word, a part of the id, a search word, a prefix) rank higher, then pack order. */
export function searchGlyphs(query: string, limit = 12): readonly GlyphEntry[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
  if (words.length === 0) {
    return [];
  }
  const scored: Array<{ entry: GlyphEntry; score: number; at: number }> = [];
  GLYPH_PACK.forEach((entry, at) => {
    const score = words.reduce((sum, word) => sum + wordScore(entry, word), 0);
    if (score > 0) {
      scored.push({ entry, score, at });
    }
  });
  return scored
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, limit)
    .map((each) => each.entry);
}

/** The ids by category, in pack order, for a guide or a help page. */
export function glyphsByCategory(): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, string[]>();
  for (const entry of GLYPH_PACK) {
    out.set(entry.category, [...(out.get(entry.category) ?? []), entry.id]);
  }
  return out;
}

/** What `sylo bundle glyphs` answers: the closest ids for the words, or every id by category when none are given. */
export function glyphsAnswer(words: string): string {
  if (words.trim() === "") {
    return [...glyphsByCategory()].map(([category, ids]) => `${category}: ${ids.join(" ")}`).join("\n");
  }
  const found = searchGlyphs(words, 10);
  if (found.length === 0) {
    return `No glyph matches "${words.trim().slice(0, 60)}". Try another word for what the app does, or ${DEFAULT_GLYPH_ID} (the plain default).`;
  }
  return `Closest first; put one in app.glyph:\n${found.map((entry) => `${entry.id} (${entry.category})`).join("\n")}`;
}
