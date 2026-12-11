// The reading of an import (client protocol, rules 455 to 460): the body cut into chunks, one call of the background model for each, with no tool,
// the chunk fenced as data under an instruction the server fixes; what comes back is held to the schema and the checks of `@sylo/loop/extract`
// and can become only a fact, written through the notes as any fact of the person's is (`by` `import`, a citation of the import source with its
// quote), or reinforce one kept. It runs on the object's alarm, a slice at a time, and what it needs to carry on is kept in storage as counts and
// ids alone (never a word of the paste, a fact, a quote or a subject), so a restart or a sleep resumes at the chunk it had reached and neither
// resets the spend. The person stopping the run, deleting the words, or turning Remember off ends it where it stands, what was kept staying kept.
//
// Each open of a sealed record costs CPU (about 150 µs), so the reading does no whole-body work per chunk. Where each chunk starts and ends, and
// how long each of the body's sealed parts is, are held in memory (numbers alone, never at rest) once the body has been cut, and a chunk then
// opens only the parts it spans. The notes a chunk is checked against, and the subjects its call is told, are read once in an alarm's slice
// and held for that slice alone, while the notes' stamp says nothing but this reading changed them: what the reading writes is applied to what
// it holds, and anything else moving the stamp has them read again.

import {
  type Ceiling,
  type CheckContext,
  canSpend,
  checkExtracted,
  type Deduped,
  dayKey,
  dedupeAgainst,
  EXTRACT_MAX_FACTS,
  EXTRACT_MAX_TOLD,
  emptyLedger,
  extractRequest,
  IMPORT_CEILING,
  IMPORT_DAY_CEILING,
  importChunks,
  type KeptFact,
  type KnownFact,
  type Ledger,
  MAX_REREADS,
  type ReadAnswer,
  type ReplyQuality,
  readExtractAnswer,
  readLedger,
  readsBetter,
  replyQuality,
  roomFor,
  spend,
  splitChunk,
  type Tally,
  tallied,
  within,
} from "@sylo/loop/extract";
import {
  IMPORT_RUN_BRIEF,
  IMPORT_STEP_FILING,
  IMPORT_STEP_READING,
  IMPORT_WAITING_LABEL,
  importFiledStep,
  importFoundStep,
  importRunTitle,
} from "@sylo/loop/import-source";
import { addDays } from "@sylo/loop/lately";
import type { ExternalRuns } from "@sylo/loop/runs";
import { type extractionCuts, type ImportOrigin, type SourceExtraction, type SourceStore, sourceOrigins } from "@sylo/loop/sources";
import {
  type KeepingRead,
  MAX_NOTES,
  type Note,
  type NoteChange,
  NoteRefused,
  type NoteStore,
  NotesFull,
  type SubjectInUse,
  subjectKey,
  subjectsInUse,
  subjectsNamed,
} from "@sylo/loop/store";
import { checkSweep, type ProposedOp, SHORT_MAX_DAYS, SWEEP_MAX_CHANGES } from "@sylo/loop/sweep";
import type { Detail, DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import { IMPORT_SOURCE } from "@sylo/protocol/client/work-source";
import { archivedBehind, type ChangeTags, changeable, correction, importMove, othersIn, ownDetail, restatesHeld } from "./fact-writer.ts";
import type { EndOf } from "./import-owed.ts";
import { type Log, microUsd } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes, NoteWork } from "./notes.ts";
import type { StickerSighting } from "./stickers.ts";

/** The most kept facts one import may change in all (a chunk may change at most `SWEEP_MAX_CHANGES`, however many pieces it was read in): pasted text is untrusted, and what it can change stays small. */
const MAX_IMPORT_CHANGES = 10;
/** Whether `made` changes in this chunk, after `before` in the import so far, are all it may make. */
function overChangeCap(made: number, before: number): boolean {
  return made >= SWEEP_MAX_CHANGES || made + before >= MAX_IMPORT_CHANGES;
}
/** A chunk starts no later than this before an alarm's slice ends: a call takes time, and the next alarm carries on. */
const ROOM_MS = 90_000;
/** A reading that waits for the keys, the setting or a model gives up this long after it began to wait. */
const WAIT_MS = 24 * 60 * 60_000;
/** How soon a reading that waits looks again. */
const LOOK_AGAIN_MS = 60_000;
/** A call that gave no answer is made once more at once; after that, later, ever further apart (`retryDelay`). */
const MAX_TRIES = 2;
/**
 * Calls in a row with no answer, while the account's day has room, before the reading is cut short (rule 459): with the waits between them,
 * about an hour of a provider that answers nothing. The account's day used up is no such call: the reading waits for the next day.
 */
const MAX_UNANSWERED = 8;
/** The longest wait between two calls that gave no answer. */
const RETRY_MAX_MS = 30 * 60_000;

/** What the index is asked about a chunk: the most stretches, and the most code points of each. */
const ASKED_SEGMENTS = 6;
const SEGMENT_POINTS = 400;

const READING_KEY = "imports.reading";
const DAY_KEY = "imports.day";

type Cut = (typeof extractionCuts)[number];

/** What a chunk's calls answered: each piece the model read (the chunk whole, or its halves) with its reply, and the pieces it never could. */
interface Read {
  readonly pieces: readonly { readonly piece: string; readonly reply: string }[];
  /** The kept facts the chunk's calls were told of, and the version each had then: the only ones a change may name, and only while they stand as they were. */
  readonly told: Told;
  readonly unread: number;
  /** How many more calls were made because a reply was not sound (`replyQuality`). */
  readonly rereads: number;
}

/** The kept facts a chunk's calls were told of (those nearest it by meaning), with the version of each when they were. */
interface Told {
  readonly facts: readonly KnownFact[];
  readonly versions: ReadonlyMap<number, number>;
}

/** The changes one answer named, held to a sweep's checks against the piece it was read from, and how many were dropped on the way. */
function checkedChanges(piece: string, answer: ReadAnswer, told: Told, known: readonly Note[], context: CheckContext) {
  if (answer.changes.length === 0 || told.facts.length === 0) {
    return { named: [], dropped: answer.unreadChanges + answer.changes.length };
  }
  const ops: ProposedOp[] = answer.changes.map(({ op, id, fact }) => ({ op, id, seq: 1, fact }));
  const checked = checkSweep(
    ops,
    [{ seq: 1, from: "person", text: piece }],
    // Every fact told was found by meaning, so a change of one needs no word in common with it.
    { shown: told.facts, near: told.facts.map((fact) => fact.id), all: known.map(knownOf) },
    context,
  );
  const named = [
    ...checked.changes.updated.map((each) => ({ op: "update" as const, ...each })),
    ...checked.changes.superseded.map((each) => ({ op: "supersede" as const, ...each })),
  ];
  return { named, dropped: answer.unreadChanges + Object.values(checked.dropped).reduce((sum, count) => sum + count, 0) };
}

/** What one chunk's pass holds while it goes: the reading as the calls so far counted it, the replies, and the pieces still to read. */
interface Pass {
  counted: Reading;
  readonly pieced: { piece: string; reply: string }[];
  unread: number;
  rereads: number;
  readonly queue: Queued[];
}

/** A piece waiting to be read: how many times it was read again already, and the best reply it has had. */
interface Queued {
  readonly piece: string;
  readonly again: number;
  readonly held?: { readonly reply: string; readonly quality: ReplyQuality };
}

