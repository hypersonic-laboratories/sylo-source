// The whole account as one archive, made on this device: every kind the backend keeps listed a page at a time (record-map.ts), each record
// opened with this device's keys, and the files written into the archive as they are read. Nothing of the account is held whole: the messages
// go into `data/messages.jsonl` as they come, and the conversation files are then written in reading order from that very entry, read back
// a message at a time, so only an index of where each message lies stays in memory. The small kinds (notes, at most a few thousand; pages
// of Mepedia, at most two thousand; the profile, the setting, the sticker book, the connections) are held while they are read.
//
// Left out, always: every message an erasure took or may have taken (erasures.ts), a removed note's or page's remains, a record this device
// can't open, and everything a connection holds beside its label. Keys, recovery wraps, deposits and intents are never read at all.
import { t } from "@lingui/core/macro";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { BookFor, Detail } from "@sylo/protocol/client/details";
import { periodKinds } from "@sylo/protocol/client/journal-items";
import { stickerFor } from "@sylo/protocol/client/stickers";
import { unnamedSylo } from "../../i18n/words.ts";
import { PACK_NAMES, wordsFor } from "../stickers/words.ts";
import { type ExportDocuments, placeBody } from "./documents.ts";
import { ErasureFilter, type SessionErasures } from "./erasures.ts";
import type {
  ExportAutonomy,
  ExportBodyPart,
  ExportBrief,
  ExportConnection,
  ExportErasure,
  ExportJournalDay,
  ExportJournalEntry,
  ExportJournalItem,
  ExportJournalPeriod,
  ExportKeeping,
  ExportMessage,
  ExportNote,
  ExportPage,
  ExportProfile,
  ExportSource,
  ExportStickers,
  ExportTodos,
} from "./payloads.ts";
import {
  jsonOf,
  readAutonomyLevel,
  readBrief,
  readConnection,
  readErasure,
  readJournalDay,
  readJournalEntry,
  readJournalItem,
  readJournalPeriod,
  readKeeping,
  readMessage,
  readNote,
  readPage,
  readProfile,
  readSource,
  readSourceBody,
  readStickers,
  readTodos,
  withNames,
} from "./payloads.ts";
import { RECORD_MAP } from "./record-map.ts";
import type { ExportRecords, ListedDevice, ListedRecord } from "./records.ts";
import type { ExportShown } from "./shown.ts";
import {
  conversationFile,
  conversationHead,
  isoOf,
  type LogLine,
  messageBlock,
  notesInOrder,
  notesMarkdown,
  pageMarkdown,
  type ReadmeSticker,
  readme,
  unlockLogMarkdown,
} from "./writing.ts";
import type { ZipWriter } from "./zip.ts";

/** The archive's format, and the version of its shape. */
export const EXPORT_FORMAT = "sylo-export";
export const EXPORT_VERSION = 1;
/** A kind with more pages than this is refused: the backend is answering pages without end. */
const MAX_PAGES = 100_000;

/** How far an export has got: records read from the backend so far, of about how many, then messages written into their files. */
export interface ExportProgress {
  readonly phase: "reading" | "writing";
  readonly records: number;
  readonly about?: number;
  /** Messages written into the conversation files, of `kept`. */
  readonly written: number;
  readonly kept: number;
}

/** Thrown when the person cancels: nothing of the file is to be kept. */
export class ExportCancelled extends Error {
  override readonly name = "ExportCancelled";
}

/** Thrown when reading or writing failed part-way: how far it got, and nothing of the file is to be kept. */
export class ExportFailed extends Error {
  override readonly name = "ExportFailed";
  readonly reached: ExportProgress;

  constructor(reached: ExportProgress, options: ErrorOptions) {
    super(`the export failed after ${reached.records} records`, options);
    this.reached = reached;
  }
}

/** What the archive holds, as the manifest counts it. */
export interface ExportCounts {
  readonly messages: number;
  readonly sideChats: number;
  readonly earlierStarts: number;
  /** The notes `notes.md` lists: your Sylo's current start's. */
  readonly notes: number;
  /** The notes of earlier starts, in `data/notes.jsonl` only. */
  readonly earlierNotes: number;
  /** The pages of Mepedia `pages/` holds: your Sylo's current start's. */
  readonly pages: number;
  /** The pages of earlier starts, in `data/pages.jsonl` only. */
  readonly earlierPages: number;
  /** The sources of facts `data/sources.jsonl` holds, of every start. */
  readonly sources: number;
  /** The pasted imports `imports/` holds the words of, whole. */
  readonly importBodies: number;
  readonly connections: number;
  readonly devices: number;
  readonly logEntries: number;
  /** Messages left out because an erasure took them, or may have. */
  readonly erasedLeftOut: number;
  /** Erasures this device couldn't read: every older side-chat message of their store is left out. */
  readonly unreadErasures: number;
  /** Records listed that didn't open with this device's keys, or didn't read as their kind. */
  readonly unopened: number;
  /** The documents your Sylo wrote that `documents/` holds, and those it listed whose words could not be read (so they are in `data/documents.jsonl` only). */
  readonly documents: number;
  readonly unreadDocuments: number;
  /** The pictures of pages that `pictures/` holds. */
  readonly pictures: number;
}

