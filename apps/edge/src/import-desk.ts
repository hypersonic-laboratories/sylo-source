// A paste as a source (client protocol, rules 447 to 466): the parts a device sends, sealed on arrival and held until the paste is whole; then the
// body of a new import source, the server's one message about it in the conversation, and the run that reads it (`import-read.ts`). The server
// classifies nothing here: it checks the shape and the size of what it is sent and keeps the words sealed. Nothing it keeps outside the seal holds
// a word of the paste: the heads of imports and the answers to ops hold ids, counts and times. No log line holds a word of it either.

import { IMPORT_MAX_BYTES, importChunks } from "@sylo/loop/extract";
import { importMessageText, pasteLines } from "@sylo/loop/import-source";
import type { ExternalRuns } from "@sylo/loop/runs";
import { type DeletedWords, type SourceExtraction, type SourceStore, SourcesFull } from "@sylo/loop/sources";
import type { Committed, KeepingRead, NoteStore, PersonMessage, TranscriptStore } from "@sylo/loop/store";
import type { Detail, DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import {
  HISTORY_PARTS_A_MINUTE,
  MAX_HISTORY_BYTES,
  MAX_IMPORT_BYTES,
  type NoteResultFrame,
  type ServerFrame,
  type SourceDeleteFrame,
  type SourceImportFrame,
  type SourceImportResultFrame,
  type SourceResumeFrame,
} from "@sylo/protocol/client/frames";
import { type HistoryLine, parseHistory } from "@sylo/protocol/client/history";
import { HistoryReplay, type ReplayHost, type ReplayMoney } from "./history-replay.ts";
import type { EndOf } from "./import-owed.ts";
import { ImportPages } from "./import-pages.ts";
import { ImportReading, type ReadingHost } from "./import-read.ts";
import type { ImportStatusWriter } from "./import-status-desk.ts";
import { type Log, logEvent } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import { Allowance, type Allowances, type AnnouncingNotes, NOTE_OP_MEMORY_MS, NOTE_OPS_REMEMBERED, type NoteWork, newAllowances } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";

/** The parts the server takes in any 60 seconds for one person, all their connections together (rule 451). */
export const IMPORT_PARTS_A_MINUTE = 100;
/** A partial import is dropped this long after its first part, and an idle one this long after its last when another begins (rule 449). */
export const IMPORT_HELD_MS = 24 * 60 * 60_000;
export const IMPORT_IDLE_MS = 5 * 60_000;
/** The most imports begun in any 24 hours (rule 449). */
export const IMPORTS_A_DAY = 5;
/** The pasted words a person keeps in all (rule 461). */
export const BODIES_MAX_BYTES = 50 * 1024 * 1024;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS import_heads (
    import TEXT PRIMARY KEY,
    origin TEXT NOT NULL,
    recognised TEXT NOT NULL,
    total INTEGER NOT NULL,
    parts INTEGER NOT NULL,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    source TEXT,
    history INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS import_begun (at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS import_begun_at ON import_begun (at);
  CREATE TABLE IF NOT EXISTS import_ops (
    op TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS import_ops_at ON import_ops (at);
`;

type ImportCode = NonNullable<SourceImportResultFrame["code"]>;
type PartResult = Omit<SourceImportResultFrame, "type" | "opId">;
type DeleteResult = Omit<NoteResultFrame, "type" | "opId">;

export interface ImportHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  /** The person's sources, and with them the pasted words (`SourceStore.bodies`). */
  readonly sources: SourceStore;
  readonly transcript: TranscriptStore;
  readonly notes: NoteStore;
  /** What changes whenever the notes do: the reading reads them once a slice while it holds. */
  readonly notesStamp?: () => string;
  /** The notes as a run's commands reach them, each change told to every connection with the cause and the run (rule 458). */
  readonly announcing: (work: NoteWork) => AnnouncingNotes;
  readonly keeping: () => Promise<KeepingRead>;
  readonly marker: () => string;
  readonly now: () => number;
  /** Whether sources can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** Runs `task` in the order frames are handled. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** A source or the outbox changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  readonly failed: (error: unknown) => void;
  /** The ops of the minute, counted with the notes' (rule 150). */
  readonly allowances?: Allowances;
  /** The runs the import opens in, and the guided start it may belong to (rules 297 to 303). */
  readonly runs: () => ExternalRuns;
  /** The background model a chunk is read with (no tools, rule 455); undefined where none is configured. */
  readonly model: () => LabelModel | undefined;
  /** Whether the account's day of paid work has room: a reading waits for the next day while it is used up. Always room when absent. */
  readonly accountDay?: () => boolean;
  /** The person's own name as the profile holds it now; undefined while none is held. */
  readonly personName?: () => string | undefined;
  /** The other names the person has given, from their Personal Info: see `ReadingHost.ownNames`. None when absent. */
  readonly ownNames?: () => Promise<readonly string[]>;
  /** Whether Mepedia's filing step is on (`MEPEDIA_WRITER=2`): see `ReadingHost.filing`. Off when absent. */
  readonly filing?: () => boolean;
  readonly keepsCodes?: () => boolean;
  readonly keepsDetails?: () => boolean;
  readonly standingTastes?: () => boolean;
  /** The kept facts nearest a text by meaning: see `ReadingHost.relatedFactIds`. None when absent. */
  readonly relatedFactIds?: (text: string, limit: number) => Promise<readonly number[]>;
  /** Keeps a detail, as `sylo details add` would: see `ReadingHost.keepDetail`. */
  readonly keepDetail?: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The details Personal Info holds now, none while they can't be read: see `ReadingHost.ownDetails`. */
  readonly ownDetails?: () => Promise<readonly Detail[] | undefined>;
  /** The person's local day at a time, `YYYY-MM-DD`; the facts of a paste are dated by the day it was brought in. */
  readonly dayOf?: (at: number) => Promise<string>;
  /** The person's time zone now, which a deep import counts its days in from its start. */
  readonly zone?: () => Promise<string | undefined>;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Tells every connection the import message (rule 453), as the transcript carries it. */
  readonly tellMessage: (message: Committed<PersonMessage>) => void;
  /** Tells every connection the sources just changed, the `source` frames and the `sources` (rule 366). */
  readonly tellSources: (touched: readonly string[]) => Promise<void>;
  /** The notes carry a new `changed` and no `after`, so each client lists again (rule 463). */
  readonly tellNotesAnew: () => Promise<void>;
  /** Pages' notes changed: an article pass comes due. */
  readonly filed?: () => void;
  /** Whether the rebuild under way is the import `source`'s own (`ArticlesDesk.importRebuilding`): a paste's pages are written so where `money` has a rebuild. */
  readonly rebuilding?: (source: string) => boolean;
  /** How many pages the import `source`'s rebuild wrote, once it ended (`ArticlesDesk.importWritten`): what its pages' end is logged as. */
  readonly rebuilt?: (source: string) => number | undefined;
  readonly saw?: (seen: StickerSighting) => void;
  readonly started?: (runId: string) => void;
  /** The import ended; its final reading is part of what is owed (`OwedEnds`), so the end writes the source, never the replay or the reader. */
  readonly ended?: (end: EndOf & { readonly source: string; readonly extraction: SourceExtraction }, names: readonly string[]) => void;
  /** The one writer of an import's reading and status (`ImportStatusDesk`). */
  readonly status: ImportStatusWriter;
  /** Whether a turn or a run works now; a reading never waits for it, it only never holds one up. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /**
   * What a deep import (a `source_import` with `history`) spends and asks of the other desks, all of it on the import's own allowance. A host without it refuses a history
   * import as `unavailable`: only the replay reads one.
   */
  readonly money?: ReplayMoney;
  /** Whether a turn works now, and whether other work of the person's is due: the replay makes no call then, and one going is cut off. */
  readonly turning?: () => boolean;
  readonly yielding?: () => boolean;
}

/** The most bytes an import of this kind may hold staged. */
function limitOf(frame: SourceImportFrame): number {
  return frame.history === true ? MAX_HISTORY_BYTES : MAX_IMPORT_BYTES;
}

/** Whether a part says something else of its import than the import's first part did. */
function differs(head: Head, frame: SourceImportFrame): boolean {
  return (
    head.origin !== frame.from ||
    head.recognised !== frame.recognised ||
    head.total !== frame.total ||
    head.parts !== frame.parts ||
    head.history !== (frame.history === true)
  );
}

/** A paste is read for the codes the person told their Sylo to keep, and a preference keeps its trait. */
const READING_WAYS: Pick<ReadingHost, "keepsCodes" | "standingTastes"> = Object.freeze({ keepsCodes: () => true, standingTastes: () => true });

/** The reading's view of the desk's host. */
function readingHost(host: ImportHost, log: NonNullable<ImportHost["log"]>, pages?: ImportPages): ReadingHost {
  return {
    log,
    storage: host.storage,
    sources: host.sources,
    notes: host.notes,
    ...(host.notesStamp === undefined ? {} : { notesStamp: host.notesStamp }),
    announcing: host.announcing,
    keeping: host.keeping,
    now: host.now,
    ready: host.ready,
    serialize: host.serialize,
    failed: host.failed,
    runs: host.runs,
    model: host.model,
    ...(host.accountDay === undefined ? {} : { accountDay: host.accountDay }),
    wakeAt: host.wakeAt,
    changed: host.changed,
    ...(host.personName === undefined ? {} : { personName: host.personName }),
    ...(host.ownNames === undefined ? {} : { ownNames: host.ownNames }),
    ...(host.filing === undefined ? {} : { filing: host.filing }),
    ...READING_WAYS,
    ...(host.relatedFactIds === undefined ? {} : { relatedFactIds: host.relatedFactIds }),
    ...(host.keepDetail === undefined ? {} : { keepDetail: host.keepDetail }),
    ...(host.ownDetails === undefined ? {} : { ownDetails: host.ownDetails }),
    ...(host.dayOf === undefined ? {} : { dayOf: host.dayOf }),
    ...(host.filed === undefined ? {} : { filed: host.filed }),
    ...(pages === undefined ? {} : { pages: (source: string, left: { readonly usd: number; readonly calls: number }) => pages.owe(source, left) }),
    ...(host.saw === undefined ? {} : { saw: host.saw }),
    ...(host.started === undefined ? {} : { started: host.started }),
    ...(host.ended === undefined ? {} : { ended: host.ended }),
  };
}

/** A paste's pages, where they are written in a batch on the import's allowance (`ImportPages`); none where the host brings no rebuild. */
function pagesOf(host: ImportHost, log: NonNullable<ImportHost["log"]>): ImportPages | undefined {
  const rebuild = host.money?.rebuild;
  if (host.money === undefined || rebuild === undefined || host.rebuilding === undefined) {
    return undefined;
  }
  return new ImportPages({
    log,
    storage: host.storage,
    now: host.now,
    wakeAt: host.wakeAt,
    failed: host.failed,
    money: { guard: host.money.guard, models: host.money.models, rebuild },
    rebuilding: host.rebuilding,
    ...(host.rebuilt === undefined ? {} : { written: host.rebuilt }),
    ...(host.filed === undefined ? {} : { filed: host.filed }),
  });
}

/** An import begun before deep imports was made without the column. */
function addHistoryColumn(storage: ImportHost["storage"]): void {
  if (
    !storage.sql
      .exec("PRAGMA table_info(import_heads)")
      .toArray()
      .some((column) => column.name === "history")
  ) {
    storage.sql.exec("ALTER TABLE import_heads ADD COLUMN history INTEGER NOT NULL DEFAULT 0");
  }
}

/** The replay's view of the desk's host: what it shares with the reading, and what is its own (the allowance, the turn and yield checks). */
function replayHost(host: ImportHost, money: ReplayMoney, log: ImportHost["log"] & object): ReplayHost {
  return {
    log,
    storage: host.storage,
    sources: host.sources,
    notes: host.notes,
    ...(host.notesStamp === undefined ? {} : { notesStamp: host.notesStamp }),
    announcing: host.announcing,
    keeping: host.keeping,
    now: host.now,
    ready: host.ready,
    serialize: host.serialize,
    failed: host.failed,
    runs: host.runs,
    money,
    ...(host.turning === undefined ? {} : { turning: host.turning }),
    ...(host.yielding === undefined ? {} : { yielding: host.yielding }),
    ...(host.personName === undefined ? {} : { personName: host.personName }),
    keepsDetails: () => true,
    standingTastes: () => true,
    ...(host.ownNames === undefined ? {} : { ownNames: host.ownNames }),
    ...(host.keepDetail === undefined ? {} : { keepDetail: host.keepDetail }),
    ...(host.ownDetails === undefined ? {} : { ownDetails: host.ownDetails }),
    dayOf: host.dayOf ?? (async (at) => new Date(at).toISOString().slice(0, 10)),
    ...(host.zone === undefined ? {} : { zone: host.zone }),
    wakeAt: host.wakeAt,
    status: host.status,
    changed: host.changed,
    ...(host.filed === undefined ? {} : { filed: host.filed }),
    ...(host.saw === undefined ? {} : { saw: host.saw }),
    ...(host.started === undefined ? {} : { started: host.started }),
    ...(host.ended === undefined ? {} : { ended: host.ended }),
  };
}

/** What the take of a part decided, apart from the answer: the import message and run it still has to open, outside the order of frames. */
interface Opened {
  readonly source: string;
  readonly runId: string;
  readonly message: Committed<PersonMessage>;
  readonly origin: SourceImportFrame["from"];
  readonly chunks: number;
  /** A deep import, which the replay opens and reads. */
  readonly history: boolean;
}

export class ImportDesk {
  readonly #host: ImportHost;
  readonly #log: Log;
  readonly #ops: Allowance;
  readonly #parts: Allowance;
  readonly #historyParts: Allowance;
  readonly #reading: ImportReading;
  /** A paste's pages, written on its allowance; none where the host brings no rebuild. */
  readonly #pages: ImportPages | undefined;
  /** The replay of a deep import; none where the host brings no allowance for one. */
  readonly #replay: HistoryReplay | undefined;

  constructor(host: ImportHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#ops = (host.allowances ?? newAllowances()).ops;
    this.#parts = new Allowance(IMPORT_PARTS_A_MINUTE);
    this.#historyParts = new Allowance(HISTORY_PARTS_A_MINUTE);
    host.storage.sql.exec(SCHEMA);
    addHistoryColumn(host.storage);
    this.#pages = pagesOf(host, this.#log);
    this.#reading = new ImportReading(readingHost(host, this.#log, this.#pages));
    this.#replay = host.money === undefined ? undefined : new HistoryReplay(replayHost(host, host.money, this.#log));
  }

  /** Whether an import waits on the server: the keys coming, the clock, or the model. */
  pending(): boolean {
    return this.#reading.pending() || this.#replay?.pending() === true || this.#pages?.pending() === true;
  }

  /** The alarm fired, or keys came: a reading carries on within the slice. Never fails its caller. */
  async alarm(endsAt: number): Promise<void> {
    await this.#tidy();
    // One import at a time (rule 449): at most one of the two has anything to do.
    await this.#reading.alarm(endsAt);
    await this.#replay?.alarm(endsAt);
    // a paste's pages: their models armed again before the article pass of this alarm, which writes them
    await this.#pages?.alarm();
  }

  /** The object woke: a partial import past its 24 hours goes now, and the alarm is set for the oldest that is left (rule 449). */
  wake(): void {
    this.#expire(this.#host.now());
  }

  /** The person's setting may have changed: with Remember off, no partial import is kept (rule 474). */
  keepingChanged(): Promise<void> {
    return this.#tidy();
  }

  /** Whether `runId` is the run of a deep import that is tidying its facts or writing its pages: what those two steps do not wait for. */
  finishing(runId: string): boolean {
    return this.#replay?.finishing(runId) === true;
  }

  /** The day's reading the server may do for the person is spent (rule 460). */
  spent(): boolean {
    return this.#reading.spent();
  }

  /**
   * A device's `source_import` (rule 448), handled in the order of frames and answered on its connection alone, after the frames that tell every
   * connection of what the last part made (rule 452). Done once: an op remembered is answered as it was (rule 148). The run and the message of a
   * finished import open apart from that order, which the runs wait on, so the answer to the last part follows them.
   */
  async part(socket: WebSocket, frame: SourceImportFrame, started?: () => void): Promise<void> {
    const { result, opened } = await this.#take(frame);
    this.#log("import.part", { outcome: result.outcome, code: result.code, received: result.received, last: opened !== undefined });
    const answer = (): void => {
      this.#host.sendTo(socket, { type: "source_import_result", opId: frame.opId, ...result });
      if (result.code === "no_keys") {
        this.#host.rekey();
      }
    };
    if (opened === undefined) {
      answer();
      return;
    }
    started?.();
    this.#apart(async () => {
      await this.#open(opened);
      answer();
      this.#host.wakeAt(this.#host.now());
    });
  }

  /** A device's `source_delete` (rule 463): answered on its connection alone with one `note_result`, after the frames that tell every connection. */
  async delete(socket: WebSocket, frame: SourceDeleteFrame): Promise<void> {
    const { result, after } = await this.#deleted(frame);
    this.#log("import.deleted", { outcome: result.outcome, code: result.code });
    const answer = (): void => {
      this.#host.sendTo(socket, { type: "note_result", opId: frame.opId, ...result });
      if (result.code === "no_keys") {
        this.#host.rekey();
      }
    };
    if (after === undefined) {
      answer();
      return;
    }
    this.#apart(async () => {
      await after();
      answer();
    });
  }

  /**
   * A device's `source_resume` (change `history_import`): a deep import stopped for want of its allowance carries on, with a fresh one. Answered on its connection alone
   * with one `note_result`: `gone` for anything but such an import. Done once: an op remembered is answered as it was (rule 148).
   */
  async resume(socket: WebSocket, frame: SourceResumeFrame): Promise<void> {
    const now = this.#host.now();
    const answer = (reply: DeleteResult): void => {
      this.#host.sendTo(socket, { type: "note_result", opId: frame.opId, ...reply });
      if (reply.code === "no_keys") {
        this.#host.rekey();
      }
    };
    if (!this.#host.ready()) {
      answer({ outcome: "refused", code: "no_keys" });
      return;
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      answer(remembered as DeleteResult);
      return;
    }
    if (!this.#ops.take(now)) {
      answer({ outcome: "refused", code: "busy" });
      return;
    }
    if (frame.store !== this.#host.marker()) {
      answer({ outcome: "refused", code: "stale" });
      return;
    }
    const resumed = this.#replay?.resume(frame.source) ?? "gone";
    const result: DeleteResult = resumed === "done" ? { outcome: "done" } : { outcome: "refused", code: "gone" };
    this.#host.storage.sql.exec("INSERT OR REPLACE INTO import_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, now, JSON.stringify(result));
    this.#forgetOldest();
    this.#log("import.resumed", { outcome: result.outcome, code: result.code });
    answer(result);
  }

  /** Work that waits on the order of frames, run after the frame that asked for it: kept alive, and its failure reported. */
  #apart(work: () => Promise<void>): void {
    const done = work().catch((error: unknown) => this.#host.failed(error));
    this.#host.keepAlive?.(done);
  }

  async #take(frame: SourceImportFrame): Promise<{ readonly result: PartResult; readonly opened?: Opened }> {
    const now = this.#host.now();
    if (!this.#host.ready()) {
      return { result: refused("no_keys") };
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      return { result: remembered };
    }
    this.#forgetOld(now);
    const head = this.#head(frame.import);
    // A deep import is read by the replay alone, and only where the host brings an allowance for it.
    if (frame.history === true && this.#replay === undefined) {
      return { result: refused("unavailable") };
    }
    if (!(frame.history === true ? this.#historyParts : this.#parts).take(now)) {
      return { result: refused("busy") };
    }
    // The day's allowance of pastes is a paste's: a deep import is held to its own (`HistoryReplay`).
    if (head === undefined && frame.history !== true && this.#reading.spent()) {
      return { result: refused("busy") };
    }
    if (frame.store !== undefined && frame.store !== this.#host.marker()) {
      return { result: refused("stale") };
    }
    try {
      return await this.#accepted(frame, head, now);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { result: refused("no_keys") };
      }
      throw error;
    }
  }

  /** A part past the early gates: checked against the import's head and the limits, kept sealed, and the import made whole when it is the last. */
  async #accepted(frame: SourceImportFrame, head: Head | undefined, now: number): Promise<{ readonly result: PartResult; readonly opened?: Opened }> {
    if (head?.source !== undefined) {
      // After the import is whole a part is answered with the source and changes nothing, whatever it holds (rule 450).
      return { result: this.#done(frame.opId, now, head.parts, head.source) };
    }
    const bodies = this.#host.sources.bodies;
    const refusal = this.#fits(frame, head, now);
    if (refusal !== undefined) {
      return { result: refusal };
    }
    const kept = await this.#host.keeping();
    if (kept.state === "unavailable" || (kept.state === "set" && !kept.keeping.remember)) {
      return { result: refused("unavailable") };
    }
    this.#note(frame, head, now);
    bodies.stage(frame.import, frame.part, frame.text, now);
    const received = bodies.stagedCount(frame.import).parts;
    if (received < frame.parts) {
      return { result: this.#done(frame.opId, now, received) };
    }
    return await this.#whole(frame, now);
  }

  /** The whole body of an import as its parts make it, and what it reads as: or why it is turned away (not the sizes it is, not the shape it is said to be, no room). */
  #taken(frame: SourceImportFrame): { readonly body: string; readonly read: ReadBody } | PartResult {
    const { bodies } = this.#host.sources;
    const history = frame.history === true;
    const parts = bodies.staged(frame.import);
    const body = parts.map((each) => each.text).join("");
    if (Array.from(body).length !== frame.total || parts.length !== frame.parts) {
      return refused("mismatch");
    }
    const bytes = new TextEncoder().encode(body).length;
    if (bytes > (history ? MAX_HISTORY_BYTES : IMPORT_MAX_BYTES)) {
      return refused("too_large");
    }
    const read = history ? readHistoryBody(body) : readPasteBody(body);
    if (read === undefined) {
      return refused("refused");
    }
    return bodies.bytes() + bytes > BODIES_MAX_BYTES ? refused("full") : { body, read };
  }

  /** Whether a part says again, in other words, what the import already holds of it. */
  #changed(head: Head, frame: SourceImportFrame): boolean {
    const held = this.#host.sources.bodies.staged(head.import).find((each) => each.part === frame.part);
    return held !== undefined && held.text !== frame.text;
  }

  /** The refusals that come from the part itself: another shape than its import's, a part that says something else, the sizes and the other imports. */
  #fits(frame: SourceImportFrame, head: Head | undefined, now: number): PartResult | undefined {
    const bodies = this.#host.sources.bodies;
    const partBytes = new TextEncoder().encode(frame.text).length;
    if (head !== undefined && (differs(head, frame) || this.#changed(head, frame))) {
      return refused("mismatch");
    }
    const soFar = bodies.stagedCount(frame.import);
    const sameAgain = head !== undefined && bodies.staged(head.import).some((each) => each.part === frame.part);
    if (soFar.bytes + (sameAgain ? 0 : partBytes) > limitOf(frame)) {
      this.#drop(frame.import, false);
      return refused("too_large");
    }
    if (head === undefined && this.#another(now) === "many") {
      return refused("too_many");
    }
    if (head === undefined && bodies.bytes() + frame.total > BODIES_MAX_BYTES) {
      return refused("full");
    }
    return undefined;
  }

  /** The import's head made, or its last time moved on. */
  #note(frame: SourceImportFrame, head: Head | undefined, now: number): void {
    const { sql } = this.#host.storage;
    if (head !== undefined) {
      sql.exec("UPDATE import_heads SET last_at = ? WHERE import = ?", now, frame.import);
      return;
    }
    sql.exec(
      "INSERT INTO import_heads (import, origin, recognised, total, parts, first_at, last_at, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      frame.import,
      frame.from,
      frame.recognised,
      frame.total,
      frame.parts,
      now,
      now,
      frame.history === true ? 1 : 0,
    );
    sql.exec("INSERT INTO import_begun (at) VALUES (?)", now);
    this.#host.wakeAt(now + IMPORT_HELD_MS + 1);
    this.#log("import.begun", { parts: frame.parts });
  }

  /**
   * The last part came (rule 452): the paste is counted, then sealed whole as a source's body with its message and its run. A deep import (`history`) is read by
   * `parseHistory` instead of cut into chunks, refused whole (`refused`) if it is not a body as the format holds it, and handed to the replay.
   */
  async #whole(frame: SourceImportFrame, now: number): Promise<{ readonly result: PartResult; readonly opened?: Opened }> {
    const { sources, transcript } = this.#host;
    const history = frame.history === true;
    const taken = this.#taken(frame);
    if (!("body" in taken)) {
      this.#drop(frame.import, false);
      return { result: taken };
    }
    const { body, read } = taken;
    // A history with no days, or too many, in the person's zone is turned away before its source is made.
    if (read.kind === "history" && (await this.#replay?.prepare(read.lines)) === undefined) {
      this.#drop(frame.import, false);
      return { result: refused("refused") };
    }
    let source: Awaited<ReturnType<SourceStore["sourceFor"]>>;
    try {
      source = await sources.sourceFor({ kind: "import", batch: frame.import, from: frame.from, recognised: frame.recognised }, now);
    } catch (error) {
      if (error instanceof SourcesFull) {
        this.#drop(frame.import, false);
        return { result: refused("full") };
      }
      throw error;
    }
    const runId = `import-${source.source}`;
    // A deep import is begun first: a body that cannot be walked is turned away before anything of it is kept.
    const begun =
      read.kind === "history"
        ? await this.#replay?.begin({ source: source.source, runId, batch: frame.import, from: frame.from, lines: read.lines, at: now })
        : undefined;
    if (read.kind === "history" && begun === undefined) {
      await sources.deleteWords(source.source, now);
      this.#drop(frame.import, false);
      return { result: refused("refused") };
    }
    sources.bodies.keep(source.source, body, now);
    sources.bodies.unstage(frame.import);
    const message = await transcript.record(
      { from: "person", text: importMessageText(frame.from, read.count), clientMessageId: frame.import, runId, importSource: source.source },
      now,
    );
    const extraction: SourceExtraction = begun ?? {
      state: "reading",
      chunks: read.chunks,
      done: 0,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    };
    // The reading and its first status, in one amend; the status desk tells the sources.
    await this.#host.status.progress(source.source, extraction, { began: now, anchor: { seq: message.message.seq }, hasBody: true });
    this.#host.storage.sql.exec("UPDATE import_heads SET source = ?, last_at = ? WHERE import = ?", source.source, now, frame.import);
    if (read.kind === "paste") {
      this.#reading.begin({ source: source.source, runId, from: frame.from, chunks: read.chunks, at: now });
    }
    // The source and the sources first (told by the status desk), then (outside this step) the run and the message (rule 452).
    this.#host.changed();
    return {
      result: this.#done(frame.opId, now, frame.parts, source.source),
      opened: { source: source.source, runId, message: message.message, origin: frame.from, chunks: extraction.chunks, history },
    };
  }

  /** The run and the message, after the source's frames and apart from the order of frames, which the runs may be waiting on (rule 452). */
  async #open(opened: Opened): Promise<void> {
    await (opened.history ? this.#replay : this.#reading)?.open(opened.source, opened.runId, opened.origin);
    this.#host.tellMessage(opened.message);
  }

  #done(opId: string, now: number, received: number, source?: string): PartResult {
    const result: PartResult = {
      outcome: "done",
      received,
      ...(source === undefined ? {} : { source, store: this.#host.marker() }),
    };
    this.#host.storage.sql.exec("INSERT OR REPLACE INTO import_ops (op, at, result) VALUES (?, ?, ?)", opId, now, JSON.stringify(result));
    this.#forgetOldest();
    return result;
  }

  async #deleted(frame: SourceDeleteFrame): Promise<{ readonly result: DeleteResult; readonly after?: () => Promise<void> }> {
    const now = this.#host.now();
    if (!this.#host.ready()) {
      return { result: { outcome: "refused", code: "no_keys" } };
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      return { result: remembered as DeleteResult };
    }
    if (!this.#ops.take(now)) {
      return { result: { outcome: "refused", code: "busy" } };
    }
    if (frame.store !== this.#host.marker()) {
      return { result: { outcome: "refused", code: "stale" } };
    }
    let deleted: DeletedWords;
    try {
      deleted = await this.#host.sources.deleteWords(frame.source, now);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { result: { outcome: "refused", code: "no_keys" } };
      }
      throw error;
    }
    if (deleted.outcome === "gone") {
      return { result: { outcome: "refused", code: "gone" } };
    }
    const result: DeleteResult = { outcome: "done" };
    this.#host.storage.sql.exec("INSERT OR REPLACE INTO import_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, now, JSON.stringify(result));
    this.#forgetOldest();
    // A reading still going ends here, `stopped` by the person; what it kept stays kept (rule 463).
    const after = async (): Promise<void> => {
      await this.#reading.deleted(frame.source);
      await this.#replay?.deleted(frame.source);
      if (deleted.notesChanged) {
        await this.#host.tellNotesAnew();
      }
      await this.#host.tellSources([frame.source]);
      this.#host.changed();
    };
    return { result, after };
  }

  #head(importId: string): Head | undefined {
    const row = this.#host.storage.sql.exec("SELECT * FROM import_heads WHERE import = ?", importId).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      import: String(row.import),
      origin: String(row.origin),
      recognised: String(row.recognised),
      total: Number(row.total),
      parts: Number(row.parts),
      firstAt: Number(row.first_at),
      lastAt: Number(row.last_at),
      history: Number(row.history) === 1,
      ...(typeof row.source === "string" ? { source: row.source } : {}),
    };
  }

  /**
   * Another import held or being read, or five begun in a day (rule 449). A partial import quiet for five minutes is dropped here, so an upload
   * given up does not shut the door; one that had a part more lately, or one that is being read, does.
   */
  #another(now: number): "many" | "none" {
    const { sql } = this.#host.storage;
    // One import at a time: a replay is kept (paused for Sparks, stopped for its allowance) long after its head is forgotten at 24 hours.
    if (this.#replay?.kept() === true) {
      return "many";
    }
    for (const row of sql.exec("SELECT import, last_at, source FROM import_heads").toArray()) {
      const quiet = now - Number(row.last_at) >= IMPORT_IDLE_MS;
      if (row.source === null && quiet) {
        this.#drop(String(row.import), true);
      } else if (row.source === null || this.#reading.reading(String(row.source)) || this.#replay?.reading(String(row.source)) === true) {
        return "many";
      }
    }
    const begun = Number(sql.exec("SELECT count(*) AS held FROM import_begun WHERE at > ?", now - IMPORT_HELD_MS).one().held);
    return begun >= IMPORTS_A_DAY ? "many" : "none";
  }

  /** Drops an import's parts and its head: the paste is forgotten here, and the device starts again under a new id. */
  #drop(importId: string, idle: boolean): void {
    this.#host.sources.bodies.unstage(importId);
    this.#host.storage.sql.exec("DELETE FROM import_heads WHERE import = ? AND source IS NULL", importId);
    this.#log("import.dropped", { idle });
  }

  // What a partial import may not outlast, with no other import to begin: its 24 hours, and Remember turned off. Never fails its caller.
  async #tidy(): Promise<void> {
    try {
      this.#expire(this.#host.now());
      if (!this.#host.ready()) {
        return;
      }
      const kept = await this.#host.keeping();
      if (kept.state === "set" && !kept.keeping.remember) {
        for (const row of this.#host.storage.sql.exec("SELECT import FROM import_heads WHERE source IS NULL").toArray()) {
          this.#drop(String(row.import), false);
        }
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  // The old are forgotten, and the alarm is set for when the oldest partial import that is left reaches its 24 hours.
  #expire(now: number): void {
    this.#forgetOld(now);
    const oldest = this.#host.storage.sql.exec("SELECT min(first_at) AS at FROM import_heads WHERE source IS NULL").one().at;
    if (typeof oldest === "number") {
      this.#host.wakeAt(oldest + IMPORT_HELD_MS + 1);
    }
  }

  /** What is older is forgotten: a partial import 24 hours after its first part, and the heads of the whole ones with their answers. */
  #forgetOld(now: number): void {
    const { sql } = this.#host.storage;
    for (const row of sql.exec("SELECT import, source FROM import_heads WHERE first_at <= ?", now - IMPORT_HELD_MS).toArray()) {
      if (row.source === null) {
        this.#drop(String(row.import), false);
      } else {
        sql.exec("DELETE FROM import_heads WHERE import = ?", String(row.import));
      }
    }
    sql.exec("DELETE FROM import_begun WHERE at <= ?", now - IMPORT_HELD_MS);
  }

  #remembered(opId: string, now: number): (PartResult & DeleteResult) | undefined {
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM import_ops WHERE at <= ?", now - NOTE_OP_MEMORY_MS);
    const row = sql.exec("SELECT result FROM import_ops WHERE op = ?", opId).toArray()[0];
    return typeof row?.result === "string" ? (JSON.parse(row.result) as PartResult & DeleteResult) : undefined;
  }

  #forgetOldest(): void {
    this.#host.storage.sql.exec(
      "DELETE FROM import_ops WHERE op IN (SELECT op FROM import_ops ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)",
      NOTE_OPS_REMEMBERED,
    );
  }
}

interface Head {
  readonly import: string;
  readonly origin: string;
  readonly recognised: string;
  readonly total: number;
  readonly parts: number;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly history: boolean;
  readonly source?: string;
}

/** The most days a deep import's messages may fall on, counted in UTC days: the replay walks one chunk a day and the wire holds 40,000 of them, the pages' one among them. */
const MAX_HISTORY_DAYS = 39_000;

type ReadBody =
  | { readonly kind: "paste"; readonly chunks: number; readonly count: number }
  | { readonly kind: "history"; readonly chunks: number; readonly count: number; readonly lines: readonly HistoryLine[] };

/** A paste as the reading takes it: cut into chunks, or refused. Its `count` is the lines its message tells. */
function readPasteBody(body: string): ReadBody | undefined {
  const chunked = importChunks(body);
  return chunked.outcome === "refused" ? undefined : { kind: "paste", chunks: chunked.chunks.length, count: pasteLines(body) };
}

/** A deep import's body as the format holds it, whole or not at all (`parseHistory`), on no more days than the wire can walk. */
function readHistoryBody(body: string): ReadBody | undefined {
  const parsed = parseHistory(body);
  if (!parsed.ok) {
    return undefined;
  }
  const days = new Set(parsed.lines.map((line) => Math.floor(line.at / 86_400_000)));
  return days.size > MAX_HISTORY_DAYS ? undefined : { kind: "history", chunks: days.size + 1, count: parsed.lines.length, lines: parsed.lines };
}

function refused(code: ImportCode): PartResult {
  return { outcome: "refused", code };
}