/** What a reading needs to carry on, and all it says: counts and ids, in storage. */
interface Reading {
  readonly source: string;
  readonly runId: string;
  readonly from: ImportOrigin;
  readonly chunks: number;
  readonly done: number;
  readonly facts: number;
  readonly same: number;
  /** Kept facts the paste changed (an update or a supersede, rule 457): not counted in `facts`, which are the new ones. Absent in a reading begun before it existed. */
  readonly changed?: number;
  /** Facts the paste stated of the person that they had taken out of Personal Info: their decision, so neither a detail nor a note, and not `dropped`. Absent in a reading begun before it existed. */
  readonly detailsHeld?: number;
  readonly leftOut: number;
  readonly dropped: number;
  /** Calls made again because a reply drifted from the shape asked for (`replyQuality`). */
  readonly rereads: number;
  readonly skipped: { readonly not_about_you: number; readonly instruction: number; readonly question: number; readonly chatter: number };
  /** What this import has spent, as the provider reported it, and the calls it made. */
  readonly usd: number;
  readonly calls: number;
  readonly at: number;
  /** Whether the run is open (it is opened apart from the order of frames, so a crash between leaves this unset and it is opened again). */
  readonly opened: boolean;
  /** Calls in a row that gave no answer. */
  readonly tries: number;
  /** After calls that gave no answer, when the next may be made. */
  readonly retryAt?: number;
  /** When the reading began to wait for the keys, the setting or a model. */
  readonly waitingSince?: number;
}

export interface ReadingHost {
  readonly log: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  readonly sources: SourceStore;
  readonly notes: NoteStore;
  /**
   * What changes whenever the notes do (`NotesDesk.stamp`): content-free. Without it the notes are read again for every chunk; with it, once a
   * slice while it holds.
   */
  readonly notesStamp?: () => string;
  readonly announcing: (work: NoteWork) => AnnouncingNotes;
  readonly keeping: () => Promise<KeepingRead>;
  readonly now: () => number;
  readonly ready: () => boolean;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly failed: (error: unknown) => void;
  readonly runs: () => ExternalRuns;
  readonly model: () => LabelModel | undefined;
  /**
   * Whether the account's day of paid work has room (`SpendGuard.allows`): while it is used up a call is refused with no answer, so the
   * reading waits for the next day and makes none. Always room when absent.
   */
  readonly accountDay?: () => boolean;
  readonly personName?: () => string | undefined;
  /**
   * The other names the person has given, from their Personal Info (a full or legal name): a subject that is one of them is the person themselves, as
   * their own name is. None while they can't be read.
   */
  readonly ownNames?: () => Promise<readonly string[]>;
  /**
   * The ids of the facts nearest `text` by meaning, best first and never a sensitive one (`MemoryIndexDesk.relatedFactIds`): the kept facts a chunk may
   * change are chosen so (rule 457). None where there is no index; a throw is the same as none.
   */
  readonly relatedFactIds?: (text: string, limit: number) => Promise<readonly number[]>;
  /** Keeps a detail the paste states, as `sylo details add` would (the person's own birthday or name: rule 832); none where the details can't be kept. */
  readonly keepDetail?: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The details Personal Info holds now, none while they can't be read: a fact that states one is no note (rule 832). */
  readonly ownDetails?: () => Promise<readonly Detail[] | undefined>;
  /**
   * Whether Mepedia's filing step is on (`MEPEDIA_WRITER=2`): a fact about a subject the call was told of is filed on it though its quote only says
   * "my company", with the instruction that asks for it. Off when absent: every import is read as it always was.
   */
  readonly filing?: () => boolean;
  /** Whether the paste is read for what the person tells their Sylo to keep, codes included (lab); absent, the reading skips every secret. */
  readonly keepsCodes?: () => boolean;
  /** Lab: the call asks for a preference's trait (`TRAIT_LINE`, with lab's lines) and the checks keep it. Off when absent. */
  readonly standingTastes?: () => boolean;
  /** The person's local day at a time, `YYYY-MM-DD`: the day a fact of the paste is dated by (the day it was brought in). */
  readonly dayOf?: (at: number) => Promise<string>;
  readonly wakeAt: (at: number) => void;
  readonly changed: () => void;
  readonly filed?: () => void;
  /**
   * The pages the reading touched, written on what the import's allowance has left (`ImportPages.owe`): asked for in place of `filed` once facts were
   * kept, where the pages are written in a batch. Absent, the pages come due for the article pass (`filed`).
   */
  readonly pages?: (source: string, left: { readonly usd: number; readonly calls: number }) => Promise<void>;
  readonly saw?: (seen: StickerSighting) => void;
  readonly started?: (runId: string) => void;
  /**
   * The reading ended having kept `kept` facts out of `read` found (those kept already too), under `names`; `failed` when it was cut short
   * because it couldn't read (no answer from the model, or 24 hours waiting for what it needs), not by a limit or the person. The final `extraction` is part of what is
   * owed (`OwedEnds`): the end writes it with the status, so a reading that ends with no keys reads done when they return, and this one never writes the source.
   */
  readonly ended?: (end: EndOf & { readonly source: string; readonly extraction: SourceExtraction }, names: readonly string[]) => void;
}

/** A chunk could not be written now (the setting cannot be read): it waits as for keys (rule 457). */
class Waiting extends Error {}

/** Where a body's chunks fall and how long its sealed parts are, in UTF-16 units: numbers alone, held in memory once it was cut. */
interface Cuts {
  readonly source: string;
  /** The UTF-16 offset each part starts at, from part 1, and the body's length last. */
  readonly parts: readonly number[];
  readonly chunks: readonly { readonly start: number; readonly end: number }[];
}

/** What one alarm's slice holds while it reads: the notes as last read, with the stamp they were read (or brought up to date) at. */
interface Slice {
  known: { readonly stamp: string; notes: Note[] } | undefined;
}

export class ImportReading {
  readonly #host: ReadingHost;
  #running: Promise<void> | undefined;
  /** The cuts of the body being read, once it was read whole: no word of it. */
  #cuts: Cuts | undefined;

  constructor(host: ReadingHost) {
    this.#host = host;
  }

  pending(): boolean {
    return this.#reading() !== undefined;
  }

  /** Whether `source` is being read now. */
  reading(source: string): boolean {
    return this.#reading()?.source === source;
  }