export interface AssembleInput {
  readonly records: ExportRecords;
  readonly zip: ZipWriter;
  readonly now: number;
  /** The device this is made on: its id (base64url), its platform, and how the README names it. */
  readonly madeOn: { readonly id: string; readonly platform: string; readonly words: string };
  /** The account's id, base64url. */
  readonly account?: string;
  /** The devices the backend lists, or why they weren't read. */
  readonly devices?: readonly ListedDevice[] | string;
  /** The Unlock Log's entries, newest first, or why this device can't give them. */
  readonly unlockLog?: readonly LogLine[] | string;
  readonly shown?: ExportShown;
  /** The documents your Sylo wrote, read whole from its connection (core/export/documents.ts); absent when this device isn't connected to it. */
  readonly documents?: ExportDocuments;
  /**
   * What your Sylo shows this device as the archive is about to be finished: a side chat erased while the export ran (on this device or
   * another) fails it, as its words may already be written.
   */
  readonly latest?: () => ExportShown | undefined;
  /** About how many records there are to read, where the backend says. */
  readonly about?: number;
  readonly progress?: (progress: ExportProgress) => void;
  readonly cancelled?: () => boolean;
}

/** Where a kept message lies in `data/messages.jsonl`, and what orders it: no words. */
interface Placed {
  readonly group: number;
  readonly seq: number;
  readonly offset: number;
  readonly length: number;
}

