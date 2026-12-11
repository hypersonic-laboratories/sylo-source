// Whether a note ties its subject to the person's own life. A fact is not a page, and neither is researched background: a thing earns a page
// only when the person's life touches it (they work there, live there, are building it, or the note names their relation to it). An investor of
// their company, a rival, a city the company has an office in, a publication that covered it: each is a fact on the company's page, not a page.
// One pure reading, used by the edge when it elects the pages to write (`isPageWorthy`) and by the app when it draws the pages from the notes, so
// the two agree on what a page is.

import { subjectKey } from "@sylo/protocol/client/keeping";
import { hasSecondPerson, relationshipTie, thingTie } from "./voice.ts";

/** The part of a note this reads: its words, who wrote it and the subjects it names. */
export interface TouchNote {
  readonly text: string;
  readonly by?: string;
  readonly about?: readonly { readonly name: string; readonly kind?: string }[];
  /** True when the words are the person's, kept from a message of theirs. */
  readonly said?: boolean;
  /** Where it was learned; a quote is the person's own words. */
  readonly sources?: readonly { readonly quote?: string }[];
}

/** The subject asked about. */
export interface TouchSubject {
  readonly name: string;
  readonly kind?: string;
}

/** Where a note's words break into the parts a second-person word and a name must share: a comma, a semicolon, a colon, a bracket, a dash. */
const PART_BREAK = /[,;:()[\]—–]|\s-\s|[.!?]\s+(?=\p{Lu})/u;
/** Where a note's words break into sentences: a stop, then a capital. */
const SENTENCE_BREAK = /[.!?]\s+(?=\p{Lu})/u;
/** Whether a note is researched background: your Sylo wrote it and it rests on none of the person's words (not said, no quote, not an import). */
export function isBackgroundNote(note: TouchNote): boolean {
  return note.by === "sylo" && note.said !== true && !(note.sources ?? []).some((source) => source.quote !== undefined && source.quote !== "");
}

/**
 * Whether every note of a subject is researched background (`isBackgroundNote`): then the touch gate (`touchesPerson`) decides whether the person's
 * life touches it. A subject the person's own words name has been touched by their life already, so no regex has to find it in them.
 */
export function isResearchedOnly(notes: readonly TouchNote[]): boolean {
  return notes.length > 0 && notes.every(isBackgroundNote);
}

/** The kinds of subject that are somebody: a fact naming one as its main subject is that one's. */
const SOMEBODY_KINDS: ReadonlySet<string> = new Set(["person", "pet"]);
/** Words in quotation marks: a note's own, not read. */
const QUOTED = /"[^"\n]{2,}"|“[^“”\n]{2,}”/gu;
/** A note that opens on a thing of the person's with the name after a comma: "Your sister, Ana, lives in Berlin". */
const OPENS_ON_YOURS_COMMA = /^\s*[Yy]our\s+\p{L}+(?:\s+\p{L}+)?\s*,\s*/u;
/**
 * Words of money: a part of a sentence about an organisation that names it only beside these says who paid, which is a fact about the company
 * and no page of its own. Each is a phrase of money, not a word that also means something else ("a round of golf", "a $500 loan").
 */
const FINANCE = new RegExp(
  [
    String.raw`\b(?:invest(?:ed|or|ors|ment|ments)?|backed|backer|backers|backing|funded|funding|series [a-z]|pre-seed|angels|valuation|acquired|acquisition)\b`,
    String.raw`\b(?:seed (?:round|fund|stage|investors?)|angel (?:investors?|round)|venture (?:capital|fund|firm|partners?)|funding round)\b`,
    String.raw`\braised\s+(?:a\s+|an\s+)?[$€£]\s?\d`,
  ].join("|"),
  "iu",
);
/** What names a person as the one who paid: an investor, an angel, a round; not "funded by" in a sentence about a trip. */
const PAYER_PERSON = new RegExp(
  [
    String.raw`\b(?:investors?|angel (?:investors?|round)|venture (?:capital|fund|firm|partners?)|series [a-d] (?:round|funding|investors?|lead|led)|seed (?:round|investors?)|funding round)\b`,
    String.raw`\b(?:backed|funded)\s+you\b|\b(?:invested in|backed|funded)\s+(?:your|the)\s+(?:company|startup|round|business)\b`,
  ].join("|"),
  "iu",
);
/** Words for somebody close to the person or their pet: "your sister", "your dog". */
/** A person the note calls kin or a friend of the person's is no investor, whatever they did with money. */
const KIN = /\byour\s+(?:mom|mum|mother|dad|father|sister|brother|son|daughter|wife|husband|partner|friend|roommate|cousin|aunt|uncle|grand\w+)\b/iu;
/** Words for a thing of business the person may call theirs without it being their life: "your biggest competitor", "your favourite site". */
const BUSINESS_WORDS = [
  "competitors?",
  "rivals?",
  "investors?",
  "backers?",
  "sites?",
  "websites?",
  "blogs?",
  "publications?",
  "magazines?",
  "newspapers?",
  "suppliers?",
  "vendors?",
  "clients?",
  "customers?",
  "providers?",
  "banks?",
  "brands?",
  "compan(?:y|ies)",
].join("|");

