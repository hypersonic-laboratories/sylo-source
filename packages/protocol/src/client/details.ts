// The person's details (the client protocol, rules 827 to 835): the emails, phone numbers, postal addresses, names, birthday, ids (a passport,
// a driving licence, a frequent-flyer or loyalty number) and anything else that identifies them (a Known Traveler Number, a health number: `other`, with a
// label saying what it is) that forms, bookings and orders ask for, each typed, perhaps labelled (work, home), several of a type with one
// of them the primary. They are kept sealed with the profile, apart from notes, and your Sylo reads them only through `sylo details`.
//
// A detail is the person's content: it travels only in frames to the person's own connections and sealed in their store, never in a log line, an
// error report, a push notification, the brief, the feed, a page or analytics. This file is what the frames, the server and the clients share: the
// limits, the checks each type's value passes, and the pure rules of a change, so no two sides read a list differently.
import * as z from "zod";
import { subjectKey } from "./keeping.ts";
import { callingCodeOf, nationalLengthFits, trunkPrefixOf } from "./phone-countries.ts";

/** The minor that added the person's details (rules 827 to 835): `details_get`, `detail_op` and `details`. */
export const DETAILS_MINOR = 86;

/**
 * The minor that added the people the person books for (rule 1017): `for` on a detail, `people` on `details`, and `person` and `person_remove` on
 * `detail_op`. A connection below it is sent only the person's own details, and never a person.
 * It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const PEOPLE_MINOR = 186;

/** What a detail is (rule 827). A later minor may add types; a client shows one it doesn't know as `id`. */
export const detailTypes = ["email", "phone", "address", "name", "birthday", "id", "other"] as const;
export type DetailType = (typeof detailTypes)[number];

/** The most details a person keeps of their own (rule 827). */
export const MAX_DETAILS = 60;
/** The most people the person books for, and the most details kept for any one of them (rule 1017). */
export const MAX_PEOPLE = 12;
export const MAX_PERSON_DETAILS = 15;
/** The most details of all kinds the profile holds: the person's own and every other person's (rule 1017). */
export const MAX_ALL_DETAILS = 150;
/** The most code points of a person's name and of their relation to the person (rule 1017). */
export const MAX_PERSON_NAME = 60;
export const MAX_RELATION = 40;
/** The most code points of the link to a person's Mepedia page (rule 1017): the page's address, such as `person/mia`. */
export const MAX_PERSON_PAGE = 120;
/** The most code points of a label (rule 827): a word or two, such as work, home or British Airways; for an `other` what it is, such as TSA PreCheck (Known Traveler Number). */
export const MAX_DETAIL_LABEL = 40;
/** The most code points of a value, by type (rule 827). */
export const MAX_DETAIL_VALUE: Readonly<Record<DetailType, number>> = { email: 254, phone: 32, address: 300, name: 120, birthday: 10, id: 64, other: 120 };
/** The most code points of an id's country (rule 827): a name or a code, such as United Kingdom or GB. */
export const MAX_DETAIL_COUNTRY = 56;

/** A detail's id: `d-` and ten random base32 characters, opaque. */
export const DETAIL_ID = /^d-[a-z2-7]{10}$/;
/** A person's id: `p-` and ten random base32 characters, opaque. */
export const PERSON_ID = /^p-[a-z2-7]{10}$/;

/** What a `detail_op` does (rule 830): keep a new detail or change one, take one away, or make one the primary of its type. */
export const detailOps = ["put", "remove", "primary"] as const;
/** What a `detail_op` does to the people the person books for (rule 1017): keep a new one or change one, or take one away with their details. */
export const personOps = ["person", "person_remove"] as const;
/** Why a `details_get` or a `detail_op` was refused, in the order the server checks (rule 831). A later minor may add to them. */
export const detailCodes = ["no_keys", "busy", "unavailable", "unknown", "invalid", "card", "full", "refused"] as const;
export type DetailCode = (typeof detailCodes)[number];

/** How many `details_get` and `detail_op` the person's connections together may send in a minute (rule 831). */
export const DETAILS_PER_MINUTE = 30;

// Control and format characters, and line or paragraph separators: a value or a label is one line of plain text.
const UNSHOWN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function points(text: string): number {
  return [...text].length;
}

/** A label: trimmed, one line, 1 to `MAX_DETAIL_LABEL` code points. */
export const detailLabel = z
  .string()
  .min(1)
  .refine((label) => label.isWellFormed() && label === label.trim() && !UNSHOWN.test(label) && points(label) <= MAX_DETAIL_LABEL, "a label of a few words");

/** An id's country: trimmed, one line, 1 to `MAX_DETAIL_COUNTRY` code points. */
export const detailCountry = z
  .string()
  .min(1)
  .refine((country) => country.isWellFormed() && country === country.trim() && !UNSHOWN.test(country) && points(country) <= MAX_DETAIL_COUNTRY, "a country");

/** One detail as it is kept and sent (rule 827): its id, type, value, label, whether it is the primary of its type, and when it last changed. */
export const detailSchema = z
  .strictObject({
    id: z.string().regex(DETAIL_ID),
    type: z.enum(detailTypes).catch("id"),
    value: z.string().min(1).max(400),
    label: detailLabel.exactOptional(),
    // When an id stops being valid (a passport, a licence): `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; only an id has one.
    expires: z.string().refine(isExpiry, "a year, a month or a date").exactOptional(),
    // The country that issued an id (a passport, a licence); only an id has one.
    country: detailCountry.exactOptional(),
    // Whose it is (rule 1017): the id of a person they book for; absent for the person's own.
    for: z.string().regex(PERSON_ID).exactOptional(),
    primary: z.literal(true).exactOptional(),
    at: z.int().min(0),
  })
  // Read leniently: a type a later minor added is read as `id` with its value whole, so a list never fails for one detail an older side can't place.
  .refine(
    (detail) => detailProblem(detail.type, detail.value) === undefined || (detail.type === "id" && detailProblem("address", detail.value) === undefined),
    {
      message: "a value its type takes",
    },
  )
  .refine((detail) => (detail.expires === undefined && detail.country === undefined) || detail.type === "id", {
    message: "only an id expires or has a country",
  });
export type Detail = z.infer<typeof detailSchema>;

/** The list, as kept and sent: no id twice, at most `MAX_DETAILS`. */
export const detailListSchema = z
  .array(detailSchema)
  .max(MAX_ALL_DETAILS)
  .refine((list) => new Set(list.map((detail) => detail.id)).size === list.length, { message: "no detail twice" })
  .refine((list) => withinLimits(list), { message: "60 of their own and 15 for any one other person" });

/** Whether `list` keeps to the limits of rule 1017: at most `MAX_DETAILS` of the person's own and `MAX_PERSON_DETAILS` for any one other person. */
function withinLimits(list: readonly Pick<Detail, "for">[]): boolean {
  const counts = new Map<string | undefined, number>();
  for (const detail of list) {
    counts.set(detail.for, (counts.get(detail.for) ?? 0) + 1);
  }
  return [...counts].every(([whose, count]) => count <= (whose === undefined ? MAX_DETAILS : MAX_PERSON_DETAILS));
}

/**
 * The details a kept list holds: each that is one, the first of an id, within the limits of rule 1017; one detail that isn't never loses the rest. A
 * detail for someone who is not among `people` is left out: it could only be read as the person's own.
 */
export function readDetailList(raw: unknown, people: readonly BookFor[] = []): Detail[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const ids = new Set<string>();
  const known = new Set(people.map((person) => person.id));
  const kept: Detail[] = [];
  for (const each of raw as unknown[]) {
    const read = detailSchema.safeParse(each);
    if (!read.success || ids.has(read.data.id) || kept.length >= MAX_ALL_DETAILS || (read.data.for !== undefined && !known.has(read.data.for))) {
      continue;
    }
    if (!withinLimits([...kept, read.data])) {
      continue;
    }
    ids.add(read.data.id);
    kept.push(read.data);
  }
  return kept;
}

/** A name or a relation: trimmed, one line, 1 to `max` code points. */
function oneLine(max: number): z.ZodString {
  return z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && text === text.trim() && !UNSHOWN.test(text) && points(text) <= max, "a few words on one line");
}

/** What the person tells of someone they book for (rule 1017): the name they call them, who they are to them, and the Mepedia page that is theirs. */
export const personInputSchema = z.strictObject({
  name: oneLine(MAX_PERSON_NAME),
  relation: oneLine(MAX_RELATION).exactOptional(),
  page: oneLine(MAX_PERSON_PAGE).exactOptional(),
});
export type PersonInput = z.infer<typeof personInputSchema>;

/** Someone the person books for (rule 1017): an opaque id, and the three words above. Content. */
export const bookForSchema = personInputSchema.extend({ id: z.string().regex(PERSON_ID), at: z.int().min(0) });
export type BookFor = z.infer<typeof bookForSchema>;

/** The people, as kept and sent: no id twice and no name twice (compared as `samePersonKey`), at most `MAX_PEOPLE`. */
export const bookForListSchema = z
  .array(bookForSchema)
  .max(MAX_PEOPLE)
  .refine((list) => new Set(list.map((person) => person.id)).size === list.length, { message: "no person twice" })
  .refine((list) => new Set(list.map((person) => samePersonKey(person.name))).size === list.length, { message: "no name twice" });

/** The form two names are compared in: NFKC, without case, white space collapsed. "Mia" said again is the same person. */
export function samePersonKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

/** The person `name` says among `people`: the one with that name (compared as `samePersonKey`), and no other. */
export function personNamedAmong(people: readonly BookFor[], name: string): { readonly person?: BookFor } {
  const key = samePersonKey(name);
  const exact = people.find((person) => samePersonKey(person.name) === key);
  return exact === undefined ? {} : { person: exact };
}

