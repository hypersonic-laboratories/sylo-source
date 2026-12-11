// The replay of a deep import (client protocol, change `history_import`): a history body, the person's dated words, read day by day through the night
// pass's own write step (`sweep-step.ts`) with the import's write policy. Every fact it makes is quoted from a message of the body, dated by the day that
// message was said, and written as the import's (`by` import, `outside`, not `said`); nothing else writes a deep import's facts. A paste is never read here
// (`import-read.ts` reads it, unchanged).
//
// The body is the source's sealed words, parsed into an index held in this object's memory alone (never at rest): the lines, the local day of each, and
// where each day starts. A unit is one conversation's lines on one local day, the units of a day in the order of their first line; each call takes up to
// `SWEEP_MAX_MESSAGES` lines of one unit. What the replay needs to carry on is kept in storage as numbers, days and ids (the cursor), never a word of the
// body, a fact, a quote or a subject. The cursor moves in the same step that writes a unit's facts, so a restart between a call and its write repeats at
// most that call and never writes twice. After the last day: the per-subject merge, then the pages, each on the import's own allowance
// (`AccountSpend.importGuard`), which no other daily ceiling stands in the way of; the allowance spent stops the import resumable (Carry on), the week's
// Sparks used up pauses it.
//
// A message an earlier import of this store already read is never read again (the read ledger, `import-read-ledger.ts`): at the start every line is digested and
// looked up, the lines found are kept as runs of line numbers (`import_known`: numbers, no content) and skipped, so an index made again after an eviction skips the
// same lines; each batch's digests are added to the ledger in the step that writes its facts and moves the cursor. A body whose lines are all known is done at
// its first alarm, without a call; a reading that wrote nothing skips the merge and the pages.

