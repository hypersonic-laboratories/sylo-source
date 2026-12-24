// Reading back what the backend kept of a Sylo's history, when its own storage starts empty without asking for a fresh start: a storage that was
// lost. The conversation's messages and erasures and the person's notes, pages, profile, setting for what their Sylo keeps, brief, autonomy level
// and sticker books are listed under the session intent (backend API spec, rule 45), each page logged in the person's Unlock Log before it is
// served (rule 59), and opened with
// the keys the session released, expecting the address asked for.
import { readBrief } from "@sylo/loop/brief";
import { countKeyOfSource, threadsOf } from "@sylo/loop/journal-items-store";
import { isJournalThread, readEntry } from "@sylo/loop/journal-store";
import { pageKey, readPage } from "@sylo/loop/page-gate";
import { isSourceId } from "@sylo/loop/sources";
import { type Committed, deletedMessage, type Erasure, isNoteBatch, isPageId, type PersonRecord, readAutonomy, readKeeping } from "@sylo/loop/store";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { syloProfileFrameSchema } from "@sylo/protocol/client/frames";
import { isJournalDay } from "@sylo/protocol/client/journal";
import { isPeriodKey, type PeriodKind, periodKinds } from "@sylo/protocol/client/journal-items";
import { keysCovering } from "./journal-span.ts";
import { type Log, logEvent } from "./log.ts";
import { PEER_ITEM_KIND, peerItemContext } from "./peers-records.ts";
import {
  journalItemContext,
  journalPeriodContext,
  type RestoredItem,
  type RestoredPeriod,
  readItem,
  readPeriod,
  restoredProvenance,
} from "./sealed-journal-items.ts";
import { bodyContext, type RestoredBody } from "./sealed-source-body.ts";
import { type RestoredSource, sourceContext } from "./sealed-sources.ts";
import {
  autonomyContext,
  briefContext,
  erasureContext,
  journalDayContext,
  journalEntryContext,
  keepingContext,
  messageContext,
  noteContext,
  pageContext,
  profileContext,
  type RecordContext,
  type Restored,
  type RestoredJournalDay,
  type RestoredJournalEntry,
  type RestoredKeeping,
  type RestoredNote,
  type RestoredPage,
  type RestoredProfile,
  type RestoredStickers,
  type RestoredTodos,
  recordKinds,
  type SealedStore,
  stickersContext,
  todosContext,
} from "./sealed-store.ts";
import { readBook } from "./sticker-book.ts";
import type { RecordAnswer, SyloBackend } from "./sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { readList } from "./todo-list.ts";

/** The most pages of one kind of record a restore reads; each page holds at most 100. A longer listing leaves the history unrestored. */
export const MAX_PAGES = 50;

/**
 * The refusals of a read-back that come back the same at every try, so nothing is owed after one: a history longer than a restore reads, and an
 * account the backend doesn't hold (backend API, rule 10, step 7), which has no records to read. The backend's refusals of the request as it was
 * built (`invalid_request`, `malformed`, `caller_not_allowed`, and `not_found`, which `list_records` answers only to a path no route has: rule 10,
 * steps 1, 2, 5, 8 and 9) say the request was wrong while the records stay at the backend, so they are owed again at the next session, as an
 * unreachable or busy backend, a session's intent or budget, and an answer that can't be read are.
 */
const FINAL_RESTORE_CODES: readonly string[] = ["too_many_pages", "unknown_account"] as const;

/** Whether a read-back refused with `code` would be refused the same at the next try (`FINAL_RESTORE_CODES`). */
export function finalRestore(code: string): boolean {
  return FINAL_RESTORE_CODES.includes(code);
}

/**
 * Whether what a Sylo keeps under `freshStart` makes its history its own, so nothing is read back: `true` once a read-back completed or a dev reset
 * started over, or the code of the refusal that ended the owing. A code this build doesn't count final owes the read-back again, so a build that
 * gave up on a code wrongly is undone by the next one.
 */
export function historyIsOwn(kept: unknown): boolean {
  return kept === true || (typeof kept === "string" && finalRestore(kept));
}

export type RestoreOutcome =
  | {
      readonly ok: true;
      readonly messages: number;
      readonly erasures: number;
      readonly notes: number;
      /** How many pages went back. */
      readonly pages: number;
      readonly profile: boolean;
      /** Whether a setting for what your Sylo keeps went back. */
      readonly keeping: boolean;
      /** Whether the person's brief went back. */
      readonly brief: boolean;
      /** Whether an autonomy level went back. */
      readonly autonomy: boolean;
      /** Whether the person's sticker book went back, or took what the backend held. */
      readonly stickers: boolean;
      /** How many journal entries went back. */
      readonly journal: number;
      /** Whether the person's to-do list went back, or took what the backend held. */
      readonly todos: boolean;
    }
  | { readonly ok: false; readonly code: string };

/** A listing read whole: the records that opened, the id of every record it listed, opened or not, and those that didn't open. */
interface Listing {
  readonly ok: true;
  readonly opened: readonly Opened[];
  readonly listed: readonly string[];
  readonly closed: readonly Closed[];
}

/** A record the backend listed that didn't open, or whose envelope it withheld: what it holds can't be read. */
interface Closed {
  readonly record: string;
  readonly version: number;
  /** As the backend sent it; a byte that opens as nothing when it sent none. */
  readonly envelope: Uint8Array;
}

interface Opened {
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
  readonly payload: Record<string, unknown>;
}

/** A record of what the person sent another person, as the backend held it: still sealed. */
export interface PeerItemRow {
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** What your Sylo is told of a contact, from the person's own record of them. `account` stays in this object: no command prints it. */
export interface ContactLine {
  readonly record: string;
  readonly account: string;
  readonly made: number;
  /** The name on the newest card of theirs that opened; none before one came. */
  readonly name?: string;
  /** The id of the Mepedia page the person linked to them. */
  readonly page?: string;
}

function contactLineOf(record: string, payload: Readonly<Record<string, unknown>>): ContactLine | undefined {
  const { account, made, card, page } = payload;
  if (typeof account !== "string") {
    return undefined;
  }
  const name = typeof card === "object" && card !== null && "name" in card ? card.name : undefined;
  return {
    record,
    account,
    made: typeof made === "number" ? made : 0,
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof page === "string" ? { page } : {}),
  };
}

export class History {
  readonly #store: SealedStore;
  readonly #keys: SyloKeys;
  readonly #backend: SyloBackend;
  readonly #log: Log;

  /** `log` takes its events: Workers Logs and your Sylo's record (client protocol, rule 166). */
  constructor(store: SealedStore, keys: SyloKeys, backend: SyloBackend, log: Log = logEvent) {
    this.#store = store;
    this.#keys = keys;
    this.#backend = backend;
    this.#log = log;
  }