interface Group {
  readonly store: string;
  readonly thread: string | undefined;
  readonly placed: Placed[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const lines = (values: readonly unknown[]): Uint8Array => encoder.encode(values.map((value) => `${JSON.stringify(value)}\n`).join(""));

/** Writes the archive; resolves with what it holds once it is whole, or throws `ExportCancelled` or `ExportFailed`. */
export async function assemble(input: AssembleInput): Promise<ExportCounts> {
  const assembly = new Assembly(input);
  try {
    return await assembly.run();
  } catch (error) {
    if (error instanceof ExportCancelled) {
      throw error;
    }
    throw new ExportFailed(assembly.progress(), { cause: error });
  }
}

class Assembly {
  readonly #input: AssembleInput;
  #records = 0;
  #written = 0;
  #kept = 0;
  #phase: ExportProgress["phase"] = "reading";
  #unopened = 0;
  #erasedOut = 0;
  /** When each store last wrote, by what the export read of it: the newest is your Sylo's now. */
  readonly #latest = new Map<string, number>();
  readonly #groups: Group[] = [];
  readonly #groupOf = new Map<string, number>();

  constructor(input: AssembleInput) {
    this.#input = input;
  }

  progress(): ExportProgress {
    const about = this.#input.about;
    return { phase: this.#phase, records: this.#records, ...(about === undefined ? {} : { about }), written: this.#written, kept: this.#kept };
  }

  async run(): Promise<ExportCounts> {
    const { zip, now, madeOn } = this.#input;
    this.#tell();
    historyCheck(this.#input.shown);
    const erasures = await this.#erasures();
    await this.#messages(erasures);
    const notes = await this.#each("core", "note", readNote);
    const pages = await this.#each("core", "page", readPage);
    const profiles = await this.#each("core", "profile", readProfile);
    const keepings = await this.#each("core", "keeping", readKeeping);
    const briefs = await this.#each("core", "brief", readBrief);
    const levels = await this.#each("core", "autonomy", readAutonomyLevel);
    const books = await this.#each("core", "stickers", readStickers);
    // An entry of a thread an erasure took, or may have taken, is left out as its messages are (client protocol, rule 323).
    const journal = {
      entries: (await this.#each("core", "journal-entry", readJournalEntry)).filter((entry) => erasures.keepsEntry(entry.thread)),
      days: await this.#each("core", "journal-day", readJournalDay),
      // An item of an erased thread is left out the same way; the periods are the person's summaries and go as they were kept.
      items: (await this.#each("core", "journal-item", readJournalItem)).filter((item) => item.threads.every((thread) => erasures.keepsEntry(thread))),
      periods: await this.#each("core", "journal-period", readJournalPeriod),
    };
    const lists = await this.#each("core", "todos", readTodos);
    const sources = (await this.#each("core", "source", readSource)).filter((source): source is ExportSource => "kind" in source);
    const bodies = await this.#each("core", "source-body", readSourceBody);
    const connections = await this.#each("connectors", "connection", (record, _payload, plaintext) => readConnection(record, plaintext));
    const kept = withNames(
      notes.filter((note): note is ExportNote => "text" in note),
      profiles,
      "text",
    );
    for (const note of notes) {
      this.#saw(note.store, "removed" in note ? note.removed : Math.max(note.at, note.changed ?? 0));
    }
    const keptPages = withNames(
      pages.filter((page): page is ExportPage => "article" in page),
      profiles,
      "article",
    );
    for (const page of pages) {
      this.#saw(page.store, "removed" in page ? page.removed : page.at);
    }
    for (const source of sources) {
      this.#saw(source.store, Math.max(source.at, source.deletedAt ?? 0));
    }
    const current = this.#newestStore();
    const name = nameOf(profiles, current);
    this.#phase = "writing";
    this.#tell();
    const conversations = await this.#conversations(current, name);
    this.#tell();
    const currentNotes = notesInOrder(kept.filter((note) => note.store === current));
    await zip.add("notes.md", encoder.encode(notesMarkdown(currentNotes, now)));
    const currentPages = pagesOf(keptPages, current);
    for (const page of currentPages) {
      await zip.add(`pages/${page.address}.md`, encoder.encode(pageMarkdown(page)));
    }
    await zip.add("data/pages.jsonl", lines(keptPages.map((page) => pageLine(page, current))));
    const imported = await this.#imports(sources, bodies, erasures, current);
    await this.#data(kept, current, { profiles, keepings, briefs, levels, books, journal, lists }, connections);
    const documents = await this.#documents();
    const pictures = await this.#pictures();
    const logEntries = await this.#unlockLog();
    const devices = await this.#devices();
    await zip.add("README.md", encoder.encode(readme({ now, device: madeOn.words, name, stickers: readmeStickers(books, current) })));
    await zip.add("internal/record-map.json", encoder.encode(`${JSON.stringify(RECORD_MAP, null, 2)}\n`));
    const counts: ExportCounts = {
      messages: this.#kept,
      sideChats: conversations.sideChats,
      earlierStarts: conversations.earlier,
      notes: currentNotes.length,
      earlierNotes: kept.length - currentNotes.length,
      pages: currentPages.length,
      earlierPages: keptPages.length - currentPages.length,
      sources: sources.length,
      importBodies: imported,
      connections: connections.length,
      devices,
      logEntries,
      erasedLeftOut: this.#erasedOut,
      unreadErasures: erasures.unreadCount,
      unopened: this.#unopened,
      documents: documents.written,
      unreadDocuments: documents.unread,
      pictures,
    };
    await zip.add("manifest.json", encoder.encode(`${JSON.stringify(this.#manifest(counts), null, 2)}\n`));
    await this.#recheck();
    await zip.finish();
    return counts;
  }

  /** Every erasure the backend lists: those that read as erasures, and the ids of the rest, which name only their seq. */
  async #erasures(): Promise<ErasureFilter> {
    const { read, unread } = await this.#listErasures(true);
    for (const erasure of read) {
      this.#saw(erasure.store, erasure.at);
    }
    const { shown } = this.#input;
    return new ErasureFilter(read, unread, shown === undefined ? undefined : sessionOf(shown));
  }

  async #listErasures(counted: boolean): Promise<{ readonly read: ExportErasure[]; readonly unread: string[] }> {
    const read: ExportErasure[] = [];
    const unread: string[] = [];
    await this.#list(
      "conversation",
      "erasure",
      (record) => {
        const erasure = counted
          ? this.#open("conversation", "erasure", record, readErasure)
          : this.#openQuietly("conversation", "erasure", record, readErasure);
        if (erasure === undefined) {
          unread.push(record.id);
        } else {
          read.push(erasure);
        }
      },
      counted,
    );
    return { read, unread };
  }

  /**
   * Before the archive is finished: the erasures listed again, and what the session shows now. A side chat erased while the export ran
   * may have had its words written already, so any message the file holds that they now leave out fails the export, and nothing is kept.
   */
  async #recheck(): Promise<void> {
    this.#check();
    const latest = this.#input.latest?.() ?? this.#input.shown;
    historyCheck(latest);
    const { read, unread } = await this.#listErasures(false);
    const now = new ErasureFilter(read, unread, latest === undefined ? undefined : sessionOf(latest));
    for (const group of this.#groups) {
      if (group.placed.some(({ seq }) => !now.keeps({ store: group.store, seq, ...(group.thread === undefined ? {} : { thread: group.thread }) }))) {
        throw new ErasedWhilePacking("a side chat was erased while the export ran");
      }
    }
  }

  /** Every message the backend lists, those the erasures leave written into `data/messages.jsonl` as they come, and placed for their files. */
  async #messages(erasures: ErasureFilter): Promise<void> {
    const entry = await this.#input.zip.begin("data/messages.jsonl");
    await this.#list("conversation", "message", async (record) => {
      // a message is written once: only its first version is ever its words (as your Sylo's read-back takes it)
      const message = record.version === 1 ? this.#open("conversation", "message", record, readMessage) : this.#unread();
      if (message === undefined) {
        return;
      }
      this.#saw(message.store, message.at);
      if (!erasures.keeps(message)) {
        this.#erasedOut += 1;
        return;
      }
      const line = encoder.encode(`${JSON.stringify(messageLine(message))}\n`);
      this.#place(message, entry.position, line.length);
      await entry.write(line);
    });
    await entry.end();
  }