/**
 * Whether two names could be one person though they are not the same name: a first name alone and a name that starts with it, either way round ("Priya" and
 * "Priya Nair"). One rule for the people kept and the people taken out; the store never decides it, it names the near one and the writer settles it.
 */
export function namesNear(a: string, b: string): boolean {
  const [x, y] = [samePersonKey(a), samePersonKey(b)];
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  return x !== y && !shorter.includes(" ") && longer.split(" ")[0] === shorter;
}

/** The kept people `name` could be though none is called that (`namesNear`). Never merged by the store: a command that says such a name is told who they are and decides. */
export function nearPeople(people: readonly BookFor[], name: string): BookFor[] {
  return people.filter((person) => namesNear(person.name, name));
}

/** A write a command made that the store did not keep: it would bring back what the person took out of Personal Info, and only their own word does that. */
export interface Held {
  readonly ok: false;
  readonly code: "taken_out";
  /** What they took out, in words (a name, or a kind of detail), never a value. */
  readonly what: string;
  /** When they took it out. */
  readonly at: number;
  /** True when it is that very value they took out, under any label or type: a different one of the kind is not what this is, so `other` does not release it. */
  readonly value?: true;
}

/** A write a command made that the store did not keep: the name could be a person already kept, and which one it is, is for the one who writes to say. */
export interface Near {
  readonly ok: false;
  readonly code: "near";
  readonly kept: readonly { readonly name: string; readonly relation?: string }[];
}

/**
 * Who a write comes from, which decides what a mark of something they took away does to it: `app` is the person in Personal Info (never held back),
 * `back` a command whose message they asked to keep it again (the host checked that they did; it passes the hold for that one write), and
 * any other writer is held back by the mark. A mark of a kind of detail is never cleared by a write (see `goneAfterChange`); a person's is cleared by the person kept again. `other` is a command saying that a name which looks like a kept person is someone else.
 */
export interface WriteOrigin {
  readonly app?: boolean;
  readonly back?: boolean;
  readonly other?: boolean;
  /** The words the memory sweep, an import or the move from notes copied from one message of the person's as naming the value (`unnamedDetail`): "my email is", "passport number". */
  readonly says?: string;
  /**
   * A model's command in the person's own turn: it gives no naming words, and the value is read where it came from (`valueSource`). Set by the turn's command only,
   * never by the sweep, an import or the move from notes, which stay held to `says`.
   */
  readonly turn?: boolean;
  /** The person's own words, as a writer read the value in them: each of their own messages (typed or dictated, never the label of a tapped option) in the conversation, one each. */
  readonly quotes?: readonly string[];
  /** The dictated ones of `quotes` as speech writes a value ("ana at example dot com" is ana@example.com), one per message, read as a quote is: a value they said aloud is in their own words. */
  readonly spoken?: readonly string[];
  /**
   * What the person's messages answer or point back at, which may be outside content Sylo relayed: Sylo's message before them (whether or not it asks), the question they
   * answered, and a message they replied to or quoted. For `says` its words name a value only when the value stands in the person's own `quotes`; for a `turn` write it
   * is what they had in view as drawn, which lends a value only once the host has checked that they saw it and asked to keep it (`valueSource`).
   */
  readonly context?: readonly string[];
  /**
   * A turn's write: a message the person's turn answers carries a picture. A value in no text may be read from it, so it goes to the check of who asked, which is shown the
   * picture (`valueSource`); the picture lends no value by itself. A file lends nothing: what it holds reaches the person only as words, in Sylo's reply or their own.
   */
  readonly pictured?: boolean;
  /** A turn's write: one of the messages the turn answers was dictated, so a value may stand in them as speech writes it ("ana at example dot com"), which no match reads (`valueSource`). */
  readonly dictated?: boolean;
}

const clearsMarks = (origin: WriteOrigin): boolean => origin.app === true || origin.back === true;

/** The most things the person took away that are kept, so a removal can be told from a thing never kept; the oldest go first. A detail they take out is two (its kind and its value). */
export const MAX_GONE = 60;

/**
 * A thing the person took away in Personal Info: a person they book for, or a kind of detail kept for someone (or their own). `key` is what a later write is
 * compared with (a person's name; or whose, by their id, and the kind of detail), `what` the words that tell it, `at` when. Never a value. Kept sealed with the
 * profile; never sent to a client.
 */
export const goneSchema = z.strictObject({
  key: z.string().min(1).max(420),
  what: z
    .string()
    .min(1)
    .max(MAX_PERSON_NAME + MAX_DETAIL_LABEL + 4),
  at: z.int().min(0),
});
export type Gone = z.infer<typeof goneSchema>;

/** The marks a kept list holds: each that is one, the newest `MAX_GONE`. */
export function readGoneList(raw: unknown): Gone[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const kept: Gone[] = [];
  for (const each of raw as unknown[]) {
    const read = goneSchema.safeParse(each);
    if (read.success && !kept.some((mark) => mark.key === read.data.key)) {
      kept.push(read.data);
    }
  }
  return kept.slice(-MAX_GONE);
}

/** The mark of a person taken away. */
export function personGone(person: BookFor, now: number): Gone {
  return { key: `p:${samePersonKey(person.name)}`, what: person.name, at: now };
}

/**
 * The kind of a detail, which is all the store knows of what a person took out: its type, with an id and an other as one kind (a passport, a licence and
 * a membership number are documents; which one a write is, is for the model to say, never a table of words here).
 */
export function detailKind(type: DetailType): string {
  return type === "id" || type === "other" ? "document" : type;
}

const compact = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** The shortest value a label can hold and be refused: a shorter one names nothing a person could be known by. */
const LEAKING_VALUE = 4;

/** Whether a detail's label holds its own value ("Passport X1234567"): a label says what kind a detail is, and must not carry what it holds. */
export function labelHoldsValue(detail: { readonly type: DetailType; readonly value: string; readonly label?: string | undefined }): boolean {
  const value = compact(detail.value);
  return detail.label !== undefined && value.length >= LEAKING_VALUE && compact(detail.label).includes(value);
}

/**
 * The words that tell a detail's kind: its label with its type ("Work email"); a label that already says the type, or an id's or another detail's label
 * (Passport), as it is; the type alone when there is no label or the label holds the value.
 */
function kindWords(detail: { readonly type: DetailType; readonly value: string; readonly label?: string | undefined }): string {
  if (detail.label === undefined || labelHoldsValue(detail)) {
    return detail.type;
  }
  if (detail.type === "id" || detail.type === "other" || detail.label.toLowerCase().includes(detail.type)) {
    return detail.label;
  }
  return `${detail.label} ${detail.type}`;
}

/**
 * The mark of a kind of detail taken away: whose it was (their id, none for the person's own) and its kind, never its value. The words tell it by its label and
 * type, or its type alone when it has no label or the label holds the value.
 */
export function detailGone(
  detail: { readonly type: DetailType; readonly value: string; readonly label?: string | undefined },
  who: BookFor | undefined,
  now: number,
): Gone {
  const kind = kindWords(detail);
  return { key: `d:${who?.id ?? ""}:${detailKind(detail.type)}`, what: who === undefined ? kind : `${kind} of ${who.name}`, at: now };
}

/** The shortest value (in `removedValueForm`) a mark of it is made for: a shorter one names nothing that could be told again. */
const MIN_REMOVED_VALUE = 4;

/**
 * A value as it is told again under a mark: the broad form of its type (`heldValueKey`), whatever its label or punctuation. A detail typed as a catch-all (an id or
 * another) whose value is an email address or a phone number is told in that form: the type a model chose for the value never decides whether it was said before.
 * Undefined where it is too short to name anything.
 */
export function removedValueForm(type: DetailType, value: string): string | undefined {
  const bare = unwrapEmail(value);
  const as =
    type === "email" || type === "phone"
      ? type
      : ((["email", "phone"] as const).find((shape) => detailProblem(shape, shape === "email" ? bare : value) === undefined) ?? type);
  const form = heldValueKey(as, value);
  return form.length >= MIN_REMOVED_VALUE ? form : undefined;
}

/** What turns a value's form into its digest under a mark's own key (HMAC-SHA-256 on the edge): injected, as this file runs no keyed operation. */
export type ValueDigest = (salt: string, form: string) => Promise<string>;