import {
  IMPORT_RUN_BRIEF,
  IMPORT_STEP_FILING,
  IMPORT_STEP_READING,
  IMPORT_WAITING_LABEL,
  importFiledStep,
  importFoundStep,
  importRunTitle,
} from "@sylo/loop/import-source";
import type { ExternalRuns } from "@sylo/loop/runs";
import { type ImportOrigin, READ_DIGEST_BYTES, type SourceExtraction, type SourceStore, sourceOrigins } from "@sylo/loop/sources";
import { type KeepingRead, MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import { SWEEP_MAX_MESSAGES, SWEEP_SCOPE_AFTER, SWEEP_SCOPE_BEFORE, type SweepAnswer, type SweepMessage, sweepRequest } from "@sylo/loop/sweep";
import type { ToldItem, ToldReply } from "@sylo/loop/told";
import type { Detail, DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import { type HistoryLine, historyEstimate, parseHistory } from "@sylo/protocol/client/history";
import { IMPORT_SOURCE } from "@sylo/protocol/client/work-source";
import type { ImportAccess, ImportGuard } from "./account-spend.ts";
import type { MergeLimits, MergeReport } from "./dreaming-desk.ts";
import { changeable } from "./fact-writer.ts";
import type { EndOf } from "./import-owed.ts";
import { digestsOf, flagsOf } from "./import-read-ledger.ts";
import type { ImportStatusWriter } from "./import-status-desk.ts";
import { localDay } from "./journal.ts";
import { type Log, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import type { Embedder } from "./model/embed.ts";
import type { SpendGuard } from "./model/spend.ts";
import type { LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes, NoteWork } from "./notes.ts";
import type { RebuildAnswer, RebuildLimits } from "./page-articles.ts";
import type { StickerSighting } from "./stickers.ts";
import {
  askBatch,
  type Covered,
  coveredOf,
  emptyWrote,
  judgeGuesses,
  memoryOf,
  nearOf,
  partialOf,
  type StepCall,
  type StepCaller,
  type StepHost,
  type WritePolicy,
  type Wrote,
  writeAnswer,
} from "./sweep-step.ts";
import { askTold, TOLD_CALLS_A_UNIT, TOLD_USD_PER_ANSWER, writeTold } from "./told-pass.ts";

/** A call starts no later than this before an alarm's slice ends: a call takes time, and the next alarm carries on. */
const ROOM_MS = 90_000;
/** How soon a replay that waits for a model or the keys looks again, and how soon one that gave way to a turn does. */
const LOOK_AGAIN_MS = 60_000;
const BUSY_MS = 30_000;
/** How long a replay paused for the week's Sparks, the account's day or a provider that answers nothing waits before it looks again (rule 459). */
const PAUSE_MS = 30 * 60_000;
/** How soon the pages' progress is looked at while they are written. */
const PAGES_LOOK_MS = 20_000;
/** A call that gave no answer is made once more at once; after that, later, ever further apart. The eighth time in a row (`MAX_UNANSWERED`) the replay is paused (`provider`). */
const MAX_TRIES = 2;
const MAX_UNANSWERED = 8;
const RETRY_MAX_MS = PAUSE_MS;
/** How often a call going looks for a turn or other work coming due, to cut itself off. */
const WATCH_MS = 400;
/** The most times the merge or the pages may be held back by something that is not the allowance before they are left to the nights. */
const MAX_HELD = 120;
/** A day is found by the quarter hour: no zone's midnight falls inside one. */
const BUCKET_MS = 15 * 60_000;
/** The most days a history's reading walks (the wire's `MAX_HISTORY_CHUNKS` less the pages' one). */
const MAX_DAYS = 39_999;

const CURSOR_KEY = "imports.history";

type Phase = "reading" | "merging" | "pages";
type Pause = "keys" | "provider" | "sparks";
type Cut = "spend" | "person" | "failed";

/** What the replay needs to carry on, and all it says: numbers, days and ids, in storage. */
interface Cursor {
  readonly source: string;
  readonly runId: string;
  /** The run's id before any Carry on: a resumed run is this and `r` and the count of resumes. */
  readonly baseRun: string;
  /** The time zone the days were counted in at the start, kept so a move of the person's zone mid-import does not move the days of what is left; absent where the host has none. */
  readonly zone?: string;
  /** The device's id of the import, which is the batch of the import's source. */
  readonly batch: string;
  readonly from: ImportOrigin;
  readonly messages: number;
  readonly firstDay: string;
  readonly lastDay: string;
  /** How many different days the body's messages fall on. */
  readonly days: number;
  readonly phase: Phase;
  /** The start of the day being read (a line number), the unit of that day being read, and how many of its lines were taken. */
  readonly line: number;
  readonly unit: number;
  readonly taken: number;
  /** Messages taken so far (the known ones included: they are done at the start), and days finished. */
  readonly read: number;
  /** How many lines an earlier import had read, and when the earliest such import was made. */
  readonly known: number;
  readonly knownAt?: number;
  readonly daysDone: number;
  /** The day being read. */
  readonly day?: string;
  readonly facts: number;
  readonly same: number;
  readonly changed: number;
  readonly dropped: number;
  /** The facts counted when the index last took in the notes, so the next day's questions find what the last day wrote. */
  readonly indexed: number;
  /** The import's allowance and what it has spent of it: the account's `ImportLedger`, kept here and nowhere else. */
  readonly usd: number;
  readonly calls: number;
  readonly capUsd: number;
  readonly capCalls: number;
  readonly pages?: { readonly done: number; readonly of: number };
  readonly paused?: Pause;
  /** The allowance was spent: the import waits for Carry on (`resume`) and nothing runs. */
  readonly stopped?: "spend";
  /** Calls in a row that gave no answer, and when the next may be made. */
  readonly tries: number;
  readonly retryAt?: number;
  /** Times the merge or the pages were held back by something other than the allowance. */
  readonly held: number;
  readonly resumes: number;
  /** How many lines the next batch may hold, after an answer that broke off covered none of its batch (halved until a batch of one). */
  readonly limit?: number;
  /** Whether the run is open (it is opened apart from the order of frames). */
  readonly opened: boolean;
  readonly at: number;
}

/** The body as the replay reads it: the lines, the local day of each, and where each day starts. Held in memory only. */
interface Index {
  readonly source: string;
  readonly lines: readonly HistoryLine[];
  readonly days: readonly string[];
  /** The number of the day each line falls on. */
  readonly dayOf: Uint32Array;
  /** The first line of each day, and the number of lines last. */
  readonly starts: Uint32Array;
  /** How many (conversation, day) units of lines still to read there are. */
  readonly units: number;
  /** 1 for each line an earlier import had read: skipped. */
  readonly known: Uint8Array;
}

/** The batch one call is made for: the lines taken (they are the request's), and what it was told of. */
interface Planned {
  readonly day: number;
  readonly group: readonly number[];
  /** The lines this batch was made of, and their digests packed in the same order. */
  readonly lines: readonly number[];
  readonly digests: Uint8Array;
  readonly request: ReturnType<typeof sweepRequest>;
  readonly versions: ReadonlyMap<number, number>;
  readonly conversation: readonly SweepMessage[];
}

export interface ReplayModels {
  /** The model that reads a batch of messages (the sweep's), on the import's guard. */
  readonly read: LabelModel;
  /** The models the merge (`background`) and the pages (`turn`) use, and their check and writer models, on the import's guard. */
  readonly background: LabelModel;
  readonly turn: LabelModel;
  readonly check?: LabelModel;
  readonly writer?: LabelModel;
  /** What the index is asked and taken in with, on the import's guard. */
  readonly embedder?: Embedder;
}

/** What the replay spends and what it asks of the other desks: all of it on the import's allowance. */
export interface ReplayMoney {
  readonly guard: (access: ImportAccess) => ImportGuard;
  /** The models built on `guard`; undefined where none is configured. */
  readonly models: (guard: SpendGuard) => ReplayModels | undefined;
  /** The per-subject merge, where it is on; absent where it is not. */
  readonly merge?: (limits: MergeLimits) => Promise<MergeReport | undefined>;
  /** The pages, where the pages are written in a batch; absent where they are written as the facts land. */
  readonly rebuild?: (limits: RebuildLimits) => Promise<RebuildAnswer>;
  /** The kept facts nearest a text by meaning, asked on the import's embedder (`MemoryIndexDesk.relatedFactIds`); none where there is no index. */
  readonly related?: (text: string, limit: number, embedder: Embedder) => Promise<readonly number[]>;
  /** Takes the notes written since into the index on the import's embedder (`MemoryIndexDesk.takeInNotes`); none where there is no index. */
  readonly takeIn?: (embedder: Embedder, may: () => boolean) => Promise<number>;
}

export interface ReplayHost {
  readonly log: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly sources: SourceStore;
  readonly notes: NoteStore;
  /** What changes whenever the notes do: the notes are read once a slice while it holds. */
  readonly notesStamp?: () => string;
  readonly announcing: (work: NoteWork) => AnnouncingNotes;
  readonly keeping: () => Promise<KeepingRead>;
  readonly now: () => number;
  readonly ready: () => boolean;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly failed: (error: unknown) => void;
  readonly runs: () => ExternalRuns;
  readonly money: ReplayMoney;
  /** Whether a turn works now, and whether other work of the person's is due now: no call is made then, and one going is cut off. */
  readonly turning?: () => boolean;
  readonly yielding?: () => boolean;
  readonly personName?: () => string | undefined;
  /** The sweep keeps every detail a fact rests on (`FACT_DETAILS_LINE`, and an export's `EXPORT_SIDES_LINE`). Off when absent. */
  readonly keepsDetails?: () => boolean;
  /**
   * Lab: the batch request carries lab's claim lines and the trait line, which a replay's batches never had, and the checks keep a preference's
   * trait. Off when absent: the request is the default's.
   */
  readonly standingTastes?: () => boolean;
  readonly ownNames?: () => Promise<readonly string[]>;
  readonly keepDetail?: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  readonly ownDetails?: () => Promise<readonly Detail[] | undefined>;
  /** The person's local day at a time, `YYYY-MM-DD`: a fact is dated by the day its message was said. */
  readonly dayOf: (at: number) => Promise<string>;
  /** The person's time zone now; a replay counts its days in the one it began in. Absent, `dayOf` counts them. */
  readonly zone?: () => Promise<string | undefined>;
  readonly wakeAt: (at: number) => void;
  readonly changed: () => void;
  readonly filed?: () => void;
  readonly saw?: (seen: StickerSighting) => void;
  readonly started?: (runId: string) => void;
  /** The import ended: its final reading is part of what is owed (`OwedEnds`), written with its status by the end; this replay never writes the source itself. */
  readonly ended?: (end: EndOf & { readonly source: string; readonly extraction: SourceExtraction }, names: readonly string[]) => void;
  /** Writes the reading with the status that tells it (`ImportStatusDesk`): the only way this replay's progress reaches its source. */
  readonly status: ImportStatusWriter;
}

/** What a replay of `lines` is given at the start. */
export interface ReplayStart {
  readonly source: string;
  readonly runId: string;
  readonly batch: string;
  readonly from: ImportOrigin;
  readonly lines: readonly HistoryLine[];
  readonly at: number;
}

export class HistoryReplay {
  readonly #host: ReplayHost;
  #running: Promise<void> | undefined;
  #index: Index | undefined;
  #prepared: { readonly lines: readonly HistoryLine[]; readonly found: { readonly zone: string | undefined; readonly index: Index } | undefined } | undefined;
  #notes: { readonly stamp: string; readonly list: readonly Note[] } | undefined;

  constructor(host: ReplayHost) {
    this.#host = host;
  }

  /** Whether a replay waits on the server: the keys coming, the clock, a model, or a stop for the allowance does not (it waits for the person). */
  pending(): boolean {
    const cursor = this.#cursor();
    return cursor !== undefined && cursor.stopped === undefined;
  }

  /** Whether a replay is kept at all: going, waiting on the clock or the keys, or stopped for the allowance and waiting for Carry on. It outlives the import's head. */
  kept(): boolean {
    return this.#cursor() !== undefined;
  }

  /**
   * Whether `runId` is the run of a replay that is tidying or writing its pages now. Its own merge and page pass are not held back by it, as the person's turn
   * or any other run still holds them back: the run is the replay's, which is what drives them.
   */
  finishing(runId: string): boolean {
    const cursor = this.#cursor();
    return cursor !== undefined && cursor.stopped === undefined && cursor.runId === runId && (cursor.phase === "merging" || cursor.phase === "pages");
  }

  /** Whether `source` is being replayed now, or waits for Carry on. */
  reading(source: string): boolean {
    return this.#cursor()?.source === source;
  }

  /**
   * Whether a body can be replayed, found out before the import's source is made: its days, counted in the person's zone as it is now, are at least one and no more
   * than `MAX_DAYS`. The count is kept for `begin` of the same lines, which counts days in the same zone.
   */
  async prepare(lines: readonly HistoryLine[]): Promise<{ readonly zone: string | undefined; readonly index: Index } | undefined> {
    if (this.#prepared?.lines === lines) {
      return this.#prepared.found;
    }
    const zone = this.#host.zone === undefined ? undefined : ((await this.#host.zone()) ?? "UTC");
    const index = await indexLines("", lines, this.#dayFinder(zone));
    const found = index.days.length === 0 || index.days.length > MAX_DAYS ? undefined : { zone, index };
    this.#prepared = { lines, found };
    return found;
  }

  /** The local day of a time in `zone`, or by the host where it keeps none. */
  #dayFinder(zone: string | undefined): (at: number) => Promise<string> {
    if (zone === undefined) {
      return this.#host.dayOf;
    }
    const formats = new Map<string, Intl.DateTimeFormat>();
    return async (at) => localDay(at, zone, formats);
  }

  /**
   * The import is whole (rule 452) and its body well formed: its replay is kept in storage, to be opened and carried on. The first extraction the source carries is
   * answered. A body of no days or of more than `MAX_DAYS` is refused (undefined) before anything is kept.
   */
  async begin(start: ReplayStart): Promise<SourceExtraction | undefined> {
    const host = this.#host;
    const prepared = await this.prepare(start.lines);
    if (prepared === undefined) {
      return undefined;
    }
    // The lines an earlier import read are found by their digests and kept as runs of numbers, so the same lines are skipped whatever happens to other sources.
    const found = host.sources.read.known(start.source, await digestsOf(start.lines));
    const flags = flagsOf(start.lines.length, found.ranges);
    // And which import held which, so forgetting one of them can say how many of these lines are no longer held by any import that is kept.
    host.sources.read.keep(start.source, found.ranges, found.from);
    const index: Index = { ...prepared.index, source: start.source, known: flags, units: unitsOf(start.lines, prepared.index.dayOf, flags) };
    this.#index = index;
    // The parsed lines are held for this one begin and no longer.
    this.#prepared = undefined;
    const fresh = start.lines.length - found.known;
    // What is still to read is all the allowance is made for.
    const estimate = historyEstimate(fresh);
    // Lab: the told pass reads the other assistant's answers too (`told-pass.ts`), on this allowance, so the answers still to read add to it.
    const answers = host.keepsDetails?.() === true ? start.lines.filter((line, at) => line.a !== undefined && flags[at] !== 1).length : 0;
    // The days at the start whose every line an earlier import read are passed at once: the day the reading names is the first it reads.
    const [first, passed] = passKnown(index, 0);
    const cursor: Cursor = {
      source: start.source,
      runId: start.runId,
      baseRun: start.runId,
      ...(prepared.zone === undefined ? {} : { zone: prepared.zone }),
      batch: start.batch,
      from: start.from,
      messages: start.lines.length,
      firstDay: index.days[0] ?? "",
      lastDay: index.days.at(-1) ?? "",
      days: index.days.length,
      phase: "reading",
      // Every line known: the cursor starts at the end, and the first alarm finishes without a call.
      line: first,
      unit: 0,
      taken: 0,
      read: found.known,
      known: found.known,
      ...(found.known > 0 && found.at !== undefined ? { knownAt: found.at } : {}),
      daysDone: passed,
      ...readingDay(index, first),
      facts: 0,
      same: 0,
      changed: 0,
      dropped: 0,
      indexed: 0,
      usd: 0,
      calls: 0,
      // The hard ceiling is twice what the work is expected to cost; the calls are four a unit, eight a page and a few hundred over.
      capUsd: 2 * (estimate.usd + TOLD_USD_PER_ANSWER * answers),
      capCalls: 4 * index.units + 8 * estimate.pages + 200 + (answers > 0 ? TOLD_CALLS_A_UNIT * index.units : 0),
      tries: 0,
      held: 0,
      resumes: 0,
      opened: false,
      at: start.at,
    };
    this.#save(cursor);
    return extractionOf(cursor, "reading");
  }

  /** Opens the run (rule 456). Done once: opening again changes nothing. */
  async open(source: string, runId: string, from: ImportOrigin): Promise<void> {
    const runs = this.#host.runs();
    await runs.open({ runId, kind: "import", title: importRunTitle(from), brief: IMPORT_RUN_BRIEF, source: IMPORT_SOURCE });
    await runs.step(runId, IMPORT_STEP_READING, 0);
    const cursor = this.#cursor();
    if (cursor?.source === source) {
      this.#save({ ...cursor, opened: true });
    }
    this.#host.started?.(runId);
  }

  /** The words were deleted (rule 463): a replay still going ends here, stopped by the person; what it kept stays kept. */
  async deleted(source: string): Promise<void> {
    const cursor = this.#cursor();
    if (cursor?.source !== source) {
      return;
    }
    this.#index = undefined;
    await this.#finish(cursor, { cut: "person", stop: true });
  }

  /**
   * Carry on (change `history_import`): a replay stopped for want of its allowance is given a fresh one, the cost the work left is expected to be (twice it, as the
   * first was), and goes on at its cursor. "gone" for anything else: no such import, or one that is not stopped for the allowance.
   */
  resume(source: string): "done" | "gone" {
    const cursor = this.#cursor();
    if (cursor?.source !== source || cursor.stopped === undefined) {
      return "gone";
    }
    const left = Math.max(0, cursor.messages - cursor.read);
    const estimate = historyEstimate(left);
    // Past the messages, what is left is the tidy and the pages, which `historyEstimate` of the whole prices.
    const all = historyEstimate(cursor.messages);
    const grant = cursor.phase === "reading" ? estimate.usd : all.pagesUsd + 0.02;
    const { stopped: _, paused: __, retryAt: ___, ...rest } = cursor;
    this.#save({
      ...rest,
      capUsd: cursor.usd + 2 * grant,
      capCalls: cursor.calls + 4 * Math.max(1, Math.ceil(left / 10)) + 8 * all.pages + 200,
      tries: 0,
      held: 0,
      resumes: cursor.resumes + 1,
      // The run ended with the stop; a new one is opened for the rest.
      runId: `${cursor.baseRun}r${cursor.resumes + 1}`,
      opened: false,
    });
    this.#host.wakeAt(this.#host.now());
    return "done";
  }

  /** The alarm, or keys that came: a replay carries on within the slice. Never fails its caller. */
  alarm(endsAt: number): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (!this.pending()) {
      return Promise.resolve();
    }
    const running = this.#drive(endsAt)
      .catch((error: unknown) => {
        this.#host.log("import.slice_failed", { history: true });
        this.#host.failed(error);
        // Looked at again soon, not at once: a failure that repeats must not spin the alarm.
        this.#host.wakeAt(this.#host.now() + LOOK_AGAIN_MS);
      })
      .finally(() => {
        this.#running = undefined;
        // Nothing read of the notes outlives the alarm that read it.
        this.#notes = undefined;
      });
    this.#running = running;
    return running;
  }

  async #drive(endsAt: number): Promise<void> {
    for (;;) {
      const cursor = this.#cursor();
      if (cursor === undefined || cursor.stopped !== undefined || (await this.#step(cursor, endsAt)) === "end") {
        return;
      }
    }
  }

  /** One step: the gates it must pass, then a batch of messages, the tidy or the pages. "end" when the replay is over for this alarm, "again" when the next step may start. */
  async #step(first: Cursor, endsAt: number): Promise<"again" | "end"> {
    const host = this.#host;
    const now = host.now();
    if (!host.ready()) {
      // The body is sealed with the keys, but what it waits for is told from memory (rule 456).
      await this.#pause(first, "keys");
      return "end";
    }
    if (!first.opened) {
      await this.open(first.source, first.runId, first.from);
    }
    const cursor = this.#cursor() ?? first;
    if (!host.runs().has(cursor.runId)) {
      // The person stopped it; what it kept stays kept (rule 456).
      await this.#finish(cursor, { cut: "person" });
      return "end";
    }
    if (now >= endsAt - ROOM_MS) {
      host.wakeAt(now + 1000);
      return "end";
    }
    if (cursor.retryAt !== undefined && now < cursor.retryAt) {
      host.wakeAt(cursor.retryAt);
      return "end";
    }
    if (cursor.phase === "reading" && cursor.line >= cursor.messages && cursor.facts + cursor.changed + cursor.same === 0) {
      // The reading is over and wrote nothing (every line was known, or nothing in the new ones was about the person): nothing to tidy, no pages to write, no spend.
      await this.#finish(cursor, {});
      return "end";
    }
    const gate = await this.#gate(cursor);
    if (gate === "end") {
      return "end";
    }
    const ready = this.#cursor() ?? cursor;
    if (ready.phase === "merging") {
      return this.#merge(ready, gate);
    }
    if (ready.phase === "pages") {
      return this.#pages(ready, gate);
    }
    return this.#read(ready, gate);
  }

  /** The allowance, the person's setting and the model, as they are now: the replay goes on, waits, or is stopped. */
  async #gate(cursor: Cursor): Promise<"end" | Gate> {
    const host = this.#host;
    const guard = host.money.guard(this.#access());
    const kept = await host.keeping();
    if (kept.state === "unavailable") {
      await this.#pause(cursor, "keys");
      return "end";
    }
    if (kept.state === "set" && !kept.keeping.remember) {
      await this.#finish(cursor, { cut: "person" });
      return "end";
    }
    if (await this.#limited(cursor, guard)) {
      return "end";
    }
    const models = host.money.models(guard);
    if (models === undefined) {
      await this.#pause(cursor, "provider");
      return "end";
    }
    if (cursor.paused !== undefined) {
      await this.#unpause(cursor);
    }
    return { guard, models, leaveOut: kept.state === "set" ? kept.keeping.leaveOut : [] };
  }

  /** What the guard says stops another call, if anything: the week's Sparks pause the replay, the allowance spent stops it for Carry on. True when it stopped or paused. */
  async #limited(cursor: Cursor, guard: ImportGuard): Promise<boolean> {
    const limit = guard.limit();
    if (limit === undefined) {
      return false;
    }
    if (limit === "allowance") {
      await this.#finish(cursor, { cut: "spend" });
    } else {
      // The week comes back when the Sparks renew; the account's day, the next day: either way it looks again soon.
      await this.#pause(cursor, limit === "week" ? "sparks" : "provider");
    }
    return true;
  }

  /** One batch of one unit of one day: the request, the call, and the write with the cursor moved in the same step. */
  async #read(cursor: Cursor, gate: Gate): Promise<"again" | "end"> {
    const host = this.#host;
    if (host.turning?.() === true || host.yielding?.() === true) {
      host.wakeAt(host.now() + BUSY_MS);
      return "end";
    }
    const index = await this.#indexOf(cursor);
    if (index === "gone") {
      await this.#finish(cursor, { cut: "person", stop: true });
      return "end";
    }
    if (cursor.line >= index.lines.length) {
      this.#save({ ...cursor, phase: "merging", held: 0 });
      await this.#progress(this.#cursor() ?? cursor);
      return "again";
    }
    const day = index.dayOf[cursor.line] ?? 0;
    const groups = groupsOf(index, day);
    const group = groups[cursor.unit];
    if (group === undefined || cursor.taken >= group.length) {
      return this.#nextUnit(cursor, index, day, groups.length);
    }
    if (cursor.taken === 0 && cursor.unit === 0) {
      await this.#takeIn(cursor, gate);
    }
    const planned = await this.#plan(cursor, index, day, group, gate);
    const answer = await askBatch(this.#caller(gate.models.read), () => gate.guard.limit() === undefined, planned.request, host.log);
    if (answer === "aborted") {
      host.wakeAt(host.now() + BUSY_MS);
      return "end";
    }
    if (answer === "failed") {
      return this.#unanswered(cursor, gate.guard);
    }
    return this.#judgeAndWrite(cursor, index, planned, answer, gate);
  }

  /** How many told notes the last batch's write kept, for its log line. */
  #toldKept = 0;

  /** The answer to a batch: the guesses judged, the writes made with the cursor moved in the same step, and what was done said in the log. */
  async #judgeAndWrite(cursor: Cursor, index: Index, planned: Planned, answer: SweepAnswer, gate: Gate): Promise<"again" | "end"> {
    const host = this.#host;
    const wrote = emptyWrote();
    const judged = await judgeGuesses(this.#caller(gate.models.read), () => gate.guard.limit() === undefined, planned, answer, wrote, IMPORT_RULE);
    if (judged === "aborted") {
      host.wakeAt(host.now() + BUSY_MS);
      return "end";
    }
    // Lab: what the other assistant told the person, from its answers to the messages this batch holds (`told-pass.ts`).
    const told =
      host.keepsDetails?.() === true ? await askTold(this.#caller(gate.models.read), () => gate.guard.limit() === undefined, toldReplies(index, planned)) : [];
    if (told === "aborted") {
      host.wakeAt(host.now() + BUSY_MS);
      return "end";
    }
    const written = await this.#write(cursor, index, planned, judged, gate, wrote, told);
    if (written === "gone") {
      return "end";
    }
    if (written === "off") {
      await this.#finish(this.#cursor() ?? cursor, { cut: "person" });
      return "end";
    }
    host.changed();
    host.log("import.read", {
      history: true,
      day: planned.day,
      days: cursor.days,
      facts: wrote.added,
      told: this.#toldKept,
      reinforced: wrote.reinforced,
      changed: wrote.updated + wrote.superseded,
      dropped: Object.values(wrote.dropped).reduce((sum, count) => sum + count, 0),
      lost: wrote.lost,
      calls: this.#cursor()?.calls ?? cursor.calls,
      cost_micro_usd: microUsd(this.#cursor()?.usd ?? cursor.usd),
    });
    return "again";
  }

  /** The day's units are done: the next day begins (the index takes in what the day wrote), or the next unit of the day. */
  async #nextUnit(cursor: Cursor, index: Index, day: number, units: number): Promise<"again" | "end"> {
    const next = cursor.unit + 1;
    if (next < units) {
      this.#save({ ...cursor, unit: next, taken: 0 });
      return "again";
    }
    // The days after it whose every line an earlier import read are passed with it.
    const [line, passed] = passKnown(index, index.starts[day + 1] ?? index.lines.length);
    const moved: Cursor = {
      ...cursor,
      line,
      unit: 0,
      taken: 0,
      daysDone: cursor.daysDone + 1 + passed,
      // The day the reading is on now: never one an earlier import read, which the reading passed.
      ...readingDay(index, line),
    };
    this.#save(moved);
    await this.#progress(moved);
    await this.#host.runs().step(moved.runId, IMPORT_STEP_READING, Math.floor((80 * moved.daysDone) / Math.max(1, moved.days)));
    return "again";
  }

  /** Before a day's first unit: the facts the days before wrote are taken into the index, on the import's allowance, so a fact replayed on Monday is found on Tuesday. */
  async #takeIn(cursor: Cursor, gate: Gate): Promise<void> {
    const { takeIn } = this.#host.money;
    if (takeIn === undefined || gate.models.embedder === undefined || cursor.facts + cursor.changed <= cursor.indexed) {
      return;
    }
    await takeIn(gate.models.embedder, () => gate.guard.limit() === undefined);
    const now = this.#cursor() ?? cursor;
    this.#save({ ...now, indexed: cursor.facts + cursor.changed });
  }

  /** The request for the batch: the lines taken, the memory as of their day, and the facts nearest them by meaning. */
  async #plan(cursor: Cursor, index: Index, day: number, group: readonly number[], gate: Gate): Promise<Planned> {
    const host = this.#host;
    const dayName = index.days[day] ?? cursor.firstDay;
    const batchLimit = cursor.limit ?? SWEEP_MAX_MESSAGES;
    const lines = group.slice(cursor.taken, cursor.taken + batchLimit);
    const messages = lines.map((line) => messageOf(index, line, dayName));
    const digests = await digestsOf(lines.flatMap((line) => index.lines[line] ?? []));
    const replies = new Map(lines.flatMap((line) => (index.lines[line]?.r === undefined ? [] : [[line + 1, index.lines[line].r] as const])));
    const notes = await this.#known();
    // The memory as of that day: a fact whose last day is before it is no longer current there. Nothing is written to it.
    const current = notes.filter((note) => note.until === undefined || note.until >= dayName);
    const memory = memoryOf(current, host.now());
    const embedder = gate.models.embedder;
    const ask =
      host.money.related === undefined || embedder === undefined
        ? undefined
        : (text: string, limit: number) => host.money.related?.(text, limit, embedder) ?? Promise.resolve([]);
    const near = await nearOf(ask, messages);
    const request = sweepRequest(
      messages,
      replies,
      { ...memory.memory, near },
      host.personName?.(),
      batchLimit,
      false,
      false,
      host.keepsDetails?.() === true,
      host.standingTastes?.() === true,
      true,
    );
    const around = group
      .slice(Math.max(0, cursor.taken - SWEEP_SCOPE_BEFORE), cursor.taken + SWEEP_MAX_MESSAGES + SWEEP_SCOPE_AFTER)
      .map((line) => messageOf(index, line, dayName));
    return {
      day,
      group,
      lines,
      digests,
      request,
      versions: new Map(notes.map((note) => [note.id, note.version])),
      conversation: around,
    };
  }

  /** The notes as they are now, read once in the slice while the notes' stamp holds. */
  async #known(): Promise<readonly Note[]> {
    const stamp = this.#host.notesStamp?.();
    if (stamp !== undefined && this.#notes?.stamp === stamp) {
      return this.#notes.list;
    }
    // The stamp is read before the notes, so a change made while they are read moves it on and they are read again.
    const list = await this.#host.serialize(() => this.#host.notes.list({ limit: MAX_NOTES }));
    this.#notes = stamp === undefined ? undefined : { stamp, list };
    return list;
  }

  /**
   * One call of the model: no tool, no command and no reach to the person's other data, only the instruction and the fenced messages. Cut off the moment a turn
   * starts or other work is due. Its cost is booked by the guard the model is built on, onto the import's ledger.
   */
  #caller(model: LabelModel): StepCaller {
    const host = this.#host;
    return async (request): Promise<StepCall> => {
      if (host.turning?.() === true || host.yielding?.() === true) {
        return { text: undefined, cut: undefined, aborted: true, provider: undefined };
      }
      const controller = new AbortController();
      const watch = setInterval(() => {
        if (host.turning?.() === true || host.yielding?.() === true) {
          controller.abort();
        }
      }, WATCH_MS);
      try {
        const answer = await untilAborted(
          model({
            system: request.system,
            user: request.user,
            maxTokens: request.maxTokens,
            signal: controller.signal,
            ...(request.schema === undefined ? {} : { schema: request.schema }),
          }),
          controller.signal,
        );
        return { text: answer.text, cut: partialOf(answer), aborted: controller.signal.aborted || host.turning?.() === true, provider: answer.provider };
      } catch (error) {
        if (!controller.signal.aborted) {
          host.failed(error);
        }
        return { text: undefined, cut: undefined, aborted: controller.signal.aborted || host.turning?.() === true, provider: undefined };
      } finally {
        clearInterval(watch);
      }
    };
  }

  /** A call or answer that failed: one more try at once, then later and later, and the replay paused (never ended) after `MAX_UNANSWERED` in a row. */
  async #unanswered(first: Cursor, guard: ImportGuard): Promise<"again" | "end"> {
    const host = this.#host;
    // What the call cost was booked to the cursor while it went: it is read again, never written over.
    const cursor = this.#cursor() ?? first;
    // The allowance or the week used up with it is no outage: the gates say so.
    if (guard.limit() !== undefined) {
      return "again";
    }
    const tries = Math.min(cursor.tries + 1, MAX_UNANSWERED);
    if (tries < MAX_TRIES) {
      this.#save({ ...cursor, tries });
      return "again";
    }
    const retryAt = host.now() + Math.min(LOOK_AGAIN_MS * 2 ** Math.max(0, tries - MAX_TRIES), RETRY_MAX_MS);
    const waiting: Cursor = { ...cursor, tries, retryAt };
    this.#save(waiting);
    if (tries >= MAX_UNANSWERED) {
      await this.#pause(waiting, "provider");
    }
    host.wakeAt(retryAt);
    return "end";
  }

  /**
   * The answer checked and written, in a step of its own among the frames (so the setting it is held to is the one at the moment of the write), with the cursor
   * moved in the same step: a restart redoes at most the call, never the writes.
   */
  async #write(
    cursor: Cursor,
    index: Index,
    planned: Planned,
    answer: Parameters<typeof writeAnswer>[1],
    gate: Gate,
    wrote: Wrote,
    told: readonly ToldItem[] = [],
  ): Promise<"done" | "off" | "gone"> {
    const host = this.#host;
    this.#toldKept = 0;
    const store = host.announcing({ cause: "import", thread: () => undefined, runId: cursor.runId, source: () => IMPORT_SOURCE, outside: () => true });
    const policy = replayPolicy(cursor, index);
    const stepHost: StepHost = {
      sources: host.sources,
      now: host.now,
      personName: () => host.personName?.(),
      ...(host.standingTastes === undefined ? {} : { standingTastes: host.standingTastes }),
      ...(host.ownNames === undefined ? {} : { ownNames: host.ownNames }),
      ...(host.keepDetail === undefined ? {} : { keepDetail: host.keepDetail }),
      ...(host.ownDetails === undefined ? {} : { ownDetails: host.ownDetails }),
    };
    return store.step(async (notes) => {
      const now = this.#cursor();
      // The words were deleted, or the replay ended or moved, while the call went: nothing of them is written (rule 463).
      if (now === undefined || now.source !== cursor.source || !host.sources.bodies.has(cursor.source)) {
        return "gone";
      }
      if (now.line !== cursor.line || now.unit !== cursor.unit || now.taken !== cursor.taken || now.phase !== "reading") {
        return "gone";
      }
      const kept = await host.keeping();
      if (kept.state === "unavailable") {
        return "gone";
      }
      if (kept.state === "set" && !kept.keeping.remember) {
        return "off";
      }
      const view = await host.notes.list({ limit: MAX_NOTES });
      await writeAnswer(
        {
          notes,
          host: stepHost,
          batch: planned,
          included: planned.request.included,
          conversation: planned.conversation,
          view,
          leaveOut: gate.leaveOut,
          policy,
          wrote,
        },
        answer,
      );
      // Told notes in the same step: never a fact about the person, outside (another company's assistant wrote them), dated by the message they answer.
      if (told.length > 0) {
        const held = await host.notes.list({ limit: MAX_NOTES, withTold: true });
        this.#toldKept = await writeTold(notes, held, told, (seq) => ({ sourceOrigin: policy.originOf(seq), outside: true, ...dayIfAny(policy.dayOf(seq)) }), {
          by: "import",
          from: cursor.from,
          now: host.now(),
          leaveOut: gate.leaveOut,
        });
      }
      // The cursor moves with the facts, in this step, and so does the ledger: what this batch covered is read, here and from now on. A restart repeats the call and
      // replaces the row of the same number, never adds one.
      const covered = coveredOf(planned.request.included, answer);
      host.sources.read.add(cursor.source, planned.lines[0] ?? 0, planned.digests.subarray(0, covered.taken * READ_DIGEST_BYTES));
      this.#advance(now, index, planned, covered, wrote);
      this.#clearRetry();
      return "done";
    });
  }

  /**
   * The cursor after a batch was written: past the messages the answer covered (all of them, or for an answer that broke off those before its last whole op; none
   * covered, the next try takes half the batch, and a batch of one is let go), with what the batch kept counted.
   */
  #advance(now: Cursor, index: Index, planned: Planned, covered: Covered, wrote: Wrote): void {
    const taken = covered.taken;
    wrote.lost = covered.lost === true ? taken : 0;
    const dayName = index.days[planned.day];
    const { limit: _, ...rest } = now;
    this.#save({
      ...rest,
      ...(covered.next === undefined ? {} : { limit: covered.next }),
      taken: now.taken + taken,
      read: now.read + taken,
      facts: now.facts + wrote.added,
      same: now.same + wrote.reinforced + wrote.corroborated,
      changed: now.changed + wrote.updated + wrote.superseded,
      dropped: now.dropped + Object.values(wrote.dropped).reduce((sum, count) => sum + count, 0),
      tries: 0,
      ...(dayName === undefined ? {} : { day: dayName }),
    });
  }

  /** The per-subject merge, on the import's allowance, until no group is due or the allowance is spent; only where it is on. */
  async #merge(cursor: Cursor, gate: Gate): Promise<"again" | "end"> {
    const host = this.#host;
    const { merge } = host.money;
    if (merge === undefined || gate.models.check === undefined) {
      this.#save({ ...cursor, phase: "pages", held: 0 });
      await this.#progress(this.#cursor() ?? cursor);
      return "again";
    }
    const report = await merge({
      guard: gate.guard,
      usd: Math.max(0, cursor.capUsd - cursor.usd),
      calls: Math.max(0, cursor.capCalls - cursor.calls),
      model: gate.models.background,
      check: gate.models.check,
    });
    const now = this.#cursor() ?? cursor;
    if (report !== undefined && report.again === 0) {
      this.#save({ ...now, phase: "pages", held: 0 });
      await this.#progress(this.#cursor() ?? now);
      return "again";
    }
    // Still due, or held back by a turn, the keys or the setting: it is asked again; held back too long, the nights carry the rest.
    const held = report === undefined || report.calls === 0 ? now.held + 1 : 0;
    if (held >= MAX_HELD) {
      this.#save({ ...now, phase: "pages", held: 0 });
      return "again";
    }
    this.#save({ ...now, held });
    if (report === undefined) {
      host.wakeAt(host.now() + LOOK_AGAIN_MS);
      return "end";
    }
    return "again";
  }

  /** The pages, on the import's allowance: asked for on every alarm until they are written, since what arms the models is lost with the object. */
  async #pages(cursor: Cursor, gate: Gate): Promise<"again" | "end"> {
    const host = this.#host;
    const { rebuild } = host.money;
    if (rebuild === undefined) {
      await this.#finish(cursor, {});
      return "end";
    }
    const answer = await rebuild({
      id: cursor.source,
      guard: gate.guard,
      usd: Math.max(0, cursor.capUsd - cursor.usd),
      calls: Math.max(0, cursor.capCalls - cursor.calls),
      model: gate.models.turn,
      ...(gate.models.check === undefined ? {} : { checkModel: gate.models.check }),
      ...(gate.models.writer === undefined ? {} : { writerModel: gate.models.writer }),
    });
    const now = this.#cursor() ?? cursor;
    if (answer.started) {
      this.#save({ ...now, pages: { done: 0, of: answer.pages }, held: 0 });
      await this.#progress(this.#cursor() ?? now);
      host.wakeAt(host.now() + PAGES_LOOK_MS);
      return "end";
    }
    // The progress of a rebuild going is this import's own only once it has been told this one started (or when the pages are idle in the queue): a person's own
    // rebuild, or the night's, answers `running` with its own.
    const progress = answer.why === "idle" || now.pages !== undefined ? answer.progress : undefined;
    if (progress !== undefined && (now.pages?.done !== progress.done || now.pages?.of !== progress.total)) {
      this.#save({ ...now, pages: { done: Math.min(progress.done, progress.total), of: progress.total } });
      await this.#progress(this.#cursor() ?? now);
    }
    return this.#pagesEnded(answer, now);
  }

  /** Why the pages did not start: another rebuild going, the queue left to the nights, the person off, or nothing to write. */
  async #pagesEnded(answer: Exclude<RebuildAnswer, { readonly started: true }>, now: Cursor): Promise<"again" | "end"> {
    const host = this.#host;
    switch (answer.why) {
      case "running":
        // Another rebuild is going (the person's, or this one): its progress is looked at again soon.
        host.wakeAt(host.now() + PAGES_LOOK_MS);
        return this.#heldOn(this.#cursor() ?? now);
      case "idle":
        // The pages the allowance did not reach stay in the queue for the nights, as a rebuild's always have: every message is read, so there is nothing to carry on.
        await this.#finish(this.#cursor() ?? now, {});
        return "end";
      case "off":
        await this.#finish(this.#cursor() ?? now, { cut: "person" });
        return "end";
      default:
        // Nothing to write, no batch mode, or a cooldown that is not an import's: the pages come as the facts do, or with the nights.
        await this.#finish(this.#cursor() ?? now, {});
        return "end";
    }
  }

  /** The pages running too long without their own progress moving: left to the nights. */
  async #heldOn(cursor: Cursor): Promise<"end"> {
    const held = cursor.held + 1;
    if (held >= MAX_HELD * 30) {
      await this.#finish(cursor, {});
      return "end";
    }
    this.#save({ ...cursor, held });
    return "end";
  }

  /** The replay waits for `why`: said on the source and on the run, and looked at again soon (the keys wake it themselves). */
  async #pause(cursor: Cursor, why: Pause): Promise<void> {
    const host = this.#host;
    if (cursor.paused !== why) {
      const paused: Cursor = { ...cursor, paused: why };
      this.#save(paused);
      await this.#progress(paused);
      if (paused.opened) {
        await host.runs().hold(paused.runId, IMPORT_WAITING_LABEL);
      }
    }
    if (why !== "keys") {
      host.wakeAt(host.now() + (why === "provider" && cursor.retryAt !== undefined ? Math.max(0, cursor.retryAt - host.now()) : PAUSE_MS));
    }
  }

  async #unpause(cursor: Cursor): Promise<void> {
    const { paused: _, ...rest } = cursor;
    this.#save(rest);
    await this.#progress(rest);
    if (rest.opened) {
      await this.#host.runs().hold(rest.runId, undefined);
    }
  }

  #clearRetry(): void {
    const cursor = this.#cursor();
    if (cursor?.retryAt !== undefined) {
      const { retryAt: _, ...rest } = cursor;
      this.#save(rest);
    }
  }

  /** The source says where the replay is: the day it has reached, the pages, why it waits (counts and days alone). */
  async #progress(cursor: Cursor): Promise<void> {
    const host = this.#host;
    try {
      await host.status.progress(cursor.source, extractionOf(cursor, "reading"), { began: cursor.at });
    } catch (error) {
      host.failed(error);
    }
  }

  /**
   * The replay ends: done, or stopped. Stopped for the allowance it keeps its cursor and waits for Carry on; stopped by the person or done it forgets it. The allowance
   * stops a replay only while messages are left to read: once every message is read there is nothing to carry on, the tidy and the pages stop spending (the pages not
   * reached stay queued for the nights) and the import ends done. The end is owed whole (`host.ended`): the source's reading and status are written by it, not here.
   */
  async #finish(first: Cursor, given: { readonly cut?: Cut; readonly stop?: boolean }): Promise<void> {
    const host = this.#host;
    const stop = given.stop === true;
    const cut = given.cut === "spend" && first.read >= first.messages ? undefined : given.cut;
    const how: { readonly cut?: Cut; readonly stop?: boolean } = { ...(cut === undefined ? {} : { cut }), ...(stop ? { stop } : {}) };
    const { paused: _, retryAt: __, ...cursor } = first;
    this.#index = undefined;
    this.#prepared = undefined;
    if (cut === "spend") {
      this.#save({ ...cursor, stopped: "spend" });
    } else {
      host.storage.kv.delete(CURSOR_KEY);
    }
    const extraction = extractionOf(cursor, cut === undefined ? "done" : "stopped", cut);
    await this.#close(cursor, how);
    if (cursor.facts + cursor.same > 0) {
      host.filed?.();
    }
    if (cursor.facts > 0) {
      host.saw?.({ fact: "imported", count: cursor.facts });
    }
    host.ended?.(
      {
        runId: cursor.runId,
        source: cursor.source,
        kept: cursor.facts,
        read: cursor.facts + cursor.same,
        failed: cut === "failed",
        extraction,
        began: cursor.at,
      },
      [],
    );
    host.log("import.ended", {
      history: true,
      outcome: cut === undefined ? "done" : "stopped",
      cut,
      days: cursor.days,
      done: cursor.daysDone,
      read: cursor.read,
      known: cursor.known,
      facts: cursor.facts,
      same: cursor.same,
      changed: cursor.changed,
      dropped: cursor.dropped,
      calls: cursor.calls,
      cost_micro_usd: microUsd(cursor.usd),
      cost_usd: cursor.usd,
    });
  }

  /** The run's last steps and its end: stopped when the person deleted the body, done when a day was read, failed when none was. */
  async #close(cursor: Cursor, how: { readonly cut?: Cut; readonly stop?: boolean }): Promise<void> {
    const runs = this.#host.runs();
    if (how.stop === true) {
      await runs.stop(cursor.runId);
      return;
    }
    if (!runs.has(cursor.runId)) {
      return;
    }
    await runs.hold(cursor.runId, undefined);
    await runs.step(cursor.runId, importFoundStep(cursor.facts + cursor.same), 80);
    await runs.step(cursor.runId, IMPORT_STEP_FILING, 90);
    await runs.step(cursor.runId, importFiledStep(0), 99);
    await runs.end(cursor.runId, cursor.read > 0 ? "done" : "failed");
  }

  /** The ledger of the import's allowance as the account asks for it and books to it: the cursor's own numbers. */
  #access(): ImportAccess {
    return {
      ledger: () => {
        const cursor = this.#cursor();
        return cursor === undefined
          ? undefined
          : { source: cursor.source, capUsd: cursor.capUsd, capCalls: cursor.capCalls, usd: cursor.usd, calls: cursor.calls };
      },
      book: (usd, calls) => {
        const cursor = this.#cursor();
        if (cursor !== undefined) {
          this.#save({ ...cursor, usd: cursor.usd + usd, calls: cursor.calls + calls });
        }
      },
    };
  }

  /** The body parsed into the index, once for as long as this object lives: "gone" when the body is no longer kept whole. */
  async #indexOf(cursor: Cursor): Promise<Index | "gone"> {
    if (this.#index?.source === cursor.source) {
      return this.#index;
    }
    const body = this.#host.sources.bodies.body(cursor.source);
    const parsed = body === undefined ? undefined : parseHistory(body);
    if (parsed?.ok !== true) {
      return "gone";
    }
    // The lines skipped at the start are the ones kept then, whatever has happened to other sources since.
    const known = flagsOf(parsed.lines.length, this.#host.sources.read.ranges(cursor.source));
    this.#index = await indexLines(cursor.source, parsed.lines, this.#dayFinder(cursor.zone), known);
    return this.#index;
  }

  #cursor(): Cursor | undefined {
    return cursorOf(this.#host.storage.kv.get(CURSOR_KEY));
  }

  #save(cursor: Cursor): void {
    this.#host.storage.kv.put(CURSOR_KEY, cursor);
  }
}

