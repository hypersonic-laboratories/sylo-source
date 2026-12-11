/**
 * The pack glyph that fits an app which names none (or one the pack lacks): the pack's own search over the words of its name, then of its description, so a
 * "Claude usage" app draws a chart and "Eats" a fork and knife. Deterministic and offline; nothing found gives the pack's default. A manifest's own `app.glyph` always wins (see podArtOf).
 */
import { DEFAULT_GLYPH_ID, searchGlyphs } from "@sylo/bundle/glyph-pack";

/** Words the pack's search words do not hold, said in the ways apps are named, mapped to ones it does. */
const SAME: Readonly<Record<string, string>> = {
  eats: "food",
  meals: "food",
  dinner: "food",
  lunch: "food",
  groceries: "shopping",
  trips: "travel",
  workout: "fitness",
  workouts: "fitness",
  sparks: "sparkle",
  receipts: "receipt",
  taxes: "money",
  expenses: "money",
  spending: "money",
};

const FILLER = new Set([
  "the",
  "and",
  "for",
  "with",
  "your",
  "you",
  "that",
  "this",
  "from",
  "into",
  "each",
  "app",
  "apps",
  "shows",
  "show",
  "reads",
  "keeps",
  "sylo",
]);

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length >= 3 && !FILLER.has(word));

/** A word and what the pack may hold it as: the word, its singular, and its plain synonym. */
const variants = (word: string): string[] => {
  const alike = SAME[word];
  const singular = word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : undefined;
  return [word, ...(singular === undefined ? [] : [singular]), ...(alike === undefined ? [] : [alike])];
};

const search = (text: string): string | undefined => {
  const query = wordsOf(text).flatMap(variants).join(" ");
  return query === "" ? undefined : searchGlyphs(query, 1)[0]?.id;
};

/** The glyph id for an app of this name and description; the pack's default when no word of either fits one. */
export function inferGlyphId(name: string | undefined, description?: string): string {
  return (name === undefined ? undefined : search(name)) ?? (description === undefined ? undefined : search(description.slice(0, 160))) ?? DEFAULT_GLYPH_ID;
}