  /** The day's allowance of imports together is used up (rule 460). */
  spent(): boolean {
    return !canSpend(this.#day(), IMPORT_DAY_CEILING, this.#host.now());
  }

  /** The import is whole (rule 452): its reading is kept in storage, to be opened and carried on. Synchronous, in the caller's step. */
  begin(start: { readonly source: string; readonly runId: string; readonly from: ImportOrigin; readonly chunks: number; readonly at: number }): void {
    this.#save({
      source: start.source,
      runId: start.runId,
      from: start.from,
      chunks: start.chunks,
      done: 0,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      rereads: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      usd: 0,
      calls: 0,
      at: start.at,
      opened: false,
      tries: 0,
    });
  }

  /** Opens the run (rule 456). Done once: opening again changes nothing. */
  async open(source: string, runId: string, from: ImportOrigin): Promise<void> {
    const runs = this.#host.runs();
    await runs.open({ runId, kind: "import", title: importRunTitle(from), brief: IMPORT_RUN_BRIEF, source: IMPORT_SOURCE });
    await runs.step(runId, IMPORT_STEP_READING, 0);
    const reading = this.#reading();
    if (reading?.source === source) {
      this.#save({ ...reading, opened: true });
    }
    this.#host.started?.(runId);
  }

  /** The words were deleted (rule 463): a reading still going ends here, stopped by the person. */
  async deleted(source: string): Promise<void> {
    const reading = this.#reading();
    if (reading?.source !== source) {
      return;
    }
    await this.#finish(reading, { cut: "person", stop: true });
  }

  /** The alarm, or keys that came: a reading carries on within the slice. Never fails its caller. */
  alarm(endsAt: number): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (this.#reading() === undefined) {
      return Promise.resolve();
    }
    const running = this.#drive(endsAt)
      .catch((error: unknown) => {
        this.#host.log("import.ended", { outcome: "failed" });
        this.#host.failed(error);
        // Looked at again soon, not at once: a failure that repeats must not spin the alarm.
        this.#host.wakeAt(this.#host.now() + LOOK_AGAIN_MS);
      })
      .finally(() => {
        this.#running = undefined;
      });
    this.#running = running;
    return running;
  }

  async #drive(endsAt: number): Promise<void> {
    // Dropped with the slice: nothing read of the notes outlives the alarm that read it.
    const slice: Slice = { known: undefined };
    for (;;) {
      const reading = this.#reading();
      if (reading === undefined || (await this.#step(reading, endsAt, slice)) === "end") {
        return;
      }
    }
  }

  /** One chunk: the gates it must pass, the call, and the writes. "end" when the reading is over for this alarm, "again" when the next chunk may start. */
  async #step(first: Reading, endsAt: number, slice: Slice): Promise<"again" | "end"> {
    if ((await this.#gateRun(first, endsAt)) === "end") {
      return "end";
    }
    const reading = this.#reading() ?? first;
    const gate = await this.#gateLimits(reading);
    if (gate === "end") {
      return "end";
    }
    const chunk = this.#chunkOf(reading.source, reading.done);
    if (chunk === "gone") {
      await this.#finish(reading, { cut: "person", stop: true });
      return "end";
    }
    if (chunk === undefined) {
      await this.#finish(reading, {});
      return "end";
    }
    const called = await this.#call(gate.model, gate.reading, chunk, slice, endsAt);
    if (called === "end" || called === "again") {
      return called;
    }
    return this.#settle(called.reading, called.read, slice);
  }

  /** The run's own state: the keys, whether it is open or was stopped, whether it is done, and the room the alarm's slice has left. */
  async #gateRun(first: Reading, endsAt: number): Promise<"end" | undefined> {
    const host = this.#host;
    const now = host.now();
    if (!host.ready()) {
      // The run's words are sealed with the keys, but what it waits for is told from memory (rule 456).
      await this.#waits(first, now, true);
      return "end";
    }
    if (!first.opened) {
      await this.open(first.source, first.runId, first.from);
    }
    const reading = this.#reading() ?? first;
    if (!host.runs().has(reading.runId)) {
      // The person stopped it; what it kept stays kept (rule 456).
      await this.#finish(reading, { cut: "person" });
      return "end";
    }
    if (reading.done >= reading.chunks) {
      await this.#finish(reading, {});
      return "end";
    }
    if (now >= endsAt - ROOM_MS) {
      host.wakeAt(now + 1000);
      return "end";
    }
    // Calls that gave no answer: the next waits its time, whatever alarm came first.
    if (reading.retryAt !== undefined && now < reading.retryAt) {
      host.wakeAt(reading.retryAt);
      return "end";
    }
    return undefined;
  }

  /** The allowances, the model and the person's setting, as they are now: the reading goes on, waits, or is cut short. */
  async #gateLimits(reading: Reading): Promise<"end" | { readonly model: LabelModel; readonly reading: Reading }> {
    const host = this.#host;
    const now = host.now();
    if (!within({ usd: reading.usd, calls: reading.calls }, IMPORT_CEILING)) {
      await this.#finish(reading, { cut: reading.calls >= IMPORT_CEILING.calls ? "calls" : "spend" });
      return "end";
    }
    if (!canSpend(this.#day(), IMPORT_DAY_CEILING, now)) {
      await this.#finish(reading, { cut: "spend" });
      return "end";
    }
    const model = host.model();
    const kept = model === undefined ? undefined : await host.keeping();
    // The account's day used up: a call would be refused unanswered, so it waits for the day as for a model.
    if (model === undefined || kept === undefined || kept.state === "unavailable" || host.accountDay?.() === false) {
      await this.#waits(reading, now, false);
      return "end";
    }
    if (kept.state === "set" && !kept.keeping.remember) {
      await this.#finish(reading, { cut: "person" });
      return "end";
    }
    if (reading.waitingSince === undefined) {
      return { model, reading };
    }
    await host.runs().hold(reading.runId, undefined);
    const { waitingSince: _, ...rest } = reading;
    this.#save(rest);
    return { model, reading: rest };
  }

  /**
   * The call for one chunk: no tool, no command and no reach to the person's other data, only the instruction and the fenced chunk (rule 455).
   * A reply the model ran out of room on is no outage: the chunk is read again as its two halves (and those as halves, down to
   * `SPLIT_MIN_POINTS`), and the answers are written as one chunk's.
   */
  async #call(
    model: LabelModel,
    reading: Reading,
    chunk: string,
    slice: Slice,
    endsAt: number,
  ): Promise<{ readonly reading: Reading; readonly read: Read } | "again" | "end"> {
    const known = await this.#known(slice);
    const subjects = subjectsOf(known);
    const told = await this.#told(chunk, known);
    const pass: Pass = { counted: reading, pieced: [], unread: 0, rereads: 0, queue: [{ piece: chunk, again: 0 }] };
    while (pass.queue.length > 0) {
      const ended = await this.#readNext(model, reading, pass, subjects, told, endsAt);
      if (ended !== undefined) {
        return ended;
      }
    }
    const { retryAt: _, ...answered } = pass.counted;
    return { reading: answered, read: { pieces: pass.pieced, told, unread: pass.unread, rereads: pass.rereads } };
  }

  /**
   * The kept facts nearest the chunk by meaning, for the call to change rather than repeat (rule 457): one question to the index for each of at most
   * `ASKED_SEGMENTS` stretches of the chunk spread over it, so a chunk of many things finds the neighbours of each, taken in turn up to
   * `EXTRACT_MAX_TOLD`. Only a fact a change may reach (`changeable`) is told, with the version it has now. None without an index.
   */
  async #told(chunk: string, known: readonly Note[]): Promise<Told> {
    const ask = this.#host.relatedFactIds;
    if (ask === undefined || known.length === 0) {
      return { facts: [], versions: new Map() };
    }
    const lists = await Promise.all(segmentsOf(chunk).map((text) => ask(text, EXTRACT_MAX_TOLD).catch((): readonly number[] => [])));
    const byId = new Map(known.map((note) => [note.id, note]));
    const taken: Note[] = [];
    for (let at = 0; taken.length < EXTRACT_MAX_TOLD && lists.some((list) => at < list.length); at += 1) {
      for (const list of lists) {
        const note = byId.get(list[at] ?? 0);
        if (note !== undefined && changeable(note, undefined, "import") && !taken.includes(note) && taken.length < EXTRACT_MAX_TOLD) {
          taken.push(note);
        }
      }
    }
    return { facts: taken.map(knownOf), versions: new Map(taken.map((note) => [note.id, note.version])) };
  }

  /**
   * The next piece of a chunk's pass, with its call: "end" or "again" when the reading is over for this alarm, undefined when the pass goes on.
   * The halves of a chunk and a piece read again are calls past the chunk count, so the allowances and the slice's room are looked at between
   * them. The reading's own allowances being spent, the piece is left unread (a piece read again keeps the reply it has) and the next look at
   * them ends the reading; the account's day, the reading waits for the next day; the room being spent, the chunk is read again whole.
   */
  async #readNext(
    model: LabelModel,
    reading: Reading,
    pass: Pass,
    subjects: readonly SubjectInUse[],
    told: Told,
    endsAt: number,
  ): Promise<"again" | "end" | undefined> {
    const entry = pass.queue.shift() ?? { piece: "", again: 0 };
    const { piece, held } = entry;
    const may = pass.counted === reading ? "yes" : await this.#mayRead(pass.counted, endsAt);
    if (may === "end") {
      return "end";
    }
    if (may === "spent") {
      pass.unread += held === undefined ? 1 : 0;
      pass.pieced.push(...(held === undefined ? [] : [{ piece, reply: held.reply }]));
      return undefined;
    }
    pass.rereads += entry.again > 0 ? 1 : 0;
    const request = extractRequest(
      piece,
      subjects,
      this.#host.personName?.(),
      this.#host.filing?.() === true,
      told.facts,
      this.#host.keepsCodes?.() === true,
      this.#host.standingTastes?.() === true,
    );
    const answer = await model({ system: request.system, user: request.user, maxTokens: request.maxTokens });
    pass.counted = this.#counted(pass.counted, answer.costUsd, answer.calls);
    if (this.#reading()?.source !== reading.source) {
      return "end";
    }
    const next = afterReply(answer, piece);
    if (next === "outage" && held === undefined) {
      // Whatever the halves before it answered is left, and the chunk is read again whole.
      return this.#unanswered(pass.counted);
    }
    const after = afterPiece(next, entry, this.#mayReread(pass, reading));
    pass.unread += after.unread;
    pass.queue.unshift(...after.queue);
    pass.pieced.push(...(after.reply === undefined ? [] : [{ piece, reply: after.reply }]));
    return undefined;
  }

  /**
   * Whether a piece past a chunk's first may be read: "spent" when the reading's own allowances are used up (the piece is left unread, and the next
   * look at them ends the reading). "end" when the reading waits and the call ends here: the alarm's slice has no room left for it, or the account's day
   * is used up, which resumes with the next day, so the chunk is read again whole rather than its remaining halves dropped.
   */
  async #mayRead(counted: Reading, endsAt: number): Promise<"yes" | "spent" | "end"> {
    const host = this.#host;
    if (!within({ usd: counted.usd, calls: counted.calls }, IMPORT_CEILING) || !canSpend(this.#day(), IMPORT_DAY_CEILING, host.now())) {
      return "spent";
    }
    if (host.accountDay?.() === false) {
      await this.#waits(counted, host.now(), false);
      return "end";
    }
    if (host.now() >= endsAt - ROOM_MS) {
      host.wakeAt(host.now() + 1000);
      return "end";
    }
    return "yes";
  }

  /**
   * Whether a reply that drifted may be asked for again: only while the import's calls and its money (rule 460) cover the call and one for every chunk
   * not yet read, and for every half of this chunk still to be read, so that a piece read twice never costs a later one its only call.
   */
  #mayReread(pass: Pass, reading: Reading): boolean {
    const chunksLeft = Math.max(0, reading.chunks - reading.done - 1);
    const halvesLeft = pass.queue.filter((each) => each.held === undefined).length;
    return roomFor({ usd: pass.counted.usd, calls: pass.counted.calls }, IMPORT_CEILING, 1 + chunksLeft + halvesLeft);
  }

  /**
   * A call that gave no answer. The account's day run out with it spends no try: the reading waits for the next day. Otherwise it is an outage:
   * one more try at once, then later and later, and cut short (rule 459) only after `MAX_UNANSWERED` in a row.
   */
  async #unanswered(counted: Reading): Promise<"again" | "end"> {
    const host = this.#host;
    if (host.accountDay?.() === false) {
      await this.#waits(counted, host.now(), false);
      return "end";
    }
    const tries = counted.tries + 1;
    if (tries >= MAX_UNANSWERED) {
      const { retryAt: _, ...last } = counted;
      await this.#finish({ ...last, tries }, { cut: "failed" });
      return "end";
    }
    if (tries < MAX_TRIES) {
      this.#save({ ...counted, tries });
      return "again";
    }
    const retryAt = host.now() + retryDelay(tries);
    this.#save({ ...counted, tries, retryAt });
    host.wakeAt(retryAt);
    return "end";
  }

  /** The answer checked and written; the reading moves on, and the run says so. */
  async #settle(reading: Reading, read: Read, slice: Slice): Promise<"again" | "end"> {
    const host = this.#host;
    let written: Reading | "off" | "gone";
    try {
      written = await this.#write(reading, read, slice);
    } catch (error) {
      if (!(error instanceof Waiting)) {
        throw error;
      }
      await this.#waits(reading, host.now(), false);
      return "end";
    }
    if (written === "gone") {
      return "end";
    }
    if (written === "off") {
      await this.#finish(this.#reading() ?? reading, { cut: "person" });
      return "end";
    }
    host.changed();
    await host.runs().step(written.runId, IMPORT_STEP_READING, Math.floor((80 * written.done) / written.chunks));
    host.log("import.read", {
      chunk: written.done,
      chunks: written.chunks,
      facts: written.facts,
      same: written.same,
      calls: written.calls,
      rereads: written.rereads,
      dropped: written.dropped,
      details_held: written.detailsHeld ?? 0,
      cost_micro_usd: microUsd(written.usd),
      cost_usd: written.usd,
    });
    return "again";
  }

  /**
   * The chunk `index` of the body, cut the way it was when the import began (the cut depends on the body alone): "gone" when the body is no
   * longer kept whole, undefined past the last chunk. The first chunk read since the object woke reads every part and cuts the body, holding
   * the cuts; any other opens only the parts it spans.
   */
  #chunkOf(source: string, index: number): string | "gone" | undefined {
    const cuts = this.#cuts?.source === source ? this.#cuts : undefined;
    if (cuts === undefined) {
      return this.#cut(source, index);
    }
    const chunk = cuts.chunks[index];
    if (chunk === undefined) {
      return undefined;
    }
    const bodies = this.#host.sources.bodies;
    const texts: string[] = [];
    let from: number | undefined;
    for (let part = 1; part < cuts.parts.length; part += 1) {
      const [start, end] = [cuts.parts[part - 1] ?? 0, cuts.parts[part] ?? 0];
      if (end <= chunk.start || start >= chunk.end) {
        continue;
      }
      const read = bodies.part(source, part);
      if (read === undefined) {
        return "gone";
      }
      from ??= start;
      texts.push(read.text);
    }
    // The chunks were cut from the body made well formed, which keeps every offset; a slice that splits no pair is made so alike.
    return texts
      .join("")
      .slice(chunk.start - (from ?? 0), chunk.end - (from ?? 0))
      .toWellFormed();
  }

  /** Reads the body whole, part by part, cuts it, holds where its parts and chunks fall, and answers chunk `index`. */
  #cut(source: string, index: number): string | "gone" | undefined {
    const bodies = this.#host.sources.bodies;
    const first = bodies.part(source, 1);
    if (first === undefined) {
      return "gone";
    }
    const texts = [first.text];
    for (let part = 2; part <= first.parts; part += 1) {
      const read = bodies.part(source, part);
      if (read === undefined) {
        return "gone";
      }
      texts.push(read.text);
    }
    const parts = [0];
    for (const text of texts) {
      parts.push((parts.at(-1) ?? 0) + text.length);
    }
    const chunked = importChunks(texts.join(""));
    if (chunked.outcome !== "chunks") {
      return undefined;
    }
    this.#cuts = { source, parts, chunks: chunked.chunks.map(({ start, text }) => ({ start, end: start + text.length })) };
    return chunked.chunks[index]?.text;
  }

  /**
   * The notes as they are now, read once in the slice: read again only when the notes' stamp moved past what this reading holds (another
   * writer's change), or always where there is no stamp.
   */
  async #known(slice: Slice): Promise<readonly Note[]> {
    const stamp = this.#host.notesStamp?.();
    if (stamp !== undefined && slice.known?.stamp === stamp) {
      return slice.known.notes;
    }
    // The stamp is read before the notes, so a change made while they are read moves it on and they are read again.
    const notes = [...(await this.#host.notes.list({ limit: MAX_NOTES }))];
    slice.known = stamp === undefined ? undefined : { stamp, notes };
    return notes;
  }

  /** The reading with a call counted, and the person's day: kept before anything is done with the answer, so a restart does not forget the spend. */
  #counted(reading: Reading, costUsd: number, calls = 1): Reading {
    const now = this.#host.now();
    const tally: Tally = tallied({ usd: reading.usd, calls: reading.calls }, costUsd, calls);
    const counted: Reading = { ...reading, usd: tally.usd, calls: tally.calls };
    this.#host.storage.kv.put(DAY_KEY, spend(this.#day(), costUsd, calls, now));
    // The call is paid for whatever became of the reading while it went, but a reading that ended is not brought back.
    if (this.#reading()?.source === reading.source) {
      this.#save(counted);
    }
    return counted;
  }

  /**
   * One chunk's answer checked and written, in a step of its own among the frames (so the setting it is held to is the one at the moment of the
   * write), with the reading's progress moved on in the same step: a restart redoes at most the call, never the writes.
   */
  async #write(reading: Reading, read: Read, slice: Slice): Promise<Reading | "off" | "gone"> {
    const host = this.#host;
    const store = host.announcing({ cause: "import", thread: () => undefined, runId: reading.runId, source: () => IMPORT_SOURCE, outside: () => true });
    return store.step(async (notes) => {
      // The words were deleted, or the reading ended, while the call went: nothing of them is written (rule 463).
      if (this.#reading()?.source !== reading.source || !host.sources.bodies.has(reading.source)) {
        return "gone";
      }
      const kept = await host.keeping();
      if (kept.state === "unavailable") {
        throw new Waiting();
      }
      if (kept.state === "set" && !kept.keeping.remember) {
        return "off";
      }
      const leaveOut = kept.state === "set" ? kept.keeping.leaveOut : [];
      let next: Reading;
      try {
        next = await this.#apply(notes, reading, read, leaveOut, slice);
      } catch (error) {
        // What was held may now be behind the notes: the next chunk reads them again.
        slice.known = undefined;
        throw error;
      }
      this.#save(next);
      return next;
    });
  }

  /** Lab: the checks keep a preference's trait (`CheckContext.traits`). Nothing outside it. */
  #traits(): { readonly traits?: true } {
    return this.#host.standingTastes?.() === true ? { traits: true } : {};
  }

  /** What one answer comes to: the checks, then the writes of what passed, and the counts of the rest. */
  async #apply(notes: Pick<NoteStore, "add" | "edit">, reading: Reading, read: Read, leaveOut: readonly string[], slice: Slice): Promise<Reading> {
    const host = this.#host;
    const parsed = read.pieces.map(({ piece, reply }) => ({ piece, parsed: readExtractAnswer(reply) }));
    const answered = parsed.flatMap((each) => (each.parsed === undefined ? [] : [{ piece: each.piece, answer: each.parsed }]));
    const done = reading.done + 1;
    // An answer that is not the shape asked for is thrown away whole (rule 457); so is a piece of the chunk the model had no room for, however small.
    const lost = parsed.length - answered.length + read.unread;
    if (answered.length === 0) {
      return { ...reading, done, dropped: reading.dropped + Math.max(1, lost), rereads: reading.rereads + read.rereads, tries: 0 };
    }
    // Each piece is checked against its own words and held to the most facts a call may name, so a chunk read in halves keeps what both halves said.
    const personName = host.personName?.();
    const personAlso = (await host.ownNames?.()) ?? [];
    const known = await this.#known(slice);
    // With the filing step on (`MEPEDIA_WRITER=2`) the subjects the call was told of (the notes' own) are named: a fact about one keeps it though its
    // quote says only "my company". Off, a name must be written in the quote, as it always was.
    const names = host.filing?.() === true ? { names: subjectsOf(known) } : {};
    const checks = answered.map((each) =>
      checkExtracted(each.answer.facts, each.piece, { leaveOut, ...names, ...(personName === undefined ? {} : { personName }), personAlso, ...this.#traits() }),
    );
    const checked = {
      kept: checks.flatMap((each) => each.kept),
      leftOut: checks.reduce((sum, each) => sum + each.dropped.left_out, 0),
      other: checks.reduce((sum, each) => sum + sumOther(each.dropped), 0),
    };
    const answer = { malformed: answered.reduce((sum, each) => sum + each.answer.malformed, 0), skipped: answered.map((each) => each.answer.skipped) };
    const now = host.now();
    const day = await host.dayOf?.(reading.at);
    // What the paste changes of facts already kept goes first, so a fact it adds beside the new one is the same fact said twice, not a second.
    const changes = await this.#changes(
      notes,
      reading,
      answered,
      read.told,
      known,
      { leaveOut, ...(personName === undefined ? {} : { personName }), personAlso, ...this.#traits() },
      now,
      day,
    );
    // What the paste changed is not said again as a second fact, nor reinforced from the same mention: a restatement of a change made here is dropped, and the
    // facts it adds are weighed against the kept facts that stand (not an archived one, not one just written).
    const restated = changes.written.length === 0 ? undefined : dedupeAgainst(checked.kept, changes.written.map(knownOf), personName);
    const standing = [...new Map([...known, ...changes.written].map((note) => [note.id, note])).values()];
    const justWritten = new Set(changes.written.map((note) => note.id));
    const current = standing.filter((note) => note.faded !== true && !justWritten.has(note.id));
    const deduped: Deduped = dedupeAgainst(restated === undefined ? checked.kept : restated.fresh, current.map(knownOf), personName);
    const { facts, same, dropped, held, written } = await this.#writeFacts(notes, reading, deduped, current, now, day);
    this.#wrote(slice, [...changes.written, ...written]);
    const skipped = {
      not_about_you: reading.skipped.not_about_you + answer.skipped.reduce((sum, each) => sum + each.not_about_you, 0),
      instruction: reading.skipped.instruction + answer.skipped.reduce((sum, each) => sum + each.instruction, 0),
      question: reading.skipped.question + answer.skipped.reduce((sum, each) => sum + each.question, 0),
      chatter: reading.skipped.chatter + answer.skipped.reduce((sum, each) => sum + each.chatter, 0),
    };
    return {
      ...reading,
      done,
      facts,
      same: same + deduped.merged.length + (restated === undefined ? 0 : restated.reinforce.length + restated.merged.length),
      ...(changes.changed === 0 && reading.changed === undefined ? {} : { changed: (reading.changed ?? 0) + changes.changed }),
      ...(held === 0 && reading.detailsHeld === undefined ? {} : { detailsHeld: (reading.detailsHeld ?? 0) + held }),
      leftOut: reading.leftOut + checked.leftOut,
      dropped: dropped + answer.malformed + checked.other + lost + changes.dropped,
      rereads: reading.rereads + read.rereads,
      skipped,
      tries: 0,
    };
  }

  /**
   * The changes of kept facts the answers named (rule 457), each held to a sweep's checks against the piece it was read from: its quote is in that
   * piece, it names a fact the call was told of, and at most three are made. Written as a sweep writes them: an `update` corrects the words of the
   * fact; a `supersede` keeps the new fact and archives the old one behind it, dated by the day of the import. A fact that is not as it was told (the
   * person or another writer changed it since) is left as it is. The notes made or changed, the count of changes made, and those dropped.
   */
  async #changes(
    notes: Pick<NoteStore, "add" | "edit">,
    reading: Reading,
    answered: readonly { readonly piece: string; readonly answer: ReadAnswer }[],
    told: Told,
    known: readonly Note[],
    context: CheckContext,
    now: number,
    day: string | undefined,
  ): Promise<{ readonly changed: number; readonly dropped: number; readonly written: readonly Note[] }> {
    const live = new Map(known.map((note) => [note.id, note]));
    const others = othersIn(known);
    const written: Note[] = [];
    let changed = 0;
    let dropped = 0;
    for (const { piece, answer } of answered) {
      const checked = checkedChanges(piece, answer, told, known, context);
      dropped += checked.dropped;
      for (const named of checked.named) {
        const made = await this.#change(notes, reading, named, { target: live.get(named.id), shown: told.versions.get(named.id), changed, others }, now, day);
        // A supersede whose old fact could not be archived left both standing: the new fact is kept, and the change is not counted.
        const counted = made.length > 0 && (named.op === "update" || made.length > 1);
        changed += counted ? 1 : 0;
        dropped += counted ? 0 : 1;
        for (const note of made) {
          live.set(note.id, note);
          written.push(note);
        }
      }
    }
    return { changed, dropped, written };
  }

  /**
   * One change the answer named, made: the notes it wrote or changed, none when the fact is not one a change may reach (as it was told, `shown`), the chunk
   * or the import has made all it may (`changed` so far in the chunk), or the store refused it or the fact moved on.
   */
  async #change(
    notes: Pick<NoteStore, "add" | "edit">,
    reading: Reading,
    named: { readonly op: "update" | "supersede"; readonly fact: KeptFact },
    at: { readonly target: Note | undefined; readonly shown: number | undefined; readonly changed: number; readonly others: readonly string[] },
    now: number,
    day: string | undefined,
  ): Promise<readonly Note[]> {
    const { target } = at;
    if (!changeable(target, at.shown, "import") || overChangeCap(at.changed, reading.changed ?? 0)) {
      return [];
    }
    // The person's own birthday and name are never written into a note, new or a change of a kept one (rule 832): the one gate every write of a fact meets.
    if ((await this.#asDetail(named.fact, at.others)) !== "note") {
      return [];
    }
    return named.op === "update" ? this.#correct(notes, reading, target, named.fact, now, day) : this.#replace(notes, reading, target, named.fact, now, day);
  }

  /**
   * An `update`: the words of a kept fact the paste wrote corrected, citing the paste with the quote; of another import's fact, the paste keeps its own and archives
   * that one behind it (`importMove`, `#replace`). The notes as they are now, or none when it was refused or moved on.
   */
  async #correct(
    notes: Pick<NoteStore, "add" | "edit">,
    reading: Reading,
    target: Note,
    fact: KeptFact,
    now: number,
    day: string | undefined,
  ): Promise<readonly Note[]> {
    if (importMove("update", target, reading.source) === "replace") {
      return this.#replace(notes, reading, target, fact, now, day);
    }
    const change = { ...correction(target, fact, datedTags(fact, day)), sources: [{ source: reading.source, quote: fact.quote }] };
    return this.#edited(notes, target, change, now);
  }

  /** A `supersede`: the new fact first (a store that cannot take it leaves the old one standing), then the old one archived behind it; both notes, or none. */
  async #replace(
    notes: Pick<NoteStore, "add" | "edit">,
    reading: Reading,
    target: Note,
    fact: KeptFact,
    now: number,
    day: string | undefined,
  ): Promise<readonly Note[]> {
    const added = await this.#add(notes, reading, fact, now, day);
    if (added === undefined) {
      return [];
    }
    const archived = await this.#edited(notes, target, archivedBehind(target, added, day), now);
    return [added, ...archived];
  }

  /** One edit of a kept fact as the import's; the note as it is now, or none when the store refused it or the note had moved on. */
  async #edited(notes: Pick<NoteStore, "edit">, target: Note, change: NoteChange, now: number): Promise<readonly Note[]> {
    try {
      const edit = await notes.edit(target.id, target.version, change, now, "import");
      return edit.outcome === "done" ? [edit.note] : [];
    } catch (error) {
      if (error instanceof NoteRefused) {
        return [];
      }
      throw error;
    }
  }

  /**
   * What a fact the person stated of themselves came to as a detail: `kept` in Personal Info, `taken_out` (they took it out of it: their decision, so the fact is
   * dropped, neither a detail nor a note), or `note` when it is not one or the store won't take it.
   */
  async #asDetail(fact: Parameters<typeof ownDetail>[0], others: Parameters<typeof ownDetail>[1]): Promise<"kept" | "taken_out" | "note"> {
    const detail = this.#host.keepDetail === undefined ? undefined : ownDetail(fact, others, ["birthday"]);
    if (detail === undefined) {
      // Not typed so, but it states the birthday Personal Info holds: a second copy is no note.
      return this.#host.keepDetail !== undefined && restatesHeld(fact, (await this.#host.ownDetails?.()) ?? [], others) ? "kept" : "note";
    }
    const kept = await this.#host.keepDetail?.({ op: "put", detail });
    if (kept?.ok === true) {
      return "kept";
    }
    return kept?.ok === false && kept.code === "taken_out" ? "taken_out" : "note";
  }

  /** The fresh facts kept and the known ones said again: the counts moved on, and every note as it was written. */
  async #writeFacts(
    notes: Pick<NoteStore, "add" | "edit">,
    reading: Reading,
    deduped: Deduped,
    known: readonly Note[],
    now: number,
    day: string | undefined,
  ): Promise<{ readonly facts: number; readonly same: number; readonly dropped: number; readonly held: number; readonly written: readonly Note[] }> {
    let { facts, same, dropped } = reading;
    let held = 0;
    const written: Note[] = [];
    const others = othersIn([...known, ...deduped.fresh]);
    for (const fact of deduped.fresh) {
      // The person's own birthday has one place, Personal Info: stated in a paste, it is kept as a detail and no note (rule 832). A detail the store
      // won't take (the keys are away, it holds one already) leaves the fact to be a note, as a paste never loses what it said; one they took out is dropped.
      const detail = await this.#asDetail(fact, others);
      if (detail === "kept") {
        continue;
      }
      if (detail === "taken_out") {
        held += 1;
        continue;
      }
      const added = await this.#add(notes, reading, fact, now, day);
      if (added === undefined) {
        dropped += 1;
      } else {
        facts += 1;
        written.push(added);
      }
    }
    const heldNotes = new Map(known.map((note) => [note.id, note]));
    for (const { id, fact } of deduped.reinforce) {
      const said = await this.#reinforce(notes, reading, id, heldNotes.get(id), fact, now);
      if (said === undefined) {
        dropped += 1;
      } else {
        same += 1;
        written.push(said);
      }
    }
    return { facts, same, dropped, held, written };
  }

  /**
   * What this chunk wrote, applied to the notes the slice holds, which then stand for the stamp as it is now: in the order of frames, nothing
   * but this reading's writes came between. Newest first, as a list reads them.
   */
  #wrote(slice: Slice, written: readonly Note[]): void {
    const held = slice.known;
    const stamp = this.#host.notesStamp?.();
    if (held === undefined || stamp === undefined) {
      return;
    }
    const byId = new Map(held.notes.map((note) => [note.id, note]));
    for (const note of written) {
      byId.set(note.id, note);
    }
    slice.known = { stamp, notes: [...byId.values()].sort((one, other) => other.id - one.id).slice(0, MAX_NOTES) };
  }

  /** Writes one new fact; the note kept, or undefined when the notes are full or refused it. */
  async #add(notes: Pick<NoteStore, "add">, reading: Reading, fact: KeptFact, now: number, day: string | undefined): Promise<Note | undefined> {
    try {
      return await notes.add(fact.text, now, {
        outside: true,
        by: "import",
        from: reading.from,
        ...(fact.about.length === 0 ? {} : { about: fact.about }),
        ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
        ...(fact.sensitive ? { sensitive: true } : {}),
        judged: true,
        importance: fact.importance,
        confidence: fact.confidence,
        ...datedTags(fact, day),
        seen: 1,
        lastSeen: now,
        sources: [{ source: reading.source, quote: fact.quote }],
      });
    } catch (error) {
      if (error instanceof NotesFull || error instanceof NoteRefused) {
        return undefined;
      }
      throw error;
    }
  }

  /** Says a kept fact again; the note as it is after, or undefined when it changed or went meanwhile, or the change was refused. */
  async #reinforce(
    notes: Pick<NoteStore, "edit">,
    reading: Reading,
    id: number,
    held: Note | undefined,
    fact: KeptFact,
    now: number,
  ): Promise<Note | undefined> {
    if (held === undefined) {
      return undefined;
    }
    try {
      // The model's verdict marks a note it says again, but never one the person wrote or one they took the mark off: their word stands.
      const raise =
        fact.sensitive && held.sensitive !== true && held.by !== "you" && held.unmarked !== true ? { sensitive: true as const, judged: true as const } : {};
      const change = { reinforce: true as const, ...raise, sources: [{ source: reading.source, quote: fact.quote }] };
      const edit = await notes.edit(id, held.version, change, now, "import");
      return edit.outcome === "done" ? edit.note : undefined;
    } catch (error) {
      if (error instanceof NoteRefused) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * The pages a reading that kept facts touched: the person's own first, written on what the import's own allowance has left (`ReadingHost.pages`); else,
   * or for a reading the person deleted or one that ended without keys, they come due for the article pass.
   */
  async #pagesAfter(read: Reading, plain: boolean): Promise<void> {
    const host = this.#host;
    if (host.pages === undefined || plain) {
      host.filed?.();
      return;
    }
    try {
      await host.pages(read.source, { usd: IMPORT_CEILING.usd - read.usd, calls: IMPORT_CEILING.calls - read.calls });
    } catch (error) {
      host.failed(error);
      host.filed?.();
    }
  }

  /** The reading waits (for the keys, the setting or a model) and gives up 24 hours after it began to wait (rule 456). */
  async #waits(reading: Reading, now: number, keys: boolean): Promise<void> {
    const since = reading.waitingSince ?? now;
    if (now - since >= WAIT_MS) {
      await this.#finish(reading, { cut: keys ? "keys" : "failed" }, true);
      return;
    }
    if (reading.waitingSince === undefined) {
      this.#save({ ...reading, waitingSince: now });
      try {
        await this.#host.runs().hold(reading.runId, IMPORT_WAITING_LABEL);
      } catch (error) {
        this.#host.failed(error);
      }
    }
    this.#host.wakeAt(since + WAIT_MS < now + LOOK_AGAIN_MS ? since + WAIT_MS : now + (keys ? WAIT_MS : LOOK_AGAIN_MS));
  }

  /**
   * The reading ended, whole or cut short (rule 459): the facts' subjects are filed (their pages come due for the article pass), the run's last
   * steps are said and it ends, and the source says how far the reading got. `stop` ends the run `stopped`; otherwise it ends `done` when it
   * read a chunk and `failed` when it read none.
   */
  async #finish(first: Reading, how: { readonly cut?: Cut; readonly stop?: boolean }, withoutKeys = false): Promise<void> {
    const host = this.#host;
    const cut = how.cut;
    host.storage.kv.delete(READING_KEY);
    this.#cuts = undefined;
    const filed = withoutKeys ? undefined : await this.#filed(first.source);
    const subjects = filed?.subjects ?? [];
    // what the facts of the source come to is counted where the list of sources counts it: every fact that cites it, those it made and those it said again
    // (a list that holds none of what the reading kept is no count to trust: the reading's own stands)
    const read =
      filed === undefined || (filed.cited === 0 && first.facts + first.same > 0) ? first : { ...first, facts: filed.made, same: filed.cited - filed.made };
    const extraction = extractionOf(read, cut);
    await this.#close(read, how, subjects.length);
    if (read.facts + read.same > 0) {
      await this.#pagesAfter(read, how.stop === true || withoutKeys);
    }
    if (read.facts > 0) {
      host.saw?.({ fact: "imported", count: read.facts });
    }
    // what it found counts the facts kept already too: none kept out of some found is "all there already", out of none "nothing about you"
    host.ended?.(
      {
        runId: read.runId,
        source: read.source,
        kept: read.facts,
        read: read.facts + read.same,
        failed: cut === "failed" || cut === "keys",
        extraction,
        began: read.at,
      },
      subjects,
    );
    host.log("import.ended", {
      outcome: cut === undefined ? "done" : "stopped",
      cut,
      chunks: read.chunks,
      done: read.done,
      facts: read.facts,
      same: read.same,
      left_out: read.leftOut,
      dropped: read.dropped,
      details_held: read.detailsHeld ?? 0,
      rereads: read.rereads,
      calls: read.calls,
      cost_micro_usd: microUsd(read.usd),
      cost_usd: read.usd,
      subjects: subjects.length,
    });
  }

  /** The run's last steps and its end: stopped when the person deleted the body, done when a chunk was read, failed when none was. */
  async #close(reading: Reading, how: { readonly cut?: Cut; readonly stop?: boolean }, subjects: number): Promise<void> {
    const runs = this.#host.runs();
    if (how.stop === true) {
      await runs.stop(reading.runId);
      return;
    }
    if (!runs.has(reading.runId)) {
      return;
    }
    await runs.hold(reading.runId, undefined);
    await runs.step(reading.runId, importFoundStep(reading.facts + reading.same), 80);
    await runs.step(reading.runId, IMPORT_STEP_FILING, 90);
    await runs.step(reading.runId, importFiledStep(subjects), 99);
    await runs.end(reading.runId, reading.done > 0 ? "done" : "failed");
  }

  /**
   * What the facts of this import come to: how many cite its source (the count the list of sources shows), how many of those it made (the rest were
   * kept already and it said them again), and the distinct subjects they name: how many pages they touch. Names go to the guided start and nowhere else, so a
   * sensitive fact's subject, or a faded fact's, is never one of them: the thread would say what the person kept private.
   */
  async #filed(source: string): Promise<{ readonly subjects: string[]; readonly cited: number; readonly made: number }> {
    const names = new Map<string, string>();
    let cited = 0;
    let made = 0;
    const all = await this.#host.notes.list({ limit: MAX_NOTES });
    // a fact that took the place of another is a change of that fact, not a new one: it cites the import but is not counted among the facts it made
    const replacers = new Set(all.flatMap((note) => (note.replacedBy === undefined ? [] : [note.replacedBy])));
    for (const note of all) {
      const refs = note.sources ?? [];
      if (!refs.some((ref) => ref.source === source)) {
        continue;
      }
      cited += 1;
      // the first place a fact was learned is the source that made it; a fact another source made and this one said again is not new here
      made += refs[0]?.source === source && !replacers.has(note.id) ? 1 : 0;
      if (note.sensitive !== true && note.faded !== true) {
        for (const subject of note.about ?? []) {
          names.set(subjectKey(subject.name), subject.name);
        }
      }
    }
    return { subjects: [...names.values()], cited, made };
  }

  #reading(): Reading | undefined {
    const held = this.#host.storage.kv.get(READING_KEY);
    return readingOf(held);
  }

  #save(reading: Reading): void {
    this.#host.storage.kv.put(READING_KEY, reading);
  }

  #day(): Ledger {
    return readLedger(this.#host.storage.kv.get(DAY_KEY)) ?? emptyLedger(this.#host.now());
  }
}