/** What the gates of a step hand on: the import's guard, the models built on it, and the topics the person leaves out. */
interface Gate {
  readonly guard: ImportGuard;
  readonly models: ReplayModels;
  readonly leaveOut: readonly string[];
}

/**
 * How a history's quotes are found (`SweepRule.findsQuote`): by the second look at guesses and by the checks alike, so a guess is judged against the very
 * message its fact will cite.
 */
const IMPORT_RULE = { findsQuote: true } as const;

/** The write policy of a history: facts quoted from the export's messages, written as the import's, dated by the day each was said. */
function replayPolicy(cursor: Cursor, index: Index): WritePolicy {
  return {
    by: "import",
    outside: true,
    said: false,
    counts: true,
    from: cursor.from,
    // A birthday is the person's own wherever it is said; a name in an export is as likely a contact's.
    detailTypes: ["birthday"],
    keepsDetails: false,
    // The export's model copies a quote word for word but often names the wrong message of the batch: the one message that holds the quote is its source.
    ...IMPORT_RULE,
    // A value the export said changed on a later day keeps the one it replaced, dated, behind it: an update never wipes what the person said before.
    keepsPast: true,
    originOf: () => ({ kind: "import", batch: cursor.batch, from: cursor.from }),
    dayOf: (seq) => index.days[index.dayOf[seq - 1] ?? -1],
    // A replayed fact never changes one the person said, wrote, pinned or marked sensitive, nor one dated after the message that would change it: an older export never overwrites a later fact.
    targetable: importTargetable,
    alreadyCites: importCites,
  };
}

