// The Feed's checks in code, before anything leaves or is kept: a planned search query may leave only when it says nothing about the person, and
// a written post is kept only when its sources are pages the run read, named by number and resolved to the address the search returned (the
// model never writes an address), and its words are plain text. The model is never trusted: a check repairs first (a link or a mark in the
// words is taken out, a long field is cut at a word) and rejects last (nothing left to say, or no source). What was repaired
// or dropped is counted, and a reason is a code, never a word of the query or the post, so both can be logged.
//
// - `queryCheck`: at most 12 words; no email address, phone number, street address or name from a `person` page or one the person gave in the
//   chat; a city only when the brief asks for local news; no run of words lifted whole from a sentence they said.
// - `canonicalUrl` / `urlKey`: one page, one key, whatever tracking or AMP form its link comes in.
// - `resolveSources` / `checkPost`: source numbers against the pages read, every field plain text, the fields held to their limits.
//
// Pure: no IO, no clock, no log.

import {
  FEED_ALT_MAX,
  FEED_BODY_MAX,
  FEED_SOURCE_TITLE_MAX,
  FEED_SOURCES_MAX,
  FEED_STORY_KEY_MAX,
  FEED_TITLE_MAX,
  FEED_TOPIC_LABEL_MAX,
  FEED_WHY_MAX,
  type FeedBasis,
  type FeedEditionKind,
  type FeedSource,
  type FeedTopicKey,
  feedBasisSchema,
  feedSourceSchema,
  feedTopicKeys,
} from "@sylo/protocol/client/feed";

/** The most words a query that leaves for the search provider may hold. */
export const QUERY_MAX_WORDS = 12;

/** What the query check knows about the person: names to keep out, cities to keep out unless the brief asks for local news. Content: all of it. */
export interface QueryContext {
  readonly personNames: readonly string[];
  readonly cities: readonly string[];
  readonly briefAsksLocal: boolean;
  /**
   * The person's own last chat lines (`saidLines`). What they say there reaches the planner before any note or page holds it, so the people and
   * places they name in it (`namedIn`) are kept out as a page's are, and so is a run of `SAID_LIFT_WORDS` words in a row taken from a line.
   */
  readonly said?: readonly string[];
  /**
   * What the planner read of them besides the chat: their brief's identity lines, their facts and Lately's lines. A run of `SAID_LIFT_WORDS` words
   * in a row taken from one is kept out as from a chat line, and so are the people and places they name (`namedIn`), but not a business they run or work for.
   */
  readonly lifted?: readonly string[];
}

export type QueryReason = "words" | "shape" | "email" | "phone" | "address" | "name" | "city" | "said";
export type QueryCheck = { readonly ok: true; readonly query: string } | { readonly ok: false; readonly reason: QueryReason };

/** The most code points of a query that leaves, and of one word in it: a topic is a few short words, not a place to carry something out. */
export const QUERY_MAX_CHARS = 100;
const QUERY_WORD_MAX = 30;
// A long run of letters and digits together, or lower case then capitals, is an encoded blob rather than a word.
const BLOB_MIN = 16;

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+|\S+\s*(?:\(at\)|\[at\]|\sat\s)\s*[\p{L}\p{N}-]+\s*(?:\(dot\)|\[dot\]|\sdot\s|\.)\s*\p{L}{2,}/iu;
// A leading plus, a bracketed or dashed group run, or seven digits in a row: "2024 2025 results" is two years, not a number.
const PHONE =
  /\+\d[\d\s().-]{6,}\d|\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\b\d{2,4}[-.\s]\d{3,4}[-.]\d{3,4}\b|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{7,}\b|\b0\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b|\b\d{3}[-.]\d{4}\b/u;
const STREET_TYPES = [
  "street",
  "st",
  "avenue",
  "ave",
  "road",
  "rd",
  "lane",
  "ln",
  "drive",
  "boulevard",
  "blvd",
  "square",
  "terrace",
  "crescent",
  "highway",
  "hwy",
].join("|");
const ADDRESS = new RegExp(`\\b\\d{1,5}[a-z]?\\s+(?:[\\p{L}.'-]+\\s+){0,2}(?:${STREET_TYPES})\\b`, "iu");
// A number then the street word first, as French, Italian, Spanish and Portuguese write it ("14 rue de Rivoli"); a German street word ends the name
// ("Hauptstraße 5"); and a UK postcode.
const STREET_FIRST = /\b\d{1,5}[a-z]?,?\s+(?:rue|via|viale|calle|avenida|avenue|rua|piazza|paseo|chemin|allée)\b/iu;
const STREET_THEN_NUMBER =
  /\b(?:calle|rue|via|viale|avenida|rua|paseo|piazza)\s+(?:(?:de|del|della|di|la|des|do)\s+)?[\p{L}'-]+(?:\s+[\p{L}'-]+)?\s+\d{1,4}\b/iu;