const COMPANY = `(?:${["company", "startup", "business", "studio", "firm", "organisation", "organization"].join("|")})`;

/** The most characters of a note this reads: a fact is a sentence or two, and a note at the store's limit (2000) is no slower to read than one of this size. */
export const READ_CHARS = 800;
/** The most notes of one subject this reads: a subject with this many notes is a page when any of them touches the person, and the rest say no more. */
export const READ_NOTES = 200;

// A name in a note is swapped for a mark before the note is read, so the expressions below are made once, for the words around the mark, and never
// for a name: a pass over thousands of different names compiles nothing, and what it reads is only as long as the notes.
const MARK = "\u0001";
const MARK_ORG = "\u0002";
/** The marks themselves, if a note holds them: they are no part of any name. */
const MARKS = new RegExp(`[${MARK}${MARK_ORG}]`, "gu");

/** Words that call a company the person's own, around the subject's mark: "Your company Hollowmere Laboratories ...", "Hollowmere Laboratories is your company". */
const CALLS_THEIRS = new RegExp(
  [
    String.raw`\byour\s+(?:own\s+)?${COMPANY}\s*,?\s*(?:(?:called|named|is)\s+)?${MARK}`,
    String.raw`${MARK}\s+(?:is|was)\s+your\s+(?:own\s+)?${COMPANY}\b`,
    String.raw`\byou\s+(?:co-?)?(?:founded|started|run|own|built|launched)\s+(?:the\s+)?${MARK}`,
    String.raw`${MARK}\s*,?\s+which\s+you\s+(?:run|founded|started|own|built)\b`,
    String.raw`\byou\s+(?:are|'re)\s+the\s+(?:ceo|founder|owner)\s+of\s+${MARK}`,
  ].join("|"),
  "iu",
);

/** "Hollowmere Laboratories, which you founded": the mark and the second-person word are one comma apart. */
const TAIL = new RegExp(
  `${MARK}(?:\\s*,?\\s+(?:which|who|that|whom)\\s+(?:you|your)\\b|\\s*,\\s*your\\s+(?!(?:[\\p{L}-]+\\s+){0,2}(?:${BUSINESS_WORDS})\\b)\\p{L})`,
  "iu",
);

/** Words for somebody the person knows, by how: a name set after one of these is theirs ("your coworker at Stripe, Ana,"). */
const PERSON_WORDS = [
  ...["coworkers?", "co-workers?", "colleagues?", "teammates?", "bosses", "boss", "managers?", "friends?", "best friends?", "neighbou?rs?", "roommates?"],
  ...["flatmates?", "mentors?", "classmates?", "dates?", "girlfriends?", "boyfriends?", "partners?", "wife", "husband", "sisters?", "brothers?"],
  ...["mom", "mum", "mother", "dad", "father", "cousins?", "aunt", "uncle", "doctor", "dentist", "therapist", "trainer", "landlord", "tutor", "teacher"],
].join("|");
/** What a sentence may open on to describe somebody the person knows: a general word for a person, or one of `PERSON_WORDS`. Never a senator, a character or a chef somebody watched. */
const KNOWN_HEAD = `(?:woman|women|man|men|guy|girl|lady|person|someone|somebody|date|match|${PERSON_WORDS})`;
/** A name a sentence opens by describing somebody the person knows ("The woman you have been seeing from Hinge, ..., is named Medlyn"): the description first, a relative clause on the person within a few words, the name after "named" or "called". */
const INTRODUCED = new RegExp(
  String.raw`^\s*(?:the|a|an|my|your)\s+(?:[\p{L}-]+\s+){0,1}?${KNOWN_HEAD}\b[,\s]+(?:(?:that|who|whom)\s+)?you\b[^.!?]*?\b(?:named|called)\s+${MARK}`,
  "iu",
);
/** A name set after a person the person knows, a comma away: "your coworker at Stripe, Ana,". Not one of their business ("your investor, Tom") nor anything else of theirs ("your podcast queue, Lex"). */
const YOUR_APPOSITIVE = new RegExp(String.raw`\byour\s+(?:${PERSON_WORDS})(?:\s+(?:at|from|of)\s+[^,.;()]{1,30})?\s*,\s*${MARK}`, "iu");

