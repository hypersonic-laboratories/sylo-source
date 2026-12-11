// The two names the generated pages never store: the main user's and the primary Sylo's. The text Sylo writes from a template (the person's own page
// and the primary Sylo's page, `seed.ts`) keeps the tokens `{user}`, `{user.first}` (the first word of a name of several: "Jack" for "Jack Kim") and
// `{sylo}` where a name stands, and every reader (the app, the model, an export) sees the names held now, so a rename in Settings changes those pages at
// once with nothing on the pod to rewrite. One pure reading, English only:
//
// - `expandNames(text, names)`: tokens to names. "{user}'s" is "Jack's"; with no name given, "the person" ("The person" opening a sentence) and "this Sylo".
//   With `owner`, for words said to the person themselves: while no name is given, "{user}'s locker" is "Your locker" ("your" inside a sentence). Read from the
//   token alone, so words that only say "the person's" are never changed.
// - `toOwner(text, names)`: the same for a reader that holds only the expanded words (the app's receipt): a guess, so it changes only what code's own owner form reads as.
//
// The tokens are written by the generator and by nothing else: it emits them where the template puts a name, and never looks for a name in words. A
// note or a page the person or the model wrote is kept as it was written, and a `{user}` in it is just those characters. Only a record the store marks
// (`tk`) is read for tokens. In such a record a literal `{user}` of the generated text is kept by an escape: a word joiner (U+2060) after its `{`, one
// more for each already there (`escapeLiterals`).

/** What a fact or an article says in place of the main user's name, and of the primary Sylo's. */
export const USER_TOKEN = "{user}";
export const USER_FIRST_TOKEN = "{user.first}";
export const SYLO_TOKEN = "{sylo}";

/** The names held now; absent or blank for one not given. */
export interface OwnNames {
  readonly person?: string | undefined;
  readonly sylo?: string | undefined;
}

/** A token, or a literal one (`{`, one or more word joiners, the same): the first group holds the joiners of a literal. */
const TOKENS = /\{(\u2060+)?(user\.first|user|sylo)\}/gu;
/** A `{` that would read as the start of a token, or of a literal one, with the word joiners already after it. */
const LOOKALIKE = /\{(\u2060*)(?=(?:user\.first|user|sylo)\})/gu;

/** Generated `text` kept so that no part of it reads as a token: a `{user}` it holds as words stays words. For text of a template that is not a name. */
export function escapeLiterals(text: string): string {
  return text.includes("{") ? text.replace(LOOKALIKE, (_found, joiners: string) => `{${joiners}\u2060`) : text;
}

/** A name as held: one line, trimmed; empty for none or for anything that would read as a token. */
function clean(name: string | undefined): string {
  const value = (name ?? "").replace(/\s+/gu, " ").trim();
  return value.length < 2 || /[{}[\]|]/u.test(value) ? "" : value;
}

/** Whether a Sylo goes by the word "Sylo" itself (or by none), which is the product's word as well. */
export function isPlainSyloName(name: string | undefined): boolean {
  return /^(?:(?:the|their|this|your|my)\s+)?sylo$/iu.test(clean(name)) || clean(name) === "";
}

/** Whether `index` opens a sentence in `text`: the start, a line, after `.`, `!` or `?` (and a footnote), or after a heading mark. */
function opensSentence(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 24), index);
  return index === 0 || /(?:^|\n)(?:#{1,6}\s+|[-*]\s+)?$/u.test(before) || /[.!?]["')\]]*(?:\[\^[nt]\d+\])*\s+$/u.test(before);
}

