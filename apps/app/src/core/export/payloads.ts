// The records the export reads, as their opened payloads say them: each checked as your Sylo's own read-back checks it (the payload names
// the store and place its record id names), so a payload that says it belongs elsewhere is never taken for this record. Payloads are your
// Sylo's (apps/edge sealed-store.ts); what one holds beyond these members is left out.

import { expandNames, type OwnNames } from "@sylo/mepedia/names";
import { type BookFor, type Detail, readDetailList, readPeopleList } from "@sylo/protocol/client/details";
import { MAX_IMPORT_PART, MAX_IMPORT_PARTS, MAX_SOURCE_MIME, MAX_SOURCE_TITLE, sourceOrigins, sourceRecognitions } from "@sylo/protocol/client/frames";
import { isJournalDay, journalEntrySchema } from "@sylo/protocol/client/journal";
import { isPeriodKey, journalItemSchema, type PeriodKind, periodKinds, periodSummarySchema } from "@sylo/protocol/client/journal-items";
import { MAX_STARTER_ID, STARTER_ID } from "@sylo/protocol/client/starters";
import { MAX_STICKER_ID, STICKER_ID } from "@sylo/protocol/client/stickers";
import { MAX_TODO_ITEMS, MAX_TODO_ORDER, MAX_TODO_TITLE, TODO_ID, TODO_ORDER_KEY, todoBys, todoItemsProblem, todoStates } from "@sylo/protocol/client/todos";
import { type CustomWord, customWordsSchema } from "@sylo/protocol/client/voice";
import { decodeConnectionRecord, type PermissionLevel } from "@sylo/protocol/connectors/record";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The latest time a date can write (the end of JavaScript's range): a time past it would fail the whole export. */
const LATEST_TIME = 8.64e15;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** An opened envelope as the JSON object your Sylo sealed, or undefined when it is none. */
export function jsonOf(plaintext: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A message of the conversation; `thread` absent for the main one. */
export interface ExportMessage {
  readonly store: string;
  readonly seq: number;
  readonly at: number;
  readonly from: "person" | "sylo";
  readonly text: string;
  readonly thread?: string;
}

/** Record `<store>-<seq>`. */
export function readMessage(record: string, payload: Record<string, unknown>): ExportMessage | undefined {
  const { store, seq, at, from, text, thread } = payload;
  if (typeof store !== "string" || !isCount(seq) || !isCount(at) || typeof text !== "string" || text === "" || record !== `${store}-${seq}`) {
    return undefined;
  }
  if (from !== "person" && from !== "sylo") {
    return undefined;
  }
  return { store, seq, at, from, text, ...(typeof thread === "string" && ID.test(thread) ? { thread } : {}) };
}

/** An erasure of a side thread: it took every message of `thread` with a lower seq (client protocol, rule 63). */
export interface ExportErasure {
  readonly store: string;
  readonly seq: number;
  readonly at: number;
  readonly thread: string;
}

/** Record `<store>-e<seq>`. */
export function readErasure(record: string, payload: Record<string, unknown>): ExportErasure | undefined {
  const { store, seq, at, thread } = payload;
  if (typeof store !== "string" || !isCount(seq) || !isCount(at) || typeof thread !== "string" || !ID.test(thread) || record !== `${store}-e${seq}`) {
    return undefined;
  }
  return { store, seq, at, thread };
}

export type NoteBy = "sylo" | "you" | "import";

export interface ExportNote {
  readonly store: string;
  readonly id: number;
  readonly at: number;
  readonly by: NoteBy;
  readonly text: string;
  readonly changed?: number;
  readonly topic?: string;
  readonly from?: string;
  /** Who or what the note is about, in order: each subject's name and kind, as your Sylo keeps them (apps/edge sealed-store.ts). */
  readonly about?: readonly NoteSubject[];
  /** Whether `text` is kept with the names as tokens (`{user}`, `{sylo}`), which `withNames` reads with the names held. */
  readonly tokens?: true;
}

export interface NoteSubject {
  readonly name: string;
  readonly kind: string;
}

/** A note's `about`, its subjects' names and kinds only; undefined for one that names none, or isn't a list of subjects. */
function subjectsOf(about: unknown): readonly NoteSubject[] | undefined {
  if (!Array.isArray(about) || about.length === 0) {
    return undefined;
  }
  const subjects = about.flatMap((subject: unknown) => {
    const { name, kind } = typeof subject === "object" && subject !== null ? (subject as Record<string, unknown>) : {};
    return typeof name === "string" && name !== "" && typeof kind === "string" && kind !== "" ? [{ name, kind }] : [];
  });
  return subjects.length === about.length ? subjects : undefined;
}

/**
 * Record `<store>-n<id>`: the note, or `removed` for what is left of one the person removed, which holds no words and says only when it
 * went (`gone`), and is in no file.
 */
export function readNote(record: string, payload: Record<string, unknown>): ExportNote | { readonly removed: number; readonly store: string } | undefined {
  const { store, id, at, by, text, gone, changed, topic, from, about } = payload;
  if (typeof store !== "string" || !isCount(id) || id === 0 || record !== `${store}-n${id}`) {
    return undefined;
  }
  // what says it is gone is a removed note's remains, whatever else it holds: no words of it go in
  if (isCount(gone)) {
    return { removed: gone, store };
  }
  if (typeof text !== "string" || !isCount(at)) {
    return undefined;
  }
  const subjects = subjectsOf(about);
  return {
    store,
    id,
    at,
    by: by === "you" || by === "import" ? by : "sylo",
    text,
    ...(isCount(changed) ? { changed } : {}),
    ...(typeof topic === "string" && topic !== "" ? { topic } : {}),
    ...(typeof from === "string" && from !== "" ? { from } : {}),
    ...(subjects === undefined ? {} : { about: subjects }),
    ...(payload.tk === 1 ? { tokens: true as const } : {}),
  };
}

/** A page of Mepedia: one subject's article (or the person's own, `person/you`), as your Sylo keeps it (payload 1). */
export interface ExportPage {
  readonly store: string;
  readonly id: string;
  /** `type/slug`: lower-case letters, digits and hyphens only, so it is a safe path in the archive. */
  readonly address: string;
  readonly title: string;
  readonly article: string;
  readonly by: NoteBy;
  readonly at: number;
  readonly version: number;
  /** Whether `article` is kept with the names as tokens, which `withNames` reads with the names held. */
  readonly tokens?: true;
}

const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
const PAGE_ADDRESS = /^[a-z]{1,16}\/[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/** Record `<store>-p<id>`. What is left of a removed page holds no word and says when it went: it is left out. */
export function readPage(record: string, payload: Record<string, unknown>): ExportPage | { readonly removed: number; readonly store: string } | undefined {
  const { store, id, address, title, article, by, at, rev, gone } = payload;
  if (typeof store !== "string" || typeof id !== "string" || !PAGE_ID.test(id) || record !== `${store}-p${id}`) {
    return undefined;
  }
  if (isCount(gone) && article === undefined) {
    return { removed: gone, store };
  }
  if (typeof address !== "string" || !PAGE_ADDRESS.test(address) || typeof title !== "string" || typeof article !== "string" || !isCount(at) || !isCount(rev)) {
    return undefined;
  }
  return {
    store,
    id,
    address,
    title,
    article,
    by: by === "you" || by === "import" ? by : "sylo",
    at,
    version: rev,
    ...(payload.tk === 1 ? { tokens: true as const } : {}),
  };
}

/**
 * The names a store's notes and pages are read with: its profile's, else the newest profile's (a store whose profile was not read says them as the
 * newest does). Names are kept in notes and pages as tokens (`@sylo/mepedia/names`), and an export is the words as the person reads them.
 */
function namesOf(profiles: readonly ExportProfile[], store: string): OwnNames {
  const own = profiles.find((profile) => profile.store === store);
  const newest = profiles.reduce<ExportProfile | undefined>((latest, each) => (latest === undefined || each.at > latest.at ? each : latest), undefined);
  const chosen = own ?? newest;
  return { person: chosen?.personName, sylo: chosen?.name };
}

/** `records` (notes or pages) with the words of each kept as tokens read with the names held, as the person reads them; the others as they are. */
export function withNames<T extends { readonly store: string; readonly tokens?: true }>(
  records: readonly T[],
  profiles: readonly ExportProfile[],
  field: "text" | "article",
): T[] {
  return records.map((record) => {
    if (record.tokens !== true) {
      return record;
    }
    const { tokens: _tokens, ...rest } = record;
    const words = (rest as Record<string, unknown>)[field];
    return { ...rest, [field]: expandNames(String(words), namesOf(profiles, record.store)) } as unknown as T;
  });
}

/** Your Sylo's name and look (its character), and what it calls you when you said, as it last kept them. */
export interface ExportProfile {
  readonly store: string;
  readonly name: string;
  readonly character: string;
  readonly personName?: string;
  /** The custom words your Sylo hears right in a voice message, as it last kept them. */
  readonly words?: readonly CustomWord[];
  /** The emails, phone numbers, addresses, names, birthday and ids the person gave, as it last kept them: one primary of each type. */
  readonly details?: readonly Detail[];
  /** The people they book for (rule 1017), whose details are among `details` by their `for`. */
  readonly people?: readonly BookFor[];
  readonly at: number;
}

/**
 * The details a profile payload holds that pass the protocol's own checks (`readDetailList`), each id once, at most the limit: one bad member never costs the
 * others, and a detail kept for a person the payload does not list is left out with them (rule 1017).
 */
function detailsOf(value: unknown, people: readonly BookFor[]): Detail[] {
  return readDetailList(value, people);
}

/** Record `<store>-profile`: its payload names no store, its record id does. */
export function readProfile(record: string, payload: Record<string, unknown>): ExportProfile | undefined {
  const { name, character, personName, words, details, at } = payload;
  const store = record.endsWith("-profile") ? record.slice(0, -"-profile".length) : "";
  if (store === "" || typeof name !== "string" || typeof character !== "string" || !isCount(at)) {
    return undefined;
  }
  const kept = customWordsSchema.safeParse(words);
  const keptPeople = readPeopleList(payload.people);
  const keptDetails = detailsOf(details, keptPeople);
  return {
    store,
    name,
    character,
    ...(typeof personName === "string" ? { personName } : {}),
    ...(kept.success && kept.data.length > 0 ? { words: kept.data } : {}),
    ...(keptDetails.length > 0 ? { details: keptDetails } : {}),
    ...(keptPeople.length > 0 ? { people: keptPeople } : {}),
    at,
  };
}

/** Your setting for what your Sylo keeps: whether it adds notes, whether it says so, and the topics it leaves out. */
export interface ExportKeeping {
  readonly store: string;
  readonly remember: boolean;
  readonly say: boolean;
  readonly leaveOut: readonly string[];
  readonly at: number;
}

/** Record `<store>-keeping`: version 1 of the setting, as your Sylo reads it. */
export function readKeeping(record: string, payload: Record<string, unknown>): ExportKeeping | undefined {
  const { v, remember, say, leaveOut, at } = payload;
  const store = record.endsWith("-keeping") ? record.slice(0, -"-keeping".length) : "";
  if (store === "" || v !== 1 || typeof remember !== "boolean" || typeof say !== "boolean" || !Array.isArray(leaveOut) || !isCount(at)) {
    return undefined;
  }
  const topics = leaveOut.filter((topic): topic is string => typeof topic === "string");
  return topics.length === leaveOut.length ? { store, remember, say, leaveOut: topics, at } : undefined;
}

/** One line of your brief: its section, who wrote it, its words, and when. */
export interface ExportBriefLine {
  readonly section: string;
  readonly by: "you" | "sylo";
  readonly text: string;
  readonly at: number;
  readonly changed?: number;
}

/** What a removed line left: where it was, who wrote it, and when it went and who removed it. None of its words were kept. */
export interface ExportBriefRemoval {
  readonly section: string;
  readonly by: "you" | "sylo";
  readonly at: number;
  readonly gone: number;
  readonly goneBy: "you" | "sylo";
}

/** Your brief, the lines your Sylo is given in every turn. */
export interface ExportBrief {
  readonly store: string;
  readonly at: number;
  readonly lines: readonly ExportBriefLine[];
  readonly removed: readonly ExportBriefRemoval[];
}

const SECTIONS: readonly string[] = ["identity", "safety", "instruction", "communication", "autonomy"];
const authorOf = (value: unknown): "you" | "sylo" | undefined => (value === "you" || value === "sylo" ? value : undefined);

function briefLine(value: unknown): ExportBriefLine | undefined {
  const { section, by, text, at, changed } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const author = authorOf(by);
  if (typeof section !== "string" || !SECTIONS.includes(section) || author === undefined || typeof text !== "string" || text === "" || !isCount(at)) {
    return undefined;
  }
  return { section, by: author, text, at, ...(isCount(changed) ? { changed } : {}) };
}

function briefRemoval(value: unknown): ExportBriefRemoval | undefined {
  const { section, by, at, gone, goneBy } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const [author, remover] = [authorOf(by), authorOf(goneBy)];
  if (typeof section !== "string" || !SECTIONS.includes(section) || author === undefined || remover === undefined || !isCount(at) || !isCount(gone)) {
    return undefined;
  }
  return { section, by: author, at, gone, goneBy: remover };
}

/** Record `<store>-brief`: version 1 of the brief, as your Sylo reads it; one with a line or a tombstone it can't read is left out whole. */
export function readBrief(record: string, payload: Record<string, unknown>): ExportBrief | undefined {
  const { v, at, entries, removed } = payload;
  const store = record.endsWith("-brief") ? record.slice(0, -"-brief".length) : "";
  if (store === "" || v !== 1 || !isCount(at) || !Array.isArray(entries) || !Array.isArray(removed)) {
    return undefined;
  }
  const lines = entries.map(briefLine);
  const tombs = removed.map(briefRemoval);
  const keptLines = lines.filter((line): line is ExportBriefLine => line !== undefined);
  const keptTombs = tombs.filter((tomb): tomb is ExportBriefRemoval => tomb !== undefined);
  return keptLines.length === lines.length && keptTombs.length === tombs.length ? { store, at, lines: keptLines, removed: keptTombs } : undefined;
}

/** Your Sylo's autonomy level (client protocol, rule 222): the level you chose, and when. */
export interface ExportAutonomy {
  readonly store: string;
  readonly level: "conservative" | "proactive" | "transcendence";
  readonly at: number;
}

/** Record `<store>-autonomy`: version 1 of the level, as your Sylo reads it. */
export function readAutonomyLevel(record: string, payload: Record<string, unknown>): ExportAutonomy | undefined {
  const { v, level, at } = payload;
  const store = record.endsWith("-autonomy") ? record.slice(0, -"-autonomy".length) : "";
  if (store === "" || v !== 1 || (level !== "conservative" && level !== "proactive" && level !== "transcendence") || !isCount(at)) {
    return undefined;
  }
  return { store, level, at };
}

/** A sticker earned: its id, when, whether your Sylo found it already true (quiet), and the look it was earned in. */
export interface ExportSticker {
  readonly id: string;
  readonly at: number;
  readonly quiet: boolean;
  readonly species?: string;
}

/** Your sticker book: every sticker earned, in the order earned. */
export interface ExportStickers {
  readonly store: string;
  readonly earned: readonly ExportSticker[];
}

function stickerOf(id: string, value: unknown): ExportSticker | undefined {
  const { at, seen, quiet, species } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (id.length > MAX_STICKER_ID || !STICKER_ID.test(id) || !isCount(at) || typeof seen !== "boolean") {
    return undefined;
  }
  return { id, at, quiet: quiet === true, ...(typeof species === "string" && ID.test(species) ? { species } : {}) };
}

/**
 * Record `<store>-stickers`: version 1 of the book, as your Sylo reads it. Its plaintext is padded with spaces, which JSON reads as white
 * space. A book with a sticker it can't read is left out whole, as your Sylo leaves it unread; ids this app doesn't know are kept.
 */
export function readStickers(record: string, payload: Record<string, unknown>): ExportStickers | undefined {
  const { v, earned } = payload;
  const store = record.endsWith("-stickers") ? record.slice(0, -"-stickers".length) : "";
  if (store === "" || v !== 1 || typeof earned !== "object" || earned === null || Array.isArray(earned)) {
    return undefined;
  }
  const entries = Object.entries(earned as Record<string, unknown>);
  const read = entries.map(([id, value]) => stickerOf(id, value)).filter((sticker): sticker is ExportSticker => sticker !== undefined);
  return read.length === entries.length ? { store, earned: read } : undefined;
}

/** One entry of your Sylo's journal (client protocol, rules 312 to 325): what it did and when. `ref` and `p` are as the journal keeps them. */
export interface ExportJournalEntry {
  readonly store: string;
  readonly id: string;
  readonly at: number;
  readonly day: string;
  readonly kind: string;
  readonly thread?: string;
  readonly ref?: Record<string, unknown>;
  readonly p?: Record<string, unknown>;
}

const JOURNAL_THREAD = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Record `<store>-j<seq>`: version 1 of an entry, as your Sylo reads it: the shared schema's entry, the store its record names and, in the clear
 * of the payload, the thread it was written in (which the export uses to leave out an erased thread's). One that doesn't read is left out.
 */
export function readJournalEntry(record: string, payload: Record<string, unknown>): ExportJournalEntry | undefined {
  const cut = record.lastIndexOf("-j");
  const store = record.slice(0, Math.max(cut, 0));
  const { v, store: named, thread, ...rest } = payload;
  const entry = journalEntrySchema.safeParse({ id: record.slice(cut + 1), ...rest });
  if (cut < 1 || v !== 1 || named !== store || !entry.success || (thread !== undefined && (typeof thread !== "string" || !JOURNAL_THREAD.test(thread)))) {
    return undefined;
  }
  const { id, at, day, kind, ref, p } = entry.data;
  return { store, id, at, day, kind, ...(thread === undefined ? {} : { thread }), ...(ref === undefined ? {} : { ref }), ...(p === undefined ? {} : { p }) };
}

/** A day's summary of the journal, in your Sylo's words. */
export interface ExportJournalDay {
  readonly store: string;
  readonly day: string;
  readonly summary: string;
  readonly at: number;
}

/** Record `<store>-s<16 hex>`: version 1 of a day's summary, as your Sylo reads it; the day is in the payload, not the record's name. */
export function readJournalDay(record: string, payload: Record<string, unknown>): ExportJournalDay | undefined {
  const { v, store, day, summary, at } = payload;
  if (
    typeof store !== "string" ||
    !record.startsWith(`${store}-s`) ||
    !/^[0-9a-f]{16}$/.test(record.slice(store.length + 2)) ||
    v !== 1 ||
    typeof day !== "string" ||
    !isJournalDay(day) ||
    typeof summary !== "string" ||
    summary === "" ||
    !isCount(at)
  ) {
    return undefined;
  }
  return { store, day, summary, at };
}

/** One item of your Sylo's journal (client protocol, rule 1046): one unit of work, what was asked and what came of it. */
export interface ExportJournalItem {
  readonly store: string;
  readonly id: string;
  readonly day: string;
  readonly at: number;
  readonly updatedAt: number;
  /** The key of the unit of work, which later bursts of it update the item by. */
  readonly unit: string;
  readonly thread?: string;
  /** Every side thread the item rests on: its own and those it was read from; an erasure of any of them leaves the item out. */
  readonly threads: readonly string[];
  readonly label?: string;
  readonly ask: string;
  readonly done?: string;
  readonly state: string;
  readonly n: number;
  readonly source?: Record<string, unknown>;
  /** The units a day's pass read the item from. */
  readonly from?: readonly string[];
  /** Set on an item whose record lives elsewhere. */
  readonly keep?: true;
}

/** The threads the reads of an item name (what it was read from, `reads` of the sealed item), or undefined when they are not reads. */
function threadsOfReads(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > 12) {
    return undefined;
  }
  const threads: string[] = [];
  for (const read of value as unknown[]) {
    const thread = typeof read === "object" && read !== null ? (read as { readonly thread?: unknown }).thread : null;
    if (thread === null || (thread !== undefined && (typeof thread !== "string" || !JOURNAL_THREAD.test(thread)))) {
      return undefined;
    }
    if (thread !== undefined) {
      threads.push(thread);
    }
  }
  return threads;
}

/** Whether the optional parts of an item's payload, the thread it was made in, the units and the reads it rests on and whether it is kept, are what they should be. */
function itemExtrasRead(extras: { readonly thread: unknown; readonly from: unknown; readonly keep: unknown; readonly reads: unknown }): boolean {
  const { thread, from, keep, reads } = extras;
  const threadOk = thread === undefined || (typeof thread === "string" && JOURNAL_THREAD.test(thread));
  const restOk = (from === undefined || isUnitKeys(from)) && (keep === undefined || keep === true);
  return threadOk && restOk && (reads === undefined || threadsOfReads(reads) !== undefined);
}

/** Whether `value` is the unit keys an item was read from: up to 12 strings of 1 to 80 characters. */
function isUnitKeys(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 12 && value.every((key) => typeof key === "string" && key.length >= 1 && key.length <= 80);
}

/**
 * Record `<store>-i<seq>`: the newest version of an item, as your Sylo reads it: the shared schema's item, the unit it belongs to, the store its
 * record names and, in the clear of the payload, the thread it was made in (which the export uses to leave out an erased thread's). One that
 * doesn't read is left out.
 */
export function readJournalItem(record: string, payload: Record<string, unknown>): ExportJournalItem | undefined {
  const { v, store, thread, unit, from, keep, reads, ...rest } = payload;
  const digits = typeof store === "string" && record.startsWith(`${store}-i`) ? record.slice(store.length + 2) : "";
  if (typeof store !== "string" || !/^[1-9][0-9]{0,14}$/.test(digits) || v !== 1 || typeof unit !== "string" || !/^[\x21-\x7e]{1,200}$/u.test(unit)) {
    return undefined;
  }
  if (!itemExtrasRead({ thread, from, keep, reads })) {
    return undefined;
  }
  const item = journalItemSchema.safeParse({ id: `i${digits}`, ...rest });
  if (!item.success) {
    return undefined;
  }
  const { id, day, at, updatedAt, label, ask, done, state, n, source } = item.data;
  // Checked above to be a thread's id or absent.
  const madeIn = typeof thread === "string" ? thread : undefined;
  return {
    store,
    id,
    day,
    at,
    updatedAt,
    unit,
    ...(madeIn === undefined ? {} : { thread: madeIn }),
    // Every thread the item rests on: an erasure of any of them leaves the item out.
    threads: [...new Set([...(madeIn === undefined ? [] : [madeIn]), ...(threadsOfReads(reads) ?? [])])],
    ...(label === undefined ? {} : { label }),
    ask,
    ...(done === undefined ? {} : { done }),
    state,
    n,
    ...(source === undefined ? {} : { source: source as Record<string, unknown> }),
    ...(from === undefined ? {} : { from: from as readonly string[] }),
    ...(keep === undefined ? {} : { keep: true as const }),
  };
}

/** A period's summary of the journal (rule 1047), in your Sylo's words. */
export interface ExportJournalPeriod {
  readonly store: string;
  readonly kind: PeriodKind;
  readonly key: string;
  readonly headline: string;
  readonly bullets: readonly string[];
  readonly stillOpen: readonly string[];
  readonly at: number;
}

/** Record `<store>-p<16 hex>`: a period's summary as your Sylo reads it; the kind and key are in the payload, not the record's name. */
export function readJournalPeriod(record: string, payload: Record<string, unknown>): ExportJournalPeriod | undefined {
  const { v, store, kind, key } = payload;
  const named = periodKinds.find((each) => each === kind);
  if (
    typeof store !== "string" ||
    !record.startsWith(`${store}-p`) ||
    !/^[0-9a-f]{16}$/.test(record.slice(store.length + 2)) ||
    v !== 1 ||
    named === undefined ||
    typeof key !== "string" ||
    !isPeriodKey(named, key)
  ) {
    return undefined;
  }
  const read = periodSummarySchema.safeParse({
    kind: named,
    key,
    headline: payload.headline,
    bullets: payload.bullets,
    stillOpen: payload.stillOpen,
    at: payload.at,
  });
  if (!read.success) {
    return undefined;
  }
  const { headline, bullets, stillOpen, at } = read.data;
  return { store, kind: named, key, headline, bullets, stillOpen, at };
}

/** One to-do: a starter your Sylo wrote for you (by its id) or one with a title, when it was added and, once done, when and how. */
export interface ExportTodo {
  readonly id: string;
  readonly starter?: string;
  readonly title?: string;
  readonly parent?: string;
  readonly addedAt: number;
  readonly state: "todo" | "done";
  readonly doneAt?: number;
  readonly by?: string;
}

/** Your to-do list: every item in the order added, and the order of the To Do section. */
export interface ExportTodos {
  readonly store: string;
  readonly items: readonly ExportTodo[];
  readonly order: readonly string[];
}

function isTodoShape(entry: Record<string, unknown>): boolean {
  const { id, starter, title, parent, addedAt, state, doneAt, by } = entry;
  const isStarter = starter === undefined || (typeof starter === "string" && starter.length <= MAX_STARTER_ID && STARTER_ID.test(starter));
  const isTitle =
    title === undefined ||
    (typeof title === "string" && title.length >= 1 && title.length <= MAX_TODO_TITLE && title.trim() === title && !/\p{Cc}/u.test(title));
  const isTime = (value: unknown): boolean => isCount(value) && value <= LATEST_TIME;
  const isParent = parent === undefined || (typeof parent === "string" && TODO_ID.test(parent));
  const isDone = state === "done" ? isTime(doneAt) && (todoBys as readonly unknown[]).includes(by) : doneAt === undefined && by === undefined;
  const isKnownState = (todoStates as readonly unknown[]).includes(state);
  return (
    typeof id === "string" &&
    TODO_ID.test(id) &&
    isStarter &&
    isTitle &&
    (starter === undefined) !== (title === undefined) &&
    isParent &&
    isTime(addedAt) &&
    isKnownState &&
    isDone
  );
}

function todoOf(value: unknown): ExportTodo | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !isTodoShape(value as Record<string, unknown>)) {
    return undefined;
  }
  const { id, starter, title, parent, addedAt, state, doneAt, by } = value as Record<string, unknown>;
  return {
    id: id as string,
    ...(typeof starter === "string" ? { starter } : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof parent === "string" ? { parent } : {}),
    addedAt: addedAt as number,
    state: state as "todo" | "done",
    ...(typeof doneAt === "number" ? { doneAt } : {}),
    ...(typeof by === "string" ? { by } : {}),
  };
}

/**
 * Record `<store>-todos`: version 1 of the list, as your Sylo reads it. Its plaintext is padded with spaces, which JSON reads as white space.
 * A list with an item it can't read is left out whole, as your Sylo leaves it unread.
 */
export function readTodos(record: string, payload: Record<string, unknown>): ExportTodos | undefined {
  const { v, items, order, catalog } = payload;
  const store = record.endsWith("-todos") ? record.slice(0, -"-todos".length) : "";
  if (
    store === "" ||
    v !== 1 ||
    !isCount(catalog) ||
    !Array.isArray(items) ||
    items.length > MAX_TODO_ITEMS ||
    !Array.isArray(order) ||
    order.length > MAX_TODO_ORDER
  ) {
    return undefined;
  }
  const read = items.map(todoOf).filter((item): item is ExportTodo => item !== undefined);
  const keys = order.filter((key): key is string => typeof key === "string" && TODO_ORDER_KEY.test(key));
  const isWhole = read.length === items.length && keys.length === order.length && new Set(keys).size === keys.length;
  return isWhole && todoItemsProblem(read) === undefined ? { store, items: read, order: keys } : undefined;
}

/** A connected account as the export writes it: never its tokens, which are dropped here with the rest of the record. */
export interface ExportConnection {
  readonly provider: string;
  readonly label: string;
  readonly level: PermissionLevel;
  readonly lapsed: boolean;
  readonly connectedAt: number;
}

/** Record `<connection>`, decoded as the connectors spec says (its rule 10); one that doesn't decode is left out. */
export function readConnection(record: string, plaintext: Uint8Array): ExportConnection | undefined {
  const decoded = decodeConnectionRecord(new TextDecoder().decode(plaintext), record);
  if (!decoded.ok) {
    return undefined;
  }
  const { provider, label, level, lapsed, connectedAt } = decoded.record;
  return { provider, label, level, lapsed: lapsed === true, connectedAt };
}

/** Where a source's thread and seq lie, numbers and ids only (the anchors a source is made with). */
export interface ExportAnchor {
  readonly thread?: string;
  readonly seq?: number;
  readonly from?: number;
  readonly to?: number;
}

/** A source of the facts, as the export writes it: where the facts were learned from. Its words (a title) are the person's own. */
export interface ExportSource {
  readonly store: string;
  readonly source: string;
  readonly kind: string;
  readonly at: number;
  readonly state: "kept" | "deleted";
  readonly deletedAt?: number;
  readonly anchor?: ExportAnchor;
  readonly from?: string;
  readonly recognised?: string;
  readonly mime?: string;
  readonly title?: string;
  /** Whether the source kept the words pasted for it, which `imports/` holds when it is whole. */
  readonly hasBody: boolean;
}

const SOURCE_ID = /^[A-Za-z0-9_-]{22}$/;
const SOURCE_KIND = /^[a-z][a-z0-9_]{0,23}$/;

function anchorOf(value: unknown): ExportAnchor | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { thread, seq, from, to } = value as Record<string, unknown>;
  return {
    ...(typeof thread === "string" && ID.test(thread) ? { thread } : {}),
    ...(isCount(seq) ? { seq } : {}),
    ...(isCount(from) && isCount(to) ? { from, to } : {}),
  };
}