/** The kinds a money rule reads: an organisation or a person that paid. */
const PAYERS: ReadonlySet<string> = new Set(["org", "person"]);

/** Words a company's own page is also written with: "Hollowmere" for "Hollowmere Laboratories". */
const KIND_WORDS: ReadonlySet<string> = new Set([
  "laboratories",
  "laboratory",
  "labs",
  "lab",
  "studios",
  "studio",
  "games",
  "inc",
  "ltd",
  "llc",
  "limited",
  "co",
  "corp",
  "group",
]);

/** No organisation owned: one set, so what is asked with none owned is asked once. */
const NONE: ReadonlySet<string> = new Set();

/**
 * The ways a subject's name is written in a note: whole; for an organisation, its first word when the rest is only a kind word ("Hollowmere" for
 * "Hollowmere Laboratories"); for a person or a pet, the first or the last of its words ("Ana" for "Ana Souza"), as a note names them in passing.
 * Made fresh each time and kept nowhere: this is a few string operations (measured at a tenth of what masking a note by them costs), and a
 * name kept here would outlive the Sylo whose person it names, in an isolate that serves many.
 */
function writings(name: string, kind: string | undefined): string[] {
  const whole = name.trim().replace(/\s+/gu, " ");
  const words = whole.split(" ");
  const [head = ""] = words;
  const last = words.at(-1) ?? "";
  const short: string[] = [];
  if (kind === "org" && words.length >= 2 && head.length >= 6 && words.slice(1).every((word) => KIND_WORDS.has(word.toLowerCase().replace(/\.$/u, "")))) {
    short.push(head);
  }
  if ((kind === "person" || kind === "pet") && words.length >= 2) {
    short.push(...[head, last].filter((word) => word.length >= 3));
  }
  return [whole, ...short].filter((each) => each !== "");
}

/** A set of names to swap for one mark. */
export interface MaskGroup {
  readonly names: readonly string[];
  readonly mark: string;
}

/** The most places one reading swaps: a note that names one thing hundreds of times says nothing more at the hundredth. */
const MAX_SWAPS = 200;
const WORD = /^[\p{L}\p{N}]$/u;

/** Whether the code point just before `at` in `text` is one of `joins` (a letter in any plane: a pair of code units is read as the one letter it is). */
export function joinsBefore(text: string, at: number, joins: RegExp = WORD): boolean {
  if (at <= 0) {
    return false;
  }
  const low = text.charCodeAt(at - 1);
  const pair = low >= 0xdc00 && low <= 0xdfff && at >= 2 && (text.charCodeAt(at - 2) & 0xfc00) === 0xd800;
  return joins.test(text.slice(pair ? at - 2 : at - 1, at));
}

/** Whether the code point at `at` in `text` is one of `joins`. */
export function joinsAfter(text: string, at: number, joins: RegExp = WORD): boolean {
  const code = text.codePointAt(at);
  return code !== undefined && joins.test(String.fromCodePoint(code));
}

/**
 * `plain` (white space already single spaces) with each place a name of `groups` stands in it as a whole word, whatever the case, swapped for the
 * group's mark. Names are looked for with a plain search, never an expression, so what this costs is the length of the text, whatever the names.
 * `lower` is `plain` in lower case, the same length.
 */