/**
 * Whether a replayed fact said on `factDay` may change `note`, as the call was shown it (`shown`): the import's rule for what a change may reach (`changeable`: not a
 * fact the person said to Sylo, wrote or edited, pinned, marked sensitive or archived), and the ordering rule: not one dated after the message (an older export never
 * overwrites a later fact). A note with no day, or a message with none, is not held to the ordering.
 */
export function importTargetable(note: Note, shown: number | undefined, factDay: string | undefined): boolean {
  return changeable(note, shown, "import") && (note.day === undefined || factDay === undefined || note.day <= factDay);
}

/** Whether `note` already rests on this very saying: the same source and the same words, which a message read again is no second saying of. */
export function importCites(note: Note, source: string, quote: string): boolean {
  return note.sources?.some((ref) => ref.source === source && ref.quote === quote) === true;
}

function messageOf(index: Index, line: number, day: string): SweepMessage {
  const held = index.lines[line];
  // The model names a message by a number from 1, as the sweep's seqs run: line `n` of the body is message `n + 1`.
  return {
    seq: line + 1,
    from: "person",
    text: held?.t ?? "",
    ...(held === undefined ? {} : { at: held.at }),
    day: index.days[index.dayOf[line] ?? -1] ?? day,
    thread: `h${held?.c ?? 0}`,
  };
}