function extractionOf(reading: Reading, cut: Cut | undefined): SourceExtraction {
  return {
    state: cut === undefined ? "done" : "stopped",
    chunks: reading.chunks,
    done: cut === undefined ? reading.chunks : Math.min(reading.done, reading.chunks - (reading.done >= reading.chunks ? 1 : 0)),
    facts: reading.facts,
    same: reading.same,
    leftOut: reading.leftOut,
    dropped: reading.dropped,
    skipped: reading.skipped,
    ...(cut === undefined ? {} : { cut }),
  };
}

/** The subjects the store would list (`NoteStore.subjects`): those the notes name, a sensitive note's left out. */
function subjectsOf(notes: readonly Note[]): SubjectInUse[] {
  return subjectsInUse(subjectsNamed(notes.filter((note) => note.sensitive !== true)));
}

/**
 * What one reply to a piece comes to: its text; two halves to read in its place when the model ran out of room; a piece it cannot read at all, which is
 * counted and left; or an outage.
 */
function afterReply(answer: LabelAnswer, piece: string): "outage" | { readonly reply?: string; readonly halves: readonly string[]; readonly unread: number } {
  if (answer.text !== undefined) {
    return { reply: answer.text, halves: [], unread: 0 };
  }
  if (answer.answered !== true) {
    return "outage";
  }
  const halves = splitChunk(piece);
  return halves === undefined ? { halves: [], unread: 1 } : { halves: halves.filter((half) => half.trim() !== ""), unread: 0 };
}

