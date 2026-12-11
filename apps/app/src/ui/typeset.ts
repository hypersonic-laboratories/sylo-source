/**
 * Typesetting for copy, plain functions with no React, so word helpers anywhere can use them.
 *
 *   lastWordsTogether('…and I check on it every morning.')   // "…every morning."
 *   longestWord('under $400 today')                     // "under $400"
 */

/**
 * A paragraph's last two words held together with a no-break space, so it never ends on one word
 * alone. iOS's push-out line breaking does this only for a paragraph of two lines (from three it
 * changes nothing); the web and Android have none.
 */
export function lastWordsTogether(s: string): string {
  return s.replace(/ ([^ ]+)$/, " $1");
}

/** Longer than this, the last two words held together could not share a line beside a card's picture, and would be broken inside a word. */
const HELD_MOST = 22;
/** A web address longer than this may break after any of its dots. */
const LONG_ADDRESS = 20;

/**
 * A title's typesetting at a card's head: its last two words held together, unless together they are too long to share a line (then they may part,
 * and the line breaks between them, not inside one); and a long web address may break after a dot ("accounts.torontohydro.com" may break after "accounts."), never
 * in the middle of a name.
 */
export function headLine(s: string): string {
  const soft = s.replace(/[^\s]+/g, (word) => (word.length > LONG_ADDRESS && /\w\.\w/.test(word) ? word.replace(/\.(?=\w)/g, ".\u200B") : word));
  const last = /([^ ]+) ([^ ]+)$/.exec(soft);
  return last && last[1].length + last[2].length + 1 > HELD_MOST ? soft : lastWordsTogether(soft);
}

/**
 * The longest stretch a line can't break inside: words split at plain spaces only, so words held
 * together by a no-break space ("under $400") count as one.
 */
export function longestWord(s: string): string {
  return s.split(/[^\S  ]+/).reduce((a, w) => (w.length > a.length ? w : a), "");
}

/**
 * The width a title wraps at so its lines come out even, from the lines it was laid out in; undefined when it needs none: one line, or a
 * last line that is not stranded (a character or two of a language with no spaces to break at, or a short word). The share of the total
 * plus half an em of slack for the characters that will not split.
 */
export function balancedWidth(widths: readonly number[], fontSize: number): number | undefined {
  const last = widths.at(-1);
  if (widths.length < 2 || last === undefined) {
    return undefined;
  }
  const widest = Math.max(...widths);
  if (last >= widest * STRANDED) {
    return undefined;
  }
  return Math.ceil(widths.reduce((sum, width) => sum + width, 0) / widths.length + fontSize / 2);
}

/** A last line shorter than this share of the widest is stranded. */
const STRANDED = 0.35;