function maskIn(plain: string, lower: string, groups: readonly MaskGroup[]): string {
  const spans: [number, number, string][] = [];
  for (const { names, mark } of groups) {
    const ordered = [...new Set(names.filter((name) => name !== ""))].sort((one, other) => other.length - one.length);
    for (const name of ordered) {
      for (const [at, end] of spansIn(lower, name, MAX_SWAPS - spans.length)) {
        if (!spans.some(([start, stop]) => at < stop && end > start)) {
          spans.push([at, end, mark]);
        }
      }
    }
  }
  if (spans.length === 0) {
    return plain;
  }
  spans.sort((one, other) => one[0] - other[0]);
  let out = "";
  let from = 0;
  for (const [at, end, mark] of spans) {
    out += plain.slice(from, at) + mark;
    from = end;
  }
  return out + plain.slice(from);
}

/** Where `name` stands as a whole word in `lower` (lower case): `[start, end)` of each, at most `max`. */
export function spansIn(lower: string, name: string, max: number): [number, number][] {
  const needle = lowered(name);
  const found: [number, number][] = [];
  for (let at = lower.indexOf(needle); at !== -1 && found.length < max; at = lower.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if (!joinsBefore(lower, at) && !joinsAfter(lower, end)) {
      found.push([at, end]);
    }
  }
  return found;
}

/** Where `name` stands in `text` (white space single spaces) as a whole word, whatever the case: `[start, end)` of each, at most `max`. A plain search, never an expression. */
export function nameSpans(text: string, name: string, max = 16): [number, number][] {
  const needle = name.trim().replace(/\s+/gu, " ");
  return needle === "" ? [] : spansIn(lowered(text), needle, max);
}

/** `text` in lower case, the same length: a letter whose lower case is longer (a dotted capital I) is lowered to its plain letter. */
export function lowered(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) {
    return lower;
  }
  let out = "";
  for (const letter of text) {
    const one = letter.toLowerCase();
    if (one.length === letter.length) {
      out += one;
    } else {
      out += letter === "\u0130" ? "i" : letter;
    }
  }
  return out;
}

/**
 * `text` with each name of `groups` swapped for its group's mark, for a reader that wants to look at the words around a name with an expression
 * made once. At most `READ_CHARS` characters are read.
 */
export function maskNames(text: string, groups: readonly MaskGroup[]): string {
  const plain = text.slice(0, READ_CHARS).replace(MARKS, " ").replace(/\s+/gu, " ");
  return maskIn(plain, lowered(plain), groups);
}

/** What is read of a note, made once: its words without quotations, white space single, and its lower case. */
interface Reading {
  readonly plain: string;
  readonly lower: string;
  ofPerson?: boolean;
  opening?: string | null;
}

const READ = new WeakMap<TouchNote, Reading>();
function reading(note: TouchNote): Reading {
  let found = READ.get(note);
  if (found === undefined) {
    const plain = note.text.slice(0, READ_CHARS).replace(MARKS, " ").replace(QUOTED, " ").replace(/\s+/gu, " ");
    found = { plain, lower: lowered(plain) };
    READ.set(note, found);
  }
  return found;
}

/** The note's words with the subject's name (any way it is written) swapped for `MARK`. */
function maskedFor(read: Reading, subject: TouchSubject): string {
  return maskIn(read.plain, read.lower, [{ names: writings(subject.name, subject.kind), mark: MARK }]);
}

const PRODUCT = `(?:${["product", "game", "app", "platform", "project", "title", "flagship", "service", "tool"].join("|")})`;
const POSSESSIVE = "(?:'s|’s|')";
const BUILT = `(?:${["makes", "made", "builds", "built", "develops", "developed", "ships", "shipped", "publishes", "published", "creates", "created"].join("|")})`;
/** A product of an organisation the person owns, around the marks of the product (`MARK`) and the organisation (`MARK_ORG`). */
const PRODUCT_OF = new RegExp(
  [
    String.raw`${MARK}[^.;]{0,40}?${MARK_ORG}${POSSESSIVE}\s`,
    String.raw`${MARK_ORG}${POSSESSIVE}?\s+(?:[\w-]+\s+){0,3}?${PRODUCT}\b[^.;]{0,20}?\b(?:is|was|called|named)\s+(?:the\s+)?${MARK}`,
    String.raw`${MARK_ORG}\s+${BUILT}\s+(?:the\s+|a\s+|an\s+)?(?:[\w-]+\s+){0,3}?${MARK}`,
    String.raw`${MARK}\s+(?:is|was)\s+(?:a\s+|an\s+|the\s+)?[^.;]{0,50}?(?:made|built|developed|published|created)\s+by\s+${MARK_ORG}`,
  ].join("|"),
  "iu",
);

