// Slots: the closed list of things a person has one current value of (a seat preference, a locker, a gate code). Pure, no store and no model, so the notes desk, the
// `sylo note add` command and a profile renderer read the same table. A new note replaces a live one only when both name the same slot in the same scope.
import type { Note } from "./context.ts";
import { STOPWORDS } from "./note-search.ts";

/** A slot: the words that name it, each a run of folded words. A `place` slot is a named thing the person owns, so two of them differ by the words around the slot word. */
interface Slot {
  readonly name: string;
  readonly phrases: readonly (readonly string[])[];
  readonly place: boolean;
}

const slot = (name: string, phrases: readonly string[], place = false): Slot => ({ name, phrases: phrases.map((phrase) => phrase.split(" ")), place });

/**
 * The single slots: one live line each, per scope. A slot the person may fill many times (allergies, dislikes, cuisines, brands) is left out on purpose: a new
 * line of those adds to the others and never replaces one.
 */
export const SLOTS: readonly Slot[] = [
  slot("seat", ["aisle", "window", "middle seat", "seat"]),
  slot("bags", ["hand luggage", "carry on", "carryon", "checked bag", "checked bags", "luggage", "baggage"]),
  slot("cabin", ["economy", "business class", "premium economy", "cabin"]),
  slot("flight-time", ["red eye", "redeye", "overnight flight", "early flight", "morning flight"]),
  slot("layover", ["layover", "layovers"]),
  slot("airport", ["airport"]),
  slot("airline", ["airline"]),
  slot("hotel-room", ["hotel room", "high floor", "low floor", "quiet room"]),
  slot("hotel-breakfast", ["hotel breakfast"]),
  slot("lounge", ["lounge"]),
  slot("loyalty", ["loyalty", "frequent flyer"]),
  slot("transfer", ["transfer", "airport transfer"]),
  slot("diet", ["vegetarian", "vegan", "pescatarian", "halal", "kosher", "diet"]),
  slot("spice", ["spice", "spicy"]),
  slot("budget", ["budget"]),
  slot("delivery", ["delivery"]),
  slot("locker", ["locker"], true),
  slot("gate-code", ["gate code", "door code"], true),
  slot("storage-unit", ["storage unit"], true),
  slot("wifi", ["wifi", "wi fi"], true),
  slot("car", ["car"], true),
  slot("cleaner", ["cleaner"], true),
  slot("landlord", ["landlord"], true),
];

/** Words in front of or behind a place's slot word that say nothing about which place it is. */
const NO_QUALIFIER: ReadonlySet<string> = new Set([
  ...STOPWORDS,
  "new",
  "old",
  "current",
  "currently",
  "main",
  "own",
  "first",
  "now",
  "just",
  "also",
  "number",
  "no",
]);

const TOKEN = /[\p{L}\p{N}]+/gu;
const VALUE = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;
const MONTHS = "jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december".split(
  " ",
);
const WEEKDAYS = "mon tue tues wed thu thur thurs fri sat sun monday tuesday wednesday thursday friday saturday sunday".split(" ");
const AFTER_PLACE = new Set(["at", "in", "for", "of"]);
const SCOPE_CLAUSE =
  /\b(?:only for [^,.;]{1,40}|(?:for|on) (?:the|this|my|our|a) [^,.;]{0,30}?(?:trip|visit|stay|holiday|weekend|week|flight|time|occasion)\b(?: only)?|this (?:trip|time|once) only|just this (?:trip|time|once)|this time|(?:in )?(?:january|february|march|april|may|june|july|august|september|october|november|december)(?: only)|(?:in|for) (?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec) only)/iu;

function words(text: string): string[] {
  return Array.from(text.normalize("NFKC").toLowerCase().replaceAll("-", " ").replaceAll("'s", "").replaceAll("'", "").matchAll(TOKEN), (match) => match[0]);
}

/** What `slotOf` reads from a note: the slot and, for a place, the words that tell it from another place of the same kind. */
export interface SlotHit {
  readonly slot: string;
  readonly before: string;
  readonly after: string;
}

function find(list: readonly string[], phrase: readonly string[]): number {
  const head = phrase[0];
  for (let at = 0; at + phrase.length <= list.length; at++) {
    if (list[at] === head && phrase.every((word, place) => list[at + place] === word)) {
      return at;
    }
  }
  return -1;
}