function lineOf(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value !== "" && !value.includes("\n") && [...value].length <= max ? value : undefined;
}

/** What is left of a source removed for good: its id, and no word. It is in no file. */
export interface RemovedSource {
  readonly removed: true;
  readonly store: string;
}

/**
 * Record `<store>-s<source>`: the source, or `removed` for what is left of one removed for good. A source that isn't `kept` has no body in
 * the export, whatever its records still hold at the backend.
 */
export function readSource(record: string, payload: Record<string, unknown>): ExportSource | RemovedSource | undefined {
  const { v, store, source, at, state, deletedAt, kind, anchor, from, recognised, mime, title, hasBody, gone } = payload;
  if (v !== 1 || typeof store !== "string" || typeof source !== "string" || !SOURCE_ID.test(source) || record !== `${store}-s${source}`) {
    return undefined;
  }
  if (gone === true) {
    return { removed: true, store };
  }
  if (!isCount(at) || (state !== "kept" && state !== "deleted") || typeof kind !== "string" || !SOURCE_KIND.test(kind)) {
    return undefined;
  }
  const place = anchorOf(anchor);
  const origin = sourceOrigins.find((each) => each === from);
  const recognition = sourceRecognitions.find((each) => each === recognised);
  const [media, name] = [lineOf(mime, MAX_SOURCE_MIME), lineOf(title, MAX_SOURCE_TITLE)];
  return {
    store,
    source,
    kind,
    at,
    state,
    ...(isCount(deletedAt) ? { deletedAt } : {}),
    ...(place === undefined || Object.keys(place).length === 0 ? {} : { anchor: place }),
    ...(origin === undefined ? {} : { from: origin }),
    ...(recognition === undefined ? {} : { recognised: recognition }),
    ...(media === undefined ? {} : { mime: media }),
    ...(name === undefined ? {} : { title: name }),
    hasBody: hasBody === true && state === "kept",
  };
}

/** One part of the words pasted for an import source (record `<store>-b<source><NN>`), written once: `parts` of them make the body. */
export interface ExportBodyPart {
  readonly store: string;
  readonly source: string;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
}

export function readSourceBody(record: string, payload: Record<string, unknown>): ExportBodyPart | undefined {
  const { v, store, source, part, parts, text } = payload;
  if (v !== 1 || typeof store !== "string" || typeof source !== "string" || !SOURCE_ID.test(source) || typeof text !== "string" || text === "") {
    return undefined;
  }
  if (!isCount(part) || !isCount(parts) || part < 1 || parts > MAX_IMPORT_PARTS || part > parts || [...text].length > MAX_IMPORT_PART) {
    return undefined;
  }
  return record === `${store}-b${source}${String(part).padStart(2, "0")}` ? { store, source, part, parts, text } : undefined;
}
