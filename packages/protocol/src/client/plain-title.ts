// The one normalizer for a title a model writes: a task's, a run's, a side chat's, a routine's, a page's. It is the words alone, on one line:
// no emoji (a task's emoji is its own field, never part of its title), no mark of Markdown, no stray symbol at either end, no em dash, en dash or other long dash (a spaced hyphen
// in their place), no run of white space.
// The producers apply it where a title is made and kept, and the app applies it again where one is drawn (apps/app/src/fx/plain-title.ts), so a title
// that reached a screen unwashed (an older record, another writer) still draws clean. Pure and total: any string in, a string out, "" when nothing
// of it was a word.

/** Pictographs, their variation selector and joiner, skin tones, flags and keycaps. The three marks of a name that read as text stay (see `TEXT_MARKS`). */
const PICTURE = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}|\u{200D}|\u{20E3}/gu;
const TEXT_MARKS = new Set(["©", "®", "™"]);
/** Symbols a title is never made of: arrows, boxes, shapes, stars, ticks and crosses. A degree sign, a currency and a sign of arithmetic are not among them. */
const STRAY = /[←-⇿⌀-⏿■-◿☀-➿⤀-⥿⬀-⯿]/gu;
/** What a model writes around a title as a bullet, a separator or a rule, not part of a name. */
const LEAD = /^[\s\p{Pd}•·∙●|/\\:;,~*_>]+/u;
const TRAIL = /[\s\p{Pd}•·∙|/\\:;,~*_<]+$/u;
/**
 * Every dash a model might join two halves of a title with (Sylo's words never carry one: the copy rule), by what it does, not by a short list of code points:
 * - a long dash (em dash, horizontal bar, two- and three-em dashes, small and vertical em dashes) joins two halves, with or without space, and is a spaced hyphen;
 * - a short dash (en dash, figure dash, vertical en dash) is the same with a space beside it, and a bare hyphen without one ("2024–25", a range);
 * - a variant of the hyphen itself (U+2010, the non-breaking hyphen, the small and full-width hyphen-minus) is a plain hyphen, spaced as it was written;
 * - a minus sign (U+2212) with a space on both sides stands where a dash would ("Plan − copy"), and is a spaced hyphen; "−5" is a number and stays.
 * The ASCII hyphen, "--force", "rm -rf" and "x-y-z" are never touched.
 */
const LONG_DASH = /\s*[\u2014\u2015\u2E3A\u2E3B\uFE31\uFE58]+\s*/gu;
const SPACED_SHORT_DASH = /\s+[\u2012\u2013\uFE32]\s*|\s*[\u2012\u2013\uFE32]\s+/gu;
const SPACED_MINUS = /\s+\u2212\s+/gu;
const RANGE_DASH = /[\u2012\u2013\uFE32]/gu;
const HYPHEN_VARIANT = /[\u2010\u2011\uFE63\uFF0D]/gu;

/**
 * Markup, and only markup: a closing tag, a tag with attributes or self-closed, a line break or rule, and an opening tag whose closing tag follows. A word in
 * angle brackets that is no markup (`Fix <select> bug`, `Compare <div> and <span>`, `a <b and c> d`) is the person's own text and stays.
 */
const TAG = /<\/[a-z][^>]*>|<[a-z][a-z0-9-]*(?:[\s/][^>]*=[^>]*|\s*\/)>|<(?:br|hr|wbr)>/giu;
const PAIRED_TAG = /<([a-z][a-z0-9-]*)>(?=.*<\/\1>)/giu;

/**
 * `raw` as a title: Markdown marks off (a link keeps its words), emoji and stray symbols off, white space as one space, no bullet, dash or colon at
 * either end, no space at either end.
 */
export function plainTitle(raw: string): string {
  return (
    raw
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
      // a format character that draws nothing (a zero width space, a soft hyphen, a direction mark), but not the non-joiner a script is spelt with
      .replace(/(?!\u200C)\p{Cf}/gu, "")
      // an image keeps its alt text, a link its words
      .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
      // a code span, bold, italic and strike-through keep what they hold
      .replace(/`+([^`]*)`+/gu, "$1")
      .replace(/(\*\*|__|~~)(.+?)\1/gu, "$2")
      .replace(/(^|[^\p{L}\p{N}])([*_])(?=\S)(.+?)(?<=\S)\2(?![\p{L}\p{N}])/gu, "$1$3")
      // pictures go before the heading's hashes, so a picture in front of them does not hide them (a second wash then changes nothing)
      .replace(PICTURE, (each) => (TEXT_MARKS.has(each) ? each : ""))
      .replace(/^\s*(?:#{1,6}|>)\s+/u, "")
      .replace(PAIRED_TAG, "")
      .replace(TAG, "")
      .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/gu, "$1")
      .replace(STRAY, "")
      .replace(LONG_DASH, " - ")
      .replace(SPACED_SHORT_DASH, " - ")
      .replace(SPACED_MINUS, " - ")
      .replace(RANGE_DASH, "-")
      .replace(HYPHEN_VARIANT, "-")
      .replace(/\s+/gu, " ")
      .replace(LEAD, "")
      .replace(TRAIL, "")
      .trim()
  );
}