/** The lines of day `day` grouped by conversation, the conversations in the order of their first line. */
function groupsOf(index: Index, day: number): number[][] {
  const groups = new Map<number, number[]>();
  const [from, to] = [index.starts[day] ?? 0, index.starts[day + 1] ?? index.lines.length];
  for (let line = from; line < to; line += 1) {
    if (index.known[line] === 1) {
      continue;
    }
    const c = index.lines[line]?.c ?? 0;
    const held = groups.get(c);
    if (held === undefined) {
      groups.set(c, [line]);
    } else {
      held.push(line);
    }
  }
  return [...groups.values()];
}

/** The index of a body's lines: the local day of each, found by the quarter hour, and where each day starts. */
async function indexLines(
  source: string,
  lines: readonly HistoryLine[],
  dayOf: (at: number) => Promise<string>,
  known: Uint8Array = new Uint8Array(lines.length),
): Promise<Index> {
  const found = new Map<number, string>();
  const days: string[] = [];
  const numbers = new Uint32Array(lines.length);
  const starts: number[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    if (line === undefined) {
      continue;
    }
    const bucket = Math.floor(line.at / BUCKET_MS);
    let day = found.get(bucket);
    if (day === undefined) {
      day = await dayOf(line.at);
      found.set(bucket, day);
    }
    if (days.at(-1) !== day) {
      days.push(day);
      starts.push(at);
    }
    numbers[at] = days.length - 1;
  }
  starts.push(lines.length);
  return { source, lines, days, dayOf: numbers, starts: Uint32Array.from(starts), units: unitsOf(lines, numbers, known), known };
}