/**
 * Whether `note` says `subject` is something an organisation the person owns makes: "QUOLL, Hollowmere Laboratories' main product, is ...",
 * "Hollowmere Laboratories builds QUOLL", "QUOLL is a game made by Hollowmere Laboratories". `owned` holds the keys of those organisations.
 */
function isProductOf(read: Reading, subject: TouchSubject, owned: ReadonlySet<string>, orgs: readonly string[]): boolean {
  if (subject.kind !== "project" && subject.kind !== "work") {
    return false;
  }
  const own = orgs.filter((each) => owned.has(subjectKey(each))).flatMap((each) => writings(each, "org"));
  if (own.length === 0) {
    return false;
  }
  const name = subject.name.trim().replace(/\s+/gu, " ");
  return PRODUCT_OF.test(
    maskIn(read.plain, read.lower, [
      { names: [name], mark: MARK },
      { names: own, mark: MARK_ORG },
    ]),
  );
}

/** Whether a note opens on a name of `about` and says it is the person's ("Hollowmere Laboratories is your company"): that name's key. */
function openingOf(read: Reading, about: readonly { readonly name: string }[]): string | null {
  if (read.opening === undefined) {
    const lead = read.lower.trimStart();
    const found = about.find((each) => {
      const name = each.name.trim().replace(/\s+/gu, " ").toLowerCase();
      return name !== "" && lead.startsWith(name) && /^\s+(?:is|are|was|were)\s+your\b/u.test(lead.slice(name.length));
    });
    read.opening = found === undefined ? null : subjectKey(found.name);
  }
  return read.opening;
}

/** Whether the subject is named only beside money (an investor, a round, a backer): who paid is a fact about the company, unless it is the company the person runs. */
function besideMoneyOnly(subject: TouchSubject, read: Reading, masked: string, parts: readonly string[], owned: ReadonlySet<string>): boolean {
  return (
    PAYERS.has(subject.kind ?? "") &&
    !(subject.kind === "person" && KIN.test(read.plain)) &&
    !owned.has(subjectKey(subject.name)) &&
    parts.filter((part) => part.includes(MARK)).every((part) => (subject.kind === "person" ? PAYER_PERSON : FINANCE).test(part)) &&
    !CALLS_THEIRS.test(masked)
  );
}

/**
 * Whether the person's life touches `subject` in `note`, without a product of an organisation of theirs: they wrote it; its words state
 * something of the person and the subject ("You live in Oakland", "Hollowmere Laboratories is your company"); or a second-person word and the
 * subject's name stand in one part of a sentence ("founded in 2018 by you", "Hollowmere Laboratories, which you run").
 */
function touches(note: TouchNote, subject: TouchSubject, owned: ReadonlySet<string> = NONE): boolean {
  // an organisation a note names only to place somebody ("the woman you met on Hinge") is that somebody's context, never the person's own life
  if (isContextOf(note, subject)) {
    return false;
  }
  if (note.by === "you") {
    return true;
  }
  const about = note.about ?? [];
  const read = reading(note);
  const masked = maskedFor(read, subject);
  const named = masked.includes(MARK);
  // the parts of a sentence, split once and only for a note that names the subject
  const parts = named ? masked.split(PART_BREAK) : [];
  if (named && besideMoneyOnly(subject, read, masked, parts, owned)) {
    return false;
  }
  // "Hollowmere Laboratories is your company: based in Wexby" is said of the company, not of the city beside it
  read.ofPerson ??= thingTie(note.text.slice(0, READ_CHARS), about) !== undefined;
  if (read.ofPerson) {
    const opening = openingOf(read, about);
    if (opening === null || opening === subjectKey(subject.name)) {
      return true;
    }
  }
  if (!named) {
    return false;
  }
  return speaksOfSubject(masked, parts, subject);
}