  /** Every record of a small kind, read: held while the export runs (a person's notes are a few thousand at most). */
  async #each<T>(scope: string, kind: string, read: (record: string, payload: Record<string, unknown>, plaintext: Uint8Array) => T | undefined): Promise<T[]> {
    const all: T[] = [];
    await this.#list(scope, kind, (record) => {
      const value = this.#open(scope, kind, record, read);
      if (value !== undefined) {
        all.push(value);
      }
    });
    return all;
  }

  /** Lists every page of a kind, handing on each record; checks for a cancel between pages. */
  async #list(scope: string, kind: string, each: (record: ListedRecord) => void | Promise<void>, counted = true): Promise<void> {
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      this.#check();
      const listed = await this.#input.records.list(scope, kind, after);
      for (const record of listed.records) {
        this.#records += counted ? 1 : 0;
        await each(record);
      }
      if (counted) {
        this.#tell();
      }
      if (listed.next === undefined || listed.records.length === 0) {
        return;
      }
      if (after !== undefined && listed.next <= after) {
        throw new Error("list_records went back");
      }
      after = listed.next;
    }
    throw new Error("list_records answered pages without end");
  }

  /** A record opened at the address asked for, and read as its kind; undefined, and counted, when it doesn't open or read. */
  #open<T>(
    scope: string,
    kind: string,
    record: ListedRecord,
    read: (record: string, payload: Record<string, unknown>, plaintext: Uint8Array) => T | undefined,
  ): T | undefined {
    const envelope = record.envelope === undefined ? undefined : decodeBase64url(record.envelope);
    const ctx = { use: "record", scope, kind, id: record.id, version: record.version };
    const plaintext = envelope === undefined ? undefined : this.#input.records.open(scope, ctx, envelope);
    const payload = plaintext === undefined ? undefined : jsonOf(plaintext);
    const value = plaintext === undefined || payload === undefined ? undefined : read(record.id, payload, plaintext);
    // the opened bytes go once read: what was kept of them is in `value`, and what wasn't (a connection's tokens) isn't left behind here
    plaintext?.fill(0);
    return value ?? this.#unread();
  }

  /** As `#open`, for a second read of what was read and counted once. */
  #openQuietly<T>(
    scope: string,
    kind: string,
    record: ListedRecord,
    read: (record: string, payload: Record<string, unknown>, plaintext: Uint8Array) => T | undefined,
  ): T | undefined {
    const unopened = this.#unopened;
    const value = this.#open(scope, kind, record, read);
    this.#unopened = unopened;
    return value;
  }

  #unread(): undefined {
    this.#unopened += 1;
    return undefined;
  }

  #saw(store: string, at: number): void {
    this.#latest.set(store, Math.max(this.#latest.get(store) ?? 0, at));
  }

  #place(message: ExportMessage, offset: number, length: number): void {
    const key = `${message.store}\u0000${message.thread ?? ""}`;
    let group = this.#groupOf.get(key);
    if (group === undefined) {
      group = this.#groups.length;
      this.#groups.push({ store: message.store, thread: message.thread, placed: [] });
      this.#groupOf.set(key, group);
    }
    this.#groups[group]?.placed.push({ group, seq: message.seq, offset, length });
    this.#kept += 1;
  }

  /** The store written last: your Sylo's now. An older store is what it kept before its storage started over. */
  #newestStore(): string | undefined {
    let newest: { store: string; at: number } | undefined;
    for (const [store, at] of this.#latest) {
      if (newest === undefined || at > newest.at) {
        newest = { store, at };
      }
    }
    return newest?.store;
  }

  /** Each thread's file, in reading order, read back from `data/messages.jsonl` a message at a time. */
  async #conversations(current: string | undefined, name: string): Promise<{ readonly sideChats: number; readonly earlier: number }> {
    const stores = [...new Set(this.#groups.map((group) => group.store))].sort(
      (a, b) => Number(b === current) - Number(a === current) || (this.#latest.get(b) ?? 0) - (this.#latest.get(a) ?? 0),
    );
    const groups = [...this.#groups].sort((a, b) => {
      const byStore = stores.indexOf(a.store) - stores.indexOf(b.store);
      const main = Number(a.thread !== undefined) - Number(b.thread !== undefined);
      return byStore || main || firstSeq(a) - firstSeq(b);
    });
    let sideChats = 0;
    for (const group of groups) {
      const earlier = group.store === current ? 0 : stores.indexOf(group.store) + (current === undefined || !stores.includes(current) ? 1 : 0);
      if (group.thread !== undefined && earlier === 0) {
        sideChats += 1;
      }
      await this.#conversation(group, earlier, name);
    }
    return { sideChats, earlier: stores.filter((store) => store !== current).length };
  }

  async #conversation(group: Group, earlier: number, name: string): Promise<void> {
    const { zip, shown } = this.#input;
    const title = group.thread === undefined || earlier !== 0 ? undefined : shown?.titles.get(group.thread);
    const entry = await zip.begin(conversationFile(group.thread, title, earlier));
    await entry.write(encoder.encode(conversationHead({ thread: group.thread, title, name, earlier })));
    const placed = [...group.placed].sort((a, b) => a.seq - b.seq);
    for (const [index, each] of placed.entries()) {
      if (index % 100 === 0) {
        this.#check();
        this.#tell();
      }
      const line: unknown = JSON.parse(decoder.decode(await zip.read(each.offset, each.length)));
      const message = line as { readonly from: "person" | "sylo"; readonly at: string; readonly text: string; readonly seq: number };
      // reactions are your Sylo's now, by seq: only its current store's messages carry them
      const reacted = earlier === 0 ? shown?.reactions.get(message.seq) : undefined;
      await entry.write(encoder.encode(messageBlock({ from: message.from, at: Date.parse(message.at), text: message.text, name, ...reacted })));
      this.#written += 1;
    }
    await entry.end();
  }

  /**
   * The sources of the facts, one line each in `data/sources.jsonl`, and the words pasted for an import that kept them, each in a file of its
   * own under `imports/`. A body goes only when its source reads as `kept` with a body and every part of it is here: the backend may still list
   * the parts of a body the person deleted, and half a body would pass for the whole. A source of a side chat an erasure took has no anchor in
   * the file, as its journal entries have none (client protocol, rule 323). Returns how many bodies went.
   */
  async #imports(sources: readonly ExportSource[], bodies: readonly ExportBodyPart[], erasures: ErasureFilter, current: string | undefined): Promise<number> {
    const { zip } = this.#input;
    const parts = new Map<string, ExportBodyPart[]>();
    for (const part of bodies) {
      const key = bodyKey(part);
      parts.set(key, [...(parts.get(key) ?? []), part]);
    }
    const named = new Set<string>();
    const out: Record<string, unknown>[] = [];
    let written = 0;
    for (const source of [...sources].sort((one, other) => one.at - other.at || (one.source < other.source ? -1 : 1))) {
      const text = source.hasBody ? wholeBody(parts.get(bodyKey(source)) ?? []) : undefined;
      if (source.hasBody && text === undefined) {
        this.#unread();
      }
      let body: string | undefined;
      if (text !== undefined) {
        body = importPath(source, named);
        await zip.add(body, encoder.encode(text));
        written += 1;
      }
      out.push(sourceLine(source, current, body, erasures));
    }
    await zip.add("data/sources.jsonl", lines(out));
    return written;
  }

  async #data(
    notes: readonly ExportNote[],
    current: string | undefined,
    {
      profiles,
      keepings,
      briefs,
      levels,
      books,
      journal,
      lists,
    }: {
      readonly profiles: readonly ExportProfile[];
      readonly keepings: readonly ExportKeeping[];
      readonly briefs: readonly ExportBrief[];
      readonly levels: readonly ExportAutonomy[];
      readonly books: readonly ExportStickers[];
      readonly journal: {
        readonly entries: readonly ExportJournalEntry[];
        readonly days: readonly ExportJournalDay[];
        readonly items: readonly ExportJournalItem[];
        readonly periods: readonly ExportJournalPeriod[];
      };
      readonly lists: readonly ExportTodos[];
    },
    connections: readonly ExportConnection[],
  ): Promise<void> {
    const { zip, shown } = this.#input;
    await zip.add("data/notes.jsonl", lines(notes.map((note) => noteLine(note, current))));
    await zip.add(
      "data/profile.jsonl",
      lines(
        profiles.map(({ store, name, character, personName, words, details, people, at }) => ({
          store,
          current: store === current,
          name,
          character,
          ...(personName === undefined ? {} : { personName }),
          ...(words === undefined ? {} : { words }),
          ...(details === undefined ? {} : { details: details.map(detailLine) }),
          ...(people === undefined ? {} : { people: people.map(personLine) }),
          at: isoOf(at),
        })),
      ),
    );
    await zip.add("data/keeping.jsonl", lines(keepings.map(({ store, remember, say, leaveOut, at }) => ({ store, remember, say, leaveOut, at: isoOf(at) }))));
    await zip.add("data/brief.jsonl", lines(briefs.map(briefLine)));
    await zip.add("data/autonomy.jsonl", lines(levels.map(({ store, level, at }) => ({ store, level, at: isoOf(at) }))));
    await zip.add("data/stickers.jsonl", lines(books.flatMap((book) => stickerLines(book, current))));
    await zip.add("data/journal.jsonl", lines(journalLines(journal, current)));
    await zip.add("data/todos.jsonl", lines(lists.flatMap((list) => todoLines(list, current))));
    await zip.add(
      "data/connections.jsonl",
      lines(connections.map(({ provider, label, level, lapsed, connectedAt }) => ({ provider, label, level, lapsed, connectedAt: isoOf(connectedAt) }))),
    );
    if (shown !== undefined) {
      await zip.add(
        "data/routines.jsonl",
        lines((shown.routines ?? []).map((routine) => ({ ...routine, ...(routine.next === undefined ? {} : { next: isoOf(routine.next) }) }))),
      );
      await zip.add("data/runs.jsonl", lines(shown.runs.map((run) => ({ ...run, startedAt: isoOf(run.startedAt) }))));
    }
  }

  /**
   * The documents your Sylo wrote, one Markdown file each, and the pictures it made, one WebP each under `pictures/`; a line each in `data/documents.jsonl`.
   * A body that can't be read (or a picture's that isn't WebP bytes) is a line with no file.
   */
  async #documents(): Promise<{ written: number; unread: number }> {
    const { zip, documents } = this.#input;
    if (documents === undefined) {
      return { written: 0, unread: 0 };
    }
    const refs = await documents.list();
    const placed: Record<string, unknown>[] = [];
    let written = 0;
    for (const ref of refs) {
      this.#check();
      const text = await documents.body(ref.id);
      const made = ref.kind === "picture";
      const { file, bytes } = placeBody(ref, text);
      if (bytes !== undefined) {
        await zip.add(file, bytes);
        written += 1;
      }
      placed.push({
        id: ref.id,
        // a picture says so, and its size is its excerpt; a document's line is as it was
        ...(made ? { kind: ref.kind, size: ref.excerpt } : {}),
        title: ref.title,
        version: ref.version,
        state: ref.state,
        kept: ref.kept,
        bytes: ref.bytes,
        at: ref.at,
        changedAt: ref.changedAt,
        ...(ref.runId === undefined ? {} : { runId: ref.runId }),
        ...(ref.thread === undefined ? {} : { thread: ref.thread }),
        ...(bytes === undefined ? {} : { file }),
      });
    }
    await zip.add("data/documents.jsonl", lines(placed));
    return { written, unread: refs.length - written };
  }

  /** The pictures the person gave their pages (rules 618 to 632), one JPEG each and a line each in `data/pictures.jsonl`; none at all when this device shows none. */
  async #pictures(): Promise<number> {
    const { zip, shown } = this.#input;
    if (shown?.pictures === undefined) {
      return 0;
    }
    const placed: Record<string, unknown>[] = [];
    for (const [key, data] of [...shown.pictures].sort(([one], [other]) => (one < other ? -1 : 1))) {
      this.#check();
      const bytes = decodeBase64url(data);
      if (bytes === undefined) {
        continue;
      }
      const file = `pictures/${key}.jpg`;
      await zip.add(file, bytes);
      placed.push({ key, page: pictureOwner(key), bytes: bytes.length, file });
    }
    await zip.add("data/pictures.jsonl", lines(placed));
    return placed.length;
  }

  async #unlockLog(): Promise<number> {
    const { zip, unlockLog, now } = this.#input;
    const log = unlockLog ?? t`This device couldn't read your Unlock Log.`;
    await zip.add("unlock-log.md", encoder.encode(unlockLogMarkdown(log, now)));
    const entries = typeof log === "string" ? [] : log;
    await zip.add("data/unlock-log.jsonl", lines(entries.map((entry) => ({ ...entry, at: isoOf(entry.at) }))));
    return entries.length;
  }

  async #devices(): Promise<number> {
    const { zip, devices, madeOn } = this.#input;
    const listed = typeof devices === "object" ? devices : [];
    await zip.add(
      "data/devices.jsonl",
      lines(
        listed.map(({ device, platform, at, listed: onAccount }) => ({ device, platform, registered: isoOf(at), onAccount, thisDevice: device === madeOn.id })),
      ),
    );
    return listed.length;
  }

  #manifest(counts: ExportCounts): Record<string, unknown> {
    const { now, madeOn, account, devices, unlockLog, shown } = this.#input;
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      made: isoOf(now),
      device: { id: madeOn.id, platform: madeOn.platform },
      ...(account === undefined ? {} : { account }),
      counts,
      unread: {
        ...(typeof devices === "string" ? { devices } : {}),
        ...(typeof unlockLog === "string" ? { unlockLog } : {}),
        ...(shown === undefined ? { shown: "Not connected to your Sylo: no titles, reactions, routines, runs, documents or pictures." } : {}),
      },
    };
  }

  #check(): void {
    if (this.#input.cancelled?.() === true) {
      throw new ExportCancelled("cancelled");
    }
  }

  #tell(): void {
    this.#input.progress?.(this.progress());
  }
}

