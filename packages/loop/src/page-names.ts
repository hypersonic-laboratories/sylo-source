// The name guard of the second article writer: a name in a draft sentence that its cited notes do not spell is spelled as they do, or goes.
//
// A capitalised name (one or more capitalised words, "Grönlund Robotics", "Marta Sørensen", "Ferrite") or a code span (`bosun-vX.Y.Z`) must be in the
// notes the sentence cites, in the words they use, or be one of the page's own names. Where it is not, in code and with no model:
// - a company name written without the word the notes close it with ("Ferrite" where the notes say "Ferrite Labs") takes the notes' spelling;
// - a name written with words no note holds ("Grönlund Robotics" where the notes say "Grönlund", "Roshan Pillai" where they say "Roshan") loses them;
// - a word one letter or two off a name the notes spell (and only one) takes the notes' spelling;
// - a code span that differs from the notes' only in its case takes theirs;
// - a name none of these mends takes its sentence with it.
// Nothing here reads a model or a store; it is a function of one sentence and the text of the notes it cites.

/** The words that close a company or organisation name: a name the notes give with one of them and the draft gives without is the notes' name. */
const ORGANISATION_ENDINGS = new Set(
  "labs lab robotics instruments capital controls marine systems technologies technology group partners ventures studio studios works industries software solutions holdings inc ltd llc gmbh corp company co foundation institute university bank networks devices motors energy ai".split(
    " ",
  ),
);
const CONNECTORS = new Set(["of", "de", "da", "di", "van", "von", "der", "den", "del", "la", "le", "du"]);