/** How many (conversation, day) units the lines not known hold. */
function unitsOf(lines: readonly HistoryLine[], dayOf: Uint32Array, known: Uint8Array): number {
  let units = 0;
  let seen = new Set<number>();
  let day = -1;
  for (let at = 0; at < lines.length; at += 1) {
    if (dayOf[at] !== day) {
      day = dayOf[at] ?? 0;
      seen = new Set();
    }
    const line = lines[at];
    if (line !== undefined && known[at] !== 1 && !seen.has(line.c)) {
      seen.add(line.c);
      units += 1;
    }
  }
  return units;
}

/** The day the reading is on at `line` (the last day once it has read through), where the body has one. */
function readingDay(index: Index, line: number): { readonly day?: string } {
  const day = index.days[index.dayOf[Math.min(line, index.lines.length - 1)] ?? 0];
  return day === undefined ? {} : { day };
}

/** From the start of a day at `line`, past every day whose lines are all known: the line it reaches and how many days it passed. */
function passKnown(index: Index, line: number): [number, number] {
  let [at, days] = [line, 0];
  while (at < index.lines.length) {
    const day = index.dayOf[at] ?? 0;
    const to = index.starts[day + 1] ?? index.lines.length;
    if (index.known.subarray(at, to).some((flag) => flag !== 1)) {
      break;
    }
    at = to;
    days += 1;
  }
  return [at, days];
}