/** What the session shows of erasures, as the filter takes it. */
/** What a picture's key names, for a program reading `data/pictures.jsonl`: the person's own page, their Sylo's, or the page of that id. */
function pictureOwner(key: string): string {
  const named: Record<string, string> = { you: "your own page", sylo: "your Sylo's page" };
  return named[key] ?? key;
}

function sessionOf(shown: ExportShown): SessionErasures {
  return { erasing: shown.erasing, erased: shown.erased, ...(shown.erasures === undefined ? {} : { erasures: shown.erasures }) };
}

/**
 * While the history lags, what the backend holds may lack the newest erasures (client protocol, rule 68): an erased side chat would come
 * back in the file. Before this device has heard your Sylo's sync at all, it can't know whether it lags. Without a session (the sample
 * build) there is nothing to ask.
 */
function historyCheck(shown: ExportShown | undefined): void {
  if (shown?.historyLagging === true) {
    throw new HistoryLagging("your Sylo's history lags");
  }
  if (shown?.historyKnown === false) {
    throw new HistoryUnknown("this device hasn't heard from your Sylo yet");
  }
}

/** This device hasn't heard your Sylo's sync since the app started: whether its history lags is unknown. */
export class HistoryUnknown extends Error {
  override readonly name = "HistoryUnknown";
}

