import { t } from "@lingui/core/macro";
import { titleWords } from "../../fx/plain-title";

/** What a side chat is called before its first message, and after until your Sylo names it: a few words of it. */
export const NEW_TITLE = "New Side Chat";

/** A title as the person reads it: the one your Sylo has not replaced yet is in their language (the stored title stays `NEW_TITLE`). */
export function titleShown(title: string): string {
  return title === NEW_TITLE ? t`New Side Chat` : title;
}

/** A side chat's title as a surface draws it: `titleShown`, then the words alone (`titleWords`). */
export function threadTitle(title: string): string {
  return titleWords(titleShown(title));
}

/** The longest title made from a first message, in characters (code points), before it is cut back to a word. */
const MAX = 38;

/**
 * A code point that belongs to the one before it, so a cut must not fall before it: a combining mark (an accent, a variation selector),
 * an emoji's skin tone, or the joiner that makes a family emoji one. `Intl.Segmenter` would find whole characters, but Hermes lacks it.
 */
const JOINS_BEFORE = /^(?:\p{M}|‍|[\u{1F3FB}-\u{1F3FF}])$/u;
/** Half of a flag: a flag is two regional indicators. */
const FLAG_HALF = /^[\u{1F1E6}-\u{1F1FF}]$/u;

/** The first `max` characters of `text`, cut between code points and never inside a character drawn as one. */
function cutAt(text: string, max: number): string {
  const points = [...text];
  if (points.length <= max) return text;
  let end = max;
  // never part a letter from its marks, an emoji from its skin tone, or the emoji a joiner joins
  while (end > 0 && (JOINS_BEFORE.test(points[end] ?? "") || points[end - 1] === "‍")) end--;
  // regional indicators pair from the start of their run: an odd count before the cut, with another after it, would leave half a flag
  let halves = 0;
  while (end - halves > 0 && FLAG_HALF.test(points[end - halves - 1] ?? "")) halves++;
  if (halves % 2 === 1 && FLAG_HALF.test(points[end] ?? "")) end--;
  return points.slice(0, end).join("");
}

/** A short title from the first thing you said: a few words, sentence case, no trailing punctuation. */
export function titleFrom(text: string): string {
  const flat = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?…,;:]+$/, "");
  if (!flat) return NEW_TITLE;
  let t = flat;
  const cut = cutAt(t, MAX);
  if (cut !== t) {
    t = (cut.lastIndexOf(" ") > 16 ? cut.slice(0, cut.lastIndexOf(" ")) : cut).replace(/[.,;:]+$/, "");
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}