/** Whether a note's words, with the subject swapped for the mark, tie the subject to the person: a second-person word in its part of a sentence, or a name set a comma after one. */
function speaksOfSubject(masked: string, parts: readonly string[], subject: TouchSubject): boolean {
  if (OPENS_ON_YOURS_COMMA.test(masked) && (masked.replace(OPENS_ON_YOURS_COMMA, "").split(PART_BREAK)[0] ?? "").includes(MARK)) {
    return true;
  }
  if (parts.some((part) => part.includes(MARK) && hasSecondPerson(part))) {
    return true;
  }
  if (SOMEBODY_KINDS.has(subject.kind ?? "") && introducesSomebody(masked)) {
    return true;
  }
  // "Hollowmere Laboratories, which you founded": the name and the second-person word are one comma apart
  return TAIL.test(masked);
}

/**
 * Whether a sentence that speaks of the person introduces the somebody the mark stands for by name ("The woman you have been seeing from Hinge,
 * four or five times, is named Medlyn") or sets them after a thing of the person's ("your coworker at Stripe, Ana, ..."): theirs however the
 * commas fall, the name a clause away from "you" but the fact about her. A list of people the person's company had ("the team around you
 * included Ana, Tomas") is not.
 */
function introducesSomebody(masked: string): boolean {
  return masked
    .split(SENTENCE_BREAK)
    .some(
      (sentence) =>
        sentence.includes(MARK) &&
        hasSecondPerson(sentence) &&
        !FINANCE.test(sentence) &&
        !PAYER_PERSON.test(sentence) &&
        !/\bVCs?\b/u.test(sentence) &&
        (INTRODUCED.test(sentence) || YOUR_APPOSITIVE.test(sentence)),
    );
}

/** How an organisation is named beside somebody the person met or knows: "seeing somebody from Hinge", "a woman on Hinge", "your coworker at Stripe". */
const PLACES_SOMEBODY = new RegExp(
  [
    String.raw`\b(?:seeing|dating|dated|matched|texting|messaging|chatting)\b[^.;]{0,80}?\b(?:from|on|through|via|using)\s+${MARK_ORG}`,
    String.raw`\b(?:met|meeting)\b[^.;]{0,80}?\b(?:from|on|through|via|at)\s+${MARK_ORG}`,
    String.raw`\b(?:woman|man|guy|girl|lady|person|someone|somebody|date|match)\b[^.;]{0,60}?\b(?:from|on|via|through)\s+${MARK_ORG}`,
    String.raw`\byour\s+(?:${PERSON_WORDS})\s+(?:at|from|of)\s+${MARK_ORG}`,
  ].join("|"),
  "iu",
);
/** What follows an organisation's name when the sentence goes on to say the person works there, or runs it: ", where you both work", ", the company he founded". */
const WORK_CLAUSE =
  /^\W*(?:where|which|whose|that|the\s+(?:company|startup|business|studio|firm|place|team))\b[^.;]*?\b(?:work|works|worked|working|found(?:ed)?|runs?|ran|started|owns?|owned|study|studied|studies|built|launched|employs?|employed)\b/iu;

/** Whether a sentence goes on, after an organisation's mark, to say people work at it or somebody runs it: then it is no place somebody was met. */
const goesOnToWork = (masked: string): boolean =>
  masked
    .split(MARK_ORG)
    .slice(1)
    .some((after) => WORK_CLAUSE.test(after));

/**
 * Whether `subject` is named in `note` only as context: an organisation that says where or how the person knows somebody, not what the person
 * does there. "The woman you have been seeing from Hinge is Medlyn" and "your coworker at Stripe, Ana" are about the somebody; the
 * organisation is where they met, and one passing mention makes no page of it, whichever the note lists first. Context is narrow: the
 * organisation is named by one of those phrases (`PLACES_SOMEBODY`), or beside a person or a pet the note lists first in words that never
 * speak to the person ("Ana now works at Stripe"). Whatever says the person founded, runs, works at or studies at it, or is its company, or a
 * sentence that speaks to the person in the same part ("You are an engineer at Stripe"), is not context. A place, a project or anything else
 * that is not an organisation, and a note that does not name both, never is.
 */