/** One detail as `data/profile.jsonl` says it: the value and label as given, who it is kept for when not the person (the `id` of a person in `people`), whether it is the primary of its type, and when it last changed. */
function detailLine({ id, type, value, label, primary, at, for: person }: Detail) {
  return {
    id,
    type,
    value,
    ...(label === undefined ? {} : { label }),
    ...(person === undefined ? {} : { for: person }),
    ...(primary === true ? { primary: true } : {}),
    at: isoOf(at),
  };
}

/** One person they book for as `data/profile.jsonl` says it: the `id` their details name in `for`, their name, who they are to the person, their Mepedia page, and when they were made. */
function personLine({ id, name, relation, page, at }: BookFor) {
  return { id, name, ...(relation === undefined ? {} : { relation }), ...(page === undefined ? {} : { page }), at: isoOf(at) };
}

/** A side chat was erased while the export ran: words the file already holds may be what it took. */
export class ErasedWhilePacking extends Error {
  override readonly name = "ErasedWhilePacking";
}

/** Your Sylo says the history it keeps apart lags (client protocol, rule 67): the backend may lack erasures nobody on this device heard of. */
export class HistoryLagging extends Error {
  override readonly name = "HistoryLagging";
}

function firstSeq(group: Group): number {
  return group.placed.reduce((lowest, each) => Math.min(lowest, each.seq), Number.MAX_SAFE_INTEGER);
}