/** The slots a text names, each with where it names it. */
function hits(text: string): SlotHit[] {
  const list = words(text);
  const found = new Map<string, SlotHit>();
  for (const each of SLOTS) {
    const at = each.phrases.map((phrase) => ({ phrase, at: find(list, phrase) })).filter((hit) => hit.at >= 0);
    const first = at.sort((a, b) => a.at - b.at)[0];
    if (first === undefined) {
      continue;
    }
    const beforeWord = list[first.at - 1];
    const end = first.at + first.phrase.length;
    const afterAt = list.findIndex((word, place) => place >= end && AFTER_PLACE.has(word));
    const afterWord = afterAt < 0 ? undefined : list.slice(afterAt + 1).find((word) => !NO_QUALIFIER.has(word));
    found.set(each.name, {
      slot: each.name,
      before: each.place && beforeWord !== undefined && !NO_QUALIFIER.has(beforeWord) ? beforeWord : "",
      after: each.place && afterWord !== undefined ? afterWord : "",
    });
  }
  return [...found.values()];
}

/** The one slot a text names, or none: a note that names two (a seat and hand luggage) is more than one fact and is left to the model. */
export function slotOf(text: string): SlotHit | undefined {
  const named = hits(text);
  return named.length === 1 ? named[0] : undefined;
}

/** Every word that names the slot, as one search query: a note that says "window" is found for "aisle". */
export function slotQuery(name: string): string {
  return [...new Set((SLOTS.find((each) => each.name === name)?.phrases ?? []).flat())].join(" ");
}

/** What a note says about when it holds, as the stores keep it. */
export interface Scoped {
  readonly text: string;
  readonly horizon?: "short" | "long" | undefined;
  readonly until?: string | undefined;
}

/** `durable`, or `scoped:` and the occasion: a note for one trip or one month is never the person's lasting preference, and only a note of that same occasion replaces it. */
export function scopeOf(note: Scoped): string {
  const clause = note.text.match(SCOPE_CLAUSE)?.[0];
  if (clause === undefined && note.horizon !== "short" && note.until === undefined) {
    return "durable";
  }
  return `scoped:${note.until ?? words(clause ?? "").join(" ")}`;
}

/** The values a text holds that tell one fact from another of its kind: anything with a digit (a code, a number, a date), a month or a weekday, and a capitalised word inside a sentence (a name). */
export function valueTokens(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.normalize("NFKC").matchAll(VALUE)) {
    const token = match[0];
    const before = text.normalize("NFKC").slice(0, match.index).trimEnd();
    const sentenceStart = before === "" || /[.!?\n]$/u.test(before);
    const folded = token.toLowerCase().replaceAll("-", "");
    if (/\p{N}/u.test(token) || MONTHS.includes(folded) || WEEKDAYS.includes(folded) || (/^\p{Lu}\p{Ll}/u.test(token) && !sentenceStart && token !== "I")) {
      out.add(folded);
    }
  }
  return [...out];
}

function contentWords(text: string): Set<string> {
  const values = new Set(valueTokens(text));
  return new Set(words(text).filter((word) => word.length >= 3 && !STOPWORDS.has(word) && !values.has(word)));
}

function aboutKeys(about: readonly string[] | undefined): Set<string> {
  return new Set((about ?? []).map((name) => name.normalize("NFKC").toLowerCase().trim()));
}

/** A note as `sameSlot` reads it. */
export interface SlotNote extends Scoped {
  readonly about?: readonly string[] | undefined;
  /** An `event` happened on a day and has no slot: it never replaces a note and is never replaced. */
  readonly claim?: Note["claim"] | undefined;
  /** The open attribute a filing gave it (`pool_locker`, `city`), in snake case: two notes that both have one are the same slot by it. */
  readonly key?: string | undefined;
}

/** The attributes a person has many live lines of: a new value adds a line there and replaces one only when the words say the old one is over, or a command names it. */
export const ACCUMULATING_ATTRIBUTES: ReadonlySet<string> = new Set(
  "allergy dislike like cuisine brand kid child pet language sibling friend hobby colleague subscription".split(" "),
);

const ENDED = /\b(?:no longer|not any ?more|anymore|stopped|quit|gave up|used to)\b/iu;

export const stem = (word: string): string => {
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
};
export const attributeOf = (key: string): string => key.split("_").map(stem).join("_");

/** Whether an attribute is one a person has many lines of (`ACCUMULATING_ATTRIBUTES`, a plural or not, or its last word: `food_allergy`). */
export function accumulates(key: string): boolean {
  return attributeOf(key)
    .split("_")
    .some((word) => ACCUMULATING_ATTRIBUTES.has(word));
}

/** Who a note is about as slots compare it: the first subject, folded, and the person when it names none. */
function subjectOf(note: SlotNote): string {
  const [first] = [...aboutKeys(note.about)];
  return first === undefined || ["me", "i", "myself", "the person"].includes(first) ? "me" : first.replace(/^the /u, "");
}