export function isContextOf(note: TouchNote, subject: TouchSubject): boolean {
  const about = note.about ?? [];
  const named = about.find((each) => subjectKey(each.name) === subjectKey(subject.name));
  if (named?.kind !== "org" || !about.some((each) => SOMEBODY_KINDS.has(each.kind ?? ""))) {
    return false;
  }
  const read = reading(note);
  if (relationshipTie(note.text.slice(0, READ_CHARS), [subject]) !== undefined) {
    return false;
  }
  const masked = maskIn(read.plain, read.lower, [{ names: writings(subject.name, "org"), mark: MARK_ORG }]);
  if (!masked.includes(MARK_ORG)) {
    return false;
  }
  if (PLACES_SOMEBODY.test(masked)) {
    return !goesOnToWork(masked);
  }
  const first = about[0];
  return (
    first !== undefined &&
    SOMEBODY_KINDS.has(first.kind ?? "") &&
    masked
      .split(PART_BREAK)
      .filter((part) => part.includes(MARK_ORG))
      .every((part) => !hasSecondPerson(part.replaceAll(MARK_ORG, " ")))
  );
}

const LEGAL_ENDINGS: ReadonlySet<string> = new Set(["ltd", "limited", "inc", "llc", "gmbh", "corp", "corporation", "plc", "co", "sa", "bv", "ag"]);

/**
 * Whether `name` is a legal entity of a company the person runs, not a company of its own (unless a note of `notes` calls it theirs): "Hollowmere Laboratories UK Ltd" beside
 * "Hollowmere Laboratories" (`owned`, from `ownedOrgs`). It is a fact on that company's page.
 */
export function isEntityOf(name: string, owned: ReadonlySet<string>, notes: readonly TouchNote[] = []): boolean {
  const key = subjectKey(name).replace(/[.,]/gu, "");
  const last = key.split(" ").at(-1) ?? "";
  const words = key.split(" ");
  // an owned organisation that the name starts with, word for word ("hypersonic laboratories" for "hypersonic laboratories uk ltd")
  if (!LEGAL_ENDINGS.has(last) || !words.slice(0, -1).some((_, at) => owned.has(words.slice(0, at + 1).join(" ")))) {
    return false;
  }
  // a company a note calls the person's own is a company, whatever else is named like it
  const subject = { name };
  return !notes.slice(0, READ_NOTES).some((note) => CALLS_THEIRS.test(maskedFor(reading(note), subject)));
}

/** The keys of the organisations the person's life touches directly in `notes`: the company they run, the place they work. */
export function ownedOrgs(notes: readonly TouchNote[]): Set<string> {
  const owned = new Set<string>();
  for (const note of notes) {
    for (const named of note.about ?? []) {
      if (named.kind === "org" && touches(note, named)) {
        owned.add(subjectKey(named.name));
      }
    }
  }
  return owned;
}

/**
 * Whether `note` ties `subject` to the person's own life: `touches`, or a project or a work an organisation of the person's makes (`owned`, from
 * `ownedOrgs`). Written about a subject the note names; a note that names others as well touches only those its words tie to the person.
 */
export function touchesPerson(note: TouchNote, subject: TouchSubject, owned: ReadonlySet<string> = NONE): boolean {
  // a pass asks the same note about the same subject several times (the election, the retirements, the related pages): once per set of owned orgs
  let byNote = ANSWERED.get(owned);
  if (byNote === undefined) {
    byNote = new WeakMap();
    ANSWERED.set(owned, byNote);
  }
  let answers = byNote.get(note);
  if (answers === undefined) {
    answers = new Map();
    byNote.set(note, answers);
  }
  const key = `${subject.kind ?? ""}\u0000${subject.name}`;
  const known = answers.get(key);
  if (known !== undefined) {
    return known;
  }
  const answer = touchesUncached(note, subject, owned);
  answers.set(key, answer);
  return answer;
}

const ANSWERED = new WeakMap<ReadonlySet<string>, WeakMap<TouchNote, Map<string, boolean>>>();

function touchesUncached(note: TouchNote, subject: TouchSubject, owned: ReadonlySet<string>): boolean {
  if (touches(note, subject, owned)) {
    return true;
  }
  const orgs = (note.about ?? []).filter((named) => named.kind === "org").map((named) => named.name);
  return isProductOf(reading(note), subject, owned, orgs);
}

/** Whether any of the notes ties the subject to the person's life. */
export function anyTouchesPerson(notes: readonly TouchNote[], subject: TouchSubject, owned: ReadonlySet<string> = NONE): boolean {
  return notes.slice(0, READ_NOTES).some((note) => touchesPerson(note, subject, owned));
}