function messageLine(message: ExportMessage): Record<string, unknown> {
  const { store, seq, thread, from, at, text } = message;
  return { store, seq, ...(thread === undefined ? {} : { thread }), from, at: isoOf(at), text };
}

function briefLine(brief: ExportBrief): Record<string, unknown> {
  const { store, at, lines: kept, removed } = brief;
  return {
    store,
    at: isoOf(at),
    lines: kept.map(({ section, by, text, at: added, changed }) => ({
      section,
      by,
      text,
      at: isoOf(added),
      ...(changed === undefined ? {} : { changed: isoOf(changed) }),
    })),
    removed: removed.map(({ section, by, at: added, gone, goneBy }) => ({ section, by, at: isoOf(added), gone: isoOf(gone), goneBy })),
  };
}

/** One line for each sticker of a book: its id, name and pack (none for a sticker this app doesn't know), and when it was earned. */
/** The journal, one line for each entry and each day's summary, the days' summaries after the entries, then its items and its period summaries. */
function journalLines(
  {
    entries,
    days,
    items,
    periods,
  }: {
    readonly entries: readonly ExportJournalEntry[];
    readonly days: readonly ExportJournalDay[];
    readonly items: readonly ExportJournalItem[];
    readonly periods: readonly ExportJournalPeriod[];
  },
  current: string | undefined,
): Record<string, unknown>[] {
  const ordered = [...entries].sort((one, other) => one.day.localeCompare(other.day) || one.at - other.at);
  return [
    ...ordered.map(({ store, id, at, day, kind, ref, p }) => ({
      record: "entry",
      store,
      current: store === current,
      id,
      day,
      at: isoOf(at),
      kind,
      ...(ref === undefined ? {} : { ref }),
      ...(p === undefined ? {} : { p }),
    })),
    ...[...days]
      .sort((one, other) => one.day.localeCompare(other.day))
      .map(({ store, day, summary, at }) => ({ record: "summary", store, current: store === current, day, at: isoOf(at), summary })),
    ...[...items]
      .sort((one, other) => one.day.localeCompare(other.day) || one.at - other.at || one.id.localeCompare(other.id, "en", { numeric: true }))
      .map(({ store, id, day, at, updatedAt, unit, label, ask, done, state, n, source, from, keep }) => ({
        record: "item",
        store,
        current: store === current,
        id,
        day,
        at: isoOf(at),
        updatedAt: isoOf(updatedAt),
        unit,
        ...(label === undefined ? {} : { label }),
        ask,
        ...(done === undefined ? {} : { done }),
        state,
        n,
        ...(source === undefined ? {} : { source }),
        ...(from === undefined ? {} : { from }),
        ...(keep === undefined ? {} : { keep }),
      })),
    ...[...periods]
      .sort((one, other) => periodKinds.indexOf(one.kind) - periodKinds.indexOf(other.kind) || one.key.localeCompare(other.key))
      .map(({ store, kind, key, headline, bullets, stillOpen, at }) => ({
        record: "period",
        store,
        current: store === current,
        kind,
        key,
        headline,
        bullets,
        stillOpen,
        at: isoOf(at),
      })),
  ];
}

function stickerLines(book: ExportStickers, current: string | undefined): Record<string, unknown>[] {
  return book.earned.map(({ id, at, quiet, species }) => {
    const pack = stickerFor(id)?.pack;
    return {
      store: book.store,
      current: book.store === current,
      id,
      name: wordsFor(id, "earned").name,
      ...(pack === undefined ? {} : { pack }),
      at: isoOf(at),
      ...(quiet ? { quiet } : {}),
      ...(species === undefined ? {} : { species }),
    };
  });
}

const bodyKey = (part: { readonly store: string; readonly source: string }): string => `${part.store}\u0000${part.source}`;

/** The words of a paste from its parts, or undefined unless every part, 1 to the number it says there are, is here once. */
function wholeBody(held: readonly ExportBodyPart[]): string | undefined {
  const ordered = [...held].sort((one, other) => one.part - other.part);
  const total = ordered[0]?.parts ?? 0;
  const whole = total > 0 && ordered.length === total && ordered.every((each, index) => each.part === index + 1 && each.parts === total);
  return whole ? ordered.map((each) => each.text).join("") : undefined;
}