const TOKEN = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*(?:-[\p{L}\p{N}]+)*(?:['’](?!s(?![\p{L}\p{N}]))[\p{L}\p{N}]+)*/gu;
const CODE_SPAN = /`([^`\n]{2,})`/gu;
const LINK = /\[\[[^\]\n]*\]\]/gu;

/** The words and the stop words the caller's checks use, so this guard stems and skips the same way theirs do. */
export interface NameWords {
  readonly stop: ReadonlySet<string>;
  readonly stem: (word: string) => string;
}

export interface Guarded {
  /** The sentence as mended, or undefined when a name could not be mended and the sentence goes. */
  readonly text: string | undefined;
  /** Names respelled or trimmed to the notes'. */
  readonly mended: number;
}

interface Span {
  readonly start: number;
  readonly end: number;
  readonly tokens: readonly { text: string; start: number; end: number }[];
}

const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ø/gu, "o").replace(/æ/gu, "ae").replace(/ß/gu, "ss");
const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const keyOf = (text: string): string => wordsOf(text).join(" ");

/** The capitalised spans of a text: runs of capitalised words joined by single spaces. */
export function spansOf(text: string): Span[] {
  const spans: Span[] = [];
  let current: { text: string; start: number; end: number }[] = [];
  const flush = (): void => {
    const first = current[0];
    const last = current.at(-1);
    if (first !== undefined && last !== undefined) {
      spans.push({ start: first.start, end: last.end, tokens: current });
    }
    current = [];
  };
  for (const match of text.matchAll(TOKEN)) {
    const token = { text: match[0], start: match.index, end: match.index + match[0].length };
    const last = current.at(-1);
    if (last !== undefined) {
      if (text.slice(last.end, token.start) === " ") {
        current.push(token);
        continue;
      }
      flush();
    }
    current.push(token);
  }
  flush();
  return spans;
}

const phrase = (tokens: readonly { text: string }[]): string => keyOf(tokens.map((token) => token.text).join(" "));

/** The notes' text as the guard reads it: every note's words as one padded string, and its capitalised spans. */
export interface Pool {
  readonly padded: string;
  readonly words: ReadonlySet<string>;
  readonly raw: string;
  readonly spans: readonly { key: string; tokens: readonly { text: string }[] }[];
  readonly stems: ReadonlySet<string>;
}

export function poolOf(texts: readonly string[], words: NameWords): Pool {
  const raw = texts.join("\n");
  const all = wordsOf(raw);
  return {
    padded: ` ${all.join(" ")} `,
    words: new Set(all),
    raw,
    spans: texts.flatMap((text) => spansOf(text).map((span) => ({ key: phrase(span.tokens), tokens: span.tokens }))),
    stems: new Set(all.map((word) => words.stem(word))),
  };
}

const heldPhrase = (pool: Pool, key: string): boolean => key !== "" && pool.padded.includes(` ${key} `);

function isAcronym(token: string): boolean {
  return token.length <= 6 && token === token.toUpperCase() && /\p{Lu}/u.test(token);
}

/** Edit distance, capped: the guard only asks whether it is one or two. */
function distance(one: string, other: string): number {
  if (Math.abs(one.length - other.length) > 2) {
    return 3;
  }
  let previous = Array.from({ length: other.length + 1 }, (_each, at) => at);
  for (let row = 1; row <= one.length; row++) {
    const next = [row];
    for (let column = 1; column <= other.length; column++) {
      next[column] = Math.min(
        (previous[column] ?? 0) + 1,
        (next[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + (one[row - 1] === other[column - 1] ? 0 : 1),
      );
    }
    previous = next;
  }
  return previous[other.length] ?? 3;
}

type Fix = { readonly kind: "held" } | { readonly kind: "replace"; readonly text: string } | { readonly kind: "drop" };

/** What to do with one name span against the notes: nothing, respell it, or drop the sentence. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the cases of one name against the notes, in order
function judgeSpan(span: Span, atStart: boolean, pool: Pool, own: readonly string[], words: NameWords): Fix {
  const tokens = span.tokens;
  const key = phrase(tokens);
  const ownKeys = own.map(keyOf).filter((each) => each !== "");
  // a sentence's first word is capitalised whatever it is: "Later Ferrite Labs" is "Ferrite Labs" after a word, when that is held
  const lead = atStart && tokens.length >= 2 ? phrase(tokens.slice(1)) : undefined;
  const significant = tokens.filter((token) => !words.stop.has(token.text.toLowerCase()) && !CONNECTORS.has(token.text.toLowerCase()));
  if (significant.length === 0 || (tokens.length === 1 && (isAcronym(tokens[0]?.text ?? "") || (tokens[0]?.text.length ?? 0) < 2))) {
    return { kind: "held" };
  }
  // the page's own name, or a part of it (a person's first name, a company's first word), needs no note
  if (ownKeys.some((each) => each === key || ` ${each} `.includes(` ${key} `))) {
    return corrected(key, pool) ?? { kind: "held" };
  }
  if (tokens.length === 1) {
    const word = tokens[0]?.text ?? "";
    const stemmed = words.stem(fold(word));
    if (atStart || pool.stems.has(stemmed) || heldPhrase(pool, key) || words.stop.has(word.toLowerCase())) {
      return corrected(key, pool) ?? { kind: "held" };
    }
    return nearest(word, pool) ?? { kind: "drop" };
  }
  if (heldPhrase(pool, key)) {
    return corrected(key, pool) ?? { kind: "held" };
  }
  if (lead !== undefined && heldPhrase(pool, lead)) {
    return { kind: "held" };
  }
  // a name the notes write by its initials ("UK" for "United Kingdom") is the notes' name spelled out, not one with an invented word: it stands as written
  if (spelledOut(tokens, pool)) {
    return { kind: "held" };
  }
  return trimmed(span, pool, words) ?? { kind: "drop" };
}

/** Whether the notes write a name's initials as a word of their own ("UK", "U.K."): the name is that abbreviation spelled out. */
function spelledOut(tokens: readonly { text: string }[], pool: Pool): boolean {
  const initials = tokens
    .filter((token) => !CONNECTORS.has(token.text.toLowerCase()))
    .map((token) => token.text.slice(0, 1))
    .filter((letter) => /\p{Lu}/u.test(letter));
  // a name that closes with a company word ("Acme Industries") is not an abbreviation spelled out: the notes' "AI" is not it
  const last = fold(tokens.at(-1)?.text ?? "");
  if (initials.length < 2 || initials.length > 6 || ORGANISATION_ENDINGS.has(last)) {
    return false;
  }
  const dotted = initials.map((letter) => `${letter}\\.?`).join("");
  return new RegExp(`(?<![\\p{L}\\p{N}])${dotted}(?![\\p{L}\\p{N}])`, "u").test(pool.raw);
}

/** A name the notes spell with a closing word the draft left off: the notes' spelling, when only one name does. */
function corrected(key: string, pool: Pool): Fix | undefined {
  if (pool.spans.some((each) => each.key === key)) {
    return undefined;
  }
  const keyWords = key.split(" ");
  const longer = pool.spans.filter((each) => {
    const long = each.key.split(" ");
    if (long.length <= keyWords.length || !keyWords.every((word, at) => long[at] === word)) {
      return false;
    }
    return long.slice(keyWords.length).every((word) => ORGANISATION_ENDINGS.has(word));
  });
  const names = new Map(longer.map((each) => [each.key, each.tokens.map((token) => token.text).join(" ")]));
  if (names.size !== 1) {
    return undefined;
  }
  const only = [...names.values()][0];
  return only === undefined ? undefined : { kind: "replace", text: only };
}

/** A name with words the notes do not hold, trimmed to the part they do: "Grönlund Robotics" to "Grönlund" where the notes have no Robotics. */
function trimmed(span: Span, pool: Pool, words: NameWords): Fix | undefined {
  const tokens = span.tokens;
  const unknown = (text: string): boolean => !pool.words.has(fold(text)) && !pool.stems.has(words.stem(fold(text))) && !CONNECTORS.has(text);
  let from = 0;
  let to = tokens.length;
  while (to > from && unknown(tokens[to - 1]?.text ?? "")) {
    to -= 1;
  }
  while (from < to && unknown(tokens[from]?.text ?? "")) {
    from += 1;
  }
  const kept = tokens.slice(from, to);
  if (kept.length === 0 || kept.length === tokens.length) {
    // every word is held on its own and none is: the words are the notes' but the name is not
    return kept.length === 0 ? nearest(tokens.map((token) => token.text).join(" "), pool) : undefined;
  }
  // only words from the ends go, and only when what is left is held as it stands
  if (!heldPhrase(pool, phrase(kept)) && !kept.every((token) => pool.words.has(fold(token.text)))) {
    return undefined;
  }
  // a leading word that goes would be a word of the sentence cut away: only trailing words are cut, a leading one means the name was not what it seemed
  if (from > 0) {
    return undefined;
  }
  // what is left must be a name the notes themselves write (a capitalised run of its own) and not the head of a longer one: "United" is neither of
  // "United Kingdom" when the notes say "UK" or only "United States". Otherwise the name stays as written and the support call, which reads every
  // note, judges the sentence. A name is never cut to a word the notes do not use as a name.
  const head = phrase(kept);
  if (!pool.spans.some((each) => each.key === head) || pool.spans.some((each) => each.key.startsWith(`${head} `))) {
    return { kind: "held" };
  }
  return { kind: "replace", text: kept.map((token) => token.text).join(" ") };
}

/** The one spelling of the notes a word is one or two letters off. */
function nearest(word: string, pool: Pool): Fix | undefined {
  const key = fold(word);
  if (key.length < 5 || key.includes(" ")) {
    return undefined;
  }
  const near = new Map<string, string>();
  for (const each of pool.spans) {
    for (const token of each.tokens) {
      const other = fold(token.text);
      if (other !== key && other.length >= 5 && distance(key, other) <= (key.length >= 8 ? 2 : 1)) {
        near.set(other, token.text);
      }
    }
  }
  const only = near.size === 1 ? [...near.values()][0] : undefined;
  return only === undefined ? undefined : { kind: "replace", text: only };
}

/**
 * A sentence's names held against the notes it cites. `own` are the names the page may use whatever its notes say. A name the notes spell otherwise is
 * respelled; a name nothing mends, or a code span the notes do not hold, takes the sentence.
 */
export function guardNames(sentence: string, cited: readonly string[], own: readonly string[], words: NameWords): Guarded {
  const pool = poolOf(cited, words);
  // links are the page's own business: the gate checks their addresses
  const links: string[] = [];
  let text = sentence.replace(LINK, (link) => {
    links.push(link);
    return `\uE000${links.length - 1}\uE000`;
  });
  let mended = 0;
  // code spans: held as written, or as the notes write them
  for (const match of [...text.matchAll(CODE_SPAN)].toReversed()) {
    const inner = match[1] ?? "";
    if (pool.raw.includes(inner)) {
      continue;
    }
    const at = pool.raw.toLowerCase().indexOf(inner.toLowerCase());
    if (at < 0) {
      return { text: undefined, mended };
    }
    const theirs = pool.raw.slice(at, at + inner.length);
    text = `${text.slice(0, match.index)}\`${theirs}\`${text.slice(match.index + match[0].length)}`;
    mended += 1;
  }
  const spans = spansOf(text.replace(CODE_SPAN, (code) => " ".repeat(code.length)));
  let delta = 0;
  for (const span of spans) {
    const atStart = text.slice(0, span.start).replace(/^[\s"'“‘(\uE000\d]+/u, "") === "";
    const fix = judgeSpan(span, atStart, pool, own, words);
    if (fix.kind === "drop") {
      return { text: undefined, mended };
    }
    if (fix.kind === "replace") {
      text = `${text.slice(0, span.start + delta)}${fix.text}${text.slice(span.end + delta)}`;
      delta += fix.text.length - (span.end - span.start);
      mended += 1;
    }
  }
  return { text: text.replace(/\uE000(\d+)\uE000/gu, (_all, at: string) => links[Number(at)] ?? ""), mended };
}
