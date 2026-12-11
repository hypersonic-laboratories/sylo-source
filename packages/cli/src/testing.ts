// Doubles for testing handlers on Node and in workerd: a scripted web and search, notes and cards kept in memory, a fixed clock, and a context
// made of them.

import { slugify } from "@sylo/mepedia/address";
import {
  applyDetailChange,
  applyPersonChange,
  type BookFor,
  type Detail,
  type DetailChange,
  type Gone,
  goneAfterChange,
  goneAfterPerson,
  heldDetail,
  heldPerson,
  type PersonChange,
  removedValueForm,
  removedValueMark,
  unnamedDetail,
  type ValueDigest,
  type ValueMarks,
  valueGone,
  valueSource,
  type WriteOrigin,
} from "@sylo/protocol/client/details";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { visibleText } from "@sylo/protocol/visible-text";
import { CommandError } from "./command.ts";
import {
  type Approvals,
  type Attachments,
  type BackgroundRuns,
  type BrowserReads,
  type Cards,
  type Chat,
  type ChoiceQuestion,
  type Clock,
  type Computer,
  type ConnectedAccount,
  type ConnectionChoice,
  type ConnectionLevel,
  type ConnectionWanted,
  type Connectors,
  type DetailsBook,
  type Documents,
  type Feed,
  type Hands,
  type KeptPage,
  type Music,
  NO_APPROVALS,
  NO_ATTACHMENTS,
  NO_BROWSER,
  NO_BROWSER_READS,
  NO_CHAT,
  NO_COMPUTER,
  NO_CONNECTORS,
  NO_DOCUMENTS,
  NO_FEED,
  NO_HANDS,
  NO_PHONE,
  NO_ROUTINES,
  NO_RUNS,
  type Note,
  type NoteChange,
  type NoteStore,
  type NoteSubject,
  type PageHeld,
  type Pages,
  type PageTarget,
  type PageWriteRefused,
  type PageWritten,
  type Phone,
  type Pictures,
  type Proposal,
  type Routines,
  type Sandbox,
  type SearchRequest,
  type SearchResult,
  type SubjectInUse,
  type SyloContext,
  type Videos,
  type WebSearch,
} from "./context.ts";
import { type ByteStream, type FetchLimits, guardedFetch, type PlatformFetch } from "./guarded-fetch.ts";
import type { FakeGmailAnswer, FakeGmailRequest } from "./namespaces/fake-gmail.ts";
import { rankedByQuery } from "./note-search.ts";

