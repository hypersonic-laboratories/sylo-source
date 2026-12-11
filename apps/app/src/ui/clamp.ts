/**
 * Where a clamped text may end (pure, no React): the rule behind `ClampedText`, which every `Text` with a line limit uses, so a title cut to N lines ends at a
 * word with a closing "…" on every platform and never in half a word ("a tiny leathe…"). The platforms' own ellipsis cuts at the character the last line runs out
 * on, so a layout-level cut needs its own rule here.
 *
 * A cut may fall (a) before a space (the end of a word), (b) between two letters of a script that has no spaces (Chinese, Japanese, Thai, Lao, Khmer, Myanmar),
 * and (c) inside a stretch with no break of its own longer than `LONG_RUN` (a web address, a very long word), at a letter boundary. Never inside a letter as
 * the person sees it (a grapheme cluster: an emoji with its skin tone or joiner, a flag, a letter with its accents), and never at 0.
 */

/** A stretch of text with no break in it longer than this (UTF-16 units) may be cut inside, at a letter boundary: a URL, not an English word. */
export const LONG_RUN = 16;

const EXTENDS = /^(?:\p{M}|\u200D|[\uFE00-\uFE0F]|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}])$/u;
const REGIONAL = /^\p{Regional_Indicator}$/u;
/** Scripts written without spaces between words: a cut may fall between any two of their letters. (Hangul has spaces, so it is cut at them.) */
const UNSPACED =
  /[\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\uA4CF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u0E00-\u0FFF\u1000-\u109F\u1780-\u17FF\u{20000}-\u{2FFFF}]/u;
const SPACE = /^\s$/u;

/**
 * The letters (grapheme clusters) of `text`, as the person sees them, each a string. `Intl.Segmenter` where the runtime has it; Hermes may not, so a cluster
 * is otherwise a code point plus what attaches to it: combining marks, variation selectors, skin tones, tag characters, whatever a joiner joins to, and a
 * flag's two regional indicators.
 */
export function clusters(text: string): string[] {
  const Segmenter =
    typeof Intl === "undefined"
      ? undefined
      : (Reflect.get(Intl, "Segmenter") as
          | (new (
              l: undefined,
              o: { granularity: "grapheme" },
            ) => { segment(s: string): Iterable<{ segment: string }> })
          | undefined);
  if (Segmenter !== undefined) return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
  const out: string[] = [];
  for (const point of text) {
    const last = out.length - 1;
    const prev = out[last] ?? "";
    const joins = last >= 0 && (EXTENDS.test(point) || prev.endsWith("\u200D") || (REGIONAL.test(point) && [...prev].length === 1 && REGIONAL.test(prev)));
    if (joins) out[last] += point;
    else out.push(point);
  }
  return out;
}

/** A run (a stretch with no space) this long is no ordinary word: a one-line cut that would otherwise be poor may fall at any letter of it. */
const LONG_WORD = 12;