const VALUE_GONE = /^v:(p-[a-z2-7]{10})?:([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{16,64})$/;

/** The key of the mark of a value: whose it was, the mark's own random key (`salt`) and the keyed digest of the value under it. Never the value. */
export function valueGoneKey(who: string | undefined, salt: string, digest: string): string {
  return `v:${who ?? ""}:${salt}.${digest}`;
}

/** The parts of a value mark's key; undefined for any other mark. */
export function parseValueGone(key: string): { readonly who: string; readonly salt: string; readonly digest: string } | undefined {
  const parts: RegExpExecArray | null = VALUE_GONE.exec(key);
  return parts === null ? undefined : { who: parts[1] ?? "", salt: parts[2] ?? "", digest: parts[3] ?? "" };
}

/** The mark of a removed value that `value`, kept for `who` (a person's id, none for the person's own), is: the same value under any label or type. */
export async function removedValueMark(
  gone: readonly Gone[],
  who: string | undefined,
  detail: { readonly type: DetailType; readonly value: string },
  digest: ValueDigest,
): Promise<Gone | undefined> {
  const form = removedValueForm(detail.type, detail.value);
  if (form === undefined) {
    return undefined;
  }
  for (const mark of gone) {
    const parts = parseValueGone(mark.key);
    if (parts !== undefined && parts.who === (who ?? "") && (await digest(parts.salt, form)) === parts.digest) {
      return mark;
    }
  }
  return undefined;
}

/** A stretch of a text that could be a value as it is told again under a mark: where it is in the text (UTF-16 offsets), and its hold form (`removedValueForm`). */
export interface ValueSpan {
  readonly start: number;
  readonly end: number;
  readonly form: string;
}

/** The most words one stretch looked at as a value holds: an address of a line or two, a number written in groups. */
const SPAN_WORDS = 10;
/** The most letters and digits one stretch holds. */
const SPAN_POINTS = 120;
/** How many words before one holding a digit a stretch may start ("Flat 3, 12 Baker Street", "AB 12 34 56 C"). */
const SPAN_LEAD = 2;
/** The most stretches one text is read as; a text that would hold more is told as one that may hold a value (`valueSpans`). */
export const MOST_SPANS = 4_000;

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const EMAIL_IN_TEXT = /[^\s<>()[\]{},;:"'`]+@[^\s<>()[\]{},;:"'`]+/gu;

/**
 * The stretches of `text` a mark of a removed value is tried on, each with its hold form: every email address as written, and every run of up to `SPAN_WORDS`
 * words that holds a digit and starts at most `SPAN_LEAD` words before one, as its letters and digits (an id, a code, an address, a birthday) and, when it is
 * digits alone, as a phone number's last eight. A value with no digit and no `@` (a name, an address with no number) is not looked for: the mark still keeps it
 * from being kept again. Undefined when the text would be more than `MOST_SPANS` stretches, which a reader takes as a text that may hold one.
 */
export function valueSpans(text: string): ValueSpan[] | undefined {
  const spans: ValueSpan[] = [];
  const add = (start: number, end: number, form: string | undefined): void => {
    if (form !== undefined && form.length >= MIN_REMOVED_VALUE) {
      spans.push({ start, end, form });
    }
  };
  for (const found of text.matchAll(EMAIL_IN_TEXT)) {
    const written = found[0].replace(/[.!?]+$/u, "");
    if (detailProblem("email", written) === undefined) {
      add(found.index, found.index + written.length, heldValueKey("email", written));
    }
  }
  const words = [...text.matchAll(WORD)].map((found) => ({ start: found.index, end: found.index + found[0].length, digit: /\p{N}/u.test(found[0]) }));
  for (let first = 0; first < words.length; first += 1) {
    if (words.slice(first, first + SPAN_LEAD + 1).some((word) => word.digit)) {
      runsFrom(text, words, first, add);
    }
    if (spans.length > MOST_SPANS) {
      return undefined;
    }
  }
  return spans;
}

/** The runs of words that start at `first` and hold a digit, each as its letters and digits and, when it is digits alone, as a phone number's last eight. */
function runsFrom(
  text: string,
  words: readonly { readonly start: number; readonly end: number; readonly digit: boolean }[],
  first: number,
  add: (start: number, end: number, form: string | undefined) => void,
): void {
  let digit = false;
  const from = words[first]?.start ?? 0;
  for (const word of words.slice(first, first + SPAN_WORDS)) {
    digit ||= word.digit;
    const form = compact(text.slice(from, word.end));
    if (form.length > SPAN_POINTS) {
      return;
    }
    if (digit) {
      add(from, word.end, form);
      add(from, word.end, /^\p{Nd}+$/u.test(form) ? heldValueKey("phone", form) : undefined);
    }
  }
}

/** Whether a read of a text finds `value` once it is taken out (`valueSpans`): a mark is made of it, and it holds a digit or is an email address. */
export function valueFoundInText(type: DetailType, value: string): boolean {
  const form = removedValueForm(type, value);
  return form !== undefined && (/\p{N}/u.test(form) || form.includes("@"));
}

/**
 * The mark of the value of a detail the person took out of the list, or none where it is too short to name anything. A value taken out twice is one mark: the
 * mark held for it keeps its key and gets the new day. `salt` is a fresh random key for a mark that is new.
 */
export async function valueGone(
  gone: readonly Gone[],
  detail: { readonly type: DetailType; readonly value: string; readonly label?: string | undefined },
  who: BookFor | undefined,
  now: number,
  salt: string,
  digest: ValueDigest,
): Promise<Gone | undefined> {
  const form = removedValueForm(detail.type, detail.value);
  if (form === undefined) {
    return undefined;
  }
  const held = await removedValueMark(gone, who?.id, detail, digest);
  return { key: held?.key ?? valueGoneKey(who?.id, salt, await digest(salt, form)), what: detailGone(detail, who, now).what, at: now };
}

/** The marks after `mark` is added: one for the same thing before it is replaced, and the oldest past `MAX_GONE` dropped. */
export function withGone(gone: readonly Gone[], mark: Gone): Gone[] {
  return [...gone.filter((each) => each.key !== mark.key), mark].slice(-MAX_GONE);
}

/** The mark of a person the person took away that `name` says: that name, in any case and spacing, else one it could be (`namesNear`). */
export function goneBy(gone: readonly Gone[], name: string): Gone | undefined {
  return gone.find((mark) => mark.key === `p:${samePersonKey(name)}`) ?? gone.find((mark) => mark.key.startsWith("p:") && namesNear(mark.what, name));
}

/** The marks without the one a person kept again clears: that name, in any case and spacing, and the ones it could be when `near`. A kind of detail has no clear. */
export function withoutGone(gone: readonly Gone[], clear: { readonly person: string; readonly near?: boolean }): Gone[] {
  const personKey = `p:${samePersonKey(clear.person)}`;
  return gone.filter((mark) => mark.key !== personKey && !(clear.near === true && mark.key.startsWith("p:") && namesNear(mark.what, clear.person)));
}

/** The mark that holds a detail change back: a put that would keep, for someone, a kind of detail they took away. Whose is their id, so a rename does not release it. */
export function goneHolding(gone: readonly Gone[], change: DetailChange): Gone | undefined {
  if (change.op !== "put") {
    return undefined;
  }
  const key = `d:${change.detail.for ?? ""}:${detailKind(change.detail.type)}`;
  return gone.find((mark) => mark.key === key);
}

/**
 * The mark that holds a person change back: a person they took away, said again by name or by a name it could be (an edit of one kept names its `id` and is never
 * held). `exact` says whether it is the same name, which only their word brings back; a near name is also settled by `other`.
 */
export function goneHoldingPerson(gone: readonly Gone[], change: PersonChange, people: readonly BookFor[]): (Gone & { readonly exact: boolean }) | undefined {
  if (change.op !== "person" || change.id !== undefined || personNamedAmong(people, change.person.name).person !== undefined) {
    return undefined;
  }
  const mark = goneBy(gone, change.person.name);
  return mark === undefined ? undefined : { ...mark, exact: mark.key === `p:${samePersonKey(change.person.name)}` };
}

/**
 * What the store refuses of a command's person change (never the person's own, in the app): a person they took out, said again by name or by one it could be, is
 * `taken_out` unless `back` (their message asked); a name only near one they took out is also let through by `other`, the same name never. A name that could be a
 * person kept is `near` unless `other`. The one rule for the edge's store and the test book.
 */
export function heldPerson(gone: readonly Gone[], people: readonly BookFor[], change: PersonChange, origin: WriteOrigin): Held | Near | undefined {
  if (origin.app === true || change.op !== "person" || change.id !== undefined) {
    return undefined;
  }
  const mark = origin.back === true ? undefined : goneHoldingPerson(gone, change, people);
  if (mark !== undefined && !(mark.exact === false && origin.other === true)) {
    return { ok: false, code: "taken_out", what: mark.what, at: mark.at };
  }
  const near = personNamedAmong(people, change.person.name).person === undefined && origin.other !== true ? nearPeople(people, change.person.name) : [];
  return near.length === 0
    ? undefined
    : { ok: false, code: "near", kept: near.map((each) => ({ name: each.name, ...(each.relation === undefined ? {} : { relation: each.relation }) })) };
}

/**
 * What the store refuses of a command's detail change. A put of the very value they took out (`removed`, its mark: the same value under any label or type) is
 * `taken_out` unless `back` (their message asks to keep it again); `other` does not release it, as it is not a different one. Otherwise a new detail of a kind they
 * took out (whoever it is for) is `taken_out` unless `back` or `other` (a different one). The person in the app is never held, and a detail already kept is edited freely.
 */
export function heldDetail(gone: readonly Gone[], change: DetailChange, isNew: boolean, origin: WriteOrigin, removed?: Gone): Held | undefined {
  if (origin.app === true || origin.back === true) {
    return undefined;
  }
  if (change.op === "put" && removed !== undefined) {
    return { ok: false, code: "taken_out", what: removed.what, at: removed.at, value: true };
  }
  const mark = isNew && origin.other !== true ? goneHolding(gone, change) : undefined;
  return mark === undefined ? undefined : { ok: false, code: "taken_out", what: mark.what, at: mark.at };
}

/** A write a command made that the store did not keep: the words it gives as naming the value are no words of the person's, or it is typed `other`, which is no detail of theirs. */
export interface Unnamed {
  readonly ok: false;
  readonly code: "unnamed";
  /**
   * `other`: the writer typed it as something else (an issuer, a country, a date); `says`: the words it gives as naming the value are not in what they said;
   * `nowhere`: a turn's value stands in nothing the person said or had in view; `number`: a phone number whose country code and length cannot go together (`impossiblePhone`).
   */
  readonly why: "other" | "says" | "nowhere" | "number";
}

/** The most characters that may stand between the words that name a value and the value, in the quote they are copied from. */
export const NAMING_REACH = 48;

/**
 * The words a writer copies as naming a value ("my passport number", "service address"): `says` as it stands in `quote`, case and spacing aside, saying something
 * besides the value itself. Pure, and blind to what the words mean: the model reads that, and is asked to say where it read it.
 */
function cueIn(says: string, value: string, quote: string): { readonly cue: string; readonly held: string; readonly body: string } | undefined {
  const cue = subjectKey(says);
  const held = subjectKey(value);
  const body = subjectKey(quote);
  const rest = held === "" ? cue : cue.replace(held, "");
  return cue === "" || [...rest.replace(/[^\p{L}\p{N}]/gu, "")].length < 2 || !body.includes(cue) ? undefined : { cue, held, body };
}

/**
 * Whether `says` name `value` in one `quote` of the person's, as the memory sweep and the move of old notes ask, who read one message: the words are the quote's
 * own, copied, and stand right beside the value (within `NAMING_REACH`), so "passport number" beside a number names that number and nothing a clause away.
 */
export function namedBy(says: string, value: string, quote: string): boolean {
  const found = cueIn(says, value, quote);
  // A value written another way in the quote (a phone number's digits): `standsIn` vouches for it, and there is no place to measure from.
  return found !== undefined && (found.held === "" || !found.body.includes(found.held) || nearAnother(found.body, found.cue, found.held));
}

/** Whether some place of `cue` in `body` lies within `NAMING_REACH` characters of some place of `held`, before it or after it. */
function nearAnother(body: string, cue: string, held: string): boolean {
  for (let from = body.indexOf(cue); from >= 0; from = body.indexOf(cue, from + 1)) {
    for (let at = body.indexOf(held); at >= 0; at = body.indexOf(held, at + 1)) {
      const apart = Math.max(at - (from + cue.length), from - (at + held.length), 0);
      if (apart <= NAMING_REACH) {
        return true;
      }
    }
  }
  return false;
}

/** Whether `value` stands in `text`: a phone number's digits in the text's digits, a birthday by its numbers, anything else as written, without case. */
export function standsIn(type: DetailType, value: string, text: string): boolean {
  if (type === "phone") {
    return phoneStandsIn(value, text);
  }
  if (type === "birthday") {
    // A birthday may be written in words ("3 May 1990"), so its day, and its year when it has one, are looked for among the text's numbers.
    const year = value.startsWith("--") ? "" : value.slice(0, 4);
    const day = value.slice(-2);
    const numbers = new Set((text.match(/\d+/gu) ?? []).map(Number));
    return numbers.has(Number(day)) && (year === "" || numbers.has(Number(year)));
  }
  const fold = (words: string): string => words.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  return fold(text).includes(fold(value));
}

/** A text as letters and digits only, in one case: the form a value is looked for in, so a comma, a hyphen or a line break the writer changed is no different value. */
const lettersOf = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/**
 * A time of day or a date, which a digit run is never read across: "dinner 2026-11-05 12:00" holds no number "2026110512". A date is a date only as a whole run: it never starts or ends
 * inside a longer one, so the pairs of a number written in groups with dots or hyphens (`06.12.34.56.78`, `8 916 123-45-67`) are never cut as if they were a day and a month.
 */
const WHEN = /\d{1,2}:\d{2}(?::\d{2})?|(?<!\d[-/.]?)(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(?![-/.]?\d)/gu;
/**
 * The runs of digits a person writes a number in: digits with only spaces, hyphens, dots, brackets or a plus between them, never across a letter, a time or a date, nor a stop
 * that ends a sentence (a dot with a space after it, a comma, a question or exclamation mark, a semicolon or a colon): two numbers either side of one are two numbers.
 */
const DIGIT_RUN = /\+?\d(?:(?:[\d ()-]|\.(?!\s))*\d)?/gu;

/** Each number `text` writes, as it is written (a `+` and the digits with the signs between them): the runs of digits, none across a letter, a time, a date or a stop. */
function writtenNumbers(text: string): string[] {
  return text.normalize("NFKC").replace(WHEN, "\u0000").match(DIGIT_RUN) ?? [];
}

/** Whether a phone number is written with a country code: a `+`, or `00` as most of the world dials abroad. */
function claimsCode(number: string): boolean {
  const text = number.normalize("NFKC").trim();
  return text.startsWith("+") || text.startsWith("00");
}

/**
 * `number` less the trunk prefix written after its country code, which says the number is dialled without it from abroad and is no part of it: a `(0)` after any code
 * (`+44 (0)20 ...`, `+49 (0) 30 ...`), and the bare trunk prefix of a code whose numbers are all dialled with one at home (`trunkPrefixOf`, generated from libphonenumber: `0` in
 * `+44 07700 900123` and `+33 06 12 34 56 78`, Hungary's `06` in `+36 06 30 123 4567`). It is dropped once, and never counted to make a length fit: `+44 (0)412 345 67` has eight digits,
 * and a code whose numbers keep their `0` (`+39 06 ...`) keeps it unless it is bracketed, so `+39 06` and `+39 6` are two numbers.
 */
function withoutTrunkMarker(number: string): string {
  const text = number.normalize("NFKC").trim();
  const code = claimsCode(text) ? callingCodeOf(text.replace(/\D/gu, "").replace(/^0+/u, "")) : undefined;
  if (code === undefined) {
    return text;
  }
  const spelled = [...code].join("[\\s().-]*");
  const prefix = trunkPrefixOf(code);
  const marker = prefix === undefined ? "\\(\\s*0\\s*\\)" : `(?:\\(\\s*0\\s*\\)|${[...prefix].join("[\\s.-]*")})`;
  return text.replace(new RegExp(`^((?:\\+|00)[\\s().-]*${spelled})[\\s.-]*${marker}`, "u"), "$1");
}

/** The digits of a number written with a country code, from the code on (`+44 20`, `0044 20`: 4420), or "" when it writes none; the trunk zero written after the code is left out (`withoutTrunkMarker`). */
function abroadDigits(number: string): string {
  const text = withoutTrunkMarker(number);
  const digits = text.replace(/\D/gu, "");
  if (text.startsWith("+")) {
    return digits;
  }
  return text.startsWith("00") ? digits.replace(/^0+/u, "") : "";
}

/**
 * The numbers one written run may hold: the run itself, and, only where it is not written with a country code, a number written beside another with only a space between (`since 2019
 * 415 555 0132`, `020 7946 0018 07700 900123`), cut at a space and only where both sides are whole numbers: two numbers of the digits of one, the second starting with its trunk
 * zero, or a number of ten digits or more after something that is no number's start (a year, a count: not a trunk zero). Never a piece of one number (`555 0132` of `415 555 0132`).
 */
function numberPieces(run: string): string[] {
  const pieces = [run];
  if (claimsCode(run)) {
    return pieces;
  }
  const groups = run.split(/\s+/u);
  const digitCount = (parts: readonly string[]): number => parts.join("").replace(/\D/gu, "").length;
  for (let cut = 1; cut < groups.length; cut++) {
    const [head, tail] = [groups.slice(0, cut), groups.slice(cut)];
    if (tail[0]?.startsWith("0") === true && digitCount(head) >= PHONE_TAIL && digitCount(tail) >= PHONE_TAIL) {
      pieces.push(head.join(" "), tail.join(" "));
    } else if (head[0]?.startsWith("0") === false && digitCount(tail) >= 10) {
      pieces.push(tail.join(" "));
    }
  }
  return pieces;
}

/**
 * Whether a phone number is in `text` as the person wrote it: one written number, whole, judged as exactly as a shown one (`sameAsRead`: its digits, or its digits less one calling
 * code and a trunk zero), never the end of a longer or another number. A number written without a country code is kept with one only when that code is written in the same message
 * on its own (`+44` beside it, not the code of another number there): a code the person did not write is not theirs to add, so `0412 345 678` is never `+33 412 345 678` or `+44 412 345 678`, and a model's guess at the country
 * (or a trunk zero kept after a code the country has none of) is refused, while dropping a code they wrote, or keeping the national form, stands.
 */
function phoneStandsIn(value: string, text: string): boolean {
  const written = writtenNumbers(text);
  const code = callingCodeOf(abroadDigits(value));
  // A code written with a number of its own is that number's: only a code written alone (`I'm in Australia (+61)`, `0061 for me`) stands for a number written without one.
  const codes = new Set(
    written.flatMap((number) => {
      const abroad = abroadDigits(number);
      const alone = callingCodeOf(abroad);
      return alone !== undefined && abroad.length === alone.length ? alone : [];
    }),
  );
  return written.some((run) =>
    numberPieces(run).some((number) => sameAsRead("phone", number, value) && (code === undefined || claimsCode(number) || codes.has(code))),
  );
}

/** The digits of each run of digits `text` writes (a time or a date breaks a run), so a number is looked for in one written number and never across a word. */
function digitRuns(text: string): string[] {
  return (text.normalize("NFKC").replace(WHEN, "\u0000").match(DIGIT_RUN) ?? []).map((run) => run.replace(/\D/gu, ""));
}

/**
 * Whether `value` is in one message `text` as the person wrote it (`standsIn`), or, past punctuation, spacing and case, with the same letters and digits in a row. A value
 * of digits alone (a number, whatever it is typed) is looked for in one written number, so two numbers a word apart, or a date and a time, never make one.
 */
function appearsIn(type: DetailType, value: string, text: string): boolean {
  if (type === "birthday") {
    return standsIn(type, value, text);
  }
  if (standsIn(type, value, text)) {
    return true;
  }
  const held = type === "phone" ? "" : lettersOf(value);
  if (type !== "phone" && /^\p{N}+$/u.test(held)) {
    return digitRuns(text).some((run) => run.includes(held));
  }
  return held !== "" && lettersOf(text.replace(WHEN, "\u0000")).includes(held);
}

/**
 * Where a turn's value came from: `theirs`, it stands in one of the person's own messages (`origin.quotes`), each read alone; `lent`, it stands in what they had in view
 * (`origin.context`: the reply on their screen, the question they answered, a message they quoted or replied to, each as drawn: a link's address is not drawn), which may
 * be something Sylo relayed from outside, or it stands in no text but a picture of theirs, or speech they dictated in a message the turn answers, may carry it, which no match reads; or nowhere, a value
 * a model made up or took from a page the person never saw. The one reading of provenance: what a tapped option's label said is not among `quotes`, so a label lends
 * nothing, and an attachment makes no value seen. A value that is `lent` is kept only when the host's check of who asked (`SHOWN_RULE`) finds the exact value visible to
 * them, in the reply as drawn, a quote or their own picture, and their own typed message asks to keep it, in every turn, a clean one included.
 */
export function valueSource(
  type: DetailType,
  value: string,
  origin: Pick<WriteOrigin, "quotes" | "spoken" | "context" | "pictured" | "dictated">,
): "theirs" | "lent" | undefined {
  if ([...(origin.quotes ?? []), ...(origin.spoken ?? [])].some((quote) => appearsIn(type, value, quote))) {
    return "theirs";
  }
  return (origin.context ?? []).some((seen) => appearsIn(type, value, seen)) || origin.pictured === true || origin.dictated === true ? "lent" : undefined;
}

/** The fewest digits a phone number's tail must hold to stand for the whole number once its country code (and a trunk zero after it) is dropped. */
const PHONE_TAIL = 8;

/**
 * Whether `read`, a value written out from what the person was shown (a picture, the reply on their screen, speech), is exactly the value `value` a write keeps: the host's
 * check of what they saw copies the value out of it (`SHOWN_RULE`) and code compares it here, so a misread or transposed value is refused and never trusted, and a difference of
 * format alone is not a different value, because this is the one place exactness is judged. It is the strict form, never the broad one of `heldValueKey`: an email as
 * `sameValueKey` reads it (case, `mailto:` and brackets aside); a phone number is its digits, equal when both carry a `+` (one country code, one number), and between an
 * international and a national form only what is dropped from the front may be exactly one country calling code (`callingCodeOf`, with the trunk zero that may follow it), so a
 * made-up area code is never one; anything else is its letters and digits in one case, so a changed, transposed or cut-short value (`PA1234567` for `1234567`) is another value.
 */
export function sameAsRead(type: string, read: string, value: string): boolean {
  const [seen, kept] = [read.normalize("NFKC"), value.normalize("NFKC")];
  if (type === "email") {
    const held = unwrapEmail(kept).toLowerCase();
    return held !== "" && unwrapEmail(seen).toLowerCase() === held;
  }
  if (type === "phone") {
    const [a, b] = [seen.replace(/\D/gu, "").replace(/^0+/u, ""), kept.replace(/\D/gu, "").replace(/^0+/u, "")];
    if (claimsCode(seen) && claimsCode(kept)) {
      // Both with a country code: the same digits, a trunk marker written after the code aside (`+44 (0)20 7946 0018` is `+44 20 7946 0018`, as `+49 (0)30 ...` is `+49 30 ...`);
      // a `0` written any other way after a code is a digit, so `+39 06 ...` is never `+39 6 ...`.
      return a !== "" && abroadDigits(seen) === abroadDigits(kept);
    }
    const [long, short] = a.length >= b.length ? [a, b] : [b, a];
    if (short === "" || long === short) {
      return short !== "";
    }
    const dropped = long.slice(0, long.length - short.length);
    const code = callingCodeOf(dropped);
    return short.length >= PHONE_TAIL && long.endsWith(short) && code !== undefined && (dropped === code || dropped === `${code}0`);
  }
  const [a, b] = [compact(seen), compact(kept)];
  return b !== "" && a === b;
}

/**
 * Whether `value` is a phone number written with its country code (`+`, or `00` as most of the world dials abroad) whose national number is of a length no country with that code
 * can have, by the lengths generated from libphonenumber's metadata (`nationalLengthFits`, over every kind of number and every country that shares the code): `+44 412 345 678`
 * is possible by length (nine digits), `+1 415 555 013` (nine) is not, and a Tokyo `+81 3 1234 5678` is. A number written without a country code claims none and is not judged
 * here, and neither is a code the data holds no length for. Length is all it says: that a number is assigned is no business of code. The one length rule, so no path judges it by itself.
 */
export function impossiblePhone(value: string): boolean {
  const abroad = abroadDigits(value);
  const code = callingCodeOf(abroad);
  return code !== undefined && nationalLengthFits(code, abroad.slice(code.length)) === false;
}

/**
 * What a value is refused for by its type and its shape alone, before any question of where it came from: typed `other` is no detail of theirs, and, whatever the way a number came
 * (typed, said, shown, proposed), a phone number that claims a country code is that country's, so a national number of a length no such country has is no number.
 */
function unfitDetail(type: DetailType, value: string): Unnamed | undefined {
  if (type === "other") {
    return { ok: false, code: "unnamed", why: "other" };
  }
  return type === "phone" && impossiblePhone(value) ? { ok: false, code: "unnamed", why: "number" } : undefined;
}

/**
 * The one rule every writer but the person in the app meets before a detail is kept, so none can bypass what another enforces. It is not typed `other` (an issuer, a
 * country, a date: no detail of theirs). A model's command in the person's own turn (`origin.turn`) is held to where its value came from (`valueSource`), whatever
 * words it gives: the value stands in the person's own words, or in what they had in view, and then the host has checked in every turn that they asked to keep it
 * (a bill Sylo relayed, then "save that"). The memory sweep, an import and the move from notes read one message unsupervised, so they are held to words: the words they
 * give as naming the value (`origin.says`: "my passport number", "service address") are copied from a message of the person's, within `NAMING_REACH` of the value
 * (`namedBy`). Sylo's own message before theirs, the question they answered and a message they quoted or replied to (`origin.context`) lend their naming words only to a
 * value the person gave themselves, one that stands in their own messages (a bare "ZX4829163" answering "Send me your passport number."): outside content Sylo relayed,
 * a bill's "account number 441022917", names nothing the person did not say. A birthday or a name is held to its own checks by its writer and needs no provenance. The
 * person in the app is never held. Whether the value is theirs and not a company's order, invoice or booking number is the model's to judge; nothing here reads what
 * the words mean.
 */
export function unnamedDetail(change: DetailChange, origin: WriteOrigin): Unnamed | undefined {
  if (origin.app === true || change.op !== "put") {
    return undefined;
  }
  const { type, value } = change.detail;
  const unfit = unfitDetail(type, value);
  if (unfit !== undefined) {
    return unfit;
  }
  if (type === "birthday" || type === "name") {
    return undefined;
  }
  if (origin.turn === true) {
    return valueSource(type, value, origin) === undefined ? { ok: false, code: "unnamed", why: "nowhere" } : undefined;
  }
  const [says, quotes] = [origin.says ?? "", origin.quotes ?? []];
  const own = quotes.join("\n");
  // The value is in the very message the words are copied from, beside them: words that stand in some other message, or beside nothing, name no value of theirs.
  const theirs = quotes.some((quote) => standsIn(type, value, quote) && namedBy(says, value, quote));
  const lent = standsIn(type, value, own) && (origin.context ?? []).some((before) => namedBy(says, value, `${before}\n${own}`));
  return theirs || lent ? undefined : { ok: false, code: "unnamed", why: "says" };
}

const nameText = (text: string): string => text.normalize("NFKC").toLowerCase().replaceAll("’", "'").replace(/\s+/gu, " ").trim();

/** A letter or digit of an alphabet that spaces its words, so a name ends where the letters stop (not in "Jordan" for "Dan"); a name in a script that doesn't has no such edge. */
const SPACED_EDGE = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Whether `phrase` stands whole in `text`, both in one normal form (case, spacing): not inside a longer word ("dan" is not in "jordan"). */
export function phraseStandsIn(text: string, phrase: string): boolean {
  return standsWhole(text, phrase);
}

function standsWhole(text: string, name: string): boolean {
  const [first, last] = [[...name][0] ?? "", [...name].at(-1) ?? ""];
  for (let at = text.indexOf(name); at !== -1 && name !== ""; at = text.indexOf(name, at + 1)) {
    const before = [...text.slice(0, at)].at(-1);
    const after = [...text.slice(at + name.length)][0];
    const leftEdge = before === undefined || !SPACED_EDGE.test(first) || !WORD_CHAR.test(before);
    const rightEdge = after === undefined || !SPACED_EDGE.test(last) || !WORD_CHAR.test(after);
    if (leftEdge && rightEdge) {
      return true;
    }
  }
  return false;
}

/**
 * Whether `name` is a name as the person said it: whole and as written in one of their messages (`said`). A name more complete than that ("Dan Reyes" for a "Dan" who has
 * a mother "Linda Reyes") is a guess, and a guess about who someone is waits for their word.
 */
export function nameAsSaid(name: string, spoken: readonly string[]): boolean {
  const wanted = nameText(name);
  return spoken.some((line) => standsWhole(nameText(line), wanted));
}

/**
 * Whether a name more complete than the person said it is one they confirmed (`confirmed`). The part of the name they said whole, from its first word on, stands as it is; every
 * word after it is a guess, and a guess passes only if it stands whole in `context`: what Sylo asked them just before and they answered, or a message they replied to. A word
 * they said of anyone else, in any of their messages, does not vouch for it ("Reyes" said of a mother is no word of a brother's), so a guess has to have been put to them first.
 */
export function wordsSaid(name: string, spoken: readonly string[], context: readonly string[]): boolean {
  const words = nameText(name).split(" ");
  const asked = context.map(nameText);
  let known = 0;
  while (known < words.length && nameAsSaid(words.slice(0, known + 1).join(" "), spoken)) {
    known++;
  }
  return words.slice(known).every((word) => asked.some((line) => standsWhole(line, word)));
}

/** The people a kept list holds: each that is one, within the limits; one that isn't never loses the rest. */
export function readPeopleList(raw: unknown): BookFor[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const kept: BookFor[] = [];
  for (const each of raw as unknown[]) {
    const read = bookForSchema.safeParse(each);
    if (!read.success || ids.has(read.data.id) || names.has(samePersonKey(read.data.name)) || kept.length >= MAX_PEOPLE) {
      continue;
    }
    ids.add(read.data.id);
    names.add(samePersonKey(read.data.name));
    kept.push(read.data);
  }
  return kept;
}

// An email address: one @, a local part and a domain with a dot, and nothing that ends or quotes an address.
const EMAIL = /^[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:.]{2,}$/u;
// A phone number as people write it: digits, spaces and the signs that group them, perhaps a + in front.
const PHONE = /^\+?[\d\s().\-/]+$/u;

/**
 * Why `value` can't be a detail of `type`, if it can't (rule 827): the shape each type takes, checked on the value alone and never on the words
 * around it. Every value is trimmed text on one line within its type's length.
 */
export function detailProblem(type: DetailType, value: string): string | undefined {
  if (!value.isWellFormed() || value !== value.trim() || value === "" || UNSHOWN.test(value) || points(value) > MAX_DETAIL_VALUE[type]) {
    return "trimmed text on one line";
  }
  switch (type) {
    case "email":
      return EMAIL.test(value) ? undefined : "an email address";
    case "phone": {
      const digits = value.replace(/\D/gu, "").length;
      return PHONE.test(value) && digits >= 3 && digits <= 15 ? undefined : "a phone number";
    }
    case "birthday":
      return isBirthday(value) ? undefined : "a date as YYYY-MM-DD, or --MM-DD without the year";
    default:
      return undefined;
  }
}

/** A calendar date as `YYYY-MM-DD`, or `--MM-DD` when the year isn't given. */
function isBirthday(value: string): boolean {
  if (!/^(?:\d{4}|-)-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }
  const [given = "", month = 0, day = 0] = [value.slice(0, -6), Number(value.slice(-5, -3)), Number(value.slice(-2))];
  const year = given === "-" ? 2000 : Number(given);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1850 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** When an id expires, as far as the person said: a year, a year and month, or a calendar date (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`), from 1900 to 2199. */
export function isExpiry(value: string): boolean {
  if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(value)) {
    return false;
  }
  const [year = 0, month, day] = value.split("-").map(Number);
  if (year < 1900 || year > 2199 || (month !== undefined && (month < 1 || month > 12))) {
    return false;
  }
  return day === undefined || new Date(Date.UTC(year, (month ?? 1) - 1, day)).getUTCDate() === day;
}

/**
 * Whether `value` is a payment card's number (rule 827): 13 to 19 digits, perhaps grouped by spaces or hyphens, that pass the Luhn check and start
 * as a card network's numbers do. A card stays in Wallet, so a detail that is one is refused (`isCardDetail`).
 */
export function isCardNumber(value: string): boolean {
  if (!/^[\d\s-]+$/u.test(value)) {
    return false;
  }
  const digits = value.replace(/\D/gu, "");
  if (digits.length < 13 || digits.length > 19 || !/^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|6011|62|64[4-9]|65)/u.test(digits)) {
    return false;
  }
  let sum = 0;
  for (const [index, char] of [...digits].reverse().entries()) {
    const digit = Number(char);
    const doubled = index % 2 === 1 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/**
 * The form two values are compared in to tell whether they are the same detail (rule 829): exact, so two real values never merge. An email is trimmed and without case (and
 * without a `mailto:` or angle brackets around it); a phone number is its full digits, with a `+` when it is written with its country (`+` or `00` in front), so a London
 * number and a Maine number that share their last ten digits are two; anything else is NFKC, without case and with white space collapsed ("Unit 1/23" is not "Unit 12/3").
 * A number written nationally and the same with its country are two details here, as they were before; whether a value was *taken out* is told by the broader `heldValueKey`.
 */
export function sameValueKey(type: DetailType, value: string): string {
  const text = value.normalize("NFKC");
  switch (type) {
    case "email":
      return unwrapEmail(text).toLowerCase();
    case "phone": {
      // The trunk zero written after a country code (`+44 07700 900123`, `+44 (0)7700 900123`) is no part of the number: the same number written both ways is one detail.
      const written = withoutTrunkMarker(text);
      const digits = written.replace(/\D/gu, "");
      if (/^\s*\+/u.test(written)) {
        return `+${digits}`;
      }
      return /^\s*00/u.test(written) ? `+${digits.slice(2)}` : digits;
    }
    default:
      return text.toLowerCase().replace(/\s+/gu, " ").trim();
  }
}

/**
 * The form a value is held to when the person took it out (a mark of a removed value, and a note's value grounded in what was said): broad, because holding is the safe side
 * (the person in the app is never held, and a refusal tells the model to say so). An email is as in `sameValueKey`; a phone number is its last eight digits (the shortest national
 * number of a common plan, SG's, without any trunk `0` or country code before it: US, UK, FR, AU, SG, ES, IT, NL), whatever the country it is written with, shorter ones as they are; anything else is its letters and
 * digits without case, as written where it has none. Never used to tell whether two kept details are the same: it would merge two real values.
 */
export function heldValueKey(type: DetailType, value: string): string {
  const text = value.normalize("NFKC");
  switch (type) {
    case "email":
      return unwrapEmail(text).toLowerCase();
    case "phone":
      return text.replace(/\D/gu, "").slice(-HELD_PHONE_DIGITS);
    default:
      return compact(text) || text.toLowerCase().replace(/\s+/gu, " ").trim();
  }
}

/** An email address as it is written in a message: without a `mailto:` in front or the angle brackets around it. */
const unwrapEmail = (text: string): string =>
  text
    .trim()
    .replace(/^<(.*)>$/u, "$1")
    .replace(/^mailto:/iu, "")
    .trim();

/** How many of a phone number's last digits hold it: a national number is eight digits (SG) to ten (NANP), and a country or trunk prefix before it is no part of who has it. */
const HELD_PHONE_DIGITS = 8;

/** A new detail as a `detail_op` or a command gives it: a type, a value and perhaps a label. */
export interface DetailInput {
  readonly type: DetailType;
  readonly value: string;
  readonly label?: string;
  /** When an id expires (`isExpiry`); an id's alone. */
  readonly expires?: string;
  /** The country that issued an id (`detailCountry`); an id's alone. */
  readonly country?: string;
  /** Whose it is: the id of a person they book for (rule 1017); absent for the person's own. */
  readonly for?: string;
}

/** One change of the list (rule 830). A `put` with an id changes that detail; without one it keeps a new one, or the same one again. */
export type DetailChange =
  | { readonly op: "put"; readonly id?: string; readonly detail: DetailInput; readonly primary?: true }
  | { readonly op: "remove"; readonly id: string }
  | { readonly op: "primary"; readonly id: string };

/** What a change came to: the list after it and the detail it was about, `same` when a put changed nothing; or why it was refused. */
export type DetailOutcome =
  | { readonly ok: true; readonly list: readonly Detail[]; readonly id: string; readonly same: boolean }
  | { readonly ok: false; readonly code: Extract<DetailCode, "unknown" | "invalid" | "card" | "full"> };

/**
 * The list after `change` (rule 830), from `list`, at `now`, giving a new detail the id `newId()` makes. Pure. After every change each type with
 * details has exactly one primary, for the person and for each other person separately: the first of a type is its primary, a primary taken away hands
 * it to the oldest left of its type, and a put or a primary that names one takes it from the others of that type. A put for someone is refused
 * `unknown` unless they are among `people`.
 */
export function applyDetailChange(
  list: readonly Detail[],
  change: DetailChange,
  now: number,
  newId: () => string,
  people: readonly BookFor[] = [],
): DetailOutcome {
  if (change.op === "put") {
    return putDetail(list, change, now, newId, people);
  }
  const chosen = list.find((detail) => detail.id === change.id);
  if (chosen === undefined) {
    return { ok: false, code: "unknown" };
  }
  if (change.op === "remove") {
    return { ok: true, list: withPrimaries(list.filter((detail) => detail.id !== change.id)), id: change.id, same: false };
  }
  return { ok: true, list: withPrimaries(primaryOf(list, chosen, now)), id: chosen.id, same: chosen.primary === true };
}

/** Why a put's detail can't be kept, if it can't: a value its type doesn't take or a label out of form, or a card's number given as an id. */
function putProblem(detail: DetailInput): "invalid" | "card" | undefined {
  if (
    detailProblem(detail.type, detail.value) !== undefined ||
    (detail.label !== undefined && !detailLabel.safeParse(detail.label).success) ||
    (detail.expires !== undefined && (detail.type !== "id" || !isExpiry(detail.expires))) ||
    (detail.country !== undefined && (detail.type !== "id" || !detailCountry.safeParse(detail.country).success)) ||
    (detail.for !== undefined && !PERSON_ID.test(detail.for)) ||
    labelHoldsValue(detail)
  ) {
    return "invalid";
  }
  return isCardDetail(detail.type, detail.value) ? "card" : undefined;
}

/** Whether a detail of `type` is a card's number given by mistake: any type but an email or a birthday, and a phone number only without a +. */
export function isCardDetail(type: DetailType, value: string): boolean {
  return type !== "email" && type !== "birthday" && !(type === "phone" && value.startsWith("+")) && isCardNumber(value);
}

/** An id and another detail are both "anything else that identifies them": one number said as each is one detail. */
const documentTypes: ReadonlySet<DetailType> = new Set<DetailType>(["id", "other"]);

/** The detail of `list` whose value is `detail`'s, if any: a new detail said again is that one, its label updated, never a second one kept. */
function sameAs(list: readonly Detail[], detail: DetailInput): Detail | undefined {
  const key = sameValueKey(detail.type, detail.value);
  const document = documentTypes.has(detail.type);
  // A number kept for one person and said for another is two details: each person's list stands alone.
  return list.find(
    (each) =>
      each.for === detail.for && (each.type === detail.type || (document && documentTypes.has(each.type))) && sameValueKey(each.type, each.value) === key,
  );
}

/** `kept` in `list`, in place of the detail of its id or after the rest, made the primary of its type when the put asked. */
function placed(list: readonly Detail[], kept: Detail, isNew: boolean, primary: boolean, now: number): Detail[] {
  const after = isNew ? [...list, kept] : list.map((detail) => (detail.id === kept.id ? kept : detail));
  return withPrimaries(primary ? primaryOf(after, kept, now) : after);
}

/**
 * The detail a put keeps, in place of `same` when there is one. A device's edit (a put naming an id, `named`) says the whole detail, so no label or
 * expiry takes it away. The same value said again is the detail as it is: it keeps its spelling and label, a new expiry or country replaces the old one and one left out keeps it, so a repeat never relabels
 * (to relabel, edit it). It stays the primary it was while its type is the same.
 */
function keptBy(detail: DetailInput, id: string, same: Detail | undefined, named: boolean, now: number): Detail {
  // a number kept as an id and said again as another detail is still that id; said as an id after another detail, it becomes the id
  const type = !named && same?.type === "id" && detail.type === "other" ? "id" : detail.type;
  const label = named ? detail.label : (same?.label ?? detail.label);
  // What the person says anew about an id (its expiry, its country) is what they said; a repeat that leaves it out keeps what was kept
  const expires = type === "id" ? said(named, detail.expires, same?.expires) : undefined;
  const country = type === "id" ? said(named, detail.country, same?.country) : undefined;
  const primary = same?.primary === true && same.type === type;
  return {
    id,
    type,
    value: named || same === undefined ? detail.value : same.value,
    ...(label === undefined ? {} : { label }),
    ...(expires === undefined ? {} : { expires }),
    ...(country === undefined ? {} : { country }),
    ...(detail.for === undefined ? {} : { for: detail.for }),
    ...(primary ? { primary: true as const } : {}),
    at: now,
  };
}

/** A field of an id: a device's edit (`named`) says it whole, so a field it leaves out is gone; a repeat that leaves it out keeps what was kept. */
function said(named: boolean, given: string | undefined, kept: string | undefined): string | undefined {
  return named ? given : (given ?? kept);
}

function putDetail(
  list: readonly Detail[],
  change: Extract<DetailChange, { op: "put" }>,
  now: number,
  newId: () => string,
  people: readonly BookFor[],
): DetailOutcome {
  const problem = putProblem(change.detail);
  const named = change.id === undefined ? undefined : list.find((detail) => detail.id === change.id);
  const unknownPerson = change.detail.for !== undefined && !people.some((person) => person.id === change.detail.for);
  // An edit that names a detail keeps whose it is: a detail never changes hands.
  if (problem !== undefined || unknownPerson || (change.id !== undefined && named === undefined) || (named !== undefined && named.for !== change.detail.for)) {
    return { ok: false, code: problem ?? "unknown" };
  }
  const same = named ?? sameAs(list, change.detail);
  if (same === undefined && isFullFor(list, change.detail.for)) {
    return { ok: false, code: "full" };
  }
  const kept = keptBy(change.detail, same?.id ?? newId(), same, named !== undefined, now);
  if (same !== undefined && sameDetail(same, kept) && (change.primary !== true || kept.primary === true)) {
    return { ok: true, list, id: kept.id, same: true };
  }
  return { ok: true, list: placed(list, kept, same === undefined, change.primary === true, now), id: kept.id, same: false };
}

function sameDetail(a: Detail, b: Detail): boolean {
  return a.type === b.type && a.value === b.value && a.label === b.label && a.expires === b.expires && a.country === b.country && a.for === b.for;
}

/** Whether a new detail for `whose` (the person's own when absent) would pass the limits of rules 827 and 1017. */
function isFullFor(list: readonly Detail[], whose: string | undefined): boolean {
  const own = list.filter((detail) => detail.for === whose).length;
  return list.length >= MAX_ALL_DETAILS || own >= (whose === undefined ? MAX_DETAILS : MAX_PERSON_DETAILS);
}

/** `list` with `chosen` the primary of its type and no other detail of that type marked. */
function primaryOf(list: readonly Detail[], chosen: Detail, now: number): Detail[] {
  return list.map((detail) => {
    if (detail.id === chosen.id) {
      return detail.primary === true ? detail : { ...detail, primary: true as const, at: now };
    }
    if (detail.type === chosen.type && detail.for === chosen.for && detail.primary === true) {
      const { primary: _, ...rest } = detail;
      return rest;
    }
    return detail;
  });
}

/** `list` with exactly one primary for each type it holds, for the person and for each other person: the one marked first, or else the oldest of its type. */
function withPrimaries(list: readonly Detail[]): Detail[] {
  const marked = new Set<string>();
  const scope = (detail: Detail): string => `${detail.for ?? ""}:${detail.type}`;
  const kept = list.map((detail) => {
    if (detail.primary !== true) {
      return detail;
    }
    if (marked.has(scope(detail))) {
      const { primary: _, ...rest } = detail;
      return rest;
    }
    marked.add(scope(detail));
    return detail;
  });
  return kept.map((detail) => {
    if (marked.has(scope(detail))) {
      return detail;
    }
    marked.add(scope(detail));
    return { ...detail, primary: true as const };
  });
}

/**
 * The details in the order a screen and a command show them: the person's own first, then each other person's in the order of `people` (else by their id),
 * and within each by type, in `detailTypes` order, the primary first, then oldest first.
 */
export function orderedDetails(list: readonly Detail[], people: readonly BookFor[] = []): Detail[] {
  const rank = (type: DetailType): number => detailTypes.indexOf(type);
  const whose = (detail: Detail): number => {
    const at = detail.for === undefined ? -1 : people.findIndex((person) => person.id === detail.for);
    return detail.for !== undefined && at === -1 ? people.length : at;
  };
  return [...list].sort(
    (a, b) =>
      whose(a) - whose(b) ||
      (a.for ?? "").localeCompare(b.for ?? "") ||
      rank(a.type) - rank(b.type) ||
      Number(b.primary === true) - Number(a.primary === true) ||
      list.indexOf(a) - list.indexOf(b),
  );
}

/** One change of the people the person books for (rule 1017): keep a new one, or change one (with `id`), or take one away with every detail kept for them. */
export type PersonChange =
  | { readonly op: "person"; readonly id?: string; readonly person: PersonInput }
  | { readonly op: "person_remove"; readonly id: string };

/** The change that takes one person away with every detail kept for them. */
export function personRemoval(id: string): PersonChange {
  return { op: "person_remove", id };
}

/** What a person's change came to: the people and the details after it and the person it was about, `same` when it changed nothing; or why it was refused. */
export type PersonOutcome =
  | { readonly ok: true; readonly people: readonly BookFor[]; readonly details: readonly Detail[]; readonly id: string; readonly same: boolean }
  | { readonly ok: false; readonly code: Extract<DetailCode, "unknown" | "invalid" | "full"> };

/**
 * The people and details after `change` (rule 1017), at `now`, giving a new person the id `newId()` makes. Pure. A name said again (compared as
 * `samePersonKey`) is the same person: it keeps its id, and a relation or page it is given replaces the old one while one left out keeps it; an edit that names the `id`
 * says the person whole. Removing a person removes every detail kept for them, so no detail is left that could be read as the person's own.
 */
export function applyPersonChange(
  people: readonly BookFor[],
  details: readonly Detail[],
  change: PersonChange,
  now: number,
  newId: () => string,
): PersonOutcome {
  if (change.op === "person_remove") {
    if (!people.some((person) => person.id === change.id)) {
      return { ok: false, code: "unknown" };
    }
    return {
      ok: true,
      people: people.filter((person) => person.id !== change.id),
      details: details.filter((detail) => detail.for !== change.id),
      id: change.id,
      same: false,
    };
  }
  return putPerson(people, details, change, now, newId);
}

/** What the edge made of a change's values for the marks (the digests need a key, so they are made before): see `goneAfterChange`. */
export interface ValueMarks {
  /** The mark of a removed value that the value a put keeps is. */
  readonly matched?: Gone;
  /** The mark of the value a change of the person's takes out of the list (a removal, or an edit that gives the detail another value). */
  readonly taken?: Gone;
}

/**
 * The marks after a change to a detail: one the person took away in the app is marked, by its kind and by its value. A command's removal (`sylo details remove`:
 * their word, or a replacement) is marked by its value alone: the kind stays open, so the new one of it can be kept, while that very value is not kept again by
 * any writer but them and is kept out of what a search, the recall, Lately, the Journal and the sweep show (`valueSpans`). A mark of a kind is never cleared by a write: it is one per whose and kind, and a put is one detail of a kind, so the store
 * cannot tell that a put is the thing taken out; a replacement in the app, or another detail of the kind brought back with `--back`, must not release the removed
 * one for the sweep and an import, which have no say. A mark of a value is exact, so the person in the app, or an accepted `--back`, putting that value back
 * clears it, and nothing else does. The cost is that the sweep and an import stay held off that kind for that person, up to `MAX_GONE`.
 */
export function goneAfterChange(
  gone: readonly Gone[],
  change: DetailChange,
  before: readonly Detail[],
  people: readonly BookFor[],
  now: number,
  origin: WriteOrigin = {},
  values: ValueMarks = {},
): Gone[] {
  if (change.op === "remove") {
    const was = before.find((detail) => detail.id === change.id);
    if (was === undefined) {
      return [...gone];
    }
    if (origin.app !== true) {
      return values.taken === undefined ? [...gone] : withGone(gone, values.taken);
    }
    const kind = withGone(
      gone,
      detailGone(
        was,
        people.find((person) => person.id === was.for),
        now,
      ),
    );
    return values.taken === undefined ? kind : withGone(kind, values.taken);
  }
  if (change.op !== "put") {
    return [...gone];
  }
  const rest = values.matched !== undefined && clearsMarks(origin) ? gone.filter((mark) => mark.key !== values.matched?.key) : [...gone];
  return origin.app === true && values.taken !== undefined ? withGone(rest, values.taken) : rest;
}

/**
 * The marks after a change to the people they book for: one taken away (only ever by them, in the app) is marked and the marks of their details go (no write can meet
 * them: a put for a person who is not kept is refused), one kept again by them clears its mark.
 */
export function goneAfterPerson(gone: readonly Gone[], change: PersonChange, people: readonly BookFor[], now: number, origin: WriteOrigin = {}): Gone[] {
  if (change.op === "person_remove") {
    const was = people.find((person) => person.id === change.id);
    if (was === undefined) {
      return [...gone];
    }
    const theirs = [`d:${was.id}:`, `v:${was.id}:`];
    return withGone(
      gone.filter((mark) => !theirs.some((prefix) => mark.key.startsWith(prefix))),
      personGone(was, now),
    );
  }
  return clearsMarks(origin) ? withoutGone(gone, { person: change.person.name, near: origin.back === true }) : [...gone];
}

/** The person as a change leaves them: a whole edit says all of them, a said-by-name one only adds what it gives. */
function keptPerson(same: BookFor | undefined, whole: boolean, given: PersonInput, now: number, newId: () => string): BookFor {
  const relation = whole ? given.relation : (given.relation ?? same?.relation);
  const page = whole ? given.page : (given.page ?? same?.page);
  return {
    id: same?.id ?? newId(),
    name: same === undefined || whole ? given.name : same.name,
    ...(relation === undefined ? {} : { relation }),
    ...(page === undefined ? {} : { page }),
    at: now,
  };
}

function putPerson(
  people: readonly BookFor[],
  details: readonly Detail[],
  change: Extract<PersonChange, { op: "person" }>,
  now: number,
  newId: () => string,
): PersonOutcome {
  const read = personInputSchema.safeParse(change.person);
  if (!read.success) {
    return { ok: false, code: "invalid" };
  }
  const found = findPerson(people, change.id, read.data.name);
  if (typeof found === "string") {
    return { ok: false, code: found };
  }
  const { same, whole } = found;
  if (same === undefined && people.length >= MAX_PEOPLE) {
    return { ok: false, code: "full" };
  }
  const kept = keptPerson(same, whole, read.data, now, newId);
  if (same !== undefined && same.name === kept.name && same.relation === kept.relation && same.page === kept.page) {
    return { ok: true, people, details, id: same.id, same: true };
  }
  return {
    ok: true,
    people: same === undefined ? [...people, kept] : people.map((person) => (person.id === kept.id ? kept : person)),
    details,
    id: kept.id,
    same: false,
  };
}

/** The person a change is about: the one its `id` names (`whole`: the edit says them whole), else the one whose name it says; or why there is none to change. */
function findPerson(
  people: readonly BookFor[],
  id: string | undefined,
  name: string,
): { readonly same: BookFor | undefined; readonly whole: boolean } | "unknown" | "invalid" {
  const named = id === undefined ? undefined : people.find((person) => person.id === id);
  if (id !== undefined && named === undefined) {
    return "unknown";
  }
  const key = samePersonKey(name);
  const same = named ?? personNamedAmong(people, name).person;
  // An edit may not give a person the name of another.
  if (people.some((person) => person.id !== same?.id && samePersonKey(person.name) === key)) {
    return "invalid";
  }
  return { same, whole: named !== undefined };
}

const opId = z.string().min(1).max(64);
/** The id of a detail or of a person: what a frame's `id` names. */
const ANY_ID = /^[dp]-[a-z2-7]{10}$/;

/** A new detail on the wire: a type, a value and perhaps a label; its checks are `applyDetailChange`'s, answered `invalid` or `card`. */
const detailInputSchema = z.strictObject({
  type: z.enum(detailTypes),
  value: z.string().min(1).max(400),
  label: z.string().min(1).max(160).exactOptional(),
  expires: z.string().min(1).max(10).exactOptional(),
  country: z.string().min(1).max(160).exactOptional(),
  // Whose it is (rule 1017): a person they book for, from `PEOPLE_MINOR`; absent for the person's own.
  for: z.string().regex(PERSON_ID).exactOptional(),
});

// A device asks for the person's details (rule 830). The answer is one `details` naming the `opId`.
export const detailsGetFrameSchema = z.strictObject({ type: z.literal("details_get"), opId });
// The person keeps, changes or takes away a detail, or makes one the primary of its type, on a device (rule 830). The answer is one `details`.
export const detailOpFrameSchema = z
  .strictObject({
    type: z.literal("detail_op"),
    opId,
    op: z.enum([...detailOps, ...personOps]),
    id: z.string().regex(ANY_ID).exactOptional(),
    detail: detailInputSchema.exactOptional(),
    // The person a `person` op keeps (rule 1017), from `PEOPLE_MINOR`; its checks are `applyPersonChange`'s, answered `invalid`.
    person: z
      .strictObject({
        name: z.string().min(1).max(400),
        relation: z.string().min(1).max(400).exactOptional(),
        page: z.string().min(1).max(400).exactOptional(),
      })
      .exactOptional(),
    primary: z.literal(true).exactOptional(),
  })
  .refine(
    (frame) => {
      if (frame.op === "put") {
        return frame.detail !== undefined && frame.person === undefined && (frame.id === undefined || DETAIL_ID.test(frame.id));
      }
      if (frame.op === "person") {
        return frame.person !== undefined && frame.detail === undefined && frame.primary === undefined && (frame.id === undefined || PERSON_ID.test(frame.id));
      }
      const wanted = frame.op === "person_remove" ? PERSON_ID : DETAIL_ID;
      return frame.id !== undefined && wanted.test(frame.id) && frame.detail === undefined && frame.person === undefined && frame.primary === undefined;
    },
    { message: "a put with its detail, a person with theirs, or a remove or a primary with the id alone" },
  );

/** What your Sylo's command did to the list in a turn of the conversation (rule 835): a detail kept, the same one said again, or one removed. */
export const detailReceiptChanges = ["kept", "same", "removed"] as const;

// The receipt of a change your Sylo's command made in a turn of the conversation (rule 835): which detail and what became of it, and the turn, its
// thread and the message it answers, as `page_receipt` names them. Ids and fixed words, never a value or a label.
export const detailReceiptSchema = z.strictObject({
  change: z.enum(detailReceiptChanges),
  id: z.string().regex(DETAIL_ID),
  type: z.enum(detailTypes).catch("id"),
  // Whose detail it was (rule 1017): the id of the person, from `PEOPLE_MINOR`; absent for the person's own.
  for: z.string().regex(PERSON_ID).exactOptional(),
  turn: z.string().min(1).max(64).exactOptional(),
  thread: z.string().min(1).max(64).exactOptional(),
  seq: z.int().min(1).exactOptional(),
});
export type DetailReceipt = z.infer<typeof detailReceiptSchema>;

// The details, in the order `orderedDetails` gives (rule 830): the answer to a `details_get` or a `detail_op` (with its `opId`, and for an op the
// `id` of the detail it was about), or, without an `opId`, the list after a change any connection or your Sylo made, with the `receipt` of it when a
// command of your Sylo's in a turn made it (rule 835); or a code and nothing else.
export const detailsFrameSchema = z
  .strictObject({
    type: z.literal("details"),
    opId: opId.exactOptional(),
    id: z.string().regex(ANY_ID).exactOptional(),
    details: detailListSchema,
    // The people the person books for (rule 1017), from `PEOPLE_MINOR`: sent with every list to a connection of it, an empty one when there are none.
    people: bookForListSchema.exactOptional(),
    receipt: detailReceiptSchema.exactOptional(),
    // A code a later minor adds is read as `refused` (rule 831).
    code: z.enum(detailCodes).catch("refused").exactOptional(),
  })
  .refine(
    (frame) => frame.code === undefined || (frame.details.length === 0 && frame.people === undefined && frame.id === undefined && frame.opId !== undefined),
    {
      message: "a code answers an op, with nothing else",
    },
  )
  .refine((frame) => frame.receipt === undefined || (frame.opId === undefined && frame.id === undefined && frame.code === undefined), {
    message: "a receipt comes with a pushed list alone",
  });

export type DetailsGetFrame = z.infer<typeof detailsGetFrameSchema>;
export type DetailOpFrame = z.infer<typeof detailOpFrameSchema>;
export type DetailsFrame = z.infer<typeof detailsFrameSchema>;

/** The frames of this minor, by type, which the codec and `typeMinors` register. */
export const DETAILS_CLIENT_TYPES = ["details_get", "detail_op"] as const;
export const DETAILS_SERVER_TYPES = ["details"] as const;

/** The change a `detail_op` asks for. */
export function changeOfFrame(frame: DetailOpFrame): DetailChange | PersonChange {
  if (frame.op === "person" || frame.op === "person_remove") {
    return personChangeOf(frame);
  }
  if (frame.op === "put") {
    const detail = frame.detail as DetailInput;
    return {
      op: "put",
      ...(frame.id === undefined ? {} : { id: frame.id }),
      detail: {
        type: detail.type,
        value: detail.value.trim(),
        ...(detail.label === undefined ? {} : { label: detail.label.trim() }),
        ...(detail.expires === undefined ? {} : { expires: detail.expires.trim() }),
        ...(detail.country === undefined ? {} : { country: detail.country.trim() }),
        ...(detail.for === undefined ? {} : { for: detail.for }),
      },
      ...(frame.primary === true ? { primary: true as const } : {}),
    };
  }
  return { op: frame.op, id: frame.id as string };
}

function personChangeOf(frame: DetailOpFrame): PersonChange {
  if (frame.op === "person_remove") {
    return { op: "person_remove", id: frame.id as string };
  }
  const person = frame.person as NonNullable<DetailOpFrame["person"]>;
  return {
    op: "person",
    ...(frame.id === undefined ? {} : { id: frame.id }),
    person: {
      name: person.name.trim(),
      ...(person.relation === undefined ? {} : { relation: person.relation.trim() }),
      ...(person.page === undefined ? {} : { page: person.page.trim() }),
    },
  };
}