/** What the source says of the replay: the wire's `extraction`, with the history member (days, counts and fixed words only). */
function extractionOf(cursor: Cursor, state: "reading" | "done" | "stopped", cut?: Cut): SourceExtraction {
  const done = state === "done";
  const waiting = cursor.paused === undefined ? cursor.phase : "paused";
  const phase = done ? "done" : waiting;
  const chunks = cursor.days + 1;
  // The days replayed, and one more once the pages are written: done exactly when the reading is.
  const finished = done ? chunks : Math.min(cursor.daysDone, chunks - 1);
  const pages = cursor.pages === undefined ? undefined : { done: done ? cursor.pages.of : Math.min(cursor.pages.done, cursor.pages.of), of: cursor.pages.of };
  return {
    state,
    chunks,
    done: finished,
    facts: cursor.facts,
    same: cursor.same,
    leftOut: 0,
    dropped: cursor.dropped,
    skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    ...(state === "stopped" && cut !== undefined ? { cut } : {}),
    history: {
      phase,
      from: cursor.firstDay,
      to: cursor.lastDay,
      ...(cursor.day === undefined || done ? {} : { day: cursor.day }),
      messages: cursor.messages,
      read: done ? cursor.messages : Math.min(cursor.read, cursor.messages),
      ...knownMembers(cursor),
      ...(pages === undefined ? {} : { pages }),
      ...(cursor.paused === undefined || done ? {} : { paused: cursor.paused }),
    },
  };
}