/** Where a paste's words go in the archive: its day, where it came from and its id, which are all safe in a path; another number if taken. */
function importPath(source: ExportSource, taken: Set<string>): string {
  const stem = `imports/${isoOf(source.at).slice(0, 10)}-${source.from ?? "paste"}-${source.source}`;
  let path = `${stem}.txt`;
  for (let again = 2; taken.has(path); again += 1) {
    path = `${stem}-${again}.txt`;
  }
  taken.add(path);
  return path;
}

/** One line of `data/sources.jsonl`; a source of a side chat an erasure took has no anchor, as its journal entries have none (rule 323). */
function sourceLine(source: ExportSource, current: string | undefined, body: string | undefined, erasures: ErasureFilter): Record<string, unknown> {
  const { store, kind, state, deletedAt, anchor, from, recognised, mime, title } = source;
  const place = anchor === undefined || (anchor.thread !== undefined && !erasures.keepsEntry(anchor.thread)) ? undefined : anchor;
  return {
    store,
    current: store === current,
    source: source.source,
    kind,
    at: isoOf(source.at),
    state,
    ...(deletedAt === undefined ? {} : { deletedAt: isoOf(deletedAt) }),
    ...(place === undefined ? {} : { anchor: place }),
    ...(from === undefined ? {} : { from }),
    ...(recognised === undefined ? {} : { recognised }),
    ...(mime === undefined ? {} : { mime }),
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
  };
}

/** One line for each to-do of a list: what it is (a starter's id, or the title you gave it), where it sits, and when it was added and done. */
function todoLines(list: ExportTodos, current: string | undefined): Record<string, unknown>[] {
  return list.items.map(({ id, starter, title, parent, addedAt, state, doneAt, by }) => {
    // Counted among the to-dos' own keys: the routines the section also shows don't take a place here.
    const position = list.order.filter((key) => key.startsWith("t:")).indexOf(`t:${id}`);
    return {
      store: list.store,
      current: list.store === current,
      id,
      ...(starter === undefined ? {} : { starter }),
      ...(title === undefined ? {} : { title }),
      ...(parent === undefined ? {} : { parent }),
      ...(position < 0 ? {} : { position: position + 1 }),
      state,
      added: isoOf(addedAt),
      ...(doneAt === undefined ? {} : { done: isoOf(doneAt) }),
      ...(by === undefined ? {} : { by }),
    };
  });
}

/**
 * The stickers the README lists: every start's book together, each sticker once as it was first earned, in the order earned. The book is
 * the person's, not a start's: one read back after a storage was lost may stay under an earlier start's record, and a sticker once earned
 * is never taken back, so none is left out for being in another start's book.
 */
function readmeStickers(books: readonly ExportStickers[], current: string | undefined): ReadmeSticker[] {
  const first = new Map<string, number>();
  // The current start's first, so of two dates the same its order stands.
  for (const book of [...books].sort((one, other) => Number(other.store === current) - Number(one.store === current))) {
    for (const { id, at } of book.earned) {
      const earlier = first.get(id);
      if (earlier === undefined || at < earlier) {
        first.set(id, at);
      }
    }
  }
  return [...first]
    .sort(([, one], [, other]) => one - other)
    .map(([id, at]) => {
      const pack = stickerFor(id)?.pack;
      return { name: wordsFor(id, "earned").name, ...(pack === undefined ? {} : { pack: PACK_NAMES[pack] }), at };
    });
}

function noteLine(note: ExportNote, current: string | undefined): Record<string, unknown> {
  const { store, at, by, text, changed, topic, from, about } = note;
  return {
    store,
    current: store === current,
    text,
    by,
    at: isoOf(at),
    ...(changed === undefined ? {} : { changed: isoOf(changed) }),
    ...(topic === undefined ? {} : { topic }),
    ...(from === undefined ? {} : { from }),
    ...(about === undefined ? {} : { about }),
  };
}

/** The current start's pages, one an address (the one changed last, as your Sylo's read-back keeps one), by address. */
function pagesOf(pages: readonly ExportPage[], current: string | undefined): ExportPage[] {
  const byAddress = new Map<string, ExportPage>();
  for (const page of pages) {
    const held = byAddress.get(page.address);
    if (page.store === current && (held === undefined || page.at > held.at)) {
      byAddress.set(page.address, page);
    }
  }
  return [...byAddress.values()].sort((a, b) => a.address.localeCompare(b.address));
}

function pageLine(page: ExportPage, current: string | undefined): Record<string, unknown> {
  const { store, address, title, article, by, at, version } = page;
  return { store, current: store === current, address, title, article, by, at: isoOf(at), version };
}

/** Your Sylo's name: its current store's profile, else the newest one kept, else "your Sylo". */
function nameOf(profiles: readonly ExportProfile[], current: string | undefined): string {
  const own = profiles.find((profile) => profile.store === current);
  const newest = profiles.reduce<ExportProfile | undefined>((latest, each) => (latest === undefined || each.at > latest.at ? each : latest), undefined);
  return own?.name ?? newest?.name ?? unnamedSylo();
}