/**
 * What becomes of a piece after a call's reply. A reply that ended as it should and stands is the piece's; one that does not stand is asked for again
 * while `mayReread` and fewer than `MAX_REREADS` have been made, and the best reply of the tries is the one kept. A second look that got no answer
 * costs the piece nothing: the reply it already has stands. A look that ran out of room is read as its two halves, unless the piece already has a reply with facts in it.
 */
function afterPiece(
  next: ReturnType<typeof afterReply>,
  entry: Queued,
  mayReread: boolean,
): { readonly queue: readonly Queued[]; readonly unread: number; readonly reply?: string } {
  const { held, again } = entry;
  if (next === "outage" || (next.reply === undefined && held !== undefined && held.quality.good > 0)) {
    return { queue: [], unread: 0, ...(held === undefined ? {} : { reply: held.reply }) };
  }
  if (next.reply === undefined) {
    return { queue: next.halves.map((half) => ({ piece: half, again: 0 })), unread: next.unread };
  }
  const quality = replyQuality(next.reply);
  const best = held === undefined || readsBetter(quality, held.quality) ? { reply: next.reply, quality } : held;
  if (!best.quality.sound && again < MAX_REREADS && mayReread) {
    return { queue: [{ piece: entry.piece, again: again + 1, held: best }], unread: 0 };
  }
  return { queue: [], unread: 0, reply: best.reply };
}