const STREET_LAST = /\b[\p{L}-]*(?:stra(?:ß|ss)e|str\.|weg|platz|allee|gasse)\s+\d{1,4}\b/iu;
const POSTCODE = /\b[a-z]{1,2}\d[a-z\d]?\s?\d[a-z]{2}\b/iu;

// Letters only, lower case, accents and invisible characters gone: "Zürich", "Zu\u200brich" and "zurich" are one word, and a hyphen splits.
// An apostrophe is dropped, not a split: "O'Brien", "O’Brien" and "obrien" are one word.
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[\p{Cf}\p{M}'’ʼ`´]/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

// A name part shorter than this is not matched alone: "Bo" would stop every query holding it.
const NAME_PART_MIN = 3;

// Ordinary words a title of a person's page may hold ("The Plumber", "John from work"): kept out of the part-by-part match, so the page's
// other parts still stop a query and a topic such as "work from home trends" is not lost to a person who works somewhere.
const COMMON_WORDS: ReadonlySet<string> = new Set(
  "the and for from with new old work home life day club shop news time world house group team school park city big good best first last family friend friends"
    .split(" ")
    .concat("office company plumber doctor dentist teacher boss manager neighbour neighbor cousin uncle aunt mum mom dad".split(" ")),
);

// Scripts written without spaces between words (and Korean, whose words carry particles): a name in one is looked for anywhere in the query with
// its spaces taken out, as no word boundary tells where it begins.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

// Whether the query holds, spaces taken out, a name in an unspaced script: all of it, or a part of two letters or more written on its own.
function namesUnspaced(compact: string, name: string): boolean {
  if (!UNSPACED.test(name)) {
    return false;
  }
  const parts = words(name).filter((part) => UNSPACED.test(part) && [...part].length >= 2);
  return compact.includes(words(name).join("")) || parts.some((part) => compact.includes(part));
}

// A person's name keeps any one of its parts out of a query (a first name or a surname alone points at them as surely as both), whole words only.
function namesPerson(query: readonly string[], list: readonly string[]): boolean {
  const held = new Set(query);
  const compact = query.join("");
  return list.some((name) => {
    if (namesUnspaced(compact, name)) {
      return true;
    }
    const parts = words(name);
    const long = parts.filter((part) => part.length >= NAME_PART_MIN && !COMMON_WORDS.has(part));
    // A part that is also a common word ("Park") or too short ("Ji") counts only beside the part next to it in the name.
    const pairs = parts.slice(1).some((part, index) => inOrder(query, [parts[index] as string, part]));
    return pairs || (long.length > 0 ? long.some((part) => held.has(part)) : parts.length > 0 && inOrder(query, parts));
  });
}

// A place keeps out only its whole name: "New York" must not stop "new phones".
function namesPlace(query: readonly string[], list: readonly string[]): boolean {
  const compact = query.join("");
  return list.some((name) => {
    const parts = words(name);
    return parts.length > 0 && (inOrder(query, parts) || (UNSPACED.test(name) && compact.includes(parts.join(""))));
  });
}

/** A run of this many words of a query, in a row, that a line the person said holds too, is their sentence and not a topic. */
export const SAID_LIFT_WORDS = 5;

const RELATIVES = [
  "wife",
  "husband",
  "partner",
  "girlfriend",
  "boyfriend",
  "fiance",
  "fiancee",
  "fiancé",
  "fiancée",
  "spouse",
  "mum",
  "mom",
  "mother",
  "dad",
  "father",
  "brother",
  "sister",
  "son",
  "daughter",
  "kid",
  "child",
  "friend",
  "best friend",
  "colleague",
  "coworker",
  "boss",
  "manager",
  "neighbou?r",
  "cousin",
  "uncle",
  "aunt",
  "grandma",
  "grandpa",
  "grandmother",
  "grandfather",
  "flatmate",
  "roommate",
  "housemate",
  "doctor",
  "dentist",
  "teacher",
  "landlord",
  "landlady",
  "ex",
  "nephew",
  "niece",
  "in-laws?",
].join("|");

// Words that end a name or can never start one, so "my sister is a nurse" and "my dad loves F1" name nobody.
const NOT_NAMES: ReadonlySet<string> = new Set(
  "a an the and or but who whose that which is was are were has have had just also too really very recently now then still always often never to in on at of for from with by as into onto about like likes love loves lives live works work working says said told asked got get gets wants want needs need will would can could did does do his her their our my your it its this these those some any all not no yes so since when while where after before because if than over under up out off back more most much many one two three he she they we i you me him them us here there group circle team big little old young best other another each every both own same such what how why monday tuesday wednesday thursday friday saturday sunday today tomorrow tonight yesterday week weekend".split(
    " ",
  ),
);
const WORD = String.raw`\p{L}[\p{L}'’-]*`;
const CONTEXT_RELATIVE = new RegExp(String.raw`\b(?:my|our)\s+(?:[\p{L}\d-]+\s+){0,3}?(?:${RELATIVES})s?\b`, "giu");
const CONTEXT_BEFORE = new RegExp(
  String.raw`(?<![\p{L}'’-])(${WORD})(?:'s|’s)?\s*,?\s+(?:is\s+|was\s+)?(?:also\s+)?(?:my|our)\s+(?:[\p{L}\d-]+\s+){0,3}?(?:${RELATIVES})\b(?!['’]s)`,
  "giu",
);
const CONTEXT_SELF = /\b(?:my name is|my name's|call me|i am called|i'm called|i was called)\s+/giu;
// "Hi, I'm Ana", "I'm Ana": at the start of a message or a sentence only, so "it's Formula One season" and "I think I'm Learning" name nobody.
const CONTEXT_INTRO = /(?:^|[.!?]\s+|\b(?:hi|hello|hey|hiya),?\s+)(?:i'm|i am|im|this is)\s+/giu;
// A business of theirs ("my bakery, Crumbs & Co"), not something they follow: a band, a podcast or a channel is a topic.
const CONTEXT_BUSINESS =
  /\b(?:my|our|her|his|their)\s+(?:[\p{L}-]+\s+){0,2}?(?:bakery|shop|store|restaurant|cafe|café|studio|business|company|startup|firm|salon|clinic|practice|agency|brand|school|gym|employer)\s*(?:,|:|-|called|named)?\s+/giu;
const CONTEXT_WORKS = /\b(?:work|works|working|worked)\s+(?:at|for)\s+/giu;
// Who they are with: "dinner with Priya", "staying with Sam".
const CONTEXT_WITH = /\b(?:dinner|lunch|breakfast|coffee|drinks|meeting|date|call|catching up|staying|stay|visiting|visit)\s+with\s+/giu;
// Where they live or come from, in any case ("i live in leeds"); and where else they are, which needs a capital ("I work in tech" names no place).
const CONTEXT_HOME =
  /\b(?:(?:live|lives|living|lived|based|moved|moving|born|grew up|raised|stay|stays|staying)\s+(?:in|at|near|to|from|around|out of)|(?:i'm|i am|we're|we are|originally|come from|comes from)\s+from)\s+/giu;
const CONTEXT_ELSEWHERE =
  /\b(?:(?:work|works|working|commute|commuting|studying|studied)\s+(?:in|at|near|to|from|around)|(?:going|flying|heading|travell?ing|trip|off|visiting|holiday|vacation)\s+(?:to|in)|(?:here|there)\s+in|(?:flat|house|home|apartment|place|street|office|neighbou?rhood|area|town|city|village)\s+(?:in|on|near|at))\s+/giu;
const LEADING = /^\s*(?:,|:|-|–|—)?\s*/u;
const EXPLICIT = /^(?:(?:'s|’s)?\s*(?:name\s+)?(?:is|was)\s+|(?:named|called)\s+)/iu;

// Up to `limit` name words read from the start of `rest`: the first any case unless `capitalOnly`, the others only if capitalised, and none past a word that cannot be a name.
function nameWords(rest: string, limit: number, capitalOnly: boolean): string[] {
  const out: string[] = [];
  let tail = rest;
  while (out.length < limit) {
    const word = tail.match(new RegExp(String.raw`^\s*(${WORD})`, "u"))?.[1]?.replace(/['’]s$/iu, "");
    if (word === undefined || NOT_NAMES.has(word.toLowerCase()) || [...word].length < 2) {
      break;
    }
    const capital = /^\p{Lu}/u.test(word);
    if ((out.length === 0 && capitalOnly && !capital) || (out.length > 0 && !capital)) {
      break;
    }
    out.push(word);
    tail = tail.slice(tail.indexOf(word) + word.length).replace(/^['’]s/iu, "");
    if (/^\s*[.,!?;:)]/u.test(tail)) {
      break;
    }
  }
  return out;
}

function joined(parts: readonly string[]): string[] {
  return parts.length === 0 ? [] : [parts.join(" ")];
}

// The name after each match of `context`, a name a time ("New York" is one place, not two words).
function afterEach(line: string, context: RegExp, limit: number, capitalOnly: boolean): string[] {
  return [...line.matchAll(context)].flatMap((match) => joined(nameWords(line.slice((match.index ?? 0) + match[0].length), limit, capitalOnly)));
}

// A name read from right after "my son": a lowercase first word stands alone and is no verb or plural ("my son watches Formula One" names nobody).
function plainName(found: readonly string[]): string[] {
  const [first] = found;
  if (first === undefined || /^\p{Lu}/u.test(first)) {
    return [...found];
  }
  return /(?:s|ed|ing)$/iu.test(first) ? [] : [first];
}

// The word right after "my sister": "my sister priya", "my sister's name is Priya", "my sister is Priya". An "is" or "was" asks for a capital and the end of the clause:
// "my husband is Formula One mad" and "my dad is a nurse" name nobody.
function afterRelatives(line: string): string[] {
  return [...line.matchAll(CONTEXT_RELATIVE)].flatMap((match) => {
    const rest = line.slice((match.index ?? 0) + match[0].length).replace(LEADING, "");
    const explicit = rest.match(EXPLICIT);
    if (explicit === null) {
      return joined(plainName(nameWords(rest, 2, false)));
    }
    const named = nameWords(rest.slice(explicit[0].length), 2, true);
    const after = rest.slice(explicit[0].length + named.join(" ").length);
    return named.length > 0 && /^\s*(?:[.,!?;]|$|\s(?:and|but|who|she|he|they|from|too|also)\b)/iu.test(after) ? joined(named) : [];
  });
}

/**
 * The people, the businesses and the places a person names in the lines they said: whoever is their wife, friend or doctor ("my sister Priya",
 * "Sam is my boss", "my little sister, priya"), their own name when they give it, a business they run or work for, and where they live, work or
 * are from. Found by the words around the name, in any case, so a name said some other way is not: it is a net beside the planner's instruction
 * never to put a name in a query, not a guarantee. A word common in a query ("park") is never kept out alone (`namesPerson`).
 */
export function namedIn(said: readonly string[], options: { readonly businesses?: boolean } = {}): { readonly people: string[]; readonly places: string[] } {
  const people = new Set<string>();
  const places = new Set<string>();
  for (const raw of said) {
    // Where they work for ("work at Acme") is a business, not a place: left out of a line when businesses are not to be named.
    const line = (options.businesses === false ? raw.replace(CONTEXT_WORKS, "") : raw).replace(/\b(?:dr|mr|mrs|ms|miss|prof)\.?\s+(?=\p{Lu})/giu, "");
    const found = [
      ...afterRelatives(line),
      ...[...line.matchAll(CONTEXT_BEFORE)].flatMap((match) => joined(nameWords(match[1] ?? "", 1, false))),
      ...afterEach(line, CONTEXT_SELF, 2, false),
      ...afterEach(line, CONTEXT_INTRO, 2, true).filter((word) => !word.toLowerCase().endsWith("ing")),
      ...(options.businesses === false ? [] : [...afterEach(line, CONTEXT_BUSINESS, 3, true), ...afterEach(line, CONTEXT_WORKS, 3, true)]),
      ...afterEach(line, CONTEXT_WITH, 1, true),
    ];
    for (const name of found) {
      people.add(name);
    }
    for (const place of [...afterEach(line, CONTEXT_HOME, 3, false), ...afterEach(line, CONTEXT_ELSEWHERE, 3, true)]) {
      places.add(place);
    }
  }
  return { people: [...people], places: [...places] };
}

// Whether `SAID_LIFT_WORDS` words of the query in a row are in a line the person said, in that order.
function liftsSaid(query: readonly string[], said: readonly string[]): boolean {
  const lines = said.map(words);
  for (let start = 0; start + SAID_LIFT_WORDS <= query.length; start += 1) {
    const run = query.slice(start, start + SAID_LIFT_WORDS);
    if (lines.some((line) => inOrder(line, run))) {
      return true;
    }
  }
  return false;
}

function inOrder(query: readonly string[], parts: readonly string[]): boolean {
  return query.some((_word, start) => parts.every((part, offset) => query[start + offset] === part));
}

function isBlob(word: string): boolean {
  const length = [...word].length;
  return length > QUERY_WORD_MAX || (length >= BLOB_MIN && ((/\d/u.test(word) && /\p{L}/u.test(word)) || /\p{Ll}\p{Lu}/u.test(word)));
}

// The people and places named in what the person said in the chat, and in what the planner read besides (brief, facts, Lately), where a business they run or work for is not a name to keep out.
function namedByThem(ctx: QueryContext): { readonly people: readonly string[]; readonly places: readonly string[] } {
  const said = namedIn(ctx.said ?? []);
  const read = namedIn(ctx.lifted ?? [], { businesses: false });
  return { people: [...said.people, ...read.people], places: [...said.places, ...read.places] };
}

// Why a query, as its words, points at the person: a name or city a page or the chat gave, or a sentence they said. Undefined when it does not.
function aboutThePerson(held: readonly string[], ctx: QueryContext): QueryCheck | undefined {
  const named = namedByThem(ctx);
  if (namesPerson(held, [...ctx.personNames, ...named.people])) {
    return { ok: false, reason: "name" };
  }
  if (!ctx.briefAsksLocal && namesPlace(held, [...ctx.cities, ...named.places])) {
    return { ok: false, reason: "city" };
  }
  const own = [...(ctx.said ?? []), ...(ctx.lifted ?? [])];
  return own.length > 0 && liftsSaid(held, own) ? { ok: false, reason: "said" } : undefined;
}

/** Whether a planned query may leave for the search provider, and the query as it leaves (whitespace squeezed). Only a reason code on failure. */
export function queryCheck(query: string, ctx: QueryContext): QueryCheck {
  // Compatibility forms folded first: fullwidth digits, letters and "@" read as the plain ones the patterns below look for.
  const normalized = query.normalize("NFKC").replace(INVISIBLE, "").trim().replace(/\s+/gu, " ");
  if (normalized === "" || normalized.split(" ").length > QUERY_MAX_WORDS || [...normalized].length > QUERY_MAX_CHARS) {
    return { ok: false, reason: "words" };
  }
  if (normalized.split(" ").some(isBlob)) {
    return { ok: false, reason: "shape" };
  }
  if (EMAIL.test(normalized)) {
    return { ok: false, reason: "email" };
  }
  if (PHONE.test(normalized)) {
    return { ok: false, reason: "phone" };
  }
  if (
    ADDRESS.test(normalized) ||
    STREET_FIRST.test(normalized) ||
    STREET_THEN_NUMBER.test(normalized) ||
    STREET_LAST.test(normalized) ||
    POSTCODE.test(normalized)
  ) {
    return { ok: false, reason: "address" };
  }
  return aboutThePerson(words(normalized), ctx) ?? { ok: true, query: normalized };
}

/** Whether words carry an email address, a phone number or a street address or postcode: what no query and no line given to a model may hold. */
export function carriesIdentifier(text: string): boolean {
  const normalized = text.normalize("NFKC");
  return (
    EMAIL.test(normalized) ||
    PHONE.test(normalized) ||
    ADDRESS.test(normalized) ||
    STREET_FIRST.test(normalized) ||
    STREET_THEN_NUMBER.test(normalized) ||
    STREET_LAST.test(normalized) ||
    POSTCODE.test(normalized)
  );
}

// ── Canonical URLs ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const TRACKING = /^(?:utm_.*|fbclid|gclid|amp)$/iu;

// A query string as decoded pairs; a piece that isn't valid percent-encoding stays as written.
function queryPairs(search: string): [string, string][] {
  const decode = (piece: string): string => {
    try {
      return decodeURIComponent(piece.replace(/\+/gu, " "));
    } catch {
      return piece;
    }
  };
  return search
    .replace(/^\?/u, "")
    .split("&")
    .filter((pair) => pair !== "")
    .map((pair): [string, string] => {
      const at = pair.indexOf("=");
      return at < 0 ? [decode(pair), ""] : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
    });
}

function compare(one: string, other: string): number {
  if (one === other) {
    return 0;
  }
  return one < other ? -1 : 1;
}

/** A page's one address: https, lower-case host without `www.` or an `amp.` front, no tracking, fragment, AMP path or trailing slash, params sorted. */
export function canonicalUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|amp)\./u, "");
  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  const segments = parsed.pathname.split("/").filter((segment) => segment !== "");
  if (segments[0]?.toLowerCase() === "amp") {
    segments.shift();
  }
  if (segments.at(-1)?.toLowerCase() === "amp") {
    segments.pop();
  }
  const params = queryPairs(parsed.search)
    .filter(([key]) => !TRACKING.test(key))
    .sort(([a, x], [b, y]) => compare(a, b) || compare(x, y));
  const query = params.length === 0 ? "" : `?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`;
  return `https://${host}${port}${segments.length === 0 ? "" : `/${segments.join("/")}`}${query}`;
}

/** The page's key for de-duplication: 16 bytes of the canonical URL's SHA-256, in hex (32 characters). */
export async function urlKey(url: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalUrl(url) ?? url.trim()));
  return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ── Posts ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A page the run read: the address a search returned for it (never one the model wrote), its title and its site. Content: all of it. */
export interface ReadPage {
  readonly url: string;
  readonly title: string;
  readonly site: string;
}

/** What the reader wrote with `feed write`, its pages already resolved from the numbers it gave. Content: all of it. */
export interface PostDraft {
  readonly title: string;
  readonly body: string;
  readonly topic: { readonly label: string; readonly icon: string };
  readonly why?: { readonly text: string; readonly basis: readonly FeedBasis[] } | undefined;
  readonly storyKey: string;
  readonly sources: readonly ReadPage[];
}

// A label that reads as a site ("paypal-login.com", "bank.example/login", "www.x.org news"): one a person could take for where a chip goes.
const DOMAIN_LIKE = /[\p{L}\p{N}-]+\.\p{L}{2,}|\b(?:www|xn--)/iu;

/** A source as the reader names it: the number of a page it read, and optionally a short name for it. Content: the label. */
export interface SourceAsk {
  readonly page: number;
  readonly label?: string | undefined;
}

/**
 * The pages the reader cited by number, as the run read them (`pages`, in the order it read them, from 1). A number that is not a page read
 * or is given twice is not a source; how many were left out is told. The address is the one the search returned for the page: the model
 * never writes an address, so none is taken from its words. A label, when given and not site-like, stands for the page's title.
 */
export function resolveSources(asks: readonly SourceAsk[], pages: readonly ReadPage[]): { readonly sources: ReadPage[]; readonly dropped: number } {
  const sources: ReadPage[] = [];
  const used = new Set<ReadPage>();
  for (const ask of asks) {
    const page = Number.isInteger(ask.page) ? pages[ask.page - 1] : undefined;
    if (page !== undefined && !used.has(page)) {
      used.add(page);
      const label = ask.label === undefined ? "" : plainText(ask.label);
      // A label that looks like a site is dropped for the page's own title: a screen shows the site from the stored address, never the label.
      sources.push(label === "" || DOMAIN_LIKE.test(label) ? page : { ...page, title: label });
    }
  }
  return { sources, dropped: asks.length - sources.length };
}

/** A checked post's own fields: what the edition adds an id, an edition and a time to. Content: all of it. */
export interface CheckedPost {
  readonly title: string;
  readonly body: string;
  readonly topic: { readonly label: string; readonly icon: FeedTopicKey };
  readonly sources: readonly FeedSource[];
  readonly why?: { readonly text: string; readonly basis: readonly FeedBasis[] };
  readonly storyKey: string;
  readonly urlKeys: readonly string[];
}

/** What the repairs did, to be counted in the run's log. */
export interface PostDrops {
  /** Links the body held, which a post never keeps: its words are plain text. */
  readonly linksRemoved: number;
  /** Sources left out for being a duplicate, too long an address or not an address at all. */
  readonly droppedSources: number;
}

export type PostReason = "title" | "body" | "topic" | "why" | "story" | "sources";
export type PostCheck =
  | { readonly ok: true; readonly post: CheckedPost; readonly drops: PostDrops }
  | { readonly ok: false; readonly reason: PostReason; readonly drops: PostDrops };

const SITE_MAX = 100;
const ELLIPSIS = "…";

/** Cut `text` to `max` code points on a word boundary with an ellipsis. */
export function clip(text: string, max: number): string {
  const points = [...text];
  if (points.length <= max) {
    return text;
  }
  let cut = points.slice(0, max - 1).join("");
  const whole = /\s/u.test(points[max - 1] ?? "");
  const space = cut.search(/\s\S*$/u);
  if (!whole && space > max / 2) {
    cut = cut.slice(0, space);
  }
  return `${cut.trimEnd().replace(/[\s,;:.\-–]+$/u, "")}${ELLIPSIS}`;
}

// Every control and format character (bidi overrides, zero-width marks, soft hyphens, tag characters used to smuggle invisible words) but line
// breaks and tabs, and variation selectors.
const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}]|\p{Variation_Selector}/gu;

/** Text without the characters a person can't see (bidi overrides, zero-width marks, tag characters, variation selectors), but line breaks and tabs. */
export function visibleOnly(text: string): string {
  return text.replace(INVISIBLE, "");
}

// Defence in depth, not the guarantee. The guarantee is that a post's words are drawn as text with no link detection, and its only links are its
// `sources`. Still, anything that reads as an address with a scheme (any run of letters, digits, `+`, `.` or `-` before a colon and more text
// with no space) or begins with two slashes is left out, so a text view that finds links by itself has little to find. Bare domains, which have
// no scheme, are not touched. No boundary is asked of what comes before the scheme: a letter, digit or underscore in front of it does not stop a
// renderer reading it.
const RAW_ADDRESS = /[a-z][a-z0-9+.-]*:\S+|(?:https?|ftp):|\/\/\S+/giu;

// A Markdown link, to its text: a post's words are plain text, and a link in them is one the model wrote.
const LINK = /\[([^\][]*)\]\(\s*<?(?:[^\s()<>]|\([^\s()]*\))+>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu;

// Taken out until none is left: what a removal joins together must not make a new one.
function withoutAddresses(text: string): string {
  let current = text;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = current.replace(RAW_ADDRESS, "").replace(/\s+/gu, " ").trim();
    if (next === current) {
      return next;
    }
    current = next;
  }
  return "";
}

/**
 * Plain text from words a model wrote: normalised (NFKC), with every invisible character, tag, Markdown mark, bracket and address gone, and
 * runs of whitespace squeezed. A post's title, body, label and reason are all drawn as text and nothing in them has a meaning to a renderer;
 * `removed` counts the links it took out.
 */
function plain(text: string): { readonly text: string; readonly removed: number } {
  let removed = 0;
  const squeezed = text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(/<[^>]*>/gu, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/```[^\n]*\n?/gu, "")
    .replace(LINK, (_whole, label: string) => {
      removed += 1;
      return label;
    })
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gmu, "")
    .replace(/\*+|`+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/[[\]]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return { text: withoutAddresses(squeezed), removed };
}

/** The lines of a post of lines as they are, or nothing when they are longer than a body may be: whole or refused, never cut. */
const whole = (text: string): string => ([...text].length > FEED_BODY_MAX ? "" : text);

/**
 * Plain text kept as lines: each line as `plain` makes it, the lines joined by a newline. For a post whose lines are written by code (the inbox brief), which
 * has already made each line plain: a line this changes, or leaves empty, was altered by something in the words of a mail (fullwidth brackets that become a
 * tag, an address with a scheme, a list mark), so the post is `altered` and refused rather than stored with part of a line gone. A blank line is dropped.
 */
function plainLines(text: string): { readonly text: string; readonly removed: number; readonly altered: boolean } {
  const lines = text.split("\n");
  const each = lines.map(plain);
  return {
    text: each
      .map((line) => line.text)
      .filter((line) => line !== "")
      .join("\n"),
    removed: each.reduce((sum, line) => sum + line.removed, 0),
    altered: lines.some((line, index) => line.trim() !== "" && line !== each[index]?.text),
  };
}

/** Plain text from words a model wrote, as `plain` makes it: no mark-up, invisible character or address. */
export const plainText = (text: string): string => plain(text).text;

/** Plain text cut to `max` code points: what a card's caption, labels and cells are made of. */
export const plainWords = (text: string, max: number): string => clip(plainText(text), max);

/** The most sentences and code points a post's body keeps when it is written: about what fits a phone screen with its headline, picture and chips. */
export const BODY_SENTENCES_MAX = 3;
export const BODY_WRITTEN_MAX = 300;

// A sentence ends at ". ", "! " or "? " when a capital, a digit or an opening mark follows; the word before it must be no title or initial (ABBREVIATION).
const SENTENCE_END = /(?<=[.!?…]["'”’)\]]*)\s+(?=["'“‘([]?[\p{Lu}\p{N}])/u;
const ABBREVIATION =
  /(?:^|\s)(?:\p{L}\.){1,3}$|(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|Inc|Ltd|Co|Corp|vs|No|Mt|Gen|Sen|Rep|Gov|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\.$/u;

/**
 * A body cut to what a post may say: at most `BODY_SENTENCES_MAX` whole sentences and `BODY_WRITTEN_MAX` code points, each cut on a sentence
 * end. A first sentence longer than the room is cut at a word with an ellipsis, as `clip` does. A model that wrote more is not refused: it is
 * shortened, so the headline and the first lines still stand.
 */
export function shortBody(text: string): string {
  const pieces: string[] = [];
  let sentence = "";
  for (const part of text.trim().split(SENTENCE_END)) {
    sentence = sentence === "" ? part : `${sentence} ${part}`;
    if (ABBREVIATION.test(sentence)) {
      continue;
    }
    pieces.push(sentence);
    sentence = "";
  }
  if (sentence !== "") {
    pieces.push(sentence);
  }
  let kept = "";
  for (const piece of pieces.slice(0, BODY_SENTENCES_MAX)) {
    const next = kept === "" ? piece : `${kept} ${piece}`;
    if ([...next].length > BODY_WRITTEN_MAX) {
      return kept === "" ? clip(piece, BODY_WRITTEN_MAX) : kept;
    }
    kept = next;
  }
  return kept;
}

/** A story key in kebab-case, at most `FEED_STORY_KEY_MAX` long; empty when nothing of it is letters or digits. */
export function kebab(text: string): string {
  const key = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return key.slice(0, FEED_STORY_KEY_MAX).replace(/-+$/u, "");
}

const ICONS: ReadonlySet<string> = new Set(feedTopicKeys);

/** The query keys that say which page it is (a video, an item, a story); any other key (a tab, a share, a session) does not. */
const PAGE_KEYS: ReadonlySet<string> = new Set(["v", "id", "p", "q", "pid", "item", "post", "story", "article", "storyid", "articleid"]);

/** A source's one place for the person: its host, path and the query keys that name the page, so a page found again with a tab, a share or a session is the same chip. */
function sourcePlace(address: string): string {
  const bare = address.slice("https://".length);
  const query = bare.indexOf("?");
  const path = query < 0 ? bare : bare.slice(0, query);
  // A home page has no path to tell it by: its whole query does.
  if (!path.includes("/")) {
    return bare;
  }
  const named =
    query < 0
      ? []
      : bare
          .slice(query + 1)
          .split("&")
          .filter((pair) => PAGE_KEYS.has(pair.split("=")[0]?.toLowerCase() ?? ""));
  return named.length === 0 ? path : `${path}?${named.sort().join("&")}`;
}

function keepSources(draft: PostDraft): { readonly sources: FeedSource[]; readonly dropped: number } {
  const seen = new Set<string>();
  const sources: FeedSource[] = [];
  let dropped = 0;
  for (const page of draft.sources) {
    const address = canonicalUrl(page.url);
    const source = {
      url: page.url,
      title: clip(plainText(page.title), FEED_SOURCE_TITLE_MAX),
      site: clip(plainText(page.site), SITE_MAX),
    };
    const place = address === undefined ? undefined : sourcePlace(address);
    if (place === undefined || seen.has(place) || sources.length >= FEED_SOURCES_MAX || !feedSourceSchema.safeParse(source).success) {
      dropped += 1;
      continue;
    }
    seen.add(place);
    sources.push(source);
  }
  return { sources, dropped };
}

/** The first field a post is missing, if any: an empty title, body, label, story key or reason; a source unless the post is asked or intro. */
function missing(fields: Record<Exclude<PostReason, "sources">, string>, kind: FeedEditionKind, sources: number): PostReason | undefined {
  const optional = kind === "asked" || kind === "intro";
  for (const reason of ["title", "body", "topic", "why", "story"] as const) {
    if (fields[reason] === "" && !(reason === "why" && kind === "intro")) {
      return reason;
    }
  }
  return sources === 0 && !optional ? "sources" : undefined;
}

/**
 * A written post, checked: its sources are the pages the run read, a post with none left is refused (a post that is `asked` or `intro` may
 * have none), and every field is plain text cut to its limit at a word. An empty title, body, label or reason is refused. Counts of what was
 * repaired come with either answer.
 */
export async function checkPost(draft: PostDraft, kind: FeedEditionKind = "daily", lines = false): Promise<PostCheck> {
  const { sources, dropped } = keepSources(draft);
  const body = lines ? plainLines(draft.body) : { ...plain(draft.body), altered: false };
  const drops = { linksRemoved: body.removed, droppedSources: dropped };
  if (body.altered) {
    return { ok: false, reason: "body", drops };
  }
  const title = clip(plainText(draft.title), FEED_TITLE_MAX);
  const label = clip(plainText(draft.topic.label), FEED_TOPIC_LABEL_MAX);
  const why = draft.why === undefined ? "" : clip(plainText(draft.why.text), FEED_WHY_MAX);
  // A post of lines (the inbox brief) keeps every line: it is whole or refused, never cut to a few sentences, so a mail it counts is a mail it names.
  const text = lines ? whole(body.text) : shortBody(clip(body.text, FEED_BODY_MAX));
  const storyKey = kebab(draft.storyKey) || kebab(title);
  const reason = missing({ title, body: text, topic: label, why, story: storyKey }, kind, sources.length);
  if (reason !== undefined) {
    return { ok: false, reason, drops };
  }
  const basis = (draft.why?.basis ?? []).filter((item) => feedBasisSchema.safeParse(item).success).slice(0, 6);
  const urlKeys = await Promise.all(sources.map((source) => urlKey(source.url)));
  return {
    ok: true,
    post: {
      title,
      body: text,
      topic: { label, icon: ICONS.has(draft.topic.icon) ? (draft.topic.icon as FeedTopicKey) : "spark" },
      sources,
      ...(why === "" ? {} : { why: { text: why, basis } }),
      storyKey,
      urlKeys,
    },
    drops,
  };
}

/**
 * The alt text of a post's picture (rule 479): the post's own headline and the site of the page the picture came from, which is read from the
 * stored address alone as a source chip's is, never from a label and never from the page. Nothing of the picture's own markup is used, so
 * nothing a page wrote about it reaches the person. At most `FEED_ALT_MAX` code points; the headline gives way first.
 */
export function pictureAlt(title: string, sourceUrl: string): string {
  let site = "";
  try {
    site = new URL(sourceUrl).hostname.replace(/^www\./u, "");
  } catch {
    // An address that does not read leaves the headline alone.
  }
  const room = FEED_ALT_MAX - [...site].length - 2;
  if (site === "") {
    return clip(title, FEED_ALT_MAX);
  }
  return room < 1 ? clip(site, FEED_ALT_MAX) : `${clip(title, room)}, ${site}`;
}