/** Two notes that both carry an attribute: the same subject, the same attribute, and not one that holds many lines unless the new words say the old line is over. */
function sameKeyedSlot(old: SlotNote & { readonly key: string }, next: SlotNote & { readonly key: string }): boolean {
  if (subjectOf(old) !== subjectOf(next) || attributeOf(old.key) !== attributeOf(next.key)) {
    return false;
  }
  return !accumulates(next.key) || ENDED.test(next.text);
}

/** A stored note as `sameSlot` reads it. */
export function slotNoteOf(note: Pick<Note, "text" | "horizon" | "until" | "about" | "claim" | "key">): SlotNote {
  return {
    text: note.text,
    horizon: note.horizon,
    until: note.until,
    claim: note.claim,
    key: note.key,
    about: (note.about ?? []).map((subject) => subject.name),
  };
}

/**
 * Whether a new note says the same thing about the same slot as a live one, so it replaces it: the same slot in the same scope, and for a place the same words
 * before it (a gym locker is not the pool locker; the words after it, "at the pool", count only when both say them). A text in no slot is the same when both hold a
 * value, those values differ, and they share two content words and at least half of the shorter text's. Never reads `about` except to keep two different people's
 * facts apart, so a note with no subject and one about someone it is the person's own meet.
 */
export function sameSlot(old: SlotNote, next: SlotNote): boolean {
  if (old.claim === "event" || next.claim === "event" || scopeOf(old) !== scopeOf(next)) {
    return false;
  }
  if (old.key !== undefined && next.key !== undefined) {
    return sameKeyedSlot({ ...old, key: old.key }, { ...next, key: next.key });
  }
  const theirs = slotOf(old.text);
  const ours = slotOf(next.text);
  if (theirs !== undefined || ours !== undefined) {
    return (
      theirs !== undefined &&
      ours !== undefined &&
      theirs.slot === ours.slot &&
      theirs.before === ours.before &&
      (theirs.after === "" || ours.after === "" || theirs.after === ours.after)
    );
  }
  const theirNames = aboutKeys(old.about);
  const ourNames = aboutKeys(next.about);
  if (theirNames.size > 0 && ourNames.size > 0 && ![...theirNames].some((name) => ourNames.has(name))) {
    return false;
  }
  const oldValues = valueTokens(old.text);
  const newValues = valueTokens(next.text);
  if (oldValues.length === 0 || newValues.length === 0 || !newValues.some((value) => !oldValues.includes(value))) {
    return false;
  }
  const before = contentWords(old.text);
  const now = contentWords(next.text);
  const shared = [...now].filter((word) => before.has(word)).length;
  return shared >= 2 && shared * 2 >= Math.min(before.size, now.size);
}

/**
 * The value of the old note that the new note keeps beside a new one ("locker B5678, combination A1234" for the locker A1234): the old note's last value (the one
 * it states, after any tag or code that says which thing it is), when the new note holds it as a whole token and also holds a value the old one does not.
 */
export function carriedValue(old: Scoped, next: Scoped): string | undefined {
  const oldValues = valueTokens(old.text);
  const newValues = valueTokens(next.text);
  const stated = oldValues.at(-1);
  // Only a note that keeps all of the old values and adds one carries the old value as a value: a new doctor on the same date drops the old name and carries nothing.
  if (stated === undefined || !oldValues.every((value) => newValues.includes(value)) || !newValues.some((value) => !oldValues.includes(value))) {
    return undefined;
  }
  return [...next.text.normalize("NFKC").matchAll(VALUE)].find((match) => match[0].toLowerCase().replaceAll("-", "") === stated)?.[0];
}

const PAST_EVENT = /\b(?:landed|arrived|flew|visited|went|booked|bought|stayed|met|saw|was|were|had|took|got|used to)\b/iu;

/** Whether a note's words say something that happened (a landing, a purchase, a visit) or what was: such a note is never the new current value of a slot. */
export function saysPast(text: string): boolean {
  return PAST_EVENT.test(text);
}

const NOT_CURRENT = /\b(?:was|were|used|old|older|previous|previously|before|formerly|earlier|not|isn't|instead|replaced|changed|from|no longer|anymore)\b/iu;

/**
 * Whether the person's own words state `value` as current: a clause of theirs holds it as a whole token and says nothing that makes it the old one ("was", "used to be",
 * "not", "instead of"). Then a new note may carry it, as they said it.
 */
export function statedAsCurrent(value: string, theirWords: readonly string[]): boolean {
  const folded = value.toLowerCase().replaceAll("-", "");
  return theirWords.some((message) =>
    message
      .normalize("NFKC")
      .split(/[,;.!?()\n]|\bbut\b/iu)
      .some((clause) => !NOT_CURRENT.test(clause) && [...clause.matchAll(VALUE)].some((match) => match[0].toLowerCase().replaceAll("-", "") === folded)),
  );
}