  /**
   * Restores the newest history the backend holds: a dev reset or a lost storage starts a store of its own, so the records of the store whose
   * latest message, erasure or change of a note is newest are this Sylo's, and those of older stores are left where they are. A person may
   * keep notes from a device and never write a message: such a history is theirs all the same, and so is one that holds nothing but their
   * setting for what your Sylo keeps, which would otherwise read as never set, with remembering on. The setting never chooses the
   * store: a storage whose read-back failed takes a change of the setting all the same, under a store id of its own, and that one
   * record must not make the next read-back leave the conversation and the notes behind. And the setting that comes back is the one
   * last set, whichever store's record holds it: it is the person's, one for all their devices, not a store's, and a storage that
   * took a change of it before it read its history back keeps it under its own record from then on. The erasures come back too, each at
   * the version the backend holds, so a device that missed one still hears of it, and no seq is given twice; the profile comes back at its
   * newest version, so the next follows it.
   * A message an erasure read back took out never comes back, whether or not the backend had deleted it: one it still holds (its delete
   * was lost with the storage, or was dropped by an outbox from before none was) is left out, and its delete is queued again. That needs
   * the erasure's own record to be there: an erasure that never reached the backend says nothing, and the messages of its thread the
   * backend still holds come back. One that is there and can't be read (it doesn't open under this session, or doesn't read as an
   * erasure) names no thread, but its record id names its seq, and it took nothing committed after that: so every side-thread message
   * of the store older than it is left out, whichever thread it is in, and none of those is deleted at the backend, since nothing says
   * which of them were erased. Erased words never come back for an erasure that couldn't be read; words that were kept are hidden from
   * this storage instead, and stay at the backend. The main thread can't be erased (client protocol, rule 61), so its messages come
   * back whatever their seq, and so does what was written in a side thread since. The store keeps which erasures those were
   * (`SealedStore.unreadErasures`). This read-back is the only one a storage gets: nothing here reads again once a later session could
   * open one of them.
   * So does each note, with its newest words only. A removed note's record is a deletion, which no listing holds (rule 45), so it never comes
   * back; what is left of the newest id ever given, which holds no word of it, does, so the next note takes the id after it. The setting
   * comes back at the version the backend holds, as the profile does, unless one was set in this storage meanwhile. A record of the setting
   * that can't be read as one (it doesn't open, or isn't a setting of this version within its limits) comes back in place of any other,
   * as it is, since nothing says it is not the one last set: the store then says the setting can't be read, which refuses your Sylo's
   * notes until the person sets it again, and that set writes over the very record. It is never left behind, which would read as never
   * set, with remembering on. The person's brief comes back the same way as the setting: the one written last, whichever store's record
   * holds it, or one that can't be read, as it is, which the store then reads as unavailable and never as an empty brief; one written in
   * this storage meanwhile stays. So does each page of Mepedia, at the version the backend holds: one a subject and an address, the one
   * changed last, and the delete of what is left of a removed page, or of any second page for a subject, is queued. The sticker
   * books come back too, every store's brought together (`SealedStore.restoreStickers`), so dates and moments outlive the storage. Refused (`not_empty`),
   * reading nothing, when this storage already gave a note an id or keeps a page.
   */
  async restore(session: LiveIntent): Promise<RestoreOutcome> {
    // A note kept here before any message, as the person may once a device can keep one, makes this storage's history its own: the notes read
    // back would take its ids. Nothing is read, so nothing is logged.
    if (this.#store.hasNotes() || this.#store.hasPages()) {
      return { ok: false, code: "not_empty" };
    }
    const messages = await this.#read(session, "conversation", recordKinds.message, firstVersion(messageContext));
    if (!messages.ok) {
      return messages;
    }
    // At the version the backend holds: the outbox writes an erasure's record after whatever the backend held under its id (rule 40).
    const erasures = await this.#read(session, "conversation", recordKinds.erasure, (record) => erasureContext(record.id, record.version));
    if (!erasures.ok) {
      return erasures;
    }
    const listed = await this.#readNotesPagesSources(session);
    if (!listed.ok) {
      return listed;
    }
    const { notes, pages, sources, bodies } = listed;
    const profiles = await this.#read(session, "core", recordKinds.profile, (record) => profileContext(record.id, record.version));
    if (!profiles.ok) {
      return profiles;
    }
    const settings = await this.#read(session, "core", recordKinds.keeping, (record) => keepingContext(record.id, record.version));
    if (!settings.ok) {
      return settings;
    }
    const briefs = await this.#read(session, "core", recordKinds.brief, (record) => briefContext(record.id, record.version));
    if (!briefs.ok) {
      return briefs;
    }
    // The brief is the person's, as the setting is: the one written last comes back whichever store's record holds it, and one that
    // can't be read stands before any that can, as it may be the later one. It never chooses the store.
    const listedBriefs = listedRecords(briefs, BRIEF_SUFFIX, (payload, rev) => readBrief(payload, rev)?.at);
    const keptBrief = lastWritten(listedBriefs);
    const keptLevel = await this.#levelToRestore(session);
    if (keptLevel !== undefined && "code" in keptLevel) {
      return keptLevel;
    }
    const extras = await this.#readKept(session);
    if ("code" in extras) {
      return extras;
    }
    const { keptBooks, keptLists } = extras;
    // The journal is read last and never fails the rest: a person with more entries than a restore may read keeps their messages, notes and
    // settings, and goes on with a journal that starts again.
    const { entries: journalEntries, days: journalDays, skipped: journalSkipped } = await this.#readJournal(session);
    // The items and period summaries of the journal are read the same way, and never fail the rest.
    const itemRecords = await this.#readItems(session);
    const listedSettings = listedKeeping(settings);
    const restoredMessages = messages.opened.flatMap((opened) => restoredMessage(opened));
    const restoredErasures = erasures.opened.flatMap((opened) => restoredErasure(opened));
    const restoredNotes = notes.opened.flatMap((opened) => restoredNote(opened));
    const restoredPages = pages.opened.flatMap((opened) => restoredPage(opened));
    const restoredSources = sources.opened.flatMap((opened) => restoredSource(opened));
    const restoredBodies = bodies.opened.flatMap((opened) => restoredBody(opened));
    const restoredJournal = journalEntries.opened.flatMap((opened) => restoredJournalEntry(opened));
    // A store writes nothing once another has taken its place, so the newest record of any of these kinds is the newest store's.
    const written = [
      ...restoredMessages.map((message) => ({ store: message.store, at: message.value.at })),
      ...restoredErasures.map((erasure) => ({ store: erasure.store, at: erasure.value.at })),
      ...restoredNotes.map((note) => ({ store: note.store, at: note.latest })),
      ...restoredPages.map((page) => ({ store: page.store, at: page.at })),
      ...restoredJournal,
    ];
    // The setting last set, of any store. One that can't be read stands before any that can: it may be the later one.
    const keptSetting = lastWritten(listedSettings);
    const newest = newestOf(written);
    if (newest === undefined) {
      // No conversation and no note to read back. The setting is the person's all the same, read or not: it goes back alone, under the
      // record the backend holds it at, and this storage keeps the store id it has.
      return this.#restoredAlone(keptSetting, keptBrief, keptLevel, keptBooks, keptLists);
    }
    const keptErasures = restoredErasures.filter((erasure) => erasure.store === newest.store);
    const ofStore = restoredMessages.filter((message) => message.store === newest.store);
    const isErased = erasedBy(keptErasures.map((erasure) => erasure.value));
    const erased = ofStore.filter((message) => isErased(message.value));
    // Every erasure the backend listed for this store that didn't come back as one: it didn't open, or opened as something else. It
    // names no thread, so whatever it may have taken is left out, and nothing is deleted on its word.
    const read = new Set(keptErasures.map((erasure) => erasure.record));
    const unread = erasures.listed.flatMap((record) => {
      const seq = erasureSeqOf(newest.store, record);
      return seq === 0 || read.has(record) ? [] : [{ record, seq }];
    });
    const mayBeErased = olderInSideThread(unread.reduce((highest, erasure) => Math.max(highest, erasure.seq), 0));
    const kept = ofStore.filter((message) => !isErased(message.value) && !mayBeErased(message.value));
    this.#logErased(erased.length, unread.length, ofStore.length - erased.length - kept.length);
    const keptNotes = restoredNotes.filter((note) => note.store === newest.store).map(({ latest: _, ...note }) => note);
    // The profile's payload names no store: its record id does.
    const keptProfile = profiles.opened.filter((opened) => opened.record === `${newest.store}-profile`).flatMap((opened) => restoredProfile(opened))[0];
    // Every note id the backend listed for this store, one that didn't open included: its record holds the id all the same.
    const given = notes.listed.reduce((highest, record) => Math.max(highest, noteIdOf(newest.store, record)), 0);
    const { live: keptPages, stale } = pagesOf(restoredPages.filter((page) => page.store === newest.store));
    const profile = this.#store.restore(newest.store, kept, keptNotes, keptErasures, keptProfile, given, erased, unread);
    // In the same step as the rest: nothing is awaited between them, so the storage takes all or none.
    this.#store.restorePages(keptPages, stale);
    // The sources of the store, with the words of the threads erased there gone from them and from the notes' quotes, in the same step.
    this.#store.restoreSources(
      restoredSources.filter((source) => source.store === newest.store).map(({ store: _, ...source }) => source),
      keptErasures.map((erasure) => ({ thread: erasure.value.thread, at: erasure.value.at })),
      restoredBodies.filter((body) => body.store === newest.store),
    );
    const journal = this.#putJournal(
      restoredJournal,
      journalDays.opened,
      newest.store,
      keptErasures,
      unread.length > 0,
      journalSkipped ? undefined : journalEntries.listed,
    );
    this.#putItems(itemRecords, newest.store, keptErasures, unread.length > 0);
    // Notes written before sources have none: they are given theirs, as they were on the first wake.
    await this.#store.sources.backfill(Date.now());
    const theirs = this.#restoreTheirs(keptSetting, keptBrief, keptLevel, keptBooks, keptLists);
    const live = keptNotes.filter((note) => note.gone === undefined).length;
    return {
      ok: true,
      messages: kept.length,
      erasures: keptErasures.length,
      notes: live,
      pages: keptPages.length,
      profile,
      journal: journal.entries.length,
      ...theirs,
    };
  }

  /**
   * The records of what the person sent another person (the people spec, rule 68), of any store: none names one, and each stands alone, so what was read before a
   * refusal is given too, with its `code`. They are read apart from the rest: a conversation never waits for them.
   */
  async peerItems(session: LiveIntent): Promise<{ readonly records: readonly PeerItemRow[]; readonly code?: string }> {
    const { opened, code } = await this.#pages(session, "core", PEER_ITEM_KIND, (record) => peerItemContext(record.id, record.version));
    return code === undefined ? { records: opened } : { records: opened, code };
  }

  /**
   * The person's own `contact` records (the people spec, rule 59), one for each account, the newest: whose each is, the name on their card and the page linked to
   * them. The label, the birthday and the picture are not taken: no work is told of them. Undefined when they can't be read whole.
   */
  async contacts(session: LiveIntent): Promise<readonly ContactLine[] | undefined> {
    const context = (record: RecordAnswer): RecordContext => ({ use: "record", scope: "core", kind: "contact", id: record.id, version: record.version });
    const listed = await this.#read(session, "core", "contact", context);
    if (!listed.ok) {
      return undefined;
    }
    const newest = new Map<string, ContactLine>();
    for (const { record, payload } of listed.opened) {
      const line = contactLineOf(record, payload);
      if (line !== undefined && line.made >= (newest.get(line.account)?.made ?? 0)) {
        newest.set(line.account, line);
      }
    }
    return [...newest.values()];
  }

  // The notes, the pages of Mepedia and the sources the notes cite, read together: the person's words of what they know.
  async #readNotesPagesSources(
    session: LiveIntent,
  ): Promise<
    | { readonly ok: true; readonly notes: Listing; readonly pages: Listing; readonly sources: Listing; readonly bodies: Listing }
    | { readonly ok: false; readonly code: string }
  > {
    const notes = await this.#read(session, "core", recordKinds.note, (record) => noteContext(record.id, record.version));
    if (!notes.ok) {
      return notes;
    }
    const pages = await this.#read(session, "core", recordKinds.page, (record) => pageContext(record.id, record.version));
    if (!pages.ok) {
      return pages;
    }
    const sources = await this.#read(session, "core", recordKinds.source, (record) => sourceContext(record.id, record.version));
    if (!sources.ok) {
      return sources;
    }
    const bodies = await this.#read(session, "core", recordKinds.sourceBody, (record) => bodyContext(record.id, record.version));
    return bodies.ok ? { ok: true, notes, pages, sources, bodies } : bodies;
  }

  // The stores' sticker books and to-do lists, each kind's records brought together: what the person made of either is theirs, and a
  // sticker once earned, or an item once ticked, is never taken back, whichever store kept it.
  async #readKept(
    session: LiveIntent,
  ): Promise<{ keptBooks: ReturnType<typeof listedStickers>; keptLists: ReturnType<typeof listedTodos> } | Extract<RestoreOutcome, { ok: false }>> {
    const books = await this.#read(session, "core", recordKinds.stickers, (record) => stickersContext(record.id, record.version));
    if (!books.ok) {
      return books;
    }
    const lists = await this.#read(session, "core", recordKinds.todos, (record) => todosContext(record.id, record.version));
    if (!lists.ok) {
      return lists;
    }
    return { keptBooks: listedStickers(books), keptLists: listedTodos(lists) };
  }

  /**
   * The autonomy level to put back: the person's, read back as the setting is (client protocol, rule 233), the one last set of any store,
   * one that can't be read standing before any that can; undefined when the backend holds none, or the refusal that left the listing unread.
   */
  async #levelToRestore(session: LiveIntent): Promise<RestoredKeeping | { readonly ok: false; readonly code: string } | undefined> {
    const levels = await this.#read(session, "core", recordKinds.autonomy, (record) => autonomyContext(record.id, record.version));
    if (!levels.ok) {
      return levels;
    }
    return lastWritten(listedRecords(levels, AUTONOMY_SUFFIX, (payload, rev) => readAutonomy(payload, rev)?.at));
  }

  /** Counts only: how many messages an erasure read back took, how many erasures couldn't be read, how many messages were left out for those. */
  #logErased(messages: number, unread: number, hidden: number): void {
    if (messages > 0 || unread > 0) {
      this.#log("history.erased", { messages, unread, hidden });
    }
  }

  /** No conversation and no note to read back: the person's own records go back alone, and this storage keeps the store id it has. */
  #restoredAlone(
    keeping: RestoredKeeping | undefined,
    brief: RestoredKeeping | undefined,
    autonomy: RestoredKeeping | undefined,
    books: readonly RestoredStickers[],
    lists: readonly RestoredTodos[],
  ): RestoreOutcome {
    return {
      ok: true,
      messages: 0,
      erasures: 0,
      notes: 0,
      pages: 0,
      profile: false,
      journal: 0,
      ...this.#restoreTheirs(keeping, brief, autonomy, books, lists),
    };
  }

  /**
   * Puts back the person's own records, whichever store holds them: the setting, the brief, the autonomy level and the sticker books. Says
   * which went back.
   */
  #restoreTheirs(
    keeping: RestoredKeeping | undefined,
    brief: RestoredKeeping | undefined,
    autonomy: RestoredKeeping | undefined,
    books: readonly RestoredStickers[],
    lists: readonly RestoredTodos[],
  ): { keeping: boolean; brief: boolean; autonomy: boolean; stickers: boolean; todos: boolean } {
    return {
      keeping: keeping !== undefined && this.#store.restoreKeeping(keeping),
      brief: brief !== undefined && this.#store.restoreBrief(brief),
      autonomy: autonomy !== undefined && this.#store.restoreAutonomy(autonomy),
      stickers: books.length > 0 && this.#store.restoreStickers(books),
      todos: lists.length > 0 && this.#store.restoreTodos(lists),
    };
  }

  /**
   * Every page of a listing, or none. Pages come in order of id, not of seq: one cut short could miss the newest seqs, and the records written on
   * from the rest would take ids the backend already holds, and be dropped as conflicts.
   */
  async #read(
    session: LiveIntent,
    scope: "conversation" | "core",
    kind: string,
    address: (record: RecordAnswer) => RecordContext | undefined,
  ): Promise<Listing | { readonly ok: false; readonly code: string }> {
    const { code, ...listing } = await this.#pages(session, scope, kind, address);
    return code === undefined ? { ok: true, ...listing } : { ok: false, code };
  }

  /** The pages of a listing, up to its end or, with its `code`, the refusal that cut it short. */
  async #pages(
    session: LiveIntent,
    scope: "conversation" | "core",
    kind: string,
    address: (record: RecordAnswer) => RecordContext | undefined,
  ): Promise<Omit<Listing, "ok"> & { readonly code?: string }> {
    const opened: Opened[] = [];
    const listed: string[] = [];
    const closed: Closed[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await this.#backend.listRecords(session, scope, kind, after);
      if (!answer.ok) {
        return { opened, listed, closed, code: answer.code };
      }
      for (const record of answer.body.records) {
        listed.push(record.id);
        const read = this.#open(record, address);
        if (read !== undefined) {
          opened.push(read);
        } else {
          const envelope = record.envelope === undefined ? undefined : decodeBase64url(record.envelope);
          // One byte stands for an envelope withheld: it opens as nothing, so what is kept of it reads as unavailable.
          closed.push({ record: record.id, version: record.version, envelope: envelope ?? new Uint8Array(1) });
        }
      }
      after = answer.body.next;
      if (after === undefined) {
        return { opened, listed, closed };
      }
    }
    return { opened, listed, closed, code: "too_many_pages" };
  }

  /** Puts the journal back, in the same step as the rest: the store's entries and days, without a thread an erasure took. */
  #putJournal(
    entries: readonly (RestoredJournalEntry & { readonly store: string })[],
    days: readonly Opened[],
    store: string,
    erasures: readonly { readonly value: Erasure }[],
    unreadErasures: boolean,
    listed: readonly string[] | undefined,
  ): { readonly entries: readonly RestoredJournalEntry[] } {
    const journal = journalToRestore(
      entries.filter((entry) => entry.store === store),
      days,
      store,
      erasures.map((erasure) => erasure.value.thread),
      unreadErasures,
    );
    // Every entry number the backend lists for this store, one that didn't open or was left out included: its record holds the number all the same.
    // A journal that wasn't read lists none, so the numbers carry on from the time, which no record of an earlier store can name.
    const highest = listed === undefined ? Date.now() : listed.reduce((top, record) => Math.max(top, journalSeqOf(store, record)), 0);
    this.#store.restoreJournal(journal.entries, journal.days, journal.erased, highest, journal.erasedDays);
    return journal;
  }

  /** The journal's records, entries and days; nothing of either when a read is refused, which is told in the log by its code and fails nothing else. */
  async #readJournal(session: LiveIntent): Promise<{ readonly entries: Listing; readonly days: Listing; readonly skipped: boolean }> {
    const none: Listing = { ok: true, opened: [], listed: [], closed: [] };
    const entries = await this.#read(session, "core", recordKinds.journalEntry, firstVersion(journalEntryContext));
    const days = entries.ok ? await this.#read(session, "core", recordKinds.journalDay, (record) => journalDayContext(record.id, record.version)) : entries;
    if (entries.ok && days.ok) {
      return { entries, days, skipped: false };
    }
    const refused = entries.ok ? days : entries;
    this.#log("history.journal_skipped", { code: refused.ok ? "" : refused.code });
    return { entries: none, days: none, skipped: true };
  }

  /** The journal's items and period summaries; nothing of either when a read is refused, which is told in the log by its code and fails nothing else. */
  async #readItems(session: LiveIntent): Promise<{ readonly items: Listing; readonly periods: Listing; readonly skipped: boolean }> {
    const none: Listing = { ok: true, opened: [], listed: [], closed: [] };
    const items = await this.#read(session, "core", recordKinds.journalItem, (record) => journalItemContext(record.id, record.version));
    const periods = items.ok
      ? await this.#read(session, "core", recordKinds.journalPeriod, (record) => journalPeriodContext(record.id, record.version))
      : items;
    if (items.ok && periods.ok) {
      return { items, periods, skipped: false };
    }
    const refused = items.ok ? periods : items;
    this.#log("history.journal_skipped", { code: refused.ok ? "" : refused.code });
    return { items: none, periods: none, skipped: true };
  }

  /** Puts the journal's items and summaries back, in the same step as the rest: the store's, without a thread an erasure took (`itemsToRestore`). */
  #putItems(
    read: { readonly items: Listing; readonly periods: Listing; readonly skipped: boolean },
    store: string,
    erasures: readonly { readonly value: Erasure }[],
    unreadErasures: boolean,
  ): void {
    const opened = read.items.opened.flatMap((each) => restoredItem(each));
    const restored = itemsToRestore(
      opened,
      read.periods.opened.flatMap((each) => restoredPeriod(each, store)),
      store,
      erasures.map((erasure) => erasure.value),
      unreadErasures,
    );
    // Every item number the backend lists for this store, one that didn't open or was left out included: its record holds the number all the same.
    // Items that weren't read list none, so the numbers carry on from the time, which no record of an earlier store can name.
    const highest = read.skipped ? Date.now() : read.items.listed.reduce((top, record) => Math.max(top, itemSeqOf(store, record)), 0);
    this.#store.restoreJournalItems(restored.items, restored.periods, restored.erased, highest);
  }

  /** A record's envelope opened as the address asked for (rule 32); one withheld, deleted, at a version not read back, or that doesn't open is left out. */
  #open(record: RecordAnswer, address: (record: RecordAnswer) => RecordContext | undefined): Opened | undefined {
    const ctx = address(record);
    if (record.envelope === undefined || ctx === undefined) {
      return undefined;
    }
    const envelope = decodeBase64url(record.envelope);
    if (envelope === undefined) {
      return undefined;
    }
    try {
      const payload: unknown = JSON.parse(new TextDecoder().decode(this.#keys.open(ctx, envelope)));
      return typeof payload === "object" && payload !== null
        ? { record: record.id, version: record.version, envelope, payload: payload as Record<string, unknown> }
        : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Whether `record` is a day's summary record of `store`: `<store>-s` and 16 hex characters, which say nothing of the day. */
function isJournalDayRecord(store: string, record: string): boolean {
  return record.startsWith(`${store}-s`) && /^[0-9a-f]{16}$/.test(record.slice(store.length + 2));
}

/** The number a journal item's record id names in `store`, or 0 for an id that is no such record. */
function itemSeqOf(store: string, record: string): number {
  const digits = record.startsWith(`${store}-i`) ? record.slice(store.length + 2) : "";
  return /^[1-9][0-9]{0,14}$/.test(digits) ? Number(digits) : 0;
}

/** The number a journal entry's record id names in `store`, or 0 for an id that is no such record. */
function journalSeqOf(store: string, record: string): number {
  const digits = record.startsWith(`${store}-j`) ? record.slice(store.length + 2) : "";
  return /^[1-9][0-9]{0,14}$/.test(digits) ? Number(digits) : 0;
}

/** A journal entry's record as the store takes it back, with the store that wrote it: `<store>-j<seq>`, an entry of this version that reads as one. */
function restoredJournalEntry(opened: Opened): (RestoredJournalEntry & { readonly store: string })[] {
  const { store, thread } = opened.payload;
  const digits = typeof store === "string" && opened.record.startsWith(`${store}-j`) ? opened.record.slice(store.length + 2) : "";
  if (
    typeof store !== "string" ||
    !/^[1-9][0-9]{0,14}$/.test(digits) ||
    opened.version !== 1 ||
    (thread !== undefined && !(typeof thread === "string" && isJournalThread(thread)))
  ) {
    return [];
  }
  const seq = Number(digits);
  const entry = readEntry(seq, opened.payload);
  if (entry === undefined) {
    return [];
  }
  const { record, version, envelope } = opened;
  return [{ store, seq, record, version, envelope, at: entry.at, day: entry.day, kind: entry.kind, ...(thread === undefined ? {} : { thread }) }];
}

/**
 * The journal to put back: the store's entries but those of a thread an erasure read back took, which are left out and have their deletes queued
 * again; and, when an erasure couldn't be read, every side-thread entry is left out and none is deleted, since nothing says which it took. A day's
 * summary goes back when its record names the store and the day its payload holds.
 */
function journalToRestore(
  entries: readonly (RestoredJournalEntry & { readonly store: string })[],
  days: readonly Opened[],
  store: string,
  erasedThreads: readonly string[],
  unreadErasures: boolean,
): {
  entries: RestoredJournalEntry[];
  days: RestoredJournalDay[];
  erased: { record: string; version: number }[];
  erasedDays: { record: string; version: number }[];
} {
  const erased = new Set(erasedThreads);
  const taken = entries.filter((entry) => entry.thread === undefined || !erased.has(entry.thread));
  const read = restoredJournalDays(days, store, entries);
  // A day may have more than one summary record at the backend (a delete that never arrived, then a newer summary): the newest stays, and the
  // others, which may have been made from an entry since erased, are deleted again.
  const newest = new Map<string, RestoredJournalDay>();
  for (const day of read) {
    const held = newest.get(day.day);
    if (
      held === undefined ||
      day.at > held.at ||
      (day.at === held.at && (day.version > held.version || (day.version === held.version && day.record > held.record)))
    ) {
      newest.set(day.day, day);
    }
  }
  const kept = new Set(newest.values());
  return {
    entries: taken.filter((entry) => entry.thread === undefined || !unreadErasures),
    erased: entries.filter((entry) => entry.thread !== undefined && erased.has(entry.thread)).map(({ record, version }) => ({ record, version })),
    days: [...kept],
    erasedDays: read.filter((day) => !kept.has(day)).map(({ record, version }) => ({ record, version })),
  };
}

/** The summaries that read back: a record naming the store and the day its payload holds, with words and a time. */
function restoredJournalDays(days: readonly Opened[], store: string, entries: readonly { readonly day: string; readonly seq: number }[]): RestoredJournalDay[] {
  return days.flatMap((opened) => {
    const { day, summary, at } = opened.payload;
    if (
      !isJournalDayRecord(store, opened.record) ||
      opened.payload.store !== store ||
      typeof day !== "string" ||
      !isJournalDay(day) ||
      typeof summary !== "string" ||
      !isCount(at)
    ) {
      return [];
    }
    // The newest entry the summary was made through is not in the payload: a restored day is summarized through every entry that came back.
    const through = entries.filter((entry) => entry.day === day).reduce((highest, entry) => Math.max(highest, entry.seq), 0);
    return [{ day, record: opened.record, version: opened.version, envelope: opened.envelope, through, at }];
  });
}

/** A journal item's record as the store takes it back, with the store that wrote it: `<store>-i<seq>`, an item that reads as the one its columns name. */
function restoredItem(opened: Opened): (RestoredItem & { readonly store: string })[] {
  const { store, thread, day, at, updatedAt } = opened.payload;
  const seq = typeof store === "string" ? itemSeqOf(store, opened.record) : 0;
  if (
    typeof store !== "string" ||
    seq === 0 ||
    typeof day !== "string" ||
    !isCount(at) ||
    !isCount(updatedAt) ||
    (thread !== undefined && !(typeof thread === "string" && isJournalThread(thread)))
  ) {
    return [];
  }
  const item = readItem(opened.payload, { seq, day, at, updatedAt });
  if (item === undefined) {
    return [];
  }
  // Every thread the item rests on, the one it was made in and those it was read from (a day's item names the day's), and what the clear columns say of it.
  const { threads: rested, ...columns } = restoredProvenance(item);
  const threads = [...new Set([...rested, ...threadsOf(thread, item.reads)])];
  const { record, version, envelope } = opened;
  return [
    {
      store,
      seq,
      record,
      version,
      envelope,
      day: item.day,
      at: item.at,
      updatedAt: item.updatedAt,
      group: countKeyOfSource(item.source),
      ...(threads.length === 0 ? {} : { threads }),
      ...columns,
    },
  ];
}

/** A period summary's record as the store takes it back: `<store>-p` and 16 hex characters, a kind and key that name a period, words and a time. */
function restoredPeriod(opened: Opened, store: string): RestoredPeriod[] {
  const { kind, key, at } = opened.payload;
  const named: PeriodKind | undefined = periodKinds.find((each) => each === kind);
  if (
    !opened.record.startsWith(`${store}-p`) ||
    !/^[0-9a-f]{16}$/.test(opened.record.slice(store.length + 2)) ||
    opened.payload.store !== store ||
    named === undefined ||
    typeof key !== "string" ||
    !isPeriodKey(named, key) ||
    !isCount(at) ||
    readPeriod(opened.payload, named, key, at) === undefined
  ) {
    return [];
  }
  return [{ kind: named, key, record: opened.record, version: opened.version, envelope: opened.envelope, at }];
}

/**
 * The items and summaries to put back: the store's items but those of a thread an erasure read back took, which are left out and have their deletes
 * queued again; when an erasure couldn't be read, every side-thread item is left out and none is deleted, since nothing says which it took. A
 * summary made no later than the erasure of a thread of an item it covers (the item's day within its span) may rest on what was erased: it is
 * left out and deleted again. Of the summaries of one period that remain the newest stays, and the others, which a newer one replaced, are deleted again.
 */
function itemsToRestore(
  items: readonly (RestoredItem & { readonly store: string })[],
  periods: readonly RestoredPeriod[],
  store: string,
  erasures: readonly Erasure[],
  unreadErasures: boolean,
): {
  items: RestoredItem[];
  periods: RestoredPeriod[];
  erased: { kind: string; record: string; version: number }[];
} {
  const erasedAt = new Map<string, number>();
  for (const erasure of erasures) {
    erasedAt.set(erasure.thread, Math.max(erasedAt.get(erasure.thread) ?? 0, erasure.at));
  }
  const mine = items.filter((item) => item.store === store);
  const takenAt = (item: RestoredItem) => Math.max(0, ...(item.threads ?? []).map((thread) => erasedAt.get(thread) ?? 0));
  const gone = mine.filter((item) => (item.threads ?? []).some((thread) => erasedAt.has(thread)));
  const mayRest = (period: RestoredPeriod) =>
    gone.some((item) => period.at <= takenAt(item) && keysCovering(item.day).some((each) => each.kind === period.kind && each.key === period.key));
  const newest = new Map<string, RestoredPeriod>();
  for (const period of periods.filter((each) => !mayRest(each))) {
    const name = `${period.kind}:${period.key}`;
    const held = newest.get(name);
    if (
      held === undefined ||
      period.at > held.at ||
      (period.at === held.at && (period.version > held.version || (period.version === held.version && period.record > held.record)))
    ) {
      newest.set(name, period);
    }
  }
  const kept = new Set(newest.values());
  return {
    items: mine
      .filter((item) => (item.threads ?? []).length === 0 || (!(item.threads ?? []).some((thread) => erasedAt.has(thread)) && !unreadErasures))
      .map(({ store: _, ...item }) => item),
    periods: [...kept],
    erased: [
      ...gone.map(({ record, version }) => ({ kind: recordKinds.journalItem, record, version })),
      ...periods.filter((period) => !kept.has(period)).map(({ record, version }) => ({ kind: recordKinds.journalPeriod, record, version })),
    ],
  };
}

/** The one written last, the first of those written at the same time. */
function newestOf<T extends { readonly at: number }>(written: readonly T[]): T | undefined {
  return written.reduce<T | undefined>((latest, each) => (latest === undefined || each.at > latest.at ? each : latest), undefined);
}

/** The address of a record written once, as a message is: only its first version is read back. */
function firstVersion(context: (record: string) => RecordContext): (record: RecordAnswer) => RecordContext | undefined {
  return (record) => (record.version === 1 ? context(record.id) : undefined);
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A message's record as the store takes it back, with the store that wrote it and the version the backend holds, which its delete follows. */
function restoredMessage(opened: Opened): (Restored<Committed> & { readonly store: string; readonly version: number })[] {
  const { payload } = opened;
  const { store, seq, at, from, text, clientMessageId, messageId, runId, cardId, thread } = payload;
  if (typeof store !== "string" || !isCount(seq) || !isCount(at) || typeof text !== "string" || text === "" || opened.record !== `${store}-${seq}`) {
    return [];
  }
  const run = typeof runId === "string" && ID.test(runId) ? { runId } : {};
  const side = typeof thread === "string" && ID.test(thread) ? { thread } : {};
  if (from === "person" && typeof clientMessageId === "string" && ID.test(clientMessageId)) {
    const card = typeof cardId === "string" && ID.test(cardId) ? { cardId } : {};
    const person: Committed<PersonRecord> = { from, seq, at, text, clientMessageId, ...run, ...card, ...side };
    return [{ ...opened, store, value: person }];
  }
  if (from === "sylo" && typeof messageId === "string" && ID.test(messageId)) {
    return [{ ...opened, store, value: { from, seq, at, text, messageId, ...run, ...side } }];
  }
  return [];
}

/**
 * Whether a message was taken out by one of `erasures`: it is in that erasure's thread and was committed before it. An erasure takes every
 * message of its thread and then the next seq (client protocol, rule 63), so one written in the thread since has a higher seq, and stays.
 */
function erasedBy(erasures: readonly Erasure[]): (message: Committed) => boolean {
  const latest = new Map<string, number>();
  const deleted = new Set<number>();
  for (const erasure of erasures) {
    const message = deletedMessage(erasure);
    if (message !== undefined) {
      // A message deleted for good (rules 643 to 648) never comes back, whether or not the backend had deleted it.
      deleted.add(message);
    } else {
      latest.set(erasure.thread, Math.max(latest.get(erasure.thread) ?? 0, erasure.seq));
    }
  }
  return (message) => deleted.has(message.seq) || (message.thread !== undefined && message.seq < (latest.get(message.thread) ?? 0));
}

/**
 * Whether a message may have been taken out by an erasure that couldn't be read, whose seq is `below` at most: it is in a side thread,
 * and was committed before it. The main thread has no erasure, and an erasure takes nothing committed after it.
 */
function olderInSideThread(below: number): (message: Committed) => boolean {
  return (message) => message.thread !== undefined && message.seq < below;
}

/** The seq an erasure's record id of `store` names, `<store>-e<seq>`, or 0 for any other record's. */
function erasureSeqOf(store: string, record: string): number {
  const seq = record.startsWith(`${store}-e`) ? record.slice(store.length + 2) : "";
  return /^[1-9][0-9]{0,14}$/.test(seq) ? Number(seq) : 0;
}

function restoredErasure(opened: Opened): (Restored<Erasure> & { readonly store: string })[] {
  const { store, seq, at, thread } = opened.payload;
  if (
    typeof store !== "string" ||
    !isCount(seq) ||
    !isCount(at) ||
    typeof thread !== "string" ||
    !(ID.test(thread) || deletedMessage({ thread }) !== undefined) ||
    opened.record !== `${store}-e${seq}`
  ) {
    return [];
  }
  return [{ ...opened, store, value: { seq, at, thread } }];
}

/** The note id a record id of `store` names, `<store>-n<id>`, or 0 for any other record's. */
function noteIdOf(store: string, record: string): number {
  const id = record.startsWith(`${store}-n`) ? record.slice(store.length + 2) : "";
  return /^[1-9][0-9]{0,14}$/.test(id) ? Number(id) : 0;
}

/**
 * A note's record as the store takes it back: the note, of either payload, or what is left of a removed one, which says when it went and
 * holds no words. The version is the one the backend answered, which the envelope opened under. `latest` is for choosing the store alone.
 */
function restoredNote(opened: Opened): (RestoredNote & { readonly store: string; readonly latest: number })[] {
  const { record, version, envelope } = opened;
  const { store, id, at, text, gone, rev, batch, changed } = opened.payload;
  if (typeof store !== "string" || !isCount(id) || id === 0 || record !== `${store}-n${id}`) {
    return [];
  }
  // A note sealed before notes had a version of their own was never changed.
  const common = { store, id, record, version, envelope, rev: isCount(rev) && rev > 0 ? rev : 1 };
  if (typeof text === "string" && isCount(at)) {
    // `latest` is when its store last wrote it, as far as the payload says: when it was kept, or when its words last changed.
    const latest = isCount(changed) ? Math.max(at, changed) : at;
    return [{ ...common, at, latest, ...(typeof batch === "string" && isNoteBatch(batch) ? { batch } : {}) }];
  }
  return text === undefined && isCount(gone) ? [{ ...common, at: isCount(at) ? at : gone, latest: gone, gone }] : [];
}

/** A page's record as the history reads it: the page as the store takes it back, or what is left of a removed one, which holds no word. */
type ListedPage = RestoredPage & { readonly store: string; readonly address?: string; readonly key?: string; readonly gone?: number };

/**
 * A page's record of either kind: a page this version reads (`readPage`), with its address, for choosing one page a subject; or what is
 * left of a removed page, which says when it went and holds no word. Anything else (another store's id under it, a payload no store would
 * keep) is left where it is.
 */
function restoredPage(opened: Opened): ListedPage[] {
  const { record, version, envelope, payload } = opened;
  const { store, id, rev, gone } = payload;
  if (typeof store !== "string" || typeof id !== "string" || !isPageId(id) || record !== `${store}-p${id}` || !isCount(rev) || rev === 0) {
    return [];
  }
  if (isCount(gone) && payload.article === undefined) {
    return [{ store, id, record, version, envelope, rev, at: gone, gone }];
  }
  const page = readPage(payload, id, rev);
  return page === undefined ? [] : [{ store, id, record, version, envelope, rev, at: page.at, address: page.address, key: pageKey(page) }];
}

/**
 * The pages of the store read back: one a subject and one an address, the one changed last (then the higher version, then the id), since
 * a store keeps no more and a second can only come from a record a device wrote. What is left of a removed page, and every other page for a subject that
 * has one, is `stale`: its delete is queued, so the backend keeps none of it, and a forgotten note's words can't wait there.
 */
/** A source's record read back: the source's id and versions in the clear, and the envelope as it is. A record that is not one is left out. */
function restoredSource(opened: Opened): RestoredSourceOf[] {
  const { record, version, envelope, payload } = opened;
  const { store, source, rev, at, state, deletedAt } = payload;
  if (typeof store !== "string" || typeof source !== "string" || !isSourceId(source) || record !== `${store}-s${source}`) {
    return [];
  }
  if (!isCount(rev) || rev === 0 || !isCount(at) || (state !== "kept" && state !== "deleted") || (state === "deleted") !== isCount(deletedAt)) {
    return [];
  }
  return [{ store, id: source, at, record, version, rev, state, ...(isCount(deletedAt) ? { deletedAt } : {}), envelope }];
}

type RestoredSourceOf = RestoredSource & { readonly store: string };

/** A body part's record read back: its source, which of how many and its words. A record that is not one is left out. */
function restoredBody(opened: Opened): RestoredBody[] {
  const { record, version, envelope, payload } = opened;
  const { store, source, part, parts, text } = payload;
  if (typeof store !== "string" || typeof source !== "string" || !isSourceId(source) || !isCount(part) || !isCount(parts) || typeof text !== "string") {
    return [];
  }
  if (part < 1 || parts < 1 || part > parts || record !== `${store}-b${source}${String(part).padStart(2, "0")}`) {
    return [];
  }
  return [{ store, source, part, parts, text, record, version, envelope }];
}

function pagesOf(listed: readonly ListedPage[]): { live: RestoredPage[]; stale: { record: string; version: number }[] } {
  const taken = new Set<string>();
  const live: RestoredPage[] = [];
  const stale: { record: string; version: number }[] = [];
  const order = [...listed].sort((one, other) => other.at - one.at || other.rev - one.rev || (one.id < other.id ? -1 : 1));
  for (const { id, at, record, version, rev, envelope, address, key } of order) {
    if (address === undefined || key === undefined || taken.has(`a ${address}`) || taken.has(`k ${key}`)) {
      stale.push({ record, version });
      continue;
    }
    taken.add(`a ${address}`).add(`k ${key}`);
    live.push({ id, at, record, version, rev, envelope });
  }
  return { live, stale };
}

const KEEPING_SUFFIX = "-keeping";
const BRIEF_SUFFIX = "-brief";
const AUTONOMY_SUFFIX = "-autonomy";
/** The most a record's own version is taken to be from a payload that can't be read: past it, the record's version stands for it. */
const MAX_UNREAD_REV = 2 ** 31;

/**
 * Every record of the setting a listing holds, `<store>-keeping`, as the store takes it back: its payload names no store, its record id
 * does. `at` is when it was set, for one that opens as a setting of this version; one that doesn't open, or opens as anything else, has
 * none, and goes back as it is under the version its payload names, or its record's when it names none: the store reads it as unavailable
 * at that version, and a set naming it writes the setting anew. A record of the kind under any other id is no store's setting.
 */
function listedKeeping(listing: Listing): (RestoredKeeping & { readonly store: string; readonly at: number | undefined })[] {
  return listedRecords(listing, KEEPING_SUFFIX, (payload, rev) => readKeeping(payload, rev)?.at);
}

/**
 * Every record a listing holds of a kind each store keeps one of (`<store><suffix>`: the setting, the brief, the autonomy level), as the store takes it back.
 * `writtenAt` reads when a payload was written at its own version, for one that reads as the kind; one that doesn't open, or reads as
 * anything else, has no `at` and goes back as it is under the version its payload names, or its record's when it names none.
 */
function listedRecords(
  listing: Listing,
  suffix: string,
  writtenAt: (payload: Record<string, unknown>, rev: number) => number | undefined,
): (RestoredKeeping & { readonly store: string; readonly at: number | undefined })[] {
  const storeOf = (record: string) => (record.endsWith(suffix) && record.length > suffix.length ? record.slice(0, -suffix.length) : undefined);
  const opened = listing.opened.flatMap(({ record, version, envelope, payload }) => {
    const store = storeOf(record);
    if (store === undefined) {
      return [];
    }
    const rev = isCount(payload.rev) && payload.rev > 0 && payload.rev <= MAX_UNREAD_REV ? payload.rev : undefined;
    return [{ record, version, rev: rev ?? version, envelope, store, at: rev === undefined ? undefined : writtenAt(payload, rev) }];
  });
  const closed = listing.closed.flatMap(({ record, version, envelope }) => {
    const store = storeOf(record);
    return store === undefined ? [] : [{ record, version, rev: version, envelope, store, at: undefined }];
  });
  return [...opened, ...closed];
}

const STICKERS_SUFFIX = "-stickers";

/**
 * Every sticker book a listing holds, `<store>-stickers`, as the store takes it back: with the book its payload reads as at its own
 * version, or none for one that doesn't open or doesn't read as a book of this version (padding and all: JSON reads the spaces as white
 * space). A record of the kind under any other id is no store's book.
 */
function listedStickers(listing: Listing): RestoredStickers[] {
  const isBook = (record: string) => record.endsWith(STICKERS_SUFFIX) && record.length > STICKERS_SUFFIX.length;
  const opened = listing.opened.flatMap(({ record, version, envelope, payload }) => {
    if (!isBook(record)) {
      return [];
    }
    const rev = isCount(payload.rev) && payload.rev > 0 && payload.rev <= MAX_UNREAD_REV ? payload.rev : version;
    const book = readBook(payload, rev);
    return [{ record, version, rev, envelope, ...(book === undefined ? {} : { book }) }];
  });
  const closed = listing.closed.flatMap(({ record, version, envelope }) => (isBook(record) ? [{ record, version, rev: version, envelope }] : []));
  return [...opened, ...closed];
}

const TODOS_SUFFIX = "-todos";

/**
 * Every to-do list a listing holds, `<store>-todos`, as the store takes it back: with the list its payload reads as at its own version, or
 * none for one that doesn't open or doesn't read as a list of this version (padding and all: JSON reads the spaces as white space). A record
 * of the kind under any other id is no store's list.
 */
function listedTodos(listing: Listing): RestoredTodos[] {
  const isList = (record: string) => record.endsWith(TODOS_SUFFIX) && record.length > TODOS_SUFFIX.length;
  const opened = listing.opened.flatMap(({ record, version, envelope, payload }) => {
    if (!isList(record)) {
      return [];
    }
    const rev = isCount(payload.rev) && payload.rev > 0 && payload.rev <= MAX_UNREAD_REV ? payload.rev : version;
    const list = readList(payload, rev);
    return [{ record, version, rev, envelope, ...(list === undefined ? {} : { list }) }];
  });
  const closed = listing.closed.flatMap(({ record, version, envelope }) => (isList(record) ? [{ record, version, rev: version, envelope }] : []));
  return [...opened, ...closed];
}

/** Of such records, the one to put back: the last that can't be read, or else the one written last. */
function lastWritten<T extends { readonly at: number | undefined }>(listed: readonly T[]): T | undefined {
  return listed.findLast((each) => each.at === undefined) ?? newestOf(listed.flatMap((each) => (each.at === undefined ? [] : [{ ...each, at: each.at }])));
}

// The sync sends it as a profile frame, so it comes back only as one could carry it.
function restoredProfile(opened: Opened): RestoredProfile[] {
  const { name, character, personName, words, at } = opened.payload;
  if (
    !syloProfileFrameSchema.safeParse({
      type: "profile",
      name,
      character,
      ...(personName === undefined ? {} : { personName }),
      ...(words === undefined ? {} : { words }),
      at,
    }).success
  ) {
    return [];
  }
  return [{ record: opened.record, version: opened.version, envelope: opened.envelope }];
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