/** What the source says of the lines an earlier import had read: their count and the time of the earliest such import, only when there are some. */
function knownMembers(cursor: Cursor): { readonly known?: number; readonly knownAt?: number } {
  if (cursor.known === 0) {
    return {};
  }
  return { known: cursor.known, ...(cursor.knownAt === undefined ? {} : { knownAt: cursor.knownAt }) };
}

function whole(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/** Whether `value` is a count within `max`, or not there (a cursor kept before the read ledger has no `known`). */
function absentOr(value: unknown, max: number): boolean {
  return value === undefined || whole(value, max);
}

/** The lines an earlier import had read, as the cursor holds them: none for a cursor kept before the read ledger. */
function knownOf(held: Record<string, unknown>): { readonly known: number; readonly knownAt?: number } {
  return { known: typeof held.known === "number" ? held.known : 0, ...(typeof held.knownAt === "number" ? { knownAt: held.knownAt } : {}) };
}

function money(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

const PHASES: readonly Phase[] = Object.freeze(["reading", "merging", "pages"] as const);
const PAUSES: readonly Pause[] = Object.freeze(["keys", "provider", "sparks"] as const);

function cursorOf(value: unknown): Cursor | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const held = value as Record<string, unknown>;
  const from = sourceOrigins.find((each) => each === held.from);
  const phase = PHASES.find((each) => each === held.phase);
  const pages = typeof held.pages === "object" && held.pages !== null ? (held.pages as Record<string, unknown>) : undefined;
  if (
    typeof held.source !== "string" ||
    typeof held.runId !== "string" ||
    typeof held.baseRun !== "string" ||
    typeof held.batch !== "string" ||
    typeof held.firstDay !== "string" ||
    typeof held.lastDay !== "string" ||
    from === undefined ||
    phase === undefined ||
    !whole(held.messages, 4_000_000) ||
    !whole(held.days, 40_000) ||
    !whole(held.line, 4_000_000) ||
    !whole(held.unit, 4_000_000) ||
    !whole(held.taken, 4_000_000) ||
    !whole(held.read, 4_000_000) ||
    !absentOr(held.known, 4_000_000) ||
    !absentOr(held.knownAt, Number.MAX_SAFE_INTEGER) ||
    !whole(held.daysDone, 40_000) ||
    !whole(held.facts, 1_000_000) ||
    !whole(held.same, 1_000_000) ||
    !whole(held.changed, 1_000_000) ||
    !whole(held.dropped, 10_000_000) ||
    !whole(held.indexed, 10_000_000) ||
    !money(held.usd) ||
    !whole(held.calls, 10_000_000) ||
    !money(held.capUsd) ||
    !whole(held.capCalls, 10_000_000) ||
    !whole(held.tries, 100) ||
    !whole(held.held, 1_000_000) ||
    !whole(held.resumes, 1000) ||
    !whole(held.at, Number.MAX_SAFE_INTEGER)
  ) {
    return undefined;
  }
  return {
    source: held.source,
    runId: held.runId,
    baseRun: held.baseRun,
    ...(typeof held.zone === "string" ? { zone: held.zone } : {}),
    batch: held.batch,
    from,
    messages: held.messages,
    firstDay: held.firstDay,
    lastDay: held.lastDay,
    days: held.days,
    phase,
    line: held.line,
    unit: held.unit,
    taken: held.taken,
    read: held.read,
    ...knownOf(held),
    daysDone: held.daysDone,
    ...(typeof held.day === "string" ? { day: held.day } : {}),
    facts: held.facts,
    same: held.same,
    changed: held.changed,
    dropped: held.dropped,
    indexed: held.indexed,
    usd: held.usd,
    calls: held.calls,
    capUsd: held.capUsd,
    capCalls: held.capCalls,
    ...(whole(pages?.done, 20_000) && whole(pages?.of, 20_000) ? { pages: { done: pages.done, of: pages.of } } : {}),
    ...(PAUSES.find((each) => each === held.paused) === undefined ? {} : { paused: held.paused as Pause }),
    ...(held.stopped === "spend" ? { stopped: "spend" as const } : {}),
    tries: held.tries,
    ...(whole(held.retryAt, Number.MAX_SAFE_INTEGER) ? { retryAt: held.retryAt } : {}),
    held: held.held,
    resumes: held.resumes,
    ...(whole(held.limit, SWEEP_MAX_MESSAGES) && held.limit >= 1 ? { limit: held.limit } : {}),
    opened: held.opened === true,
    at: held.at,
  };
}

/** The other assistant's answers to the messages a batch's request holds, each with the message it answers, numbered by the message's seq (`told-pass.ts`). */
function toldReplies(index: Index, planned: Planned): ToldReply[] {
  return planned.request.included.flatMap((message) => {
    const line = index.lines[message.seq - 1];
    return line?.a === undefined ? [] : [{ n: message.seq, reply: line.a, before: line.t }];
  });
}

function dayIfAny(day: string | undefined): { readonly day?: string } {
  return day === undefined ? {} : { day };
}