function sumOther(dropped: Record<string, number>): number {
  return Object.entries(dropped).reduce((sum, [why, count]) => sum + (why === "left_out" ? 0 : count), 0);
}

/** The stretches of a chunk the index is asked about: its lines grouped to at most `SEGMENT_POINTS` code points, and `ASKED_SEGMENTS` of them spread over the chunk. */
function segmentsOf(chunk: string): string[] {
  const groups: string[] = [];
  let group = "";
  for (const line of chunk.split("\n")) {
    const text = line.trim();
    if (text === "") {
      continue;
    }
    const next = group === "" ? text : `${group} ${text}`;
    if ([...next].length > SEGMENT_POINTS && group !== "") {
      groups.push(group);
      group = text;
    } else {
      group = next;
    }
  }
  if (group !== "") {
    groups.push(group);
  }
  const step = Math.max(1, groups.length / ASKED_SEGMENTS);
  return Array.from({ length: Math.min(groups.length, ASKED_SEGMENTS) }, (_, at) =>
    [...(groups[Math.floor(at * step)] ?? "")].slice(0, SEGMENT_POINTS).join(""),
  );
}

/** What a fact of the paste tells of when it was said: the day it was brought in, its claim (with lab's trait), and the last day it holds when that is within a year of the import's day. */
function datedTags(fact: Pick<KeptFact, "claim" | "until" | "trait">, day: string | undefined): ChangeTags {
  return {
    ...(day === undefined ? {} : { day }),
    ...(fact.claim === undefined ? {} : { claim: fact.claim }),
    // Only the checks put a trait on a fact (`CheckContext.traits`, lab's standing tastes), and only on a preference.
    ...(fact.trait === undefined ? {} : { trait: fact.trait }),
    // A pasted trip keeps the day it ended; one ending beyond a year from the import's day is not believed.
    ...(fact.until !== undefined && day !== undefined && fact.until <= addDays(day, SHORT_MAX_DAYS) ? { until: fact.until } : {}),
  };
}