/** What the scripted web answers for one address. */
export interface WebPage {
  /** 200 when absent. */
  readonly status?: number;
  readonly location?: string;
  readonly contentType?: string;
  readonly body?: string;
  /** Other headers of the answer, by their lower-case names. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Addresses, written as the URL parser writes them, and their answers. Any other address answers 404 with no body. */
export type Web = readonly (readonly [string, WebPage])[];

export function pageAt(web: Web, url: string): WebPage {
  return web.find(([address]) => address === url)?.[1] ?? { status: 404 };
}

/** A clock stopped at `now`, in `zone` until `sylo time set` keeps another. */
export function fixedClock(now: number, zone?: string, units?: "metric" | "imperial"): Clock {
  let held = zone;
  return {
    now: () => now,
    zone: () => held,
    keep: (next) => {
      held = next;
      return true;
    },
    ...(units === undefined ? {} : { units: () => units }),
  };
}

/** A note a test starts with: one the person wrote on a device or an import brought in, which no command can make. */
export type KeptNote = Pick<Note, "at" | "text"> &
  Partial<Pick<Note, "by" | "topic" | "changed" | "about" | "sensitive" | "claim" | "faded" | "replacedBy" | "until" | "day">>;

/**
 * Notes in memory, as the loop's store keeps them: ids from 1 and never given twice, a version that grows with each change, and one
 * spelling and kind for each subject while a kept note names it. Unlike the loop's store, it takes any subjects it is handed: what a
 * store refuses is the loop's to test. It also hands out sensitive notes whoever asks, as a store that forgot its lock would: the commands
 * hold the second lock, with `readsSensitive` saying whether this work may read them.
 */
export function memoryNotes(kept: readonly KeptNote[] = [], options: { readonly readsSensitive?: boolean } = {}): NoteStore {
  const notes: Note[] = kept.map((note, index) => ({ by: "sylo", ...note, id: index + 1, version: 1 }));
  let given = notes.length;
  const newestFirst = (): Note[] => notes.toReversed();
  const named = (): Map<string, SubjectInUse> => {
    const counted = new Map<string, SubjectInUse>();
    for (const note of notes) {
      for (const subject of note.about ?? []) {
        const key = subjectKey(subject.name);
        const first = counted.get(key);
        counted.set(key, { ...(first ?? subject), notes: (first?.notes ?? 0) + 1 });
      }
    }
    return counted;
  };
  const asKept = (about: readonly NoteSubject[]): NoteSubject[] => {
    const held = named();
    return about.map((subject) => {
      const as = held.get(subjectKey(subject.name));
      return as === undefined ? { name: subject.name.trim(), kind: subject.kind } : { name: as.name, kind: as.kind };
    });
  };
  return {
    ...(options.readsSensitive === undefined ? {} : { readsSensitive: options.readsSensitive }),
    add: async (text, at, origin) => {
      const topic = origin?.topic || undefined;
      const about = origin?.about === undefined || origin.about.length === 0 ? undefined : asKept(origin.about);
      const note: Note = {
        id: ++given,
        at,
        by: "sylo",
        text,
        ...(topic === undefined ? {} : { topic }),
        ...(about === undefined ? {} : { about }),
        ...(origin?.sensitive === true ? { sensitive: true as const } : {}),
        ...(origin?.horizon === undefined ? {} : { horizon: origin.horizon }),
        ...(origin?.until === undefined ? {} : { until: origin.until }),
        version: 1,
      };
      notes.push(note);
      return note;
    },
    list: async ({ limit, offset, before }) =>
      newestFirst()
        .filter((note) => before === undefined || note.id < before)
        .slice(offset, offset + limit),
    search: async (query, limit) => rankedByQuery(newestFirst(), query, limit),
    subjects: async () => [...named().entries()].sort(([one, a], [other, b]) => b.notes - a.notes || codeUnitOrder(one, other)).map(([, subject]) => subject),
    edit: async (id, expectedVersion, change, at, by) => {
      const index = notes.findIndex((each) => each.id === id);
      const was = notes[index];
      if (was === undefined) {
        return { outcome: "gone" };
      }
      if (was.version !== expectedVersion) {
        return { outcome: "changed", note: was };
      }
      const note = changedNote(was, change.about === undefined ? change : { ...change, about: asKept(change.about) }, at, by);
      if (note === undefined) {
        return { outcome: "done", note: was };
      }
      notes[index] = note;
      return { outcome: "done", note, was };
    },
    removeSeen: async (seen) => {
      const versionOf = new Map(seen.map(({ id, version }) => [id, version]));
      const seenNotes = notes.filter((note) => versionOf.has(note.id));
      const changed = seenNotes.filter((note) => note.version !== versionOf.get(note.id));
      if (changed.length > 0) {
        return { outcome: "changed", notes: changed };
      }
      for (const { id } of seenNotes) {
        notes.splice(
          notes.findIndex((note) => note.id === id),
          1,
        );
      }
      return { outcome: "done", removed: seenNotes.map((was) => ({ id: was.id, version: was.version + 1, was })) };
    },
  };
}

/** A page a test starts with: what no command made. */
export type SeedPage = Pick<KeptPage, "address" | "title" | "article" | "at"> & Partial<Pick<KeptPage, "by" | "pins" | "conflicts">>;

export interface MemoryPagesOptions {
  readonly kept?: readonly SeedPage[];
  /** The seq of the person's message `[^said]` names: a turn of theirs. None when absent. */
  readonly said?: number;
  /** What a gate would refuse of a write, if anything. */
  readonly refuse?: (article: string, target: PageTarget) => PageWriteRefused | undefined;
  /** Where a gate would hold a write to the person's pins: none when absent. */
  readonly held?: (article: string, target: PageTarget) => readonly PageHeld[];
}

export interface MemoryPages extends Pages {
  /** Every write and removal asked of it, in order, as `[op, ...args]`. */
  readonly asked: readonly unknown[][];
  /** The pages kept now, most recently changed first. */
  pages(): readonly KeptPage[];
}

/**
 * Pages kept in memory, as a host's store hands them to commands: no gate of its own beyond what `refuse` and `held` script, versions
 * matched as a store matches them, and a subject's page made under the address its name folds to. The loop's own store has the gate.
 */
export function memoryPages(options: MemoryPagesOptions = {}): MemoryPages {
  let made = 0;
  const newId = (): string => `P${String(++made).padStart(21, "0")}`;
  const kept: KeptPage[] = (options.kept ?? []).map((seed) => ({ by: "sylo", pins: [], conflicts: 0, ...seed, id: newId(), version: 1 }));
  const asked: unknown[][] = [];
  const newestFirst = (): KeptPage[] => kept.toSorted((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  const subjectOf = (page: KeptPage): string => (page.address === "person/you" ? "\u0000you" : subjectKey(page.title));
  const make = (subject: NoteSubject | "you", article: string, expectedVersion: number, at: number, held: readonly PageHeld[]): PageWritten => {
    const key = subject === "you" ? "\u0000you" : subjectKey(subject.name);
    const there = kept.find((each) => subjectOf(each) === key);
    if (there !== undefined) {
      return { outcome: "changed", page: there };
    }
    if (expectedVersion !== 0) {
      return { outcome: "gone" };
    }
    const address = subject === "you" ? "person/you" : `${subject.kind}/${slugify(subject.name)}`;
    const title = subject === "you" ? "You" : subject.name;
    const page: KeptPage = { id: newId(), address, title, article, version: 1, by: "sylo", at, pins: [], conflicts: held.length };
    kept.push(page);
    return { outcome: "done", page, held, long: false };
  };
  const change = (id: string, article: string, expectedVersion: number, at: number, held: readonly PageHeld[]): PageWritten => {
    const index = kept.findIndex((each) => each.id === id);
    const page = kept[index];
    if (page === undefined) {
      return { outcome: "gone" };
    }
    if (page.version !== expectedVersion) {
      return { outcome: "changed", page };
    }
    if (page.article === article && held.length === 0) {
      return { outcome: "done", page, held, long: false };
    }
    const written: KeptPage = { ...page, article, version: page.version + 1, by: "sylo", at, conflicts: page.conflicts + held.length };
    kept[index] = written;
    return { outcome: "done", page: written, held, long: new TextEncoder().encode(article).length >= 32 * 1024 };
  };
  return {
    asked,
    pages: newestFirst,
    get: async (which) => kept.find((each) => ("id" in which ? each.id === which.id : each.address === which.address)),
    list: async ({ limit, before }) =>
      newestFirst()
        .filter((each) => before === undefined || each.at < before.at || (each.at === before.at && each.id < before.id))
        .slice(0, limit),
    said: () => options.said,
    write: async (target, article, expectedVersion, at) => {
      asked.push(["write", target, article, expectedVersion, at]);
      const refused = options.refuse?.(article, target);
      if (refused !== undefined) {
        throw refused;
      }
      const held = options.held?.(article, target) ?? [];
      return "subject" in target ? make(target.subject, article, expectedVersion, at, held) : change(target.id, article, expectedVersion, at, held);
    },
    remove: async (id, expectedVersion, at) => {
      asked.push(["remove", id, expectedVersion, at]);
      const index = kept.findIndex((each) => each.id === id);
      const page = kept[index];
      if (page === undefined) {
        return { outcome: "gone" };
      }
      if (page.version !== expectedVersion) {
        return { outcome: "changed", page };
      }
      const refused = options.refuse?.("", { id });
      if (refused !== undefined) {
        throw refused;
      }
      kept.splice(index, 1);
      return { outcome: "done", id, version: page.version + 1 };
    },
  };
}

/** Two keys in order of their UTF-16 code units, as the loop's store orders subjects that as many notes name. */
function codeUnitOrder(one: string, other: string): number {
  if (one === other) {
    return 0;
  }
  return one < other ? -1 : 1;
}

/**
 * What `change` makes of `note` at `at`, as the loop's store does, or undefined when nothing would differ: new words are `by`'s, a topic
 * or subjects alone aren't.
 */
function changedNote(note: Note, change: NoteChange, at: number, by: Note["by"]): Note | undefined {
  const text = change.text ?? note.text;
  const topic = (change.topic ?? note.topic) || undefined;
  const given = change.about?.length === 0 ? undefined : change.about;
  const about = change.about === undefined ? note.about : given;
  const archived =
    change.faded === true
      ? {
          faded: true as const,
          ...(change.replacedBy === undefined ? {} : { replacedBy: change.replacedBy }),
          ...(change.until === undefined ? {} : { until: change.until }),
        }
      : undefined;
  if (text === note.text && topic === note.topic && JSON.stringify(about) === JSON.stringify(note.about) && archived === undefined) {
    return undefined;
  }
  const { topic: _, about: __, ...rest } = note;
  const words = text === note.text ? {} : { by, changed: at };
  return {
    ...rest,
    ...words,
    text,
    ...(topic === undefined ? {} : { topic }),
    ...(about === undefined ? {} : { about }),
    ...archived,
    version: note.version + 1,
  };
}

export interface RecordingCards extends Cards {
  readonly asked: readonly ChoiceQuestion[];
}

/** Cards that are only recorded, with ids `card-1`, `card-2` and on. */
export function recordingCards(): RecordingCards {
  const asked: ChoiceQuestion[] = [];
  return {
    asked,
    ask: async (question) => {
      asked.push(question);
      return { cardId: `card-${asked.length}` };
    },
  };
}

export interface RecordingApprovals extends Approvals {
  readonly proposed: readonly Proposal[];
}

/** Approvals that open a card for each proposal, with ids `approval-1`, `approval-2` and on, and only record it: none is ever carried out. */
export function recordingApprovals(): RecordingApprovals {
  const proposed: Proposal[] = [];
  return {
    proposed,
    propose: async (proposal) => {
      proposed.push(proposal);
      return { cardId: `approval-${proposed.length}` };
    },
  };
}

export interface ScriptedSearch extends WebSearch {
  /** Every request, in order. */
  readonly searched: readonly SearchRequest[];
}

/** A search that answers every query with `results`, as a provider gives them, and records each request. */
export function scriptedSearch(results: readonly SearchResult[]): ScriptedSearch {
  const searched: SearchRequest[] = [];
  return {
    searched,
    search: async (request) => {
      searched.push(request);
      return results;
    },
  };
}

export interface ScriptedFetch {
  readonly fetch: PlatformFetch;
  /** Every address asked for, in order. */
  readonly fetched: readonly string[];
}

/** A platform fetch that answers from `web` and records each address. */
export function scriptedFetch(web: Web): ScriptedFetch {
  const fetched: string[] = [];
  const fetch: PlatformFetch = async (url) => {
    fetched.push(url);
    const page = pageAt(web, url);
    const headers = new Map<string, string>(Object.entries(page.headers ?? {}));
    if (page.location !== undefined) {
      headers.set("location", page.location);
    }
    if (page.contentType !== undefined) {
      headers.set("content-type", page.contentType);
    }
    return {
      status: page.status ?? 200,
      headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
      body: page.body === undefined ? null : byteStream(new TextEncoder().encode(page.body)),
    };
  };
  return { fetch, fetched };
}

function byteStream(bytes: Uint8Array): ByteStream {
  let done = false;
  const cancel = async (): Promise<void> => {
    done = true;
  };
  return {
    cancel,
    getReader: () => ({
      cancel,
      read: async () => {
        if (done) {
          return { done: true };
        }
        done = true;
        return { done: false, value: bytes };
      },
    }),
  };
}

/** The person's details and the people they book for kept in memory, changed by the rules a device's and your Sylo's changes are (`applyDetailChange`, `applyPersonChange`). */
export interface MemoryDetails extends DetailsBook {
  held: readonly Detail[];
  booked: readonly BookFor[];
  taken: readonly Gone[];
  /** The name they go by in chat, when a test gives one. */
  chatName?: string;
  /** Set by a test where the work read outside content: every change is then refused `not_allowed`, as the edge's book refuses it. */
  notAsked?: boolean;
  /**
   * The person's own words, which the book reads each value in as the edge's does (`unnamedDetail`): a new value is kept only when it stands in them, or in what
   * they had in view (`viewed`) and the test's `asked` finds they asked to keep it. Unset for a test of something else, which then checks no provenance.
   */
  said?: readonly string[];
  /** What they had in view and might answer, as stored (Markdown): Sylo's message before theirs, a question, a quote. A value only there, as drawn, is `lent`: kept when `keepAsked` agrees. */
  viewed?: readonly string[];
  /** Whether the person's messages carry a picture a value may be read from. */
  pictured?: boolean;
  /** Whether the person dictated a message the turn answers, so a value may stand in them as speech writes it. */
  dictated?: boolean;
  /** The host's check, in every turn, that they asked to keep a value only what they had in view held; unset, it says they did. */
  keepAsked?: (change: { readonly type: string; readonly value: string; readonly label?: string }) => boolean | Promise<boolean>;
  /** Set by a test for a turn that is not the person's own (the one more turn a reply's claim earned): every change is refused `not_allowed`, as the edge's book refuses it. */
  closed?: boolean;
  /** The person in Personal Info changes something: taken away, it is marked as the store marks it. */
  inApp(change: DetailChange | PersonChange): Promise<void>;
}

/** The edge's book refuses a command's `--back` in every turn: what they took out of Personal Info is put back by them, in Personal Info. */
function putBackIsTheirs(flags: { readonly back?: boolean } | undefined): void {
  if (flags?.back === true) {
    throw new CommandError({
      code: "not_allowed",
      message: "Nothing was saved: what they took out of Personal Info is put back by them, in Personal Info, not by a command.",
      hint: "Leave --back off. Using it for what they ask now is not keeping it; tell them they can put it back in Personal Info.",
    });
  }
}

/** The edge's book asks whether the work is limited before every write: a test book where it is refuses it. */
function theirs(book: MemoryDetails): void {
  if (book.closed === true) {
    throw new CommandError({
      code: "not_allowed",
      message: "Their details are kept and changed only in a conversation they are in, from what they say there.",
      hint: "Tell them what you'd save, and save it when they say so in the conversation.",
    });
  }
  if (book.notAsked === true) {
    throw new CommandError({
      code: "not_allowed",
      message: "Nothing was saved: this work read something from outside, and what you would save is not in the person's own message.",
    });
  }
}

/** Whether a put's value is `lent` (only what they had in view held it) and the test's check finds they did not ask to keep it. */
async function keepNotAsked(book: MemoryDetails, change: Extract<DetailChange, { op: "put" }>, origin: WriteOrigin): Promise<boolean> {
  const { type, value } = change.detail;
  const { label } = change.detail;
  return (
    type !== "birthday" &&
    type !== "name" &&
    valueSource(type, value, origin) === "lent" &&
    (await book.keepAsked?.({ type, value, ...(label === undefined ? {} : { label }) })) === false
  );
}

/** The digest a test book makes marks with: the real one's shape, with the web crypto the edge uses. */
const testDigest: ValueDigest = async (salt, form) => {
  const bytes = new TextEncoder().encode(`${salt}\n${form}`);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

/** Where a command's write says it read the value, and the flags that release a mark, as the edge's book hands them to the store. */
function originOf(book: MemoryDetails, flags: Parameters<DetailsBook["change"]>[1]): WriteOrigin {
  return {
    ...(flags?.other === true ? { other: true } : {}),
    turn: true,
    quotes: book.said ?? [],
    // What they had in view is read as it was drawn (`visibleText`), as the edge's book reads it.
    context: (book.viewed ?? []).map(visibleText),
    ...(book.pictured === true ? { pictured: true } : {}),
    ...(book.dictated === true ? { dictated: true } : {}),
  };
}

/** The marks of values a change meets or makes, as the edge's store makes them. */
async function valueMarks(book: MemoryDetails, change: DetailChange): Promise<ValueMarks> {
  if (change.op === "primary") {
    return {};
  }
  const matched = change.op === "put" ? await removedValueMark(book.taken, change.detail.for, change.detail, testDigest) : undefined;
  const was = book.held.find((detail) => detail.id === change.id);
  const leaves =
    was !== undefined && (change.op === "remove" || removedValueForm(change.detail.type, change.detail.value) !== removedValueForm(was.type, was.value));
  const taken = leaves
    ? await valueGone(
        book.taken,
        was,
        book.booked.find((person) => person.id === was.for),
        0,
        `salt${book.taken.length}`.padEnd(16, "x"),
        testDigest,
      )
    : undefined;
  return { ...(matched === undefined ? {} : { matched }), ...(taken === undefined ? {} : { taken }) };
}

export function memoryDetails(now = 0): MemoryDetails {
  let details = 0;
  let people = 0;
  const letters = (n: number): string => `aaaaaaaa${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`;
  const book: MemoryDetails = {
    held: [],
    booked: [],
    taken: [],
    list: async () => book.held,
    people: async () => book.booked,
    gone: async () => book.taken,
    goesBy: async () => book.chatName,
    inApp: async (change) => {
      if (change.op === "person" || change.op === "person_remove") {
        const made = applyPersonChange(book.booked, book.held, change, now, () => `p-${letters(people++)}`);
        if (made.ok) {
          book.taken = goneAfterPerson(book.taken, change, book.booked, now, { app: true });
          book.booked = made.people;
          book.held = made.details;
        }
        return;
      }
      const made = applyDetailChange(book.held, change, now, () => `d-${letters(details++)}`, book.booked);
      if (made.ok) {
        book.taken = goneAfterChange(book.taken, change, book.held, book.booked, now, { app: true }, await valueMarks(book, change));
        book.held = made.list;
      }
    },
    change: async (change, flags) => {
      putBackIsTheirs(flags);
      theirs(book);
      const origin = originOf(book, flags);
      const unnamed = book.said === undefined ? undefined : unnamedDetail(change, origin);
      if (unnamed !== undefined) {
        return unnamed;
      }
      // A value only what they had in view held is kept only when the host's check finds they asked, as the edge's book checks it in every turn.
      if (book.said !== undefined && change.op === "put" && (await keepNotAsked(book, change, origin))) {
        throw new CommandError({ code: "not_allowed", message: "Nothing was saved: what they said in this message does not ask for it." });
      }
      const made = applyDetailChange(book.held, change, now, () => `d-${letters(details++)}`, book.booked);
      if (made.ok) {
        const values = await valueMarks(book, change);
        const mark = heldDetail(book.taken, change, made.list.length > book.held.length, origin, values.matched);
        if (mark !== undefined) {
          return mark;
        }
        book.taken = goneAfterChange(book.taken, change, book.held, book.booked, now, origin, values);
        book.held = made.list;
      }
      return made;
    },
    add: async (person, put, flags) => {
      putBackIsTheirs(flags);
      theirs(book);
      const origin: WriteOrigin = flags?.other === true ? { other: true } : {};
      const held = heldPerson(book.taken, book.booked, person, origin);
      if (held !== undefined) {
        return { stage: "person", outcome: held };
      }
      const madePerson = applyPersonChange(book.booked, book.held, person, now, () => `p-${letters(people++)}`);
      if (!madePerson.ok) {
        return { stage: "person", outcome: madePerson };
      }
      const kept = madePerson.people.find((each) => each.id === madePerson.id);
      const change = { ...put, detail: { ...put.detail, for: madePerson.id } };
      const made = applyDetailChange(madePerson.details, change, now, () => `d-${letters(details++)}`, madePerson.people);
      if (!made.ok) {
        return { stage: "detail", outcome: made, person: kept };
      }
      const taken = goneAfterPerson(book.taken, person, book.booked, now, origin);
      const there = { ...book, held: madePerson.details, booked: madePerson.people, taken };
      const values = await valueMarks(there, change);
      const mark = heldDetail(taken, change, made.list.length > madePerson.details.length, origin, values.matched);
      if (mark !== undefined) {
        return { stage: "detail", outcome: mark, person: kept };
      }
      book.taken = goneAfterChange(taken, change, madePerson.details, madePerson.people, now, origin, values);
      book.booked = madePerson.people;
      book.held = made.list;
      return { stage: "detail", outcome: made, person: kept };
    },
    person: async (change, flags) => {
      putBackIsTheirs(flags);
      theirs(book);
      const origin: WriteOrigin = flags?.other === true ? { other: true } : {};
      const held = heldPerson(book.taken, book.booked, change, origin);
      if (held !== undefined) {
        return held;
      }
      const made = applyPersonChange(book.booked, book.held, change, now, () => `p-${letters(people++)}`);
      if (made.ok) {
        book.taken = goneAfterPerson(book.taken, change, book.booked, now, origin);
        book.booked = made.people;
        book.held = made.details;
      }
      return made;
    },
  };
  return book;
}

export interface FakeContextOptions {
  /** The person's details `sylo details` reads and changes; none when absent. */
  readonly details?: DetailsBook;
  /** The clock's time; 0 when absent. */
  readonly now?: number;
  /** The zone the person's device reported, which `sylo time now` answers in when it is given none; none when absent. */
  readonly zone?: string;
  /** The units the person's device reported, which `sylo weather forecast` answers in when it is given none; none when absent. */
  readonly units?: "metric" | "imperial";
  readonly web?: Web;
  readonly limits?: FetchLimits;
  /** What the scripted search answers; no results when absent. */
  readonly results?: readonly SearchResult[];
  /** Background runs, which refuse every call when absent. */
  readonly runs?: BackgroundRuns;
  /** The person's Macs; none when absent. */
  readonly hands?: Hands;
  /** The routines a handler reaches; none when absent. */
  readonly routines?: Routines;
  /** The conversation as a turn reaches it; refusing, as outside a turn, when absent. */
  readonly chat?: Chat;
  readonly feed?: Feed;
  readonly documents?: Documents;
  /** The pictures your Sylo makes; none when absent, as where a host makes none. */
  readonly pictures?: Pictures;
  /** The clips your Sylo makes; none when absent, as where a host makes none. */
  readonly videos?: Videos;
  readonly music?: Music;
  readonly attachments?: Attachments;
  /** The conversation's or a task's computer; refusing, as elsewhere, when absent. */
  readonly computer?: Computer;
  /** The offline sandbox `sylo calc run` works in; none when absent, as where a host has none. */
  readonly sandbox?: Sandbox;
  /** The phone line; refusing, as where no calls are offered, when absent. */
  readonly phone?: Phone;
  /** The person's notes; none kept, in memory, when absent. */
  readonly notes?: NoteStore;
  /** The person's pages; none kept, in memory, when absent. */
  readonly pages?: Pages;
  /** Pages read in the browser box; none, as a host without a box has, when absent. */
  readonly browserReads?: BrowserReads;
}

export interface FakeContext {
  readonly ctx: SyloContext;
  /** Every address the scripted web was asked for: one the guard refused never appears. */
  readonly fetched: readonly string[];
  readonly searched: readonly SearchRequest[];
  readonly asked: readonly ChoiceQuestion[];
}

/** A context for handler tests: the real guarded fetch over a scripted web, and approvals, connectors and the browser as a host has them today. */
export function fakeContext(options: FakeContextOptions = {}): FakeContext {
  const clock = fixedClock(options.now ?? 0, options.zone, options.units);
  const web = scriptedFetch(options.web ?? []);
  const cards = recordingCards();
  const search = scriptedSearch(options.results ?? []);
  // The scripted web answers at once, so its time cap is a signal that never aborts.
  const fetch = guardedFetch({ fetch: web.fetch, timeout: () => AbortSignal.any([]), ...(options.limits === undefined ? {} : { limits: options.limits }) });
  const ctx: SyloContext = {
    store: {
      notes: options.notes ?? memoryNotes(),
      mepedia: options.pages ?? memoryPages(),
      ...(options.details === undefined ? {} : { details: options.details }),
    },
    clock,
    fetch,
    search,
    cards,
    approvals: NO_APPROVALS,
    routines: options.routines ?? NO_ROUTINES,
    connectors: NO_CONNECTORS,
    browser: NO_BROWSER,
    browserReads: options.browserReads ?? NO_BROWSER_READS,
    runs: options.runs ?? NO_RUNS,
    hands: options.hands ?? NO_HANDS,
    ...workParts(options),
    ...(options.pictures === undefined ? {} : { pictures: options.pictures }),
    ...(options.videos === undefined ? {} : { videos: options.videos }),
    ...(options.music === undefined ? {} : { music: options.music }),
    ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
  };
  return { ctx, fetched: web.fetched, searched: search.searched, asked: cards.asked };
}

/** What only some kinds of work get, each refusing when absent: the conversation's, the feed, documents, files, a computer and the phone. */
function workParts(options: FakeContextOptions): Pick<SyloContext, "chat" | "feed" | "documents" | "attachments" | "computer" | "phone"> {
  return {
    chat: options.chat ?? NO_CHAT,
    feed: options.feed ?? NO_FEED,
    documents: options.documents ?? NO_DOCUMENTS,
    attachments: options.attachments ?? NO_ATTACHMENTS,
    computer: options.computer ?? NO_COMPUTER,
    phone: options.phone ?? NO_PHONE,
  };
}

/** A connected account as `fakeConnectors` holds it: what a handler sees, and the provider's subject for it, which names its fake mailbox. */
export interface FakeAccount {
  readonly id: string;
  readonly label: string;
  readonly level: ConnectionLevel;
  readonly subject: string;
  /** `gmail` when absent. */
  readonly provider?: string;
  /** The level whose scopes the provider holds, where the grant is narrower than `level` (an auth config made with fewer); `level` when absent. */
  readonly granted?: ConnectionLevel;
}

export interface FakeConnectors extends Connectors {
  /** Every ask, in order. */
  readonly asked: readonly ConnectionWanted[];
  /** Every provider request, as `METHOD url`. */
  readonly called: readonly string[];
}

const GMAIL_SCOPES: Readonly<Record<ConnectionLevel, readonly string[]>> = {
  read: ["https://www.googleapis.com/auth/gmail.readonly"],
  draft: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
  act: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.send"],
};
const LEVELS: readonly ConnectionLevel[] = ["read", "draft", "act"];

/**
 * The person's connected accounts as a host gives them to handlers (commands spec, rule 45, without the sub-intent), each call answered by
 * `api` with the account's subject and the scopes of its level, as the connectors' fake provider hands a request with a good token on.
 */
export function fakeConnectors(accounts: readonly FakeAccount[], api: (request: FakeGmailRequest) => Promise<FakeGmailAnswer>): FakeConnectors {
  const asked: ConnectionWanted[] = [];
  const called: string[] = [];
  const refuse = (code: string, message: string): never => {
    throw new CommandError({ code, message });
  };
  return {
    asked,
    called,
    accounts: async () =>
      accounts.map((each): ConnectionChoice => ({ id: each.id, label: each.label, provider: each.provider ?? "gmail", level: each.level, state: "ready" })),
    connection: async (wanted) => {
      asked.push(wanted);
      const usable = accounts.filter(
        (each) => (wanted.account === undefined || each.label === wanted.account) && (wanted.connection === undefined || each.id === wanted.connection),
      );
      const [account] = usable;
      if (account === undefined) {
        return refuse("not_connected", "No connected account serves this.");
      }
      if (usable.length > 1) {
        return refuse("several_accounts", `More than one connected account serves this: ${usable.map((each) => each.label).join(", ")}.`);
      }
      if (LEVELS.indexOf(account.level) < LEVELS.indexOf(wanted.level)) {
        return refuse("level_too_low", "The account's access is too low for this.");
      }
      const connected: ConnectedAccount = {
        id: account.id,
        provider: account.provider ?? "gmail",
        label: account.label,
        level: account.level,
        call: async (request) => {
          called.push(`${request.method} ${request.url}`);
          const answer = await api({
            url: request.url,
            method: request.method,
            subject: account.subject,
            scopes: GMAIL_SCOPES[account.granted ?? account.level],
            ...(request.headers === undefined ? {} : { headers: request.headers }),
            ...(request.body === undefined ? {} : { body: request.body }),
          });
          return answer.raw === undefined
            ? { status: answer.status, headers: { "content-type": "application/json" }, text: JSON.stringify(answer.json), truncated: false }
            : { status: answer.status, headers: { "content-type": answer.raw.type }, text: answer.raw.text, truncated: false };
        },
      };
      return connected;
    },
  };
}