/** After these a cut may fall inside a run (a file name, an order number, an address): the run's own seams. */
const SEAM = /^[-_/.@:+&=?,;|#]$/u;

/** A one-line cut that keeps less than this share of its line is poor: a longer cut at a seam, or at a letter, is tried (`TIERS`). */
export const POOR = 0.5;

/** The kinds of cut a one-line text is tried with, in turn, while the cut left is poor: words, then also the seams of a run, then also any letter. */
export const TIERS = 3;

/**
 * The indices (UTF-16, into `text`) a clamped text may end at, ascending: where `text.slice(0, i)` is a whole word, or a whole letter of a script with no
 * spaces, or a whole letter inside a stretch with no break of its own longer than `LONG_RUN`. A higher `tier` allows more, for a line whose words leave
 * most of it empty (a short word before a long code, "Re: Supercali..."): tier 1 also cuts after a seam of a run (`-`, `/`, `.`, `@`...), tier 2 at any letter of a run of `LONG_WORD` letters or more (never inside an ordinary word).
 */
export function cutIndices(text: string, tier = 0): number[] {
  const parts = clusters(text);
  // how long the run (the stretch with no space) each letter belongs to is, so a letter cut is only allowed inside a run that is no ordinary word
  const runLen: number[] = [];
  let from = 0;
  let size = 0;
  parts.forEach((part, i) => {
    if (SPACE.test(part)) {
      for (let k = from; k < i; k++) runLen[k] = size;
      from = i + 1;
      size = 0;
    } else size += part.length;
  });
  for (let k = from; k < parts.length; k++) runLen[k] = size;
  const at: number[] = [];
  let index = 0;
  let runStart = 0;
  parts.forEach((part, i) => {
    const next = parts[i + 1];
    index += part.length;
    const space = SPACE.test(part);
    if (space) runStart = index;
    if (next === undefined || space) return;
    if (SPACE.test(next)) at.push(index);
    else if (UNSPACED.test(part) || UNSPACED.test(next)) at.push(index);
    else if (index - runStart >= LONG_RUN) at.push(index);
    else if (tier >= 2 && (runLen[i] ?? 0) >= LONG_WORD) at.push(index);
    else if (tier >= 1 && SEAM.test(part)) at.push(index);
  });
  return at.filter((i) => i > 0);
}

/**
 * What a cut never ends on: a space, a separator or punctuation that leads into what was cut away ("·", "|", "/", "(", "“", "-", ",", ":", "."), so a row
 * reads "relocating…", never "relocating ·…". Kept: letters and digits, what closes ("(draft)", "”"), what belongs to the word before it ("50%", "Ready?",
 * "it's"), emoji (their skin tones are modifier symbols, not in this set) and a symbol that is part of a word ("C++", "C#", "A+", "2×"): a symbol (a math
 * sign, a bullet, "#", "&", "*") is dropped only when it stands alone after a space or at the start ("relocating •", "1 + 1 ="). A cut is never emptied: a
 * text that begins with a lone bullet keeps it.
 */
const JOINING = /(?:[\p{Pd}\p{Ps}\p{Pi}\p{Pc}^`]|(?![%\u2030\u2031'"!?\u2032\u2033#&*\u2022\u2023\u25E6\u2217\u00A7\u00B6\u2020\u2021])\p{Po})$/u;
const SYMBOL = "[\\p{Sm}#&*\\u2022\\u2023\\u25E6\\u2217\\u00A7\\u00B6\\u2020\\u2021]";
const ALONE = new RegExp(`(?:^|\\s)${SYMBOL}$`, "u");
const SYMBOL_END = new RegExp(`${SYMBOL}$`, "u");
const SPACE_END = /\s+$/u;

/** `head` without what hangs on its end (`JOINING`, a lone symbol, spaces): "relocating ·" is "relocating". */
function unhung(head: string): string {
  let h = head;
  for (;;) {
    let t = h.replace(SPACE_END, "");
    if (JOINING.test(t)) t = t.replace(JOINING, "");
    else if (ALONE.test(t)) t = t.replace(SYMBOL_END, "");
    if (t === h) return h;
    h = t;
  }
}

/** The text up to `end`, as a clamped text shows it: the words before the cut, what hung on them dropped (`unhung`), and "…". */
export function endedAt(text: string, end: number): string {
  const slice = text.slice(0, end);
  const head = unhung(slice);
  return `${head === "" ? slice.replace(SPACE_END, "") : head}\u2026`;
}

/** The narrowest letter of the faces the app sets is about a quarter em ("i", "l", a space, a full stop); a fifth leaves room for tight letter spacing. */
const NARROWEST_EM = 0.2;

/**
 * How many UTF-16 units a box `width` wide can show in `limit` lines of type `em` high, at the most: more than that overflows whatever the letters are, so
 * nothing past it ever needs measuring. A 30 KB email in a six line fold is a few hundred units of work, not 30 000.
 */
export function holds(limit: number, width: number, em: number): number {
  return Math.ceil((limit * width) / (Math.max(em, 1) * NARROWEST_EM)) + 1;
}

/** `text` cut to `max` UTF-16 units at a code point boundary, or all of it. The last letter may be half there: a cut never falls after the last letter, so it is never used. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const high = text.charCodeAt(max - 1);
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max);
}

/**
 * The words of a text of plain parts (`Replying to: {title}` is two strings to React): the parts joined, or undefined when any part is not a string or a number
 * (a nested text, an element), which keeps the platform's own clamp.
 */
export function wordsOf(children: unknown): string | undefined {
  if (typeof children === "string") return children;
  if (!Array.isArray(children)) return typeof children === "number" ? String(children) : undefined;
  let out = "";
  for (const part of children) {
    if (typeof part === "string" || typeof part === "number") out += part;
    else if (part !== null && part !== undefined && typeof part !== "boolean") return undefined;
  }
  return out;
}

/**
 * The line limit a `Text` with these props is cut to at a word (ClampedText), or undefined when it keeps the platform's own clamp: a clip, head or middle
 * ellipsis, a text of parts that are not plain words, a text that shrinks to fit (it never ends in an ellipsis), and a selectable text (what a person copies
 * from it is the text itself, never the cut), and a text whose box hugs it (`fillLine`: a pill's status, sized to its words up to a cap): a cut at a word leaves
 * the line short of its box, so the box reads wider than its text; the platform's own clamp runs the line to the box's end.
 */
export function clampLimit(props: {
  fillLine?: boolean | undefined;
  children?: unknown;
  numberOfLines?: number | undefined;
  ellipsizeMode?: string | undefined;
  selectable?: boolean | undefined;
  adjustsFontSizeToFit?: boolean | undefined;
}): number | undefined {
  const { children, numberOfLines, ellipsizeMode, selectable, adjustsFontSizeToFit, fillLine } = props;
  const wanted =
    wordsOf(children) !== undefined && numberOfLines !== undefined && numberOfLines >= 1 && (ellipsizeMode === undefined || ellipsizeMode === "tail");
  return wanted && !selectable && !adjustsFontSizeToFit && !fillLine ? numberOfLines : undefined;
}