function knownOf(note: Note): KnownFact {
  return {
    id: note.id,
    text: note.text,
    ...(note.about === undefined ? {} : { about: note.about }),
    ...(note.key === undefined ? {} : { key: note.key }),
    ...(note.value === undefined ? {} : { value: note.value }),
    ...(note.sensitive === true ? { sensitive: true } : {}),
  };
}

function whole(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function readingOf(value: unknown): Reading | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const held = value as Record<string, unknown>;
  const from = sourceOrigins.find((each) => each === held.from);
  const skipped = typeof held.skipped === "object" && held.skipped !== null ? (held.skipped as Record<string, unknown>) : {};
  if (
    typeof held.source !== "string" ||
    typeof held.runId !== "string" ||
    from === undefined ||
    !whole(held.chunks, 200) ||
    !whole(held.done, 200) ||
    !whole(held.facts, 1_000_000) ||
    !whole(held.same, 1_000_000) ||
    !whole(held.leftOut, 1_000_000) ||
    !whole(held.dropped, 1_000_000) ||
    !whole(skipped.not_about_you, 1_000_000) ||
    !whole(skipped.instruction, 1_000_000) ||
    !whole(skipped.question, 1_000_000) ||
    !whole(skipped.chatter, 1_000_000) ||
    typeof held.usd !== "number" ||
    !Number.isFinite(held.usd) ||
    !whole(held.calls, 1_000_000) ||
    !whole(held.at, Number.MAX_SAFE_INTEGER) ||
    !whole(held.tries, 100)
  ) {
    return undefined;
  }
  return {
    source: held.source,
    runId: held.runId,
    from,
    chunks: held.chunks,
    done: held.done,
    facts: held.facts,
    same: held.same,
    ...(whole(held.changed, 1_000_000) ? { changed: held.changed } : {}),
    ...(whole(held.detailsHeld, 1_000_000) ? { detailsHeld: held.detailsHeld } : {}),
    leftOut: held.leftOut,
    dropped: held.dropped,
    rereads: whole(held.rereads, 1_000_000) ? held.rereads : 0,
    skipped: { not_about_you: skipped.not_about_you, instruction: skipped.instruction, question: skipped.question, chatter: skipped.chatter },
    usd: held.usd,
    calls: held.calls,
    at: held.at,
    opened: held.opened === true,
    tries: held.tries,
    ...(whole(held.waitingSince, Number.MAX_SAFE_INTEGER) ? { waitingSince: held.waitingSince } : {}),
    ...(whole(held.retryAt, Number.MAX_SAFE_INTEGER) ? { retryAt: held.retryAt } : {}),
  };
}

/** The wait before the next call after `tries` in a row gave no answer: a minute, doubling, at most `RETRY_MAX_MS`. */
function retryDelay(tries: number): number {
  return Math.min(LOOK_AGAIN_MS * 2 ** Math.max(0, tries - MAX_TRIES), RETRY_MAX_MS);
}

export type { Ceiling };
export { dayKey, EXTRACT_MAX_FACTS };