/** The person's token with its possessive, whole (never a literal one: that holds a word joiner after its `{`). */
const OWNER_TOKEN = /\{(?:user\.first|user)\}['’]s(?![\p{L}\p{N}])/gu;

/**
 * `text` with the tokens read as the names held now. `owner`: the words are said to the person themselves, so while no name is held what is theirs is "your" ("{user}'s locker is A4."
 * is "Your locker is A4."); a bare `{user}` is still "the person", which keeps its verb. Never for what a model reads or a store keeps.
 */
export function expandNames(text: string, names: OwnNames, how: { readonly owner?: boolean } = {}): string {
  if (!text.includes("{")) {
    return text;
  }
  const person = clean(names.person);
  const sylo = clean(names.sylo);
  const read =
    how.owner === true && person === "" ? text.replace(OWNER_TOKEN, (_found, index: number) => (opensSentence(text, index) ? "Your" : "your")) : text;
  return expanded(read, person, sylo);
}

function expanded(text: string, person: string, sylo: string): string {
  return text.replace(TOKENS, (found: string, joiners: string | undefined, which: string, index: number) => {
    if (joiners !== undefined) {
      return `${found.slice(0, 1)}${joiners.slice(1)}${found.slice(1 + joiners.length)}`;
    }
    const start = opensSentence(text, index);
    if (which === "sylo") {
      return sylo !== "" ? sylo : unnamed("this Sylo", start);
    }
    const said = which === "user.first" ? firstWord(person) : person;
    return said !== "" ? said : unnamed("the person", start);
  });
}

/**
 * What code's own owner form reads as while no name is held (`expandNames`): "The person's" opening the text, then one to three words that name the thing (the first in lower case)
 * and the verb that says something of it ("The person's gym locker is B12.").
 */
const UNNAMED_OWNER = /^The person['’]s (?=([\p{Ll}][\p{L}\p{N}-]*)(?: [\p{L}\p{N}-]+){0,2} (?:is|are|was|were|has|have)(?![\p{L}\p{N}]))/u;
/** First words after "The person's" that make it "the person is" or "the person has", or that name the person: never an owner's thing. */
const NOT_OWNED =
  /^(?:name|not|a|an|the|here|there|now|still|also|just|never|always|been|being|got|gone|done|left|seen|said|made|taken|given|come|become|had|due|in|on|at|from|with|out|away|back|so|too|very|really|about|going|coming)$/u;

/**
 * For a reader that holds only the expanded words and no token (the app's chat receipt): `text` as it is shown to the person themselves while no name is held. A guess from the words,
 * so it is narrow: only "The person's" opening the text, as code's own owner form is written, before a thing and its verb ("The person's <one to three words> is, are, was, were, has
 * or have ..."), and never where the first word is "name", a small word, or one ending in -ing or -ed. "The person's locker is A4." is "Your locker is A4."; "The person's coming at 5.",
 * "The person's allergic to nuts." (the person is) and anything inside a sentence are left as they are. With a name held the text is as it was. Where the token is at hand,
 * `expandNames` with `owner` is the reading, not this.
 */
export function toOwner(text: string, names: OwnNames): string {
  if (clean(names.person) !== "") {
    return text;
  }
  const next = (UNNAMED_OWNER.exec(text) as RegExpExecArray | null)?.[1];
  if (next === undefined || NOT_OWNED.test(next) || /(?:ing|ed)$/u.test(next)) {
    return text;
  }
  return `Your ${text.replace(UNNAMED_OWNER, "")}`;
}

/** The first word of a name of several words; the name itself when it is one word or none. */
function firstWord(name: string): string {
  return name.split(" ")[0] ?? name;
}

/** What stands for a name not given: `the person`, or `The person` where a sentence starts. */
function unnamed(words: string, start: boolean): string {
  return start ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : words;
}

/** Whether `text`, as kept, holds a token (a `{user}` of the generated text that was escaped is not one). */
export function hasNameToken(text: string): boolean {
  return text.includes(USER_TOKEN) || text.includes(USER_FIRST_TOKEN) || text.includes(SYLO_TOKEN);
}

/** Whether `text`, as kept, holds a token or an escaped literal one: a record that does is marked to be read for tokens. */
export function holdsTokens(text: string): boolean {
  return text.includes("{") && new RegExp(TOKENS.source, "u").test(text);
}

/**
 * The reverse of `expandNames` for the person's name alone: `text`, read with the names held now, with each whole-word reading of `{user}` put back as the token ("Mira's" is
 * "{user}'s"; with no name held, "the person" is). For a note edited in words by code, which keeps following a rename. Never looks for a name other than the one held.
 */
export function tokenizeNames(text: string, names: OwnNames): string {
  const person = clean(names.person);
  const said = person !== "" ? person : "the person";
  return text.replace(new RegExp(wholeName(said), person !== "" ? "gu" : "giu"), USER_TOKEN);
}

/**
 * `name` as a whole word, as the source of a regular expression with the `u` flag (the keeper's names read the same way): ending where `nameGoesOn` says its word does, and never
 * beside a digit, after an apostrophe or a hyphen, or before a hyphen joined to a letter.
 */
export function wholeName(name: string): string {
  return `(?<![\\p{N}'’-]|${nameGoesOn(name, "start")})${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?!\\p{N}|${nameGoesOn(name, "end")}|-\\p{L})`;
}

/**
 * One character that carries on the word a name begins or ends at `end`, as the source of a regular expression with the `u` flag: the one boundary both the notes (`wholeName`) and
 * the person's typed words read. A name whose letter there has case (Latin, Cyrillic, Greek) goes on into another letter with case or an accent on its own letter, and stands whole
 * beside a letter with no case, as a Korean or Japanese particle attaches to it ("Mira는", "Miraは"); one in an uncased script goes on into any letter or mark.
 */
export function nameGoesOn(name: string, end: "start" | "end"): string {
  const points = Array.from(name);
  const edge = end === "start" ? points[0] : (points.findLast((point) => !MARK.test(point)) ?? points.at(-1));
  return UNCASED.test(edge ?? "") ? String.raw`[\p{L}\p{M}]` : String.raw`[\p{Lu}\p{Ll}\p{Lt}]|(?=\p{M})\p{Script=Inherited}`;
}

const UNCASED = /^\p{Lo}$/u;
// A name ends in its last letter, past the marks on it ("सीता" in त). A mark of no script (U+0301) goes on with the letter before it, whatever its script; a mark
// of a script (a Thai vowel or tone mark) is that script's, with no case, so beside a cased name it starts a word of its own.
const MARK = /^\p{M}$/u;
