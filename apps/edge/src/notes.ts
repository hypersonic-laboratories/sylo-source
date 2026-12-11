// The person's notes on the wire (client protocol, rules 137 to 153): a device lists them a page at a time and changes them with ops, each
// done once however often it is sent; every change, a device's or your Sylo's own, is told to every connection that reads notes; and a
// content-free frame says how many there are, when they last changed, and which store their ids belong to. Nothing here keeps a word of a
// note: the store does, sealed, and what this writes beside it holds ids, counts, codes and times.

import { quoteIsWhole, sameClaim } from "@sylo/cli/claim-key";
import { NoteNotKept } from "@sylo/cli/context";
import { sameSlot, slotNoteOf, slotOf, slotQuery, valueTokens } from "@sylo/cli/profile-slots";
import type { GoneFact } from "@sylo/loop/core-memory";
import { folded } from "@sylo/loop/day-plan";
import { MEMORY_SPEND } from "@sylo/loop/extract";
import { type FilingHost, type FilingModel, fileNote, fileNotes, filingChange, hasSlot, PendingFilings, type Filed as SlotFiled } from "@sylo/loop/filing";
import { LABEL_CHUNK_LINES } from "@sylo/loop/import-labels";
import { isCardOrBankNumber, isKept } from "@sylo/loop/keep";
import { fromThePerson, keptByTheirTurn } from "@sylo/loop/lately";
import { isNear, momentsOf, nearReading } from "@sylo/loop/near-note";
import { tastesToUnfile } from "@sylo/loop/page-articles";
import { closeWords, factsOf, type LocalNow, localNow, sameNote } from "@sylo/loop/routine-raised";
import { DEFAULT_IMPORTANCE, fromPercent, toPercent } from "@sylo/loop/salience";
import { mergeRefs, occasionOrigin, runOccasionId, type Source, type SourceOrigin, type SourceRef, SourcesFull } from "@sylo/loop/sources";
import {
  checkedAbout,
  filterKeeps,
  type KeepingRead,
  MAX_NOTES,
  type Note,
  type NoteAuthor,
  type NoteChange,
  type NoteEdit,
  type NoteOrigin,
  NoteRefused,
  type NoteStore,
  type NoteSubject,
  NotesFull,
  type NoteTarget,
  type NoteWords,
  type Page,
  type RemovedNote,
  type SeenNote,
  subjectKey,
  theirWords,
} from "@sylo/loop/store";
import { holdsOnlyWhatSaid, messageSupports, nearlySame } from "@sylo/loop/sweep";
import { expandNames, hasNameToken, holdsTokens, tokenizeNames } from "@sylo/mepedia/names";
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  type ListedNote,
  listedNoteSchema,
  MAX_PAGE_NOTES,
  MAX_PAGE_TEXT,
  MAX_SEEN,
  type NoteCause,
  type NoteFrame,
  type NoteOpFrame,
  type NoteResultFrame,
  type NotesFrame,
  type NotesLabelFrame,
  type NotesListFrame,
  type NotesPageFrame,
  noteCodes,
  noteFrameSchema,
  noteTextLength,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { MEMORY_SOURCE, type WorkSource, withRun } from "@sylo/protocol/client/work-source";
import { type FilingEnd, ImportTasks, type ImportTasksHost } from "./import-task.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import { type Filed, fileKept, type KeptNote, type LabelDeps, type LabelModel, type LabelReport, type LabelResult, labelBatch } from "./note-labels.ts";
import { type RemovedValues, withoutRemoved } from "./removed-values.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { SourcesDesk } from "./sources.ts";
import type { StickerSighting } from "./stickers.ts";

/** The most ops your Sylo carries out, and the most lists it makes, for one person in any minute (rule 150). */
export const NOTE_OPS_A_MINUTE = 60;
export const NOTE_LISTS_A_MINUTE = 300;
const MINUTE_MS = 60_000;
/** The most notes read to fill a page for a connection that is told no sensitive fact, in batches of a page (rule 377). */
const SCANNED_FOR_A_PAGE = 510;
/** How long your Sylo remembers an op it did, and how many it remembers at once: past that it forgets the oldest, and refuses none (rules 148 and 150). */
export const NOTE_OP_MEMORY_MS = 24 * 60 * 60_000;
export const NOTE_OPS_REMEMBERED = 4000;

/** The marker of the store the note ids belong to (rule 138), random and made anew whenever they may name other notes. */
const STORE_KEY = "notes.store";
/** The time that stands for the latest change to the notes (rule 139): later with each, so no two changes share one. */
const CHANGED_KEY = "notes.changed";
/** The marker of the store whose tastes were taken off the subjects they made pages of (`unfileTastes`): once a store, content-free. */
const TASTES_UNFILED_KEY = "notes.tastesUnfiled";
/**
 * The notes your Sylo kept in a turn or a run naming no subject, waiting to be filed once that work ends (rule 151): ids, versions, the
 * store's marker, how each change was told (a turn's name, a thread, a run's id) and whether that work has ended, and no word of a note.
 * Kept in storage, so a restart between a note kept and its work ending, or between its work ending and its pass, files it still.
 */
const UNFILED_KEY = "notes.unfiled";
/**
 * The most notes that wait to be filed at once: two full calls' worth, far more than a turn or a run keeps, so what waits stays small
 * whatever happens; past it the oldest go unfiled, as a note kept naming no subject always could.
 */
export const MAX_UNFILED = 2 * LABEL_CHUNK_LINES;

/** The ops remembered: an id the device made, when it was done, and its answer, which holds ids and counts and no word of a note. */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS note_ops (
    op TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS note_ops_at ON note_ops (at);
`;

/** Why an op wasn't carried out, or a list not made (rule 147). */
type NoteCode = (typeof noteCodes)[number];

/** What an op came to: what its `note_result` holds besides its `opId`. */
type OpResult = Omit<NoteResultFrame, "type" | "opId">;

/**
 * What made a change, as a `note` frame says it: your Sylo's own say where, and carry the words before (rules 141 and 142); a turn's
 * names the turn, as that turn's messages do (rule 172).
 */
interface Told {
  readonly cause: NoteCause;
  readonly thread?: string;
  readonly runId?: string;
  readonly turn?: string;
}

/**
 * A note your Sylo kept naming no subject, waiting to be filed: which note, how its change was told, so its filing is told the same, and
 * whether the turn or run that kept it has ended. Only then is it filed: a turn between its slices, or a routine's run that goes on, may
 * change its note still.
 */
type Unfiled = KeptNote & { readonly told: Told; readonly ended?: true };

/** `held` with the work's own word of where it came from, and none of what the caller put there: the desk says it, a command can't. */
function saying<T extends { readonly source?: WorkSource }>(held: T, source: WorkSource): T {
  const { source: _claimed, ...rest } = held;
  return { ...rest, source } as T;
}

/**
 * The source a note a piece of work writes is stamped with: the work's own, with the task named when the work is a task's (`withRun`). A task's work names
 * its run already; this holds it for any that does not, since a note whose source names no run and says a chat the person started reads as their own
 * live turn's (`keptByTheirTurn`), which the recall after their message may show.
 */
function sourceOfWork(work: Pick<NoteWork, "cause" | "runId" | "source">): WorkSource {
  const source = work.source();
  return work.cause === "run" && work.runId !== undefined && source.run === undefined ? withRun(source, work.runId) : source;
}

/**
 * A turn or a run whose commands change notes: where it writes, and for a turn the person's message it answers. A `sweep` is the memory
 * sweep's, which writes to a thread's facts out of any turn: it tells its changes with that cause and files none of its notes by the filing
 * pass (it names their subjects itself).
 */
export interface NoteWork {
  readonly cause: "turn" | "run" | "import" | "sweep";
  /** The side thread it writes in now; undefined for the main thread. */
  readonly thread: () => string | undefined;
  readonly runId?: string;
  /**
   * Lab: this work is a model writer of a person's turn or task, so an add of its own never retires a live note (no slot supersede): only code's edit act changes a note
   * that exists. Absent for code's own acts, an import and memory upkeep, which keep their rules.
   */
  readonly addsBeside?: true;
  /** Lab: told the number and message of each note this work adds, once it is written: the note the person's next message may mean without naming it (`Sylo.#touchId`). */
  readonly wrote?: (id: number, seq: number | undefined) => void;
  /** Lab: a chat sweep's work, whose adds must be facts `keepFact` kept like a turn's (an outcome's or an import's are not the person's own words and are exempt). */
  readonly keptOnly?: true;
  /**
   * Lab: this work is code's own act for the person's ask (a note they asked for, the words of an edit they asked for): the words it writes are theirs, so
   * a note it keeps is stored `by: "you"` and an edit that gives words is theirs too. Absent for a model's writer and for every background pass.
   */
  readonly forPerson?: true;
  /**
   * Where this work came from (client protocol, rule 1032): every fact it keeps, and the words it changes, say it. The desk stamps it, so a command can't
   * name one. Required: work that does not say is a mistake the compiler finds, and never a fact that silently reads as the conversation's.
   */
  readonly source: () => WorkSource;
  /** A turn's name, the one its messages and deltas carry (rule 172): every change it makes says it. */
  readonly turn?: string;
  /** The seq of the newest of the person's messages a turn has taken, when it answers one. */
  readonly seq?: () => number | undefined;
  /**
   * What a run is, for the conversation its facts cite: the message of the person's that started it, its title, and when it started (which
   * keeps a run id drawn again after an ended run was pruned from finding that run's conversation), as far as each is known.
   */
  readonly run?: () => { readonly seq?: number; readonly title?: string; readonly since?: number } | undefined;
  /**
   * The words of the person's message at a seq, when it is one of theirs and can be read. With it, a fact a turn keeps that the message it
   * answers says nothing of, and that repeats one already kept word for word, cites the sources of that fact, not this message.
   */
  readonly said?: (seq: number) => Promise<string | undefined>;
  /** When the message at a seq was sent, for the source of a fact to be dated by it (rule 359): undefined when it cannot be read. */
  readonly sentAt?: (seq: number) => Promise<number | undefined>;
  /**
   * Whether this work may read a sensitive fact (rule 372): a turn that answers the person's own message, and a task they started. Absent for
   * a routine's run and anything else, which read none, and for which no sensitive fact is listed, searched or counted.
   */
  readonly readsSensitive?: () => boolean;
  /** Whether this work is a turn the person's own message started (never a reaction's, a card outcome's or one your Sylo opened): only such a turn's changes to notes are the person's word. */
  readonly ownTurn?: () => boolean;
  /** Told when a read of this work returned a sensitive fact, so a debug trace of it can leave what followed out (rule 649). Never given the fact. */
  readonly sawSensitive?: () => void;
  /** Told when this work wrote a sensitive fact: its words are in the work's own call and the person's message, so a debug trace of it is not kept (rule 649). */
  readonly wroteSensitive?: () => void;
  /**
   * Whether outside words (a page, a mail, a download, what a program printed) are in view of this work now: required, so every work that writes facts says.
   * A fact it keeps, or whose words it changes, is marked outside in the same step (`Note.outside`), and so is every later read of it.
   */
  readonly outside: () => boolean;
}

/**
 * The work of your Sylo's upkeep of its memory that is not the conversation: the nightly tidy and the passes that re-judge, clean up, move details and
 * weigh what it already holds. Its changes are told as a sweep's, and the facts it writes say `memory` (rule 1032), never `chat`.
 */
export const MEMORY_UPKEEP: NoteWork = Object.freeze({
  cause: "sweep",
  thread: () => undefined,
  source: () => MEMORY_SOURCE,
  outside: () => false,
});

/**
 * Why your Sylo took a fact out, as the journal tells it: `asked` for a turn (the person's message is what `sylo note remove` answers), `outdated` for a
 * sweep (it removes a fact only to replace it with a newer one), `task` for a run, `import` for an import.
 */
export type ForgetReason = "asked" | "outdated" | "task" | "import";

const FORGET_REASONS: Readonly<Record<NoteWork["cause"], ForgetReason>> = Object.freeze({ turn: "asked", sweep: "outdated", run: "task", import: "import" });

/** The most events one removal of notes adds to the activity log. */
const MAX_AUDITED_NOTES = 20;

/** Notes that went, as what else may say the same is told of them: each one's number, its words, and the message it was kept from. */
function goneFacts(were: readonly (Pick<Note, "id" | "text" | "seq"> | undefined)[]): GoneFact[] {
  return were.flatMap((was) => (was === undefined ? [] : [{ id: was.id, text: was.text, ...(was.seq === undefined ? {} : { seq: was.seq }) }]));
}

export interface NotesHost {
  /**
   * Told the facts the person forgot or corrected (each with its note's number and the message it was kept from), by their own device or in a turn their
   * own message started, in the step that changed the note: what else says the same goes with them, and `now`, what a note they corrected on their device
   * says instead, takes its place. It runs inside that step, so it must take no turn in the order frames are handled, and it must not throw.
   */
  readonly factsGone?: (gone: readonly GoneFact[], now?: string) => Promise<void>;
  /** Told the notes a device put back within the undo's window (rule 362), in the same step: what `factsGone` took for them comes back. Same terms. */
  readonly factsBack?: (notes: readonly number[]) => Promise<void>;
  /** Told that a turn the person's own message started kept or reworded a note, in the step that wrote it: core memory's review reads it soon. Takes no turn in the order frames are handled, and never throws. */
  readonly factKept?: () => void;
  /**
   * Told the note the person corrected on their device, as it now is, where its words were theirs and it is not sensitive: the next turn is told they
   * changed it, so the chat's older words don't win over it. The host checks it again as that turn's prompt is built (still there, the same version, nothing
   * of it left out); nothing for a note your Sylo wrote from outside. Never throws.
   */
  readonly correctedByThem?: (note: Note) => void;
  /** Whether a fact the person forgot is followed beyond the notes (core memory on): where not, `factsGone` reads no citation for it. Absent: it is. */
  readonly followsFacts?: () => boolean;
  /**
   * Told when the person has everything up to a note forgotten (`notes_remove` with `through`), in the step of the removal: what else was kept from the same
   * words goes too. It runs inside this frame's step, so it must take no turn in the order frames are handled, and it must not throw.
   */
  readonly removedThrough?: () => Promise<void>;
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  /** The person's notes, sealed for an account's Sylo. */
  readonly notes: NoteStore;
  /** The pages the person's notes make, for the one pass that must not cut a page the person made their own (`unfileTastes`); none read when absent. */
  readonly pages?: () => Promise<readonly Page[]>;
  /**
   * The person's setting for what your Sylo keeps, as it is when asked: an import holds back the lines it leaves out (rule 161), and
   * keeps none while it can't be read (rule 162).
   */
  readonly keeping: () => Promise<KeepingRead>;
  readonly now: () => number;
  /** The person's zone, for reading the dates and times of a note as the person means them (the near check); UTC when absent or unknown. */
  readonly zone?: () => string | undefined;
  /** Whether notes can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one that reads no notes gets none. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /**
   * Whether a connection's minor takes the sensitive mark; one that does not is told no sensitive fact in any frame, a page included (rule 377).
   * Every connection does when absent.
   */
  readonly takesSensitive?: (socket: WebSocket) => boolean;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** Runs `task` in the order frames are handled, so every connection reads the changes in one order. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** A note changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /**
   * Lab: a note was kept or its words changed, by `work` (a turn's or a run's command), and by the person on their Notes screen when `work` is none.
   * The host decides whether the change is the person's own and clean, and records it for the look routines to tell (`OwnChanges`). Never fails the change. `unmarked`: the person's
   * words took the sensitive mark off the note, which the host records as that and not as a note kept.
   */
  readonly ownChange?: (id: number, work: NoteWork | undefined, unmarked?: true) => void;
  /** Lab: a fact about the person (its stored words hold `{user}`) was kept, so their own page may be written again within minutes. */
  readonly aboutPerson?: () => void;
  readonly oneNote?: () => boolean;
  readonly requiresKept?: () => boolean;
  readonly supersedes?: () => boolean;
  /**
   * Lab: the parts of the slot filing call (`@sylo/loop/filing`), read when a note is kept; undefined when the mode does not file. `model` is the
   * background model through the account's guard, and `near` the ids of the notes nearest a text in meaning (none without the index).
   */
  readonly filing?: () =>
    | {
        readonly model: FilingModel | undefined;
        readonly near: (text: string) => Promise<readonly number[]>;
        /** The values the person took out of Personal Info: no note that holds one reaches the model, as the new note or beside it. Absent where none can be removed. */
        readonly removed?: () => Promise<RemovedValues>;
      }
    | undefined;
  /** Something failed that the person can't see, for the error tracker: never anything of a note. */
  readonly failed: (error: unknown) => void;
  /**
   * The minute's ops and lists, when they are counted with others' (the pages', rule 191): one person's together. Counted here alone
   * when absent.
   */
  readonly allowances?: Allowances;
  /**
   * After a change is told: what else it changed is told next, as the pages a removal or a correction cut (rule 190). Never fails its
   * caller.
   */
  readonly told?: () => Promise<void>;
  /** The model a filing of an import calls, read when one starts; undefined where none is configured. */
  readonly labeller?: () => LabelModel | undefined;
  /** The person's own name as the profile holds it now, which no filing files a note under; undefined while none is held. */
  readonly personName?: () => string | undefined;
  /** The other names the person has given, from their Personal Info: no filing files a note under one of them either. */
  readonly ownNames?: () => Promise<readonly string[]>;
  /** A filing ended having filed notes, an import's or your Sylo's own: the pages they name may want their articles written. */
  readonly filed?: () => void;
  /** Keeps the object at work until `work` settles: a filing goes on after the op that started it has been handled. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /**
   * The sticker desk, told what a change of the notes did once it is made: a note kept (by whom, and how many are kept now), a note put
   * back, an import that brought notes, the subjects in use after a change that names some or a filing. It queues, and never fails or
   * holds up the change.
   */
  readonly saw?: (seen: StickerSighting) => void;
  /**
   * The journal, told what your Sylo's own change did (rule 316): a turn's or a run's, never a device's. It is told which notes, so it can
   * name their subjects and topic and refer to one by its number; it is never given a note's words. It queues, and never fails or holds up the change.
   */
  readonly journal?: {
    noted(
      kind: "memory.added" | "memory.edited" | "memory.deleted",
      notes: readonly Pick<Note, "id" | "about" | "topic">[],
      thread?: string,
      reason?: ForgetReason,
    ): void;
  };
  /**
   * Told when words a debug trace may quote went: a fact removed, or one newly marked sensitive (rule 649). It is never given the fact, and never
   * fails or holds up the change.
   */
  readonly forget?: () => void;
  /**
   * Told when a fact is newly marked sensitive, however it came to be: the conversation as it stands may quote it, so the debug traces of the
   * turns that follow are not kept (rule 649). It is never given the fact.
   */
  readonly sensitized?: () => void;
  /**
   * Told when your Sylo's own change was made (a turn's, a run's or an import's, never a device's and never the memory sweep's): the activity log
   * keeps one event for it (rule 682). It is given a note's number, never its words, and never fails or holds up the change.
   */
  readonly audited?: (change: { readonly item?: number }) => void;
  /**
   * Told each `note` frame of a change your Sylo made in a turn, once it is broadcast: the receipts desk keeps a pointer to it for a sync to replay
   * (rules 860 to 866). It is given the frame as told, and holds only the note's number, version and the turn's name. It never fails or holds up
   * the change.
   */
  readonly receipted?: (frame: NoteFrame, correction?: NoteCorrection) => Promise<void>;
  /** The runs an import that is a task opens in, and the guided start it may belong to (rules 297 to 303); such an import is a plain one when absent. */
  readonly imports?: Pick<ImportTasksHost, "runs" | "wakeAt" | "started" | "ended">;
  /**
   * The sources desk (rules 359 to 370): told which sources each change touched, so the `facts` count each one shows is told on, and asked to
   * give the notes written before sources their citations before any note is listed or counted. Notes carry no sources when absent.
   */
  readonly sources?: Pick<SourcesDesk, "touch" | "backfilled">;
  /**
   * A source by its id, deleted or not, undefined for none. A fact that is a kept fact said again
   * may cite that fact's messages and nothing else; when absent, no kept fact is borrowed from.
   */
  readonly sourceKept?: (source: string) => Promise<Pick<Source, "kind" | "state" | "anchor"> | undefined>;
  /**
   * Keeps the turns notes removed on the person's word were said in, each note by its id and the seqs of the person's messages that began them
   * (`RemovedNotes.removed`): from then on those messages, and your Sylo's replies to them, come up in no chat search, Journal read or sweep. Answers whether
   * any was kept. Absent: none is, and a removal says nothing of the chats.
   */
  readonly unsay?: (notes: readonly { readonly id: number; readonly seqs: readonly number[] }[], at: number) => Promise<boolean>;
  /** Lab: the turns a note a newer one replaced was said in, kept as `unsay` keeps them but left out of a read of the history only when it is not about the past. */
  readonly replaced?: (notes: readonly { readonly id: number; readonly seqs: readonly number[] }[], at: number) => Promise<boolean>;
  /** A note put back in its ten minutes: the turns it was said in are read again (`RemovedNotes.putBack`). */
  readonly putBack?: (id: number) => Promise<void>;
}

/** The minute's ops and lists for one person (rule 150). */
export interface Allowances {
  readonly ops: Allowance;
  readonly lists: Allowance;
}

/** A fresh count of the minute's ops and lists. */
export function newAllowances(): Allowances {
  return { ops: new Allowance(NOTE_OPS_A_MINUTE), lists: new Allowance(NOTE_LISTS_A_MINUTE) };
}

/** At most `limit` takes in any `ms`: counted in memory, for the one person this object serves, and from zero after a restart. */
export class Allowance {
  readonly #limit: number;
  #taken: number[] = [];

  constructor(limit: number) {
    this.#limit = limit;
  }

  take(now: number): boolean {
    this.#taken = this.#taken.filter((at) => now - at < MINUTE_MS);
    if (this.#taken.length >= this.#limit) {
      return false;
    }
    this.#taken.push(now);
    return true;
  }

  /** When it may take one again: `now` if it may already, else as the take that brings it under its limit leaves the minute. */
  freeAt(now: number): number {
    const live = this.#taken.filter((at) => now - at < MINUTE_MS);
    const leaving = live[live.length - this.#limit];
    return leaving === undefined ? now : leaving + MINUTE_MS;
  }
}

/**
 * The notes as a turn's or a run's commands reach them: each change waits its turn among the frames and is told to every connection, and
 * `step` runs a check and the change it guards as one such turn, so the setting a command read still holds when its note is written. A command never
 * merges facts: `merge` here is refused, for the nightly merge reaches the store itself and nothing a model's tool or a person's command says can reach it.
 */
/**
 * How a told note (`Note.told`, what your Sylo said) is written in a step: the store's add, with what the work had in view, and nothing else of a note's add. No
 * note frame goes to a device (told notes are not shown there yet), no Journal entry, no filing, and no one-thing check against the person's facts: a told note is
 * never one of them. The count is told, so the sources it cites and their imports' counts follow.
 */
export type ToldAdd = { readonly addTold: NoteStore["add"] };

export type AnnouncingNotes = NoteStore & {
  readonly step: <T>(task: (notes: Pick<NoteStore, "add" | "edit" | "remove"> & ToldAdd) => Promise<T>) => Promise<T>;
  /** Whether this work reads sensitive facts now (`NoteWork.readsSensitive`): when it doesn't, its reads below leave them out. */
  readonly readsSensitive: boolean;
};

/** What a `notes` frame says was removed for good: an import's batch, the notes up to an id, or what rests on a source. */
type NotesRemoved = { readonly batch: string } | { readonly through: number } | { readonly source: string };

/** How many of the person's notes are read to find one that says what a note they typed does. */
const EXACT_SEARCHED = 12;

/** How many of the person's newest live notes a new note is compared with, by code: the cost of the check is bounded, and a sealed store opens each note it reads. */
const SAME_THING_COMPARED = 200;

/**
 * A new note refused because it says what one of the person's live notes does already (lab; `sameNote`): `exact` when the words are the
 * same, otherwise the same date and thing worded differently. It is a `NoteRefused`, so every writer that counts what the store refused counts this too, and it
 * carries that note's number alone, never its words, which may be sensitive. The code is the stores' fixed one for something not allowed.
 */
export class SameNoteRefused extends NoteRefused {
  readonly id: number;
  readonly exact: boolean;

  constructor(id: number, exact: boolean) {
    super("merge_not_allowed");
    this.name = "SameNoteRefused";
    this.id = id;
    this.exact = exact;
  }
}

/** The words that are no thing a note is about: months, weekdays and the name Sylo (as `sameNote` reads them; `notes-one-note.test.ts` pins that the two agree). */
const NOT_A_THING =
  /^(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|sylo)$/u;

/** A moment that makes no date ahead or past: dates are read with `all`, so only the day names (kept as `~` and left out) read it. */
const NO_NOW = { date: "2026-01-01", minutes: 0 } as const;

/** More notes than this changed under the index's feet and it is built again, not read note by note. */
const SAME_THING_REFRESHED = 24;

/** What the index holds of one live note: its number, a hash of its folded words, and, for a dated note only, its `MM-DD` dates and content words. */
interface SameThingEntry {
  readonly id: number;
  readonly hash: string;
  readonly dates: ReadonlySet<string>;
  readonly words: ReadonlySet<string>;
  /** The note's content words, dated or not: what `near` reads (a number only is ever told of it, and the note is kept beside). */
  readonly close: ReadonlySet<string>;
  /** The dates and times of day the note names, read at the moment it was last written, in the person's zone (`momentsOf`): what `near` reads with its content words. */
  readonly moments: ReadonlySet<string>;
}

/** The hash of a text's folded words, as hex. */
async function foldedHash(fold: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fold));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The `MM-DD` dates a text names, whether ahead or past. */
function datesOf(text: string): Set<string> {
  return new Set([...factsOf(text, NO_NOW, true)].filter((fact) => /^\d{2}-\d{2}$/u.test(fact)));
}

/** The content words of folded text: four letters or more, not a month or a weekday. */
function contentWordsOf(fold: string): Set<string> {
  return new Set(fold.split(" ").filter((word) => Array.from(word).length >= 4 && !NOT_A_THING.test(word)));
}

async function entryOf(id: number, text: string, moments: ReadonlySet<string>): Promise<SameThingEntry> {
  const fold = folded(text);
  const dates = datesOf(text);
  return { id, hash: await foldedHash(fold), dates, words: dates.size === 0 ? new Set() : contentWordsOf(fold), close: closeWords(text), moments };
}

/**
 * What the check for "one thing is one note" (lab) reads in place of the notes: for each of the newest `SAME_THING_COMPARED` live notes, sensitive and
 * sealed ones too, its number, a SHA-256 of its folded words (exact), and, if it names a date, its `MM-DD` dates and content words (the same thing worded differently). It is
 * held in this object's memory alone: never persisted, logged, framed or handed to a model or a caller (a result names a number), and dropped with the keys (`NotesDesk.forget`),
 * when notes go in bulk, and whenever it can't be trusted. It answers exactly as `sameNote` does over the same notes (pinned by a test).
 */
class SameThingIndex {
  readonly #entries = new Map<number, SameThingEntry>();
  readonly #stale = new Set<number>();
  /** Reads a note's moments at the time it was last written (its own clock, in the person's zone). */
  readonly #read: (text: string, at: number) => ReadonlySet<string>;

  constructor(read: (text: string, at: number) => ReadonlySet<string>) {
    this.#read = read;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** The numbers of notes that changed behind the index's back and are read again before the next answer. */
  get stale(): ReadonlySet<number> {
    return this.#stale;
  }

  /** Marks notes changed by a writer the index did not see. */
  markStale(ids: Iterable<number>): void {
    for (const id of ids) {
      this.#stale.add(id);
    }
  }

  /** Keeps `note`, a live one; a faded note is no live note and is let go. */
  async put(note: Note): Promise<void> {
    this.#stale.delete(note.id);
    if (!filterKeeps({ leaveOutFaded: true }, note)) {
      this.#entries.delete(note.id);
      return;
    }
    this.#entries.set(note.id, await entryOf(note.id, note.text, this.#read(note.text, note.changed ?? note.at)));
    if (this.#entries.size > SAME_THING_COMPARED) {
      this.#entries.delete(Math.min(...this.#entries.keys()));
    }
  }

  drop(id: number): void {
    this.#stale.delete(id);
    this.#entries.delete(id);
  }

  /** Whether live note `id` says what `text` does word for word (`sameNote` `exact`), as the index holds it: no note is read. */
  async says(id: number, text: string): Promise<boolean> {
    const fold = folded(text);
    const entry = this.#entries.get(id);
    return fold !== "" && entry !== undefined && entry.hash === (await foldedHash(fold));
  }

  /**
   * The newest live note that is near `text` (a reworded note of the same subject); none when no note is. Near is a shared subject word and a shared moment (`now` reads the new
   * note's: the same date or the same time of day), or content words close to each other, dated or not. Never a reason to refuse a note.
   */
  near(text: string, except: number | undefined, now: LocalNow): number | undefined {
    const mine = nearReading(text, now);
    return [...this.#entries.values()]
      .sort((one, other) => other.id - one.id)
      .find((entry) => entry.id !== except && isNear(mine, { words: entry.close, moments: entry.moments }))?.id;
  }

  /** The newest live note that says what `text` does, an exact one before a same-thing one; none when no note does. `except` is the note the new one replaces. */
  async find(text: string, except: number | undefined, own?: ReadonlySet<number>): Promise<{ readonly id: number; readonly exact: boolean } | undefined> {
    const fold = folded(text);
    const hash = fold === "" ? undefined : await foldedHash(fold);
    const dates = datesOf(text);
    const words = dates.size === 0 ? new Set<string>() : contentWordsOf(fold);
    let same: number | undefined;
    for (const entry of [...this.#entries.values()].sort((one, other) => other.id - one.id)) {
      if (entry.id === except || own?.has(entry.id) === true) {
        continue;
      }
      if (hash !== undefined && entry.hash === hash) {
        return { id: entry.id, exact: true };
      }
      if (same === undefined && dates.size > 0 && [...entry.dates].some((date) => dates.has(date)) && [...words].some((word) => entry.words.has(word))) {
        same = entry.id;
      }
    }
    return same === undefined ? undefined : { id: same, exact: false };
  }
}

/**
 * What a command's new note carries for the host alone, which the store never is told: the note it replaces (`sylo note add --replaces`) and, in lab, that the person's own words asked
 * for it (`asked`, from `asksFor`, never a model's word) with where to tell the number of a live note it may be the same thing as (`near`).
 */
function splitReplaces(origin: NoteOrigin): {
  readonly stored: NoteOrigin;
  readonly kept: unknown;
  readonly replaces: number | undefined;
  readonly replacesVersion: number | undefined;
  /** Set only when their words asked for it (a `near` to tell the number to is then a function: a forged ask without one is none). */
  readonly asked: { readonly near: (id: number) => void } | undefined;
} {
  const { replaces, replacesVersion, asked, near, kept, ...stored } = origin as NoteOrigin & {
    readonly replaces?: unknown;
    readonly replacesVersion?: unknown;
    readonly asked?: unknown;
    readonly near?: unknown;
  };
  return {
    stored,
    kept,
    replaces: typeof replaces === "number" ? replaces : undefined,
    replacesVersion: typeof replacesVersion === "number" ? replacesVersion : undefined,
    asked: asked === true && typeof near === "function" ? { near: near as (id: number) => void } : undefined,
  };
}

/** A change with the `Kept` the one writer made for it set apart: it is for the desk alone, and the store is never handed it. */
function splitKept(change: NoteChange): { readonly change: NoteChange; readonly kept: unknown } {
  const { kept, ...rest } = change as NoteChange & { readonly kept?: unknown };
  return { change: rest, kept };
}

/**
 * Whether a replacement's `origin` adds nothing to the note it replaces (`old`): `outside` is no word of the person's, and a member the old note holds as given
 * (the mark and the subjects a command carries over from it, the same topic, date or importance) changes nothing. Any other member is a change, so an
 * unknown one is never dropped with the words.
 */
function sayingNothingNew(origin: NoteOrigin, old: Note): boolean {
  const held = new Set((old.about ?? []).map((subject) => subjectKey(subject.name)));
  return Object.entries(origin).every(([key, value]) => {
    switch (key) {
      case "outside":
        return true;
      case "sensitive":
        return value !== true || old.sensitive === true;
      case "topic":
        return value === "" || value === old.topic;
      case "about":
        return (value as readonly NoteSubject[]).every((subject) => held.has(subjectKey(subject.name)));
      case "until":
        return value === old.until;
      case "importance":
        return value === old.importance;
      case "horizon":
        return value === old.horizon || (value === "short" && old.until !== undefined);
      default:
        return false;
    }
  });
}

export class NotesDesk {
  readonly #host: NotesHost;
  /** The occasion of work that has no turn name and no run, drawn once for the work so its facts share a conversation of their own. */
  readonly #bare = new WeakMap<NoteWork, string>();
  /** The corrections the frames being told hold, for the receipts: a frame is its own key, and nothing is kept past it. */
  readonly #corrections = new WeakMap<NoteFrame, NoteCorrection>();
  readonly #log: Log;
  readonly #ops: Allowance;
  readonly #lists: Allowance;
  /** The filing on its way, if one is: its op, and every connection that sent that op and waits for its answer. One at a time. */
  #filing: { readonly opId: string; readonly sockets: Set<WebSocket> } | undefined;
  /** Whether your Sylo's own filing of the notes it kept is on its way, and whether more were asked for while it went. */
  #ownFiling: { again: boolean } | undefined;
  /** The imports that are tasks, when the host has runs for them. */
  readonly #imports: ImportTasks | undefined;
  /**
   * While a step of the announcing notes runs (`AnnouncingNotes.step`): whether a change in it owes the host's `told`, which is then told once
   * as the step ends. An import chunk writes its facts in one step, and the sources' counts each telling makes read every kept note.
   */
  #toldLater: { owed: boolean } | undefined;
  /** Lab (`oneNote`): what the check for one thing in one note reads (`SameThingIndex`). In memory alone; none until the first check, and none again once the keys go. */
  #sameIndex: SameThingIndex | undefined;
  /** Moves when the keys go, so an index being built while they do is never kept. */
  #keysEpoch = 0;
  /** The slot filings running now: this object's alone. */
  readonly #filings = new PendingFilings();
  /** Notes the upkeep has already offered to the filing call, so one it could not file is not asked again every hour. */
  readonly #filingTried = new Set<number>();

  constructor(host: NotesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    const { imports } = host;
    this.#imports =
      imports === undefined
        ? undefined
        : new ImportTasks({
            ...imports,
            kv: host.storage.kv,
            now: () => host.now(),
            ready: () => host.ready(),
            file: (batch, chunk, halted) => this.#fileForImport(batch, chunk, halted),
            keepAlive: (work) => (host.keepAlive ?? ((each: Promise<unknown>) => void each.catch(() => undefined)))(work),
            failed: (error) => host.failed(error),
            log: this.#log,
          });
    const allowances = host.allowances ?? newAllowances();
    this.#ops = allowances.ops;
    this.#lists = allowances.lists;
    host.storage.sql.exec(SCHEMA);
  }

  /** Whether an import that is a task waits on the server: the clock, or the keys. */
  importsPending(): boolean {
    return this.#imports?.pending() ?? false;
  }

  /** The alarm, or keys that came: the imports that waited carry on (rules 300 and 301). */
  async importsDue(): Promise<void> {
    await this.#imports?.due();
  }

  /** The `notes` of a sync (rule 139): the store's marker, how many notes are kept, and the time that stands for their latest change. */
  async syncFrame(): Promise<NotesFrame> {
    // The notes of a store that predates sources are given theirs before the first is counted or listed (rule 370).
    await this.#host.sources?.backfilled();
    return this.#frame();
  }

  async #frame(): Promise<NotesFrame> {
    return { type: "notes", store: this.marker(), count: await this.#host.notes.count(), changed: this.#changed() };
  }

  /**
   * Every client lists the notes again: their `changed` moves on and is told with no `after` (rules 369 and 370), as a change they did not
   * follow. For a thread erased that cut quotes, and for the backfill that gave the notes their citations.
   */
  async changedAnew(): Promise<void> {
    // What a writer that reached the raw store changed is followed here as in any telling: its sources touched, so the Sources rows and every import's counts follow.
    this.#follow([], undefined);
    this.#host.storage.kv.put(CHANGED_KEY, Math.max(this.#host.now(), this.#changed() + 1));
    this.#host.broadcast(await this.#frame());
    await this.#toldNow();
    this.#host.changed();
  }

  /**
   * Everything that rests on `source` was forgotten (rule 367): the `notes` that says so, with `removed` `{source}`, then, in their turn, the
   * pages the cascade cut and the `sources` that follows. No `note` is sent for any fact.
   */
  async forgotten(source: string): Promise<void> {
    await this.#tell([], { source });
  }

  /**
   * The notes may be others than before under the same ids: a history was read back into this storage. A new marker tells every device to
   * drop what it held (rule 138); those connected are told at once.
   */
  async renew(): Promise<void> {
    this.#host.storage.kv.put(STORE_KEY, newMarker());
    this.#unindexed();
    this.#host.broadcast(await this.syncFrame());
  }

  /**
   * Once a store, when its keys come: a taste that was filed as a subject before a taste stopped being a page (a favourite beer as a work, a
   * brand as an organisation) is taken off the notes that name it (`tastesToUnfile`), so it no longer draws a page and its fact shows on the
   * person's own; a subject whose page is the person's own, pinned or weighed is left, as an archived note counts without being changed. Code alone, no model. Each change is your Sylo's, the words as they were, and told to every connection as any change is; one
   * the store refuses (it was changed meanwhile) is passed over. Says how many notes it changed; it needs keys and throws `SealedStoreLocked`
   * without them. A store that was done is not done again, and one that was cut short by a failure is done at the next wake.
   */
  async unfileTastes(): Promise<number> {
    const { serialize, storage } = this.#host;
    const marker = this.marker();
    if (storage.kv.get(TASTES_UNFILED_KEY) === marker) {
      return 0;
    }
    const all = await serialize(() => this.#host.notes.list({ limit: MAX_NOTES }));
    const pages = (await this.#host.pages?.()) ?? [];
    const unfiled = tastesToUnfile(all, pages);
    let retry = false;
    if (unfiled.length > 0) {
      await serialize(async () => {
        const now = this.#host.now();
        const frames: (NoteFrame | undefined)[] = [];
        try {
          for (const { note, about } of unfiled) {
            // One the store refuses is passed over for good; one changed or removed since it was read is tried again at the next wake.
            const edit = await this.#host.notes.edit(note.id, note.version, { about }, now, "sylo").catch((error: unknown) => {
              if (error instanceof NoteRefused) {
                return undefined;
              }
              throw error;
            });
            retry = retry || (edit !== undefined && edit.outcome !== "done");
            if (edit?.outcome === "done" && edit.was !== undefined) {
              frames.push(keptFrame(this.#log, edit.note, DEVICE));
            }
          }
        } finally {
          // What was changed before a failure (the keys went) is told all the same, as a fade is.
          if (frames.length > 0) {
            await this.#tell(frames).catch(() => undefined);
          }
        }
        this.#log("notes.tastes_unfiled", { notes: unfiled.length, changed: frames.length });
      });
    }
    if (!retry) {
      storage.kv.put(TASTES_UNFILED_KEY, marker);
    }
    return unfiled.length;
  }

  /**
   * A device asks for a page (rule 140): answered on its connection alone. A sealed Sylo without keys reads nothing and says so; past the
   * minute's lists, or under another store's marker, nothing is read either.
   */
  async list(socket: WebSocket, frame: NotesListFrame): Promise<void> {
    const refuse = (code: NoteCode): void => {
      this.#log("notes.list", { code });
      this.#host.sendTo(socket, { type: "notes_page", requestId: frame.requestId, notes: [], more: false, code });
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    if (frame.store !== undefined && frame.store !== this.marker()) {
      refuse("stale");
      return;
    }
    let newest: { readonly notes: readonly Note[]; readonly cut: boolean };
    try {
      await this.#host.sources?.backfilled();
      // One more than a page tells whether another follows.
      newest = await this.#newest(frame.before, this.#host.takesSensitive?.(socket) ?? true);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    const read = pageOf(newest.notes, this.#log);
    const page = newest.cut ? { ...read, more: true } : read;
    this.#log("notes.list", { notes: page.notes.length, more: page.more });
    this.#host.sendTo(socket, { type: "notes_page", requestId: frame.requestId, ...page, store: this.marker() } satisfies NotesPageFrame);
  }

  /**
   * The newest notes below `before`, one more than a page holds. For a connection that takes no sensitive fact (rule 377) they are the newest
   * that are not sensitive, so a page never ends short of its cursor with others behind it. Once a page holds a plain fact it is not filled
   * past `SCANNED_FOR_A_PAGE` notes read: it says `more` and the next page goes on from its last. A page with none reads on to the end of the
   * store, which the store's limit bounds, so a run of sensitive facts never ends a list with plain ones behind it.
   */
  async #newest(before: number | undefined, takesSensitive: boolean): Promise<{ readonly notes: readonly Note[]; readonly cut: boolean }> {
    const limit = MAX_PAGE_NOTES + 1;
    if (takesSensitive) {
      return { notes: await this.#host.notes.list({ limit, ...(before === undefined ? {} : { before }) }), cut: false };
    }
    const open: Note[] = [];
    let below = before;
    for (let scanned = 0; ; scanned += limit) {
      const batch = await this.#host.notes.list({ limit, ...(below === undefined ? {} : { before: below }) });
      open.push(...batch.filter((note) => note.sensitive !== true));
      const last = batch.at(-1);
      if (open.length >= limit || batch.length < limit || last === undefined) {
        return { notes: open.slice(0, limit), cut: false };
      }
      if (scanned + limit >= SCANNED_FOR_A_PAGE && open.length > 0) {
        return { notes: open, cut: true };
      }
      below = last.id;
    }
  }

  /**
   * A device's op (rules 143 to 150): answered on its connection alone, after the frames that tell every connection of its change. Done
   * once: an op remembered is answered as it was, and changes nothing. Refused, it changed nothing and is forgotten.
   */
  async op(socket: WebSocket, frame: NoteOpFrame): Promise<void> {
    if (frame.type === "notes_label") {
      return this.#label(socket, frame);
    }
    const result = await this.#answer(socket, frame);
    const { outcome, code, notes, count, same } = result;
    this.#log("notes.op", { op: frame.type, outcome, code, notes: notes?.length ?? count, same });
    this.#host.sendTo(socket, { type: "note_result", opId: frame.opId, ...result });
    // After the answer, so the device reads why before it is asked for a session (rule 149).
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #answer(socket: WebSocket, frame: NoteOpFrame): Promise<OpResult> {
    const now = this.#host.now();
    // Without keys nothing is read, the remembered ops included: the answer says nothing about any note (rule 149).
    if (!this.#host.ready()) {
      return refused("no_keys");
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      return remembered;
    }
    if (!this.#ops.take(now)) {
      return refused("busy");
    }
    if ("store" in frame && frame.store !== this.marker()) {
      return refused("stale");
    }
    // Subjects the store wouldn't keep are refused with its own code before it is asked anything (rule 183).
    const subjects = subjectsRefusal(frame);
    if (subjects !== undefined) {
      return refused(subjects);
    }
    try {
      const result = await this.#carryOut(socket, frame, now);
      if (result.outcome === "done") {
        // No I/O is awaited between the store's change and this row, so the object's storage commits the two together.
        this.#host.storage.sql.exec("INSERT INTO note_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, now, JSON.stringify(result));
        this.#forgetOldest();
      }
      return result;
    } catch (error) {
      const code = refusalOf(error);
      if (code === undefined) {
        throw error;
      }
      return refused(code);
    }
  }

  #carryOut(socket: WebSocket, frame: NoteOpFrame, now: number): Promise<OpResult> {
    switch (frame.type) {
      case "note_add":
        return this.#add(frame, now);
      case "note_edit":
        return this.#edit(socket, frame, now);
      case "notes_remove":
        return this.#remove(socket, frame, now);
      case "note_restore":
        return this.#restore(frame, now);
      case "notes_import":
        return this.#import(frame, now);
      // Never here: a filing is answered when it ends, by `#label`.
      case "notes_label":
        return Promise.resolve(refused("refused"));
    }
  }

  /**
   * A filing of an import: checked as every op is, in the order frames are handled, then carried out apart from that order, so the model's
   * calls hold up no other frame, and answered when it ends, on every connection that sent the op meanwhile. The same op sent again while
   * it goes (a device that connected again) waits for that answer; another is refused while one goes. Remembered, as a done op is.
   */
  async #label(socket: WebSocket, frame: NotesLabelFrame): Promise<void> {
    const now = this.#host.now();
    const answer = (result: OpResult): void => {
      this.#log("notes.op", { op: frame.type, outcome: result.outcome, code: result.code, notes: result.count });
      this.#host.sendTo(socket, { type: "note_result", opId: frame.opId, ...result });
      if (result.code === "no_keys") {
        this.#host.rekey();
      }
    };
    if (!this.#host.ready()) {
      answer(refused("no_keys"));
      return;
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      answer(remembered);
      return;
    }
    if (this.#filing?.opId === frame.opId) {
      this.#filing.sockets.add(socket);
      return;
    }
    if (!this.#ops.take(now)) {
      answer(refused("busy"));
      return;
    }
    if (frame.store !== this.marker()) {
      answer(refused("stale"));
      return;
    }
    if (this.#filing !== undefined) {
      answer(refused("labelling"));
      return;
    }
    const filing = { opId: frame.opId, sockets: new Set([socket]) };
    this.#filing = filing;
    const work = this.#file(frame.batch).then(({ result }) => {
      this.#filing = undefined;
      if (result.outcome === "done") {
        this.#host.storage.sql.exec("INSERT INTO note_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, this.#host.now(), JSON.stringify(result));
        this.#forgetOldest();
      }
      this.#log("notes.op", { op: frame.type, outcome: result.outcome, code: result.code, notes: result.count });
      for (const each of filing.sockets) {
        this.#host.sendTo(each, { type: "note_result", opId: frame.opId, ...result });
      }
      if (result.code === "no_keys") {
        this.#host.rekey();
      }
    });
    this.#host.keepAlive?.(work);
    await Promise.resolve();
  }

  /**
   * Files the batch's notes, and says how it went in counts alone, and whether it stopped because the keys went with lines still to file. A
   * failure the person can't see is reported, and answered as no filing.
   */
  async #file(
    batch: string,
    chunk?: (filed: readonly Filed[]) => void,
    halted?: () => boolean,
  ): Promise<{ readonly result: OpResult; readonly locked: boolean }> {
    const started = this.#host.now();
    let filed: { readonly result: LabelResult; readonly report: Awaited<ReturnType<typeof labelBatch>>["report"] };
    try {
      filed = await labelBatch(
        {
          ...this.#labelDeps(this.#host.labeller?.(), halted),
          tell: (labelled) => {
            chunk?.(labelled);
            return this.#tellFiled(labelled.map(({ note }) => keptFrame(this.#log, note, DEVICE)));
          },
        },
        batch,
      );
    } catch (error) {
      this.#log("notes.label", { outcome: "refused", code: "label_failed", duration_ms: this.#host.now() - started });
      this.#host.failed(error);
      return { result: refused("label_failed"), locked: false };
    }
    const { result, report } = filed;
    this.#log("notes.label", {
      outcome: result.outcome,
      code: result.outcome === "refused" ? result.code : undefined,
      lines: report.lines,
      left_out: report.leftOut,
      calls: report.calls,
      failed_calls: report.failedCalls,
      dropped: report.dropped,
      skipped: report.skipped,
      filed: report.filed,
      notes: result.outcome === "done" ? result.count : 0,
      subjects: result.outcome === "done" ? result.subjects : 0,
      missed: result.outcome === "done" ? result.missed : report.lines,
      cost_micro_usd: microUsd(report.costUsd),
      cost_usd: report.costUsd,
      duration_ms: this.#host.now() - started,
    });
    if (result.outcome === "done") {
      this.#sawSubjects(result.inUse);
    }
    if (report.filed > 0) {
      this.#host.filed?.();
    }
    return { result: result.outcome === "done" ? result : refused(result.code), locked: report.locked };
  }

  /** What every filing reads and calls through, but for how it tells what it filed. */
  #labelDeps(model: LabelModel | undefined, halted?: () => boolean): Omit<LabelDeps, "tell"> {
    return {
      notes: this.#host.notes,
      keeping: this.#host.keeping,
      marker: () => this.marker(),
      serialize: this.#host.serialize,
      model,
      ...(this.#host.personName === undefined ? {} : { personName: this.#host.personName }),
      ...(this.#host.ownNames === undefined ? {} : { ownNames: this.#host.ownNames }),
      ...(halted === undefined ? {} : { halted }),
      ready: () => this.#host.ready(),
      failed: this.#host.failed,
      now: this.#host.now,
    };
  }

  /**
   * A turn or a run has ended, a turn of the conversation's, a task's, or a routine's (its `turn` or its `runId`): the notes it kept naming
   * no subject may be filed from now, at the next pass. Kept in storage at once.
   */
  ended(work: { readonly turn?: string; readonly runId?: string }): void {
    const all = this.#unfiled();
    const isOf = ({ told }: Unfiled): boolean =>
      (told.cause === "turn" && work.turn !== undefined && told.turn === work.turn) ||
      (told.cause === "run" && work.runId !== undefined && told.runId === work.runId);
    if (all.some((each) => each.ended === undefined && isOf(each))) {
      this.#host.storage.kv.put(
        UNFILED_KEY,
        all.map((each) => (each.ended === undefined && isOf(each) ? { ...each, ended: true as const } : each)),
      );
    }
  }

  /**
   * A pass: the notes your Sylo kept naming no subject whose work has ended are filed (rule 151), in one pass with any others still
   * waiting, apart from the order frames are handled, as an import's filing is. One such pass goes at a time: one asked for while another
   * goes runs once that one ends, over what is waiting then. It never fails its caller.
   */
  fileKept(): void {
    if (this.#ownFiling !== undefined) {
      this.#ownFiling.again = true;
      return;
    }
    if (!this.#unfiled().some(({ ended }) => ended === true)) {
      return;
    }
    const filing = { again: false };
    this.#ownFiling = filing;
    // Read after each pass: another may have been asked for while it went.
    const askedAgain = (): boolean => filing.again;
    const work = (async () => {
      try {
        do {
          filing.again = false;
          await this.#fileKeptOnce();
        } while (askedAgain());
      } finally {
        this.#ownFiling = undefined;
      }
    })();
    this.#host.keepAlive?.(work);
  }

  /**
   * One pass over the notes waiting to be filed whose turn or run has ended. They are taken from storage as it starts: a note the model
   * said is about nothing, or that a failed call missed, is never sent again, and one kept meanwhile, or by work that goes on, waits for a
   * later pass. The notes of a chunk it never sent, as it stopped before that chunk's call for the account's day or the keys, are put back
   * to wait for the next, and so are all of them when the pass sent nothing. Without keys it reads nothing at all.
   */
  async #fileKeptOnce(): Promise<void> {
    const started = this.#host.now();
    if (!this.#mayFileKept()) {
      return;
    }
    const all = this.#unfiled();
    const waiting = all.filter(({ ended }) => ended === true);
    this.#keepUnfiled(all.filter(({ ended }) => ended !== true));
    if (waiting.length === 0) {
      return;
    }
    const model = this.#host.labeller?.();
    // Where no model is configured nothing is read: the notes stay as they were kept, about nothing.
    if (model === undefined) {
      return;
    }
    const toldOf = (note: number): Told | undefined => waiting.find((each) => each.id === note)?.told;
    try {
      const { result, report } = await fileKept(
        {
          ...this.#labelDeps(model),
          // Each told as the change that kept it was, your Sylo's own, with the words before (rules 141, 142 and 172).
          tell: (filed) => this.#tellFiled(filed.map(({ note, was }) => keptFrame(this.#log, note, toldOf(note.id), was, this.#corrections))),
        },
        waiting.map(({ id, version, store }) => ({ id, version, store })),
      );
      this.#log("notes.file_kept", {
        outcome: result.outcome,
        code: result.outcome === "refused" ? result.code : undefined,
        waiting: waiting.length,
        lines: report.lines,
        left_out: report.leftOut,
        calls: report.calls,
        failed_calls: report.failedCalls,
        dropped: report.dropped,
        skipped: report.skipped,
        filed: report.filed,
        subjects: result.outcome === "done" ? result.subjects : 0,
        missed: result.outcome === "done" ? result.missed : report.lines,
        cost_micro_usd: microUsd(report.costUsd),
        cost_usd: report.costUsd,
        duration_ms: this.#host.now() - started,
      });
      if (result.outcome === "done") {
        this.#sawSubjects(result.inUse);
      }
      if (report.filed > 0) {
        this.#host.filed?.();
      }
      this.#putBackUnsent(waiting, result, report);
    } catch (error) {
      this.#log("notes.file_kept", { outcome: "refused", code: "label_failed", waiting: waiting.length, duration_ms: this.#host.now() - started });
      this.#host.failed(error);
    }
  }

  /** Whether a pass of your Sylo's own filing reads at all: without keys it would read no note, so the notes wait unread, and that is logged. */
  #mayFileKept(): boolean {
    if (this.#host.ready()) {
      return true;
    }
    const waiting = this.#unfiled().filter(({ ended }) => ended === true).length;
    if (waiting > 0) {
      this.#log("notes.file_kept", { outcome: "refused", code: "no_keys", waiting, calls: 0, duration_ms: 0 });
    }
    return false;
  }

  /** Puts back what a pass of your Sylo's own filing never sent: all of it when it sent nothing, else the chunks it stopped before. */
  #putBackUnsent(waiting: readonly Unfiled[], result: LabelResult, report: LabelReport): void {
    const unsent = result.outcome === "refused" && report.calls === 0 && report.failedCalls === 0;
    if (unsent && (result.code === "no_keys" || result.code === "unavailable")) {
      this.#putBack(waiting);
    } else if (report.unsent.length > 0) {
      // The chunks it stopped before for the account's day or the keys were never sent: their notes wait for the next pass.
      const left = new Set(report.unsent);
      this.#putBack(waiting.filter((each) => left.has(each.id)));
    }
  }

  /** The notes waiting to be filed, as kept; none for anything else found there. */
  #unfiled(): Unfiled[] {
    const held: unknown = this.#host.storage.kv.get(UNFILED_KEY);
    return Array.isArray(held) ? held.filter(isUnfiled) : [];
  }

  /** Puts a note your Sylo just kept naming no subject among those waiting to be filed. */
  #waitToFile(note: Note, told: Told): void {
    // A sensitive fact is never filed: its words are not sent to the model provider (rule 372).
    // An import's reading names the subjects itself, and a fact about the person is filed under them: nothing more is asked of the model.
    if (note.about !== undefined || note.batch !== undefined || note.sensitive === true || note.by === "import") {
      return;
    }
    const entry: Unfiled = { id: note.id, version: note.version, store: this.marker(), told };
    this.#keepUnfiled([...this.#unfiled(), entry]);
  }

  /** Puts back, before any kept since, the notes a pass took and sent none of. */
  #putBack(taken: readonly Unfiled[]): void {
    const now = this.#unfiled();
    const isWaiting = (each: Unfiled): boolean => now.some((other) => other.id === each.id && other.store === each.store);
    this.#keepUnfiled([...taken.filter((each) => !isWaiting(each)), ...now]);
  }

  /** Keeps `unfiled` as what waits, the newest `MAX_UNFILED` of them: how many older ones were let go is logged, and nothing else of them. */
  #keepUnfiled(unfiled: readonly Unfiled[]): void {
    if (unfiled.length === 0) {
      this.#host.storage.kv.delete(UNFILED_KEY);
      return;
    }
    const dropped = unfiled.length - MAX_UNFILED;
    if (dropped > 0) {
      this.#log("notes.unfiled_over", { dropped });
    }
    this.#host.storage.kv.put(UNFILED_KEY, unfiled.slice(-MAX_UNFILED));
  }

  /**
   * The checks an add passes before it writes (lab, `oneNote`): whoever writes it, a note that says what a live one does is not kept (an import's lines are exact-only,
   * `importLines`). A replacement that asks to be one step (`replacesVersion`) must find its old note retirable, which is left out of that check and returned to be
   * faded behind the new note, in the same serialised step. A replacement whose words are the old note's own (`sameNote` `exact`: case, spacing and trailing
   * punctuation folded) and whose `origin` holds nothing the old note does not already have (`sayingNothingNew`) is no change: `unchanged` is then that note and
   * nothing is checked further or written, so it stays the one note. One that adds a sensitive mark, a topic, a subject, a date or an importance is a change (a
   * re-save that marks the note sensitive must not be dropped), and goes on as a replacement of one step.
   */
  /**
   * The one boundary of memory: a note a turn, a task or the chat sweep adds is a fact `keepFact` kept (the person's own words as its source, no card number), or it is refused. Refused with a content-free line.
   */
  #mustBeKept(work: NoteWork, kept: unknown, text: string): void {
    const needs = work.cause === "turn" || work.cause === "run" || (work.cause === "sweep" && work.keptOnly === true);
    // The words written are the words kept, as the notes read them: a brand carried beside other text is no fact `keepFact` kept.
    if (needs && (!isKept(kept) || (kept.text !== text && this.#read(kept.text) !== text))) {
      this.#host.log?.("note.unkept", { cause: work.cause });
      throw new NoteRefused("unkept");
    }
  }

  /**
   * A turn's or a task's change of a note's words is written as the model wrote them, held only to what `keepFact` holds: no card, bank or passport number, and no topic the person
   * leaves out. Nothing is written while the setting can't be read.
   */
  async #mustChangeByKept(work: NoteWork, change: NoteChange): Promise<void> {
    if (change.text === undefined || (work.cause !== "turn" && work.cause !== "run")) {
      return;
    }
    const why = await this.#notKeptWhy(change.text);
    if (why === undefined) {
      return;
    }
    if (why !== "unavailable") {
      this.#host.log?.("note.unkept", { cause: work.cause, why });
      throw new NoteNotKept(why);
    }
    this.#host.log?.("note.unkept", { cause: work.cause });
    throw new NoteRefused("unkept");
  }

  /**
   * Why the one writer would not keep `text`, by its own codes: a card, bank or passport number, or a topic the person leaves out. The setting is read once, in this
   * edit's step, and only for words that hold no such number; `unavailable` while it can't be read.
   */
  async #notKeptWhy(text: string): Promise<"card" | "left_out" | "unavailable" | undefined> {
    if (isCardOrBankNumber(text)) {
      return "card";
    }
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    return keeping.state === "set" && leftOutBy(keeping.keeping.leaveOut, [text]) ? "left_out" : undefined;
  }

  /** `raw`, words a fact was kept in, read with the name held now (`{user}` is the person's name, or "the person" while none is held). */
  #read(raw: string): string {
    return expandNames(raw, { person: this.#host.personName?.() });
  }

  /** Whether the fact kept is about the person, read as the notes read it: the held name, or "the person" while none is held, is the token, whatever was stored or by whose act. */
  #aboutPerson(kept: unknown): boolean {
    return isKept(kept) && hasNameToken(tokenizeNames(kept.text, { person: this.#host.personName?.() }));
  }

  /** The words as the notes read them, and as they are stored when the fact `kept` made holds the token (the store keeps the token only for words it reads back as these). */
  #words(work: NoteWork, kept: unknown, typed: string): { readonly text: string; readonly stored?: string } {
    if (work.forPerson === true || !isKept(kept) || !holdsTokens(kept.text) || (kept.text !== typed && this.#read(kept.text) !== typed)) {
      return { text: typed };
    }
    return { text: this.#read(kept.text), stored: kept.text };
  }

  /** Code's own correction for the person's ask carries its words in token form too, so a note kept with the person's name keeps following a rename (the person's own edit on a device stays plain words). */
  #tokened(work: NoteWork, change: NoteChange, given: NoteAuthor): NoteChange {
    if (work.forPerson !== true || given !== "sylo" || change.text === undefined) {
      return change;
    }
    const stored = tokenizeNames(change.text, { person: this.#host.personName?.() });
    return holdsTokens(stored) ? { ...change, stored } : change;
  }

  /** The origin a new note is written with: the work's source and author, the message it rests on, its citations, and whether the person said it in the turn. */
  async #newOrigin(
    work: NoteWork,
    notes: NoteStore,
    note: {
      readonly text: string;
      readonly origin: NoteOrigin;
      readonly thread: string | undefined;
      readonly seq: number | undefined;
      readonly message: (() => Promise<string | undefined>) | undefined;
      readonly outside: boolean;
    },
  ): Promise<NoteOrigin> {
    const { text, origin, thread, seq, message, outside } = note;
    return {
      ...saying(origin, sourceOfWork(work)),
      ...(work.forPerson === true ? { by: "you" as const } : {}),
      ...(seq === undefined ? {} : { seq }),
      ...(await this.#cites(work, notes, text, origin, thread, seq, message)),
      ...(!outside && (await this.#saidInTurn(work, origin, text, message)) ? { said: true as const } : {}),
      outside,
    };
  }

  /** The one boundary (`#mustBeKept`), then the origin with the message and words the kept fact rests on as its source. */
  #keptOrigin(work: NoteWork, kept: unknown, origin: NoteOrigin, text: string): NoteOrigin {
    this.#mustBeKept(work, kept, text);
    if (!isKept(kept)) {
      return origin;
    }
    // Lab's standing tastes: a trait the one writer kept on a grounded fact (from intake's keep) makes it a preference with that trait, unless the origin says one itself.
    const preference = origin.claim === undefined || origin.claim === "preference";
    const taste = kept.trait === undefined || origin.trait !== undefined || !preference ? {} : { claim: "preference" as const, trait: kept.trait };
    // A fact with no message behind it (an app's task) cites none: the work's own source stands.
    const seq = origin.seq ?? kept.seq;
    const quote = origin.quote ?? (kept.seq === undefined ? undefined : kept.quote);
    return { ...origin, ...(seq === undefined ? {} : { seq }), ...(quote === undefined ? {} : { quote }), ...taste };
  }

  async #checkedAdd(
    notes: NoteStore,
    work: NoteWork,
    text: string,
    replaces: number | undefined,
    replacesVersion: number | undefined,
    origin: NoteOrigin,
    asked?: { readonly near: ((id: number) => void) | undefined },
  ): Promise<{ readonly old: Note | undefined; readonly unchanged: Note | undefined }> {
    if (work.cause === "import") {
      return { old: undefined, unchanged: undefined };
    }
    const old = replaces !== undefined && replacesVersion !== undefined ? await this.#retirable(notes, replaces, replacesVersion) : undefined;
    await this.#floor(notes, work, old === undefined ? [] : [old.id]);
    if (old !== undefined && sameNote(text, old.text) === "exact" && sayingNothingNew(origin, old)) {
      return { old, unchanged: old };
    }
    await this.#sameThing(notes, text, replaces, asked);
    const slotted = old ?? (replaces === undefined ? await this.#sameSlotOld(notes, work, text, origin) : undefined);
    if (slotted !== undefined) {
      this.#host.log?.("note.filed", { slot: 1, replaced: 1, by: old === undefined ? "code" : "model" });
    }
    return { old: slotted, unchanged: undefined };
  }
  /**
   * The one live note a new fact replaces by its slot (lab, `supersedesInCode`), for a writer that named none (an intake keep, a command that did not search): the same
   * slot and scope, whoever wrote it. None for an import, a sweep or outside content, and none when two notes share the slot (the model chooses, as before). Words alone.
   */
  async #sameSlotOld(notes: NoteStore, work: NoteWork, text: string, origin: NoteOrigin): Promise<Note | undefined> {
    if (work.addsBeside === true || (work.cause !== "turn" && work.cause !== "run") || work.outside()) {
      return undefined;
    }
    const slot = slotOf(text);
    if (slot === undefined && origin.key === undefined && valueTokens(text).length === 0) {
      return undefined;
    }
    const next = {
      text,
      horizon: origin.horizon,
      until: origin.until,
      key: origin.key,
      claim: origin.claim,
      about: (origin.about ?? []).map((subject) => subject.name),
    };
    const found = await this.#slotCandidates(notes, text, slot, origin.key);
    const same = [...found.values()].filter((note) => note.faded !== true && note.sensitive !== true && sameSlot(slotNoteOf(note), next));
    const [only] = same;
    return same.length === 1 ? only : undefined;
  }

  /** The notes a new one may share a slot with: found by its words and its slot's words, and every live note that carries the same open attribute (a moved city shares no word with the old one). */
  async #slotCandidates(notes: NoteStore, text: string, slot: ReturnType<typeof slotOf>, key: string | undefined): Promise<Map<number, Note>> {
    const found = new Map<number, Note>();
    for (const query of [text, ...(slot === undefined ? [] : [slotQuery(slot.slot)])]) {
      for (const note of await notes.search(query, 20)) {
        found.set(note.id, note);
      }
    }
    for (const note of key === undefined ? [] : await notes.list({ limit: MAX_NOTES, leaveOutFaded: true })) {
      if (note.key === key) {
        found.set(note.id, note);
      }
    }
    return found;
  }

  /**
   * The one floor under every background pass: a change whose work is the memory's own upkeep or an import (cause `sweep` or `import`, never a turn or a
   * task) is refused, `not_yours`, on a note the person wrote or whose importance they set (`by` `you`, `importanceBy` `you`), whatever the pass's own check said. It takes `ids` that the
   * change would remove, fade, replace or reword; a change that only files, cites or counts one more saying leaves none. Counted, never with a note's words or number.
   */
  async #floor(notes: NoteStore, work: NoteWork, ids: readonly number[]): Promise<void> {
    if (ids.length === 0 || (work.cause !== "sweep" && work.cause !== "import")) {
      return;
    }
    for (const id of ids) {
      if (id >= Number.MAX_SAFE_INTEGER) {
        continue;
      }
      const [found] = await notes.list({ limit: 1, offset: 0, before: id + 1 });
      if (found?.id === id && (found.by === "you" || found.importanceBy === "you")) {
        this.#log("notes.op", { op: "background", outcome: "refused", code: "not_yours", notes: 1 });
        throw new NoteRefused("not_yours");
      }
    }
  }

  /**
   * The note a replacement retires (lab), read in the step before anything is written: it must still be there, current, your Sylo's and at the version the command
   * read. Otherwise `SameNoteRefused` names its number alone and nothing is kept, so a replacement never leaves two live notes for one thing.
   */
  async #retirable(notes: NoteStore, id: number, version: number): Promise<Note> {
    const [found] = id >= Number.MAX_SAFE_INTEGER ? [] : await notes.list({ limit: 1, offset: 0, before: id + 1 });
    if (found?.id !== id || found.faded === true || found.version !== version) {
      throw new SameNoteRefused(id, false);
    }
    return found;
  }

  /** A sensitive note was edited: the work is told, and the memory of its words is let go when its words, topic or mark changed. */
  #editedSensitive(work: NoteWork, note: Note, was: Note): void {
    if (note.sensitive !== true) {
      return;
    }
    work.wroteSensitive?.();
    if (was.sensitive !== true || note.text !== was.text || note.topic !== was.topic) {
      this.#host.forget?.();
      this.#host.sensitized?.();
    }
  }

  /**
   * The live note an edit of its words alone would leave as it is (lab, `oneNote`): at the version the command read, and `change` only its words, which say
   * what it does already (`sameNote` `exact`). Read by code alone: the index says whether the words are the note's own, and only then is that one note read for its
   * version, so an edit that changes the words opens no note here. None otherwise, and the store's own edit follows.
   */
  /** The mark came off on the person's word (or the note had none): the host records the person's own unmark, which the reply check reads (`outcome`). */
  #unmarked(edit: NoteEdit, change: NoteChange, by: NoteAuthor, work: NoteWork): void {
    if (by === "you" && change.sensitive === false && edit.outcome === "done" && edit.note.sensitive !== true) {
      this.#host.ownChange?.(edit.note.id, work, true);
    }
  }

  /**
   * Lab: a turn's edit that gives a note the words it has already, beside a new source or a count, writes no text: the saying is recorded as metadata alone, so a repeat makes no same-words
   * version of the words and no frame that says they changed (`keptFrame`).
   */
  async #withoutResave(notes: NoteStore, work: NoteWork, id: number, change: NoteChange): Promise<NoteChange> {
    if (work.cause !== "turn" || change.text === undefined || Object.keys(change).every((key) => key === "text")) {
      return change;
    }
    if (!(await (await this.#indexed(notes)).says(id, change.text))) {
      return change;
    }
    return Object.fromEntries(Object.entries(change).filter(([key]) => key !== "text" && key !== "stored"));
  }

  async #sameWords(notes: NoteStore, id: number, version: number, change: NoteChange): Promise<Note | undefined> {
    if (change.text === undefined || Object.keys(change).some((key) => key !== "text")) {
      return undefined;
    }
    if (!(await (await this.#indexed(notes)).says(id, change.text))) {
      return undefined;
    }
    const [found] = id >= Number.MAX_SAFE_INTEGER ? [] : await notes.list({ limit: 1, offset: 0, before: id + 1 });
    return found?.id === id && found.faded !== true && found.version === version && sameNote(change.text, found.text) === "exact" ? found : undefined;
  }

  /**
   * Fades `old` behind the note that replaced it, dated today, as the sweep does: kept as history, never removed, in the step that kept the new note. If it cannot be
   * (it moved inside the step, which the order should make impossible), the new note is removed again and the replacement is refused whole.
   */
  async #retire(inStep: Pick<NoteStore, "edit" | "remove">, old: Note, by: number, at: number, keepNew = false, newerSeq?: number): Promise<boolean> {
    const day = new Date(at).toISOString().slice(0, 10);
    const edit = await inStep.edit(old.id, old.version, { faded: true, replacedBy: by, until: day }, at, "sylo");
    // A late filing keeps the note it filed when the old one moved meanwhile: only an add in the same step takes its note back.
    if (edit.outcome !== "done" && keepNew) {
      return false;
    }
    if (edit.outcome !== "done") {
      await inStep.remove({ ids: [by] }, at);
      throw new SameNoteRefused(old.id, false);
    }
    await this.outdated(old, newerSeq);
    return true;
  }

  /** Lab: the turns the replaced note was said in become history, except the newer note's own turn (a value changed within one message stays said). A failure is reported and the replacement stands. */
  async outdated(old: Note, newerSeq?: number): Promise<void> {
    if (this.#host.replaced === undefined) {
      return;
    }
    try {
      const said = [...(old.seq === undefined ? [] : [old.seq]), ...(await this.#saidAt(old.sources ?? []))].filter((seq) => seq !== newerSeq);
      if (said.length > 0) {
        await this.#host.replaced([{ id: old.id, seqs: said }], this.#host.now());
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /** `#retire` for a filing, which never fades a note the person wrote (`#floor`): the filed note is then kept beside it. */
  async #retireUnlessTheirs(inStep: Pick<NoteStore, "edit" | "remove">, old: Note, by: number, at: number, newerSeq?: number): Promise<void> {
    try {
      await this.#retire(inStep, old, by, at, true, newerSeq);
    } catch (error) {
      if (!(error instanceof NoteRefused)) {
        throw error;
      }
    }
  }

  /** After an add: the note it replaces is faded behind it, or a note code gave no slot is filed by the model call once the command has returned (lab, `filesNotes`). */
  async #settled(
    inStep: Pick<NoteStore, "edit" | "remove">,
    old: Note | undefined,
    note: Note,
    at: number,
    work: NoteWork,
    message: (() => Promise<string | undefined>) | undefined,
  ): Promise<void> {
    if (old !== undefined) {
      await this.#retire(inStep, old, note.id, at, false, note.seq);
    } else if (work.cause === "turn" || work.cause === "run") {
      this.#fileLater(note, async () => message?.());
    }
  }

  /** The slot filing's parts, or undefined when the mode does not file (lab, `filesNotes`) or no model is configured. */
  #filingHost(source: (note: Note) => Promise<string | undefined>): FilingHost | undefined {
    const parts = this.#host.filing?.();
    if (parts === undefined) {
      return undefined;
    }
    const { notes } = this.#host;
    const read = async (id: number): Promise<Note | undefined> =>
      id >= Number.MAX_SAFE_INTEGER ? undefined : (await notes.list({ limit: 1, before: id + 1 }))[0];
    return {
      model: () => (this.#host.ready() ? parts.model : undefined),
      read: async (note) => {
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
          return undefined;
        }
        // A value the person took out of Personal Info never reaches the model: not in the new note, not in any note beside it.
        const taken = await parts.removed?.();
        if (taken !== undefined && (await taken.holdsAny([note.text, note.value]))) {
          return undefined;
        }
        const [everyone, near] = await Promise.all([notes.list({ limit: MAX_NOTES, leaveOutFaded: true }), parts.near(note.text).catch(() => [])]);
        const pool = taken === undefined ? everyone : await withoutRemoved(everyone, taken);
        return { pool, near, leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [] };
      },
      source,
      write: (note, filed, replaces) => this.#writeFiling(read, note, filed, replaces),
      log: (event, fields) => this.#log(event, fields),
      failed: (error) => this.#host.failed(error),
    };
  }

  /**
   * The filing written onto the note, and the note it replaces faded behind it (`#retire`), in one step. The note is read again first: it must still be live, without a key and at the version
   * the model was shown (and the note it replaces too), else the answer is dropped: it was read against words that have since changed.
   */
  #writeFiling(read: (id: number) => Promise<Note | undefined>, note: Note, filed: SlotFiled, replaces: Note | undefined): Promise<boolean> {
    return this.announcing(MEMORY_UPKEEP).step(async (inStep) => {
      const now = await read(note.id);
      if (
        now === undefined ||
        now.faded === true ||
        now.sensitive === true ||
        now.key !== undefined ||
        now.text !== note.text ||
        now.version !== note.version
      ) {
        return false;
      }
      const old = replaces === undefined ? undefined : await read(replaces.id);
      if (old !== undefined && old.faded !== true && old.version !== replaces?.version) {
        return false;
      }
      const at = this.#host.now();
      const edit = await inStep.edit(now.id, now.version, filingChange(now, filed), at, "sylo");
      if (edit.outcome !== "done") {
        return false;
      }
      if (old !== undefined && old.faded !== true && old.sensitive !== true && old.id !== now.id) {
        await this.#retireUnlessTheirs(inStep, old, now.id, at, now.seq);
      }
      return true;
    });
  }

  /**
   * Gives a note kept in a turn or a run its slot, after its command has returned (lab, `filesNotes`): only a note code left without one, never one with outside
   * words, a sensitive one or an import's. The next turn's render waits for it a moment (`filingSettled`).
   */
  #fileLater(note: Note, source: () => Promise<string | undefined>): void {
    if (
      this.#host.filing === undefined ||
      note.outside === true ||
      note.sensitive === true ||
      note.by === "import" ||
      this.#filings.has(note.id) ||
      hasSlot(note)
    ) {
      return;
    }
    const host = this.#filingHost(source);
    if (host === undefined) {
      return;
    }
    const work = Promise.resolve().then(() => fileNote(host, note));
    this.#filings.begin(note.id, work);
    this.#host.keepAlive?.(work.catch((error: unknown) => this.#host.failed(error)));
  }

  /** Waits for the slot filings running now, up to `MEMORY_SPEND.file.waitMs`: a turn's render then reads their keys. Logs `memory.filing_pending` when some were not done. */
  async filingSettled(): Promise<void> {
    const left = await this.#filings.settle();
    if (left > 0) {
      this.#log("memory.filing_pending", { count: left, ms: MEMORY_SPEND.file.waitMs });
    }
  }

  /**
   * The hourly upkeep's hook: files these notes (by number) that code left without a slot, one call each. Counts only; zero when the mode does
   * not file. The source words a stated check reads are the quotes of the note's own sources.
   */
  async fileNotes(ids: readonly number[]): Promise<{ readonly filed: number; readonly replaced: number; readonly skipped: number }> {
    const host = this.#filingHost(async (note) => note.sources?.flatMap((ref) => (ref.quote === undefined ? [] : [ref.quote])).join(" "));
    if (host === undefined) {
      return { filed: 0, replaced: 0, skipped: ids.length };
    }
    const found: Note[] = [];
    for (const id of ids) {
      const [note] = id >= Number.MAX_SAFE_INTEGER ? [] : await this.#host.notes.list({ limit: 1, before: id + 1 });
      if (note?.id === id && note.faded !== true && !this.#filings.has(id)) {
        found.push(note);
      }
    }
    for (const note of found) {
      this.#filingTried.add(note.id);
    }
    return fileNotes(host, found);
  }

  /**
   * The newest live notes (at most `limit`, newest first) the filing call may still give a slot, for the hourly upkeep's filing part: the ones a turn's filing did not reach
   * and none it already tried. Empty when the mode does not file.
   */
  async unfiledIds(limit: number): Promise<number[]> {
    if (this.#host.filing === undefined) {
      return [];
    }
    const live = await this.#host.notes.list({ limit: MAX_NOTES, leaveOutFaded: true });
    return live
      .filter(
        (note) =>
          !hasSlot(note) &&
          note.outside !== true &&
          note.sensitive !== true &&
          note.by !== "import" &&
          !this.#filings.has(note.id) &&
          !this.#filingTried.has(note.id),
      )
      .slice(0, limit)
      .map((note) => note.id);
  }

  /**
   * Throws `SameNoteRefused` when `text` says what one of the person's live notes does (`sameNote`): read by code alone, all live notes (sensitive and sealed
   * ones too, faded ones not), the newest `SAME_THING_COMPARED`, from the index in memory (`SameThingIndex`). `except` is the note the new one replaces. The words
   * reach no model, log or frame, and the refusal names a number alone. For a note the person's own words asked for (`asked`) only the same words refuse; the other note's
   * number is told to `asked.near` and the note is kept.
   */
  async #sameThing(
    notes: NoteStore,
    text: string,
    except: number | undefined,
    asked?: { readonly near: ((id: number) => void) | undefined },
    own?: ReadonlySet<number>,
  ): Promise<void> {
    const index = await this.#indexed(notes);
    const found = await index.find(text, except, own);
    if (found === undefined) {
      // A note they asked for that is close to a live one in its words, dated or not, is kept beside it: the number is told so the reply says both are kept.
      const close = asked === undefined ? undefined : index.near(text, except, this.#localNow(this.#host.now()));
      if (close !== undefined) {
        asked?.near?.(close);
      }
      return;
    }
    // A note the person's own words asked for is kept beside one that only says the same thing about the same day; the same words are never written twice.
    if (asked !== undefined && !found.exact) {
      asked.near?.(found.id);
      return;
    }
    throw new SameNoteRefused(found.id, found.exact);
  }

  /**
   * The index, ready to answer: built from the newest live notes the first time (one bounded read), and after that only the few notes that changed behind its back
   * are read again, one each. More than `SAME_THING_REFRESHED` of them, and it is built anew. Keys that went meanwhile leave nothing behind.
   */
  async #indexed(notes: NoteStore): Promise<SameThingIndex> {
    const held = this.#sameIndex;
    if (held !== undefined && held.stale.size <= SAME_THING_REFRESHED) {
      const epoch = this.#keysEpoch;
      for (const id of [...held.stale]) {
        const found = (await notes.list({ limit: 1, before: id + 1, leaveOutFaded: true }))[0];
        if (this.#keysEpoch !== epoch) {
          break;
        }
        if (found?.id === id) {
          await held.put(found);
        } else {
          held.drop(id);
        }
      }
      if (this.#keysEpoch === epoch && this.#sameIndex === held) {
        return held;
      }
    }
    const epoch = this.#keysEpoch;
    const fresh = new SameThingIndex((words, at) => momentsOf(words, this.#localNow(at)));
    for (const note of await notes.list({ limit: SAME_THING_COMPARED, leaveOutFaded: true })) {
      await fresh.put(note);
    }
    // Keys that went while it was read: this answer is given from what was read, and nothing of it is kept.
    if (this.#keysEpoch === epoch) {
      this.#sameIndex = fresh;
    }
    return fresh;
  }

  /** The moment `at` in the person's zone (UTC while none is known), as the near check reads dates and times. */
  #localNow(at: number): LocalNow {
    return localNow(at, this.#host.zone?.() ?? "UTC");
  }

  /** Lets go of the notes that were removed by their numbers. */
  #unlisted(removed: readonly RemovedNote[]): void {
    for (const { id } of removed) {
      this.#sameIndex?.drop(id);
    }
  }

  /** Lets go of the index: the keys went, or notes went in bulk, or the store is another. It is built again from the notes at the next check. */
  #unindexed(): void {
    this.#sameIndex = undefined;
  }

  /** The keys went (the object is sealed): nothing of the notes' words is held in memory, the index included. */
  forget(): void {
    this.#keysEpoch += 1;
    this.#unindexed();
  }

  /**
   * Keeps a note the way every desk but the store's own keeps one: refused with `SameNoteRefused` when it says what a live note
   * does, otherwise added as the store adds it, the index kept. It writes nothing else and tells nothing, as the raw add
   * does: the caller says the notes changed (`changedAnew`) when it has done. It runs inside the caller's step; it does not queue another. `own` are notes of the
   * caller's own, which the new one is not held against (the seed's dated notes for the person and their Sylo share a day and a word, and are not one thing).
   */
  async addChecked(text: string, at: number, origin: NoteOrigin, own?: ReadonlySet<number>): Promise<Note> {
    const { notes } = this.#host;
    await this.#sameThing(notes, text, undefined, undefined, own);
    const note = await notes.add(text, at, origin);
    await this.#sameIndex?.put(note);
    return note;
  }

  /**
   * The number of the live note whose words are exactly `text` (case, spacing and trailing punctuation folded, the same comparison `addChecked` refuses on), or undefined: read by code
   * alone from the index in memory, sensitive and sealed notes included, and the answer is a number, never a word of the note.
   */
  async exactNote(text: string): Promise<number | undefined> {
    const found = await (await this.#indexed(this.#host.notes)).find(text, undefined);
    return found?.exact === true ? found.id : undefined;
  }

  /**
   * The live note that says the same claim as `text`: equal `claimKey`, polarity and relation words (`sameClaim`), the newest first, read from the store and never from vectors.
   * Its words come back as the notes read them now (the person's name in place of the token), and none for a sensitive note.
   */
  async heldClaim(text: string): Promise<{ readonly id: number; readonly text?: string } | undefined> {
    const person = this.#host.personName?.();
    const names = [person ?? ""];
    const read = expandNames(text, { person });
    const live = await this.#host.notes.list({ limit: SAME_THING_COMPARED, leaveOutFaded: true });
    const quotesOf = (note: (typeof live)[number]): string[] =>
      note.changed !== undefined ? [] : (note.sources ?? []).flatMap((ref) => (ref.quote === undefined ? [] : [ref.quote]));
    // How many live notes cite each quote: words that two notes cite are held a part in each, so they are the whole claim of neither.
    const cited = new Map<string, number>();
    for (const note of live) {
      for (const quote of new Set(quotesOf(note).map((each) => each.trim()))) {
        cited.set(quote, (cited.get(quote) ?? 0) + 1);
      }
    }
    for (const note of live) {
      // The keeper words a note its own way ("Mira means Parallel City by PLC"), so the person's own quoted words that it cites say its claim as well, where they say
      // no more than it does (`quoteIsWhole`). A note corrected in place (`changed`) cites quotes of the value it had, so only its own words speak for it then.
      const own = expandNames(note.text, { person });
      const said = [note.text, ...quotesOf(note).filter((quote) => quoteIsWhole(own, expandNames(quote, { person }), cited.get(quote.trim()) ?? 1, names))];
      if (said.some((words) => sameClaim(read, expandNames(words, { person }), names))) {
        return { id: note.id, ...(note.sensitive === true ? {} : { text: expandNames(note.text, { person }) }) };
      }
    }
    const exact = await this.exactNote(text);
    return exact === undefined ? undefined : { id: exact };
  }

  async #add(frame: Extract<NoteOpFrame, { type: "note_add" }>, now: number): Promise<OpResult> {
    // One thing is one note: words the person typed that a live note says word for word are that note, kept once.
    const found = await this.#host.notes.search(frame.text, EXACT_SEARCHED, { leaveOutFaded: true, leaveOutSensitive: false });
    const twin = found.find((each) => sameNote(frame.text, each.text) === "exact");
    if (twin !== undefined) {
      return done([twin.id]);
    }
    const note = await this.#host.notes.add(frame.text, now, {
      outside: false,
      by: "you",
      ...(frame.topic === undefined ? {} : { topic: frame.topic }),
      ...(frame.about === undefined ? {} : { about: frame.about }),
      ...(frame.sensitive === undefined ? {} : { sensitive: true }),
      // A fact the person types cites a new entry source made for it (rule 362).
      sourceOrigin: { kind: "entry" },
    });
    if (note.sensitive === true) {
      this.#host.forget?.();
      this.#host.sensitized?.();
    }
    const live = await this.#tell([keptFrame(this.#log, note, DEVICE)]);
    this.#sawKept(note, live);
    this.#host.ownChange?.(note.id, undefined);
    await this.#sameIndex?.put(note);
    return done([note.id]);
  }

  /** A correction from the version the person corrected: made, or refused because the note changed or went meanwhile (rule 144). */
  async #edit(socket: WebSocket, frame: Extract<NoteOpFrame, { type: "note_edit" }>, now: number): Promise<OpResult> {
    const { text, topic, about, sensitive, importance, faded } = frame;
    // Subjects left out stay as they are, as a topic left out does: a device of an older minor never names them (rule 182). The person's word on
    // the mark, the weight and fading is theirs alone: the store pins the importance to them as `by` `you` (rules 371, 381 and 382).
    const change = {
      ...(text === undefined ? {} : { text }),
      ...(topic === undefined ? {} : { topic }),
      ...(about === undefined ? {} : { about }),
      ...(sensitive === undefined ? {} : { sensitive }),
      ...(importance === undefined ? {} : { importance: fromPercent(importance) }),
      ...(faded === undefined ? {} : { faded }),
    };
    const edit = await this.#host.notes.edit(frame.note, frame.version, change, now, "you");
    if (edit.outcome === "gone") {
      return refused("gone");
    }
    if (edit.outcome === "changed") {
      // The note as it is, to the device that asked alone: no change, so no cause.
      const asItIs = keptFrame(this.#log, edit.note);
      if (asItIs !== undefined) {
        this.#host.sendTo(socket, asItIs);
      }
      return refused("changed");
    }
    // Without `was`, nothing differed: nothing changed, and there is nothing to tell.
    if (edit.was !== undefined) {
      await this.#correctedByThem(edit.was, edit.note);
      if (edit.note.sensitive === true && (edit.was.sensitive !== true || edit.note.text !== edit.was.text || edit.note.topic !== edit.was.topic)) {
        this.#host.forget?.();
        this.#host.sensitized?.();
      }
      await this.#tell([keptFrame(this.#log, edit.note, DEVICE)]);
      this.#host.saw?.({ fact: "note_corrected" });
      this.#sawNamed(edit.note);
      this.#ownEdit(edit.note.id, change, undefined);
      await this.#sameIndex?.put(edit.note);
    }
    return done([edit.note.id]);
  }

  /** Tells the host the person changed a note's words or topic (`ownChange`): not a fact said again, nor a mark, a weight or a fading alone. */
  #ownEdit(id: number, change: NoteChange, work: NoteWork | undefined): void {
    if ((change.text !== undefined || change.topic !== undefined) && !saidAgainOnly(change)) {
      this.#host.ownChange?.(id, work);
    }
  }

  async #restore(frame: Extract<NoteOpFrame, { type: "note_restore" }>, now: number): Promise<OpResult> {
    const words = {
      text: frame.text,
      ...(frame.topic === undefined ? {} : { topic: frame.topic }),
      ...(frame.about === undefined ? {} : { about: frame.about }),
      // The mark only the device still holds (rule 371); the citations and the weight are the store's, kept for the 10 minutes (rules 362 and 382).
      ...(frame.sensitive === undefined ? {} : { sensitive: true }),
    };
    const restored = await this.#host.notes.restore(frame.note, words, now);
    if (restored.outcome !== "done") {
      return refused(restored.outcome);
    }
    await this.#readAgain(restored.note.id);
    await this.#host.factsBack?.([...new Set([frame.note, restored.note.id])]);
    if (restored.note.sensitive === true) {
      this.#host.forget?.();
      this.#host.sensitized?.();
    }
    const live = await this.#tell([keptFrame(this.#log, restored.note, DEVICE)]);
    this.#host.saw?.({ fact: "note_restored" });
    this.#sawKept(restored.note, live);
    return done([restored.note.id]);
  }

  async #import(frame: Extract<NoteOpFrame, { type: "notes_import" }>, now: number): Promise<OpResult> {
    // Read in this op's own step, so the lines are held to the setting as it is when they are kept.
    const kept = await this.#host.keeping();
    if (kept.state === "unavailable") {
      return refused("unavailable");
    }
    const topics = kept.state === "set" ? kept.keeping.leaveOut : [];
    const lines = frame.lines.filter((line) => !leftOutBy(topics, [line]));
    const leftOut = frame.lines.length - lines.length;
    if (leftOut > 0) {
      this.#log("keeping.left_out", { lines: leftOut });
    }
    if (lines.length === 0) {
      // Its lines count toward the total all the same (rule 298).
      this.#arrived(frame, 0);
      return { ...done([]), same: 0, leftOut };
    }
    const imported = await this.#host.notes.importLines(frame.batch, frame.from, lines, now);
    if (imported.outcome !== "done") {
      return refused(imported.outcome);
    }
    if (imported.notes.length > 0) {
      const live = await this.#tell(imported.notes.map((note) => keptFrame(this.#log, note, DEVICE)));
      // Only an import that brought a note: one whose lines were all kept already, or all left out, earns nothing.
      this.#host.saw?.({ fact: "imported", count: imported.notes.length });
      this.#sawKept(imported.notes[0], live);
    }
    this.#arrived(frame, imported.notes.length);
    return { ...done(imported.notes.map((note) => note.id)), same: imported.same, leftOut };
  }

  /**
   * An op of an import that is a task was kept: its run moves (rule 298). Apart from the frames' order, so the op never waits on the runs,
   * which may be waiting on that order themselves.
   */
  #arrived(frame: Extract<NoteOpFrame, { type: "notes_import" }>, kept: number): void {
    if (frame.total === undefined || this.#imports === undefined) {
      return;
    }
    const work = this.#imports.arrived({ batch: frame.batch, from: frame.from, total: frame.total, lines: frame.lines.length, kept });
    this.#host.keepAlive?.(work);
  }

  /**
   * The filing of an import's notes that the server does on its own (rule 299), as a device's `notes_label` is done. It
   * holds the one filing there is while it goes, so a device's ask for the same is refused as labelling. Tells `chunk` the subjects each call
   * filed under.
   */
  async #fileForImport(batch: string, chunk: (names: readonly string[]) => void, halted: () => boolean): Promise<FilingEnd> {
    if (this.#filing !== undefined || this.#ownFiling !== undefined) {
      return { outcome: "refused", code: "labelling", retry: true };
    }
    const filing = { opId: `import:${batch}`, sockets: new Set<WebSocket>() };
    this.#filing = filing;
    const names: string[] = [];
    try {
      const { result, locked } = await this.#file(
        batch,
        (labelled) => {
          const these = labelled.flatMap(({ note }) => (note.about ?? []).map((subject) => subject.name));
          names.push(...these);
          chunk(these);
        },
        halted,
      );
      // The keys went with lines still to file: the filing waits for them (rule 300), whatever it filed before they went.
      if (locked) {
        return { outcome: "refused", code: "no_keys", retry: true };
      }
      if (result.outcome === "done") {
        return { outcome: "done", subjects: result.subjects ?? 0, names };
      }
      return { outcome: "refused", code: result.code ?? "refused", retry: result.code === "no_keys" };
    } finally {
      this.#filing = undefined;
    }
  }

  /** By id, each can be put back and each is told; for good, an import's or everything up to an id, one frame says what went (rule 145). */
  async #remove(socket: WebSocket, frame: Extract<NoteOpFrame, { type: "notes_remove" }>, now: number): Promise<OpResult> {
    const { notes } = this.#host;
    if (frame.notes !== undefined) {
      return this.#removeSeen(socket, frame.notes, now);
    }
    const target = frame.batch === undefined ? { through: frame.through ?? 0 } : { batch: frame.batch };
    const removed = await notes.remove(target, now);
    if ("through" in target) {
      await this.#host.removedThrough?.();
    }
    if (removed.length > 0) {
      this.#unindexed();
      await this.#tell([], target);
    }
    return { outcome: "done", count: removed.length };
  }

  /**
   * Removes the notes a device names, each at the version it saw (rule 144), in one step of the store. One kept at another version changed
   * meanwhile, or is another note than the person saw: then none is removed, and the device is shown each such note as it is.
   */
  async #removeSeen(socket: WebSocket, seen: readonly { readonly note: number; readonly version: number }[], now: number): Promise<OpResult> {
    const removal = await this.#host.notes.removeSeen(
      seen.map(({ note, version }) => ({ id: note, version })),
      now,
    );
    if (removal.outcome === "changed") {
      for (const note of removal.notes) {
        const asItIs = keptFrame(this.#log, note);
        if (asItIs !== undefined) {
          this.#host.sendTo(socket, asItIs);
        }
      }
      return refused("changed");
    }
    if (removal.removed.length > 0) {
      await this.#unsay(removal.removed, undefined, now);
      await this.#host.factsGone?.(await this.#goneFacts(removal.removed.map(({ was }) => was)));
      await this.#tell(removal.removed.map((note) => goneFrame(this.#log, note, now, DEVICE)));
    }
    return done(removal.removed.map((note) => note.id));
  }

  /**
   * The person corrected a note's words on their device: what else says the old fact goes (`factsGone`), and what the note now says takes its place where
   * the note's words were theirs before or their own turn kept it with nothing outside in view (one your Sylo wrote from the web or a mail keeps its
   * words to itself, however the person touched them up).
   */
  async #correctedByThem(was: Note, note: Note): Promise<void> {
    if (was.text !== note.text) {
      const theirs = fromThePerson(was) || keptByTheirTurn(was);
      await this.#host.factsGone?.(await this.#goneFacts([was]), theirs ? note.text : undefined);
      if (theirs && note.sensitive !== true) {
        this.#host.correctedByThem?.(note);
      }
    }
  }

  /**
   * Facts removed or corrected on the person's word in a turn their own message started, as from their device: what else says the same goes with them
   * (`factsGone`). A sweep's, a task's and an import's changes, and a turn nobody's message started (a reaction's, a card's outcome), tell nothing.
   * `still` is what an edited note says now: an edit that changed no word took no fact away.
   */
  /** A note kept or reworded in a turn the person's own message started: core memory's review is told, so what they asked to keep reaches it by their next conversation. */
  #keptInTurn(work: Pick<NoteWork, "cause" | "ownTurn">, reworded = true): void {
    if (reworded && work.cause === "turn" && work.ownTurn?.() === true) {
      this.#host.factKept?.();
    }
  }

  async #wentInTurn(work: Pick<NoteWork, "cause" | "ownTurn">, were: readonly (Note | undefined)[], still?: string): Promise<void> {
    // Who made the change is read first: a sweep's, an import's or another work's change tells nothing, and reads no citation for it.
    if (work.cause !== "turn" || work.ownTurn?.() !== true) {
      return;
    }
    const gone = (await this.#goneFacts(were)).filter((fact) => fact.text !== still);
    if (gone.length > 0) {
      await this.#host.factsGone?.(gone);
    }
  }
  /**
   * Where a new fact of a turn or a run is said to be learned, when the caller names none: the message a turn answers (rule 362), or, when that
   * message says nothing of the fact and a fact already kept says exactly the same, the sources of that fact, so a fact noted again later still
   * shows the message it was first learned from. A task's facts are never credited to the person's words: they cite the task's conversation.
   */
  async #cites(
    work: NoteWork,
    notes: NoteStore,
    text: string,
    origin: NoteOrigin,
    thread: string | undefined,
    seq: number | undefined,
    message: (() => Promise<string | undefined>) | undefined,
  ): Promise<Pick<NoteOrigin, "sources" | "sourceOrigin">> {
    if (origin.sourceOrigin !== undefined) {
      return { sourceOrigin: origin.sourceOrigin };
    }
    const borrowed = origin.sources === undefined && work.cause === "turn" && message !== undefined ? await this.#borrowedFor(notes, text, message) : undefined;
    return borrowed === undefined
      ? {
          sourceOrigin: await this.#sentOf(
            work,
            sourceOriginOf(work, thread, seq, () => this.#bareId(work)),
          ),
        }
      : { sources: borrowed };
  }

  #bareId(work: NoteWork): string {
    const known = this.#bare.get(work);
    if (known !== undefined) {
      return known;
    }
    const drawn = `work_${crypto.randomUUID()}`;
    this.#bare.set(work, drawn);
    return drawn;
  }

  /**
   * An origin that stands on a message of the person's (a message source, or a task's conversation anchored to the message that started it),
   * with the time that message was sent (rule 359 `at`): the source is dated by what it stands for, not by the fact that first cites it. An
   * origin of no message, or a message that cannot be read, is left as it is.
   */
  async #sentOf(work: NoteWork, origin: SourceOrigin): Promise<SourceOrigin> {
    const seq = origin.kind === "message" || origin.kind === "conversation" ? (origin as { readonly seq?: number }).seq : undefined;
    if (seq === undefined || work.sentAt === undefined) {
      return origin;
    }
    try {
      const sent = await work.sentAt(seq);
      return sent === undefined ? origin : { ...origin, sent };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return origin;
    }
  }

  /**
   * Whether a fact the person's own turn keeps, with no outside words in its view, is their own words (`Note.said`): every word of it that carries
   * meaning is in the message at `seq` that the turn answers, or is their name (`holdsOnlyWhatSaid`, the very test the sweep applies when it reads
   * that message later, so the sweep finds it said and changes nothing). "remember I'm lactose intolerant" kept as "You're lactose intolerant." is
   * then recalled in the next chat at once, not after the night's sweep. A fact the turn adds a word of its own to, one it notes from an earlier
   * message, one in a turn a card's outcome or your Sylo started (its source is your Sylo's; a reaction's turn keeps no fact), and a task's, a
   * routine's or an import's are not. A message that cannot be read says no.
   */
  async #saidInTurn(work: NoteWork, origin: NoteOrigin, text: string, message: (() => Promise<string | undefined>) | undefined): Promise<boolean> {
    const source = work.source();
    if (
      work.cause !== "turn" ||
      source.app !== "chat" ||
      source.by !== "person" ||
      source.run !== undefined ||
      (origin.by ?? "sylo") !== "sylo" ||
      message === undefined
    ) {
      return false;
    }
    const said = await message();
    if (said === undefined) {
      return false;
    }
    const name = this.#host.personName?.();
    let others: readonly string[] = [];
    try {
      others = (await this.#host.ownNames?.()) ?? [];
    } catch (error) {
      // Their other names unread, only the name the profile holds counts as said.
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
    return holdsOnlyWhatSaid(text, said, [...(name === undefined ? [] : [name]), ...others]);
  }

  /**
   * The sources a fact a turn keeps takes from a kept fact, when the message at `seq` says nothing of it and a kept fact says exactly the same;
   * undefined when the message says something of it, when none does, or when the message cannot be read (the message is then cited, as it always was).
   */
  async #borrowedFor(notes: NoteStore, text: string, message: () => Promise<string | undefined>): Promise<readonly SourceRef[] | undefined> {
    const said = await message();
    if (said === undefined || messageSupports(said, text)) {
      return undefined;
    }
    try {
      return (await this.#borrowed(notes, text))?.sources;
    } catch (error) {
      // A note is kept all the same, citing the message; a read that failed is only a better citation lost. A store that is locked says so itself.
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * The words of the person's message at `seq` (`NoteWork.said`), read at most once for all a new fact asks of it: undefined when the work reads none.
   * A read that fails is reported once and reads as no words: the note is kept all the same, citing the message, and only a better citation and the
   * mark of the person's own words are lost. A store that is locked says so itself.
   */
  #messageOnce(work: NoteWork, seq: number | undefined): (() => Promise<string | undefined>) | undefined {
    const read = work.said;
    if (read === undefined || seq === undefined) {
      return undefined;
    }
    let held: Promise<string | undefined> | undefined;
    return () => {
      held ??= read(seq).catch((error: unknown) => {
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
        return undefined;
      });
      return held;
    };
  }

  /**
   * The messages a kept fact that says `text` again cites, as sources: the oldest such fact that cites any, so where it was first learned. Undefined
   * when none does (or when the host cannot say what a source is). Only the newest kept facts the person can read are looked at: none faded or sensitive.
   */
  async #borrowed(notes: NoteStore, text: string): Promise<{ readonly sources: readonly SourceRef[] } | undefined> {
    if (this.#host.sourceKept === undefined) {
      return undefined;
    }
    const kept = (await notes.list({ limit: SIMILAR_LOOKED_AT, offset: 0, leaveOutFaded: true, leaveOutSensitive: true }))
      // Only a fact that is long-lived, and said so (`long`), with no day it stops, is borrowed from: a short or an unmarked one may be only a fact of
      // its time, and a later fact like it is not the same fact said again.
      .filter((each) => (each.sources?.length ?? 0) > 0 && each.horizon === "long" && each.until === undefined && nearlySame(text, each.text))
      .sort((one, other) => one.id - other.id);
    for (const each of kept) {
      const said = await this.#messagesOf(each.sources ?? []);
      if (said.length > 0) {
        return { sources: mergeRefs(undefined, said) };
      }
    }
    return undefined;
  }

  /**
   * Keeps the turns the removed notes were said in (`NotesHost.unsay`): the message the turn that kept each answered, the messages its sources point at, and
   * `turn`, the person's message of the turn that removed them, whose reply may say the fact back. Answers whether any was kept; a failure is reported and
   * answers false, so the removal stands and says no more than it did.
   */
  async #unsay(removed: readonly RemovedNote[], turn: number | undefined, at: number): Promise<boolean> {
    const unsay = this.#host.unsay;
    if (unsay === undefined) {
      return false;
    }
    try {
      const notes: { readonly id: number; readonly seqs: readonly number[] }[] = [];
      for (const { id, was } of removed) {
        const said = [...(was?.seq === undefined ? [] : [was.seq]), ...(await this.#saidAt(was?.sources ?? []))];
        if (said.length > 0) {
          notes.push({ id, seqs: turn === undefined ? said : [...said, turn] });
        }
      }
      return notes.length > 0 && (await unsay(notes, at));
    } catch (error) {
      this.#host.failed(error);
      return false;
    }
  }

  /**
   * The facts these notes said, each with the message its turn answered and once more for every other message its sources point to: a fact said twice,
   * or earlier in a batch, is in more than one message, and core memory's review must read none of them (`factsGone`). Only where the host can tell.
   */
  async #goneFacts(were: readonly (Note | undefined)[]): Promise<GoneFact[]> {
    const facts: GoneFact[] = [];
    for (const fact of goneFacts(were)) {
      facts.push(fact);
      const note = were.find((each) => each?.id === fact.id);
      const said =
        this.#host.factsGone === undefined || this.#host.followsFacts?.() === false || note?.sources === undefined
          ? []
          : await this.#saidAt(note.sources).catch((error: unknown) => {
              // The removal stands; only the message its turn answered is named.
              this.#host.failed(error);
              return [];
            });
      for (const seq of new Set(said)) {
        if (seq !== fact.seq) {
          facts.push({ ...fact, seq });
        }
      }
    }
    return facts;
  }

  /** The seqs of the messages these citations point at: a message's source, kept or not, by its anchor. */
  async #saidAt(refs: readonly SourceRef[]): Promise<number[]> {
    // One citation that can't be read is left out, never the others with it.
    const found = await Promise.all(
      refs.map(({ source }) =>
        (this.#host.sourceKept?.(source) ?? Promise.resolve(undefined)).catch((error: unknown) => {
          this.#host.failed(error);
          return undefined;
        }),
      ),
    );
    return found.flatMap((source) => (source?.kind === "message" && source.anchor !== undefined && "seq" in source.anchor ? [source.anchor.seq] : []));
  }

  /** A note put back: the turns it was said in are read again. A failure is reported, and the put-back stands. */
  async #readAgain(id: number): Promise<void> {
    try {
      await this.#host.putBack?.(id);
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /**
   * The citations of these that point at a message of the person's and are not deleted: a fact that is only said again cites what the person said,
   * not a conversation, a file or an import that the kept fact came from, nor a message forgotten since.
   */
  async #messagesOf(refs: readonly SourceRef[]): Promise<SourceRef[]> {
    const found = await Promise.all(refs.map(({ source }) => this.#host.sourceKept?.(source)));
    return refs.filter((_, place) => found[place]?.kind === "message" && found[place]?.state === "kept");
  }

  /**
   * The notes as the commands of a turn or a run reach them: the store's own, each change told to every connection as a device's is, with
   * what made it, and for a correction or a removal the words before, which are handed on once and kept nowhere (rules 141, 142 and 151).
   * Each change waits its turn among the frames; `step` lets a command check the person's setting and write in one such turn.
   */
  announcing(work: NoteWork): AnnouncingNotes {
    const { notes, serialize } = this.#host;
    const told = (): Told => {
      const thread = work.thread();
      return {
        cause: work.cause,
        ...(thread === undefined ? {} : { thread }),
        ...(work.runId === undefined ? {} : { runId: work.runId }),
        // Only a turn's change names a turn: the frame refuses one beside any other cause.
        ...(work.cause !== "turn" || work.turn === undefined ? {} : { turn: work.turn }),
      };
    };
    // Each change as it is made inside a step of its own: the store's change, then its telling.
    const inStep: Pick<NoteStore, "add" | "edit" | "remove" | "removeSeen" | "restore" | "importLines"> & ToldAdd = {
      addTold: async (text: string, at: number, given: NoteOrigin) => {
        if (given.told === undefined) {
          throw new NoteRefused("told_malformed");
        }
        const note = await notes.add(text, at, { ...given, outside: work.outside() || given.outside });
        // A told note the floor marked sensitive is a sensitive write as any is (rule 649).
        if (note.sensitive === true) {
          work.wroteSensitive?.();
          this.#host.forget?.();
          this.#host.sensitized?.();
        }
        await this.#tell([]);
        return note;
      },
      add: async (typed: string, at: number, given: NoteOrigin) => {
        const { stored: others, replaces, replacesVersion, asked, kept } = splitReplaces(given);
        const origin = this.#keptOrigin(work, kept, others, typed);
        const { text, stored } = this.#words(work, kept, typed);
        // One thing is one note (lab), and a replacement is one step: checked before anything is written (`#checkedAdd`), the note it retires faded below.
        const { old, unchanged } = await this.#checkedAdd(notes, work, text, replaces, replacesVersion, origin, asked);
        // The same words as the note it replaces (lab): no new note, no fading, no change told. The desk answers with that note itself (`unchanged: N`).
        if (unchanged !== undefined) {
          return unchanged;
        }
        const seq = origin.seq ?? work.seq?.();
        const how = told();
        const outside = work.outside() || origin.outside;
        const message = this.#messageOnce(work, seq);
        const note = await notes.add(text, at, {
          ...(await this.#newOrigin(work, notes, { text, origin, thread: how.thread, seq, message, outside })),
          ...(stored === undefined ? {} : { stored }),
        });
        this.#audited(work, note.id);
        work.wrote?.(note.id, seq);
        if (note.sensitive === true) {
          work.wroteSensitive?.();
          this.#host.forget?.();
          this.#host.sensitized?.();
        }
        // Kept now, so it is filed even if the work ends without a word more; the store's step and this put are one turn of the order.
        if (work.cause !== "sweep") {
          this.#waitToFile(note, how);
        }
        const live = await this.#tell([keptFrame(this.#log, note, how)]);
        this.#sawKept(note, live);
        this.#journalled("memory.added", [note], how.thread);
        this.#host.ownChange?.(note.id, work);
        this.#keptInTurn(work);
        if (this.#aboutPerson(kept)) {
          this.#host.aboutPerson?.();
        }
        await this.#sameIndex?.put(note);
        await this.#settled(inStep, old, note, at, work, message);
        return note;
      },
      edit: async (id: number, expectedVersion: number, asked: NoteChange, at: number, given: NoteAuthor) => {
        const { change: wanted } = splitKept(asked);
        const change = await this.#withoutResave(notes, work, id, wanted);
        await this.#mustChangeByKept(work, change);
        await this.#floor(notes, work, changesTheirs(change) ? [id] : []);
        // Code's own act for the person's ask gives words that are theirs (lab).
        const by: NoteAuthor = work.forPerson === true && change.text !== undefined ? "you" : given;
        // Words that are the note's own (lab, `sameNote` `exact`) are no change: nothing is written, told or counted, as for an edit that differs in nothing.
        const same = await this.#sameWords(notes, id, expectedVersion, change);
        if (same !== undefined) {
          return { outcome: "done", note: same } satisfies NoteEdit;
        }
        const edit = await notes.edit(id, expectedVersion, withOutside(work, saying(this.#tokened(work, change, given), sourceOfWork(work))), at, by);
        if (edit.outcome === "done" && edit.was !== undefined) {
          // Corrected on the person's word in their own turn: what else says the old fact goes. What the note now says is your Sylo's wording, written with
          // whatever the turn had in view, so it is not carried over: only words the person typed into a note themselves are (`#edit`).
          await this.#wentInTurn(work, [edit.was], edit.note.text);
          this.#audited(work, edit.note.id);
          this.#editedSensitive(work, edit.note, edit.was);
          await this.#tell([keptFrame(this.#log, edit.note, told(), edit.was, this.#corrections)]);
          this.#sawNamed(edit.note);
          // A fact said again (an import or a sweep counting one more saying) is no change the Journal has anything to say of: it hears of real corrections only.
          this.#journalled("memory.edited", edit.was?.sensitive === true || saidAgainOnly(change) ? [] : [edit.note], told().thread);
          this.#ownEdit(edit.note.id, change, work);
          this.#keptInTurn(work, change.text !== undefined);
          await this.#sameIndex?.put(edit.note);
        }
        this.#unmarked(edit, change, by, work);
        return edit;
      },
      remove: async (target: NoteTarget, at: number) => {
        await this.#floor(notes, work, "ids" in target ? target.ids : []);
        const removed = await notes.remove(target, at);
        if (removed.length > 0) {
          await this.#wentInTurn(
            work,
            removed.map(({ was }) => was),
          );
          this.#host.forget?.();
          this.#audited(work, ...("ids" in target ? removed.map(({ was }) => was?.id) : [undefined]));
          if ("ids" in target) {
            await this.#tell(removed.map((note) => goneFrame(this.#log, note, at, told())));
            this.#unlisted(removed);
          } else {
            // An import's notes, or everything up to a number, go in bulk: the index is built again from what is kept.
            this.#unindexed();
            await this.#tell([], target);
          }
          // A removal that names no note by its number (an import's, or everything up to one) holds no note to say whether it was sensitive: the journal hears of none.
          if ("ids" in target) {
            // Nor of a told note (what your Sylo said): the Journal hears of the person's facts alone.
            this.#journalled(
              "memory.deleted",
              removed.filter(({ was }) => was?.sensitive !== true && was?.told === undefined).map(forgotten),
              told().thread,
              FORGET_REASONS[work.cause],
            );
          }
        }
        return removed;
      },
      removeSeen: async (seen: readonly SeenNote[], at: number) => {
        await this.#floor(
          notes,
          work,
          seen.map(({ id }) => id),
        );
        const removal = await notes.removeSeen(seen, at);
        // Only a removal on the person's word (their own turn) takes the chats it was said in out of the reads; the sweep's, a task's and an import's don't.
        const unsaid =
          removal.outcome === "done" && removal.removed.length > 0 && work.cause === "turn" && (await this.#unsay(removal.removed, work.seq?.(), at));
        if (removal.outcome === "done" && removal.removed.length > 0) {
          // A told note removed is no fact gone: it takes nothing else with it, and neither the audit nor the Journal hears of it.
          const facts = removal.removed.filter(({ was }) => was?.told === undefined);
          await this.#wentInTurn(
            work,
            facts.map(({ was }) => was),
          );
          this.#host.forget?.();
          this.#audited(work, ...facts.map(({ was }) => was?.id));
          await this.#tell(removal.removed.map((note) => goneFrame(this.#log, note, at, told())));
          this.#journalled("memory.deleted", facts.filter(({ was }) => was?.sensitive !== true).map(forgotten), told().thread, FORGET_REASONS[work.cause]);
        }
        return unsaid && removal.outcome === "done" ? { ...removal, unsaid: true } : removal;
      },
      restore: async (id: number, words: NoteWords, at: number) => {
        const restored = await notes.restore(id, words, at);
        if (restored.outcome === "done") {
          await this.#readAgain(restored.note.id);
          this.#audited(work, restored.note.id);
          if (restored.note.sensitive === true) {
            work.wroteSensitive?.();
            this.#host.forget?.();
            this.#host.sensitized?.();
          }
          const live = await this.#tell([keptFrame(this.#log, restored.note, told())]);
          this.#sawKept(restored.note, live);
          this.#journalled("memory.added", [restored.note], told().thread);
        }
        return restored;
      },
      importLines: async (batch: string, from: string, lines: readonly string[], at: number) => {
        const imported = await notes.importLines(batch, from, lines, at);
        if (imported.outcome === "done" && imported.notes.length > 0) {
          this.#audited(work, undefined);
          if (imported.notes.some((note) => note.sensitive === true)) {
            work.wroteSensitive?.();
            this.#host.forget?.();
            this.#host.sensitized?.();
          }
          const live = await this.#tell(imported.notes.map((note) => keptFrame(this.#log, note, told())));
          this.#sawKept(imported.notes[0], live);
          this.#journalled("memory.added", imported.notes, told().thread);
        }
        return imported;
      },
    };
    const reads = (): boolean => work.readsSensitive?.() === true;
    // A read that returned a sensitive fact is told to the work's trace, which then keeps nothing that followed (rule 649).
    const noting = <Found extends readonly { readonly sensitive?: unknown }[]>(found: Found): Found => {
      if (found.some((note) => note.sensitive === true)) {
        work.sawSensitive?.();
      }
      return found;
    };
    const store: AnnouncingNotes = {
      // Read live: a turn becomes the person's own when a message of theirs joins it (`Turns.ownersTurn`).
      get readsSensitive() {
        return reads();
      },
      // The store leaves out what this work doesn't read before it counts, so the offset and the limit count only what is shown and it
      // stops at the limit: a sealed store opens each note it looks at.
      list: async (page) => noting(await notes.list(reads() ? page : { ...page, leaveOutSensitive: true })),
      // A search leaves out the facts the person faded (rule 383), and the sensitive ones where this work reads none (rule 372).
      // A search that asks for told notes (forgetting what names a subject) finds them too.
      search: async (query, limit, filter) =>
        noting(
          await notes.search(query, limit, {
            leaveOutFaded: true,
            keepReplaced: true,
            leaveOutSensitive: !reads(),
            ...(filter?.withTold === true ? { withTold: true } : {}),
          }),
        ),
      count: () => notes.count(),
      keptAmong: (ids) => notes.keptAmong(ids),
      // A sensitive fact names no subject unless the caller asks for them and this work reads sensitive facts at all (rule 372).
      subjects: async (options) => notes.subjects({ withSensitive: options?.withSensitive === true && reads(), leaveOutFaded: true }),
      add: (text, at, origin) => serialize(() => inStep.add(text, at, origin)),
      edit: (id, expectedVersion, change, at, by) => serialize(() => inStep.edit(id, expectedVersion, change, at, by)),
      remove: (target, at) => serialize(() => inStep.remove(target, at)),
      removeSeen: (seen, at) => serialize(() => inStep.removeSeen(seen, at)),
      restore: (id, words, at) => serialize(() => inStep.restore(id, words, at)),
      importLines: (batch, from, lines, at) => serialize(() => inStep.importLines(batch, from, lines, at)),
      merge: () => Promise.reject(new NoteRefused("merge_not_allowed")),
      // Drained only by the telling (`#follow`): no work asks, and a work that did would take the telling's record from it.
      changes: () => [],
      // One step for a check and the change it guards: nothing else that changes the notes, or the setting they are held to, comes between.
      // What its changes cut and touched (pages, sources) is told once, after all their notes' frames, as the step ends.
      step: (task) => serialize(() => this.#tellingAfter(() => task(inStep))),
    };
    return store;
  }

  /** Runs `task` with the host's `told` held back to its end, then told once if any change in it owed it: never fails `task`'s caller for it. */
  async #tellingAfter<T>(task: () => Promise<T>): Promise<T> {
    if (this.#toldLater !== undefined) {
      return task();
    }
    const later: { owed: boolean } = { owed: false };
    this.#toldLater = later;
    try {
      return await task();
    } finally {
      this.#toldLater = undefined;
      if (later.owed) {
        await this.#host.told?.();
      }
    }
  }

  /**
   * The journal hears of what your Sylo kept, changed or took back, never of a sensitive fact: its lines name a fact's subjects and topic,
   * and a sensitive fact is no input to the journal's lines (rule 372), which a connection of the journal's minor reads whatever it is told of the fact.
   */
  #journalled(
    kind: "memory.added" | "memory.edited" | "memory.deleted",
    notes: readonly (Pick<Note, "id" | "about" | "topic"> & { readonly sensitive?: true })[],
    thread?: string,
    reason?: ForgetReason,
  ): void {
    const open = notes.filter((note) => note.sensitive !== true);
    if (open.length > 0) {
      this.#host.journal?.noted(kind, open, thread, reason);
    }
  }

  /** Your Sylo changed notes: the activity log hears which, once for each (rule 682). The memory sweep files facts all day and is not an event. */
  #audited(work: NoteWork, ...items: readonly (number | undefined)[]): void {
    if (work.cause === "sweep" || this.#host.audited === undefined) {
      return;
    }
    for (const item of items.slice(0, MAX_AUDITED_NOTES)) {
      this.#host.audited(item === undefined ? {} : { item });
    }
  }

  /**
   * Tells every connection of a change: its `note` frames, then the `notes` that follows them, with the time before this change so a
   * client knows it missed none (rule 139), and for a removal for good what it took. Then the outbox goes.
   *
   * The change is made by now, so nothing here may fail its caller: an op would go unanswered and be sent, and done, again, and a command
   * would report an error for a change that happened. The time that stands for the latest change moves on first, in the storage. If the
   * telling then fails, it is reported, and every device still learns its list is stale: no `notes` it reads next, in a sync or after the
   * next change, follows the `changed` it holds, so it lists again.
   *
   * Says how many notes are kept now, as told; undefined when the telling failed before it counted them.
   */
  async #tell(frames: readonly (NoteFrame | undefined)[], removed?: NotesRemoved): Promise<number | undefined> {
    const after = this.#changed();
    const changed = Math.max(this.#host.now(), after + 1);
    // Notes the step wrote or removed that no frame here tells (a fact that came back, a parent removed) are told after the frames, as a change no device followed:
    // a `notes` with the time moved on and no `after`, so each device lists again. The removal itself is told as always, with its `after` and `removed`.
    const unfollowed = this.#follow(frames, removed);
    const anew = Math.max(this.#host.now(), changed + 1);
    this.#host.storage.kv.put(CHANGED_KEY, unfollowed ? anew : changed);
    let live: number | undefined;
    try {
      for (const frame of frames) {
        if (frame !== undefined) {
          this.#host.broadcast(frame);
          if (frame.cause === "turn") {
            await this.#host.receipted?.(frame, this.#corrections.get(frame));
          }
        }
      }
      const count = await this.#host.notes.count();
      live = count;
      this.#host.broadcast({ type: "notes", store: this.marker(), count, changed, after, ...(removed === undefined ? {} : { removed }) });
      if (unfollowed) {
        this.#host.broadcast({ type: "notes", store: this.marker(), count, changed: anew });
      }
    } catch (error) {
      this.#log("notes.untold", { notes: frames.length });
      this.#host.failed(error);
    }
    // The pages a removal or a correction cut, in its own step, after the notes' frames (rule 190); once for a step's changes, as it ends.
    await this.#toldNow();
    this.#host.changed();
    return live;
  }

  /** The host's `told` (pages, then sources, which settle the imports' statuses): now, or once as the step that holds it ends. */
  async #toldNow(): Promise<void> {
    if (this.#toldLater === undefined) {
      await this.#host.told?.();
    } else {
      this.#toldLater.owed = true;
    }
  }

  /**
   * Drains what the store changed, touches every source a changed note cited before or after (the Sources rows and, through `SourcesDesk.tell`'s `moved`, every import's
   * status), and says whether devices must list again: a side effect, or a change no frame here tells.
   */
  #follow(frames: readonly (NoteFrame | undefined)[], removed: NotesRemoved | undefined): boolean {
    try {
      const changes = this.#host.notes.changes();
      // What the index holds of a note changed here, or by a writer that reached the raw store, is read again before the next check unless its writer says it knows.
      this.#sameIndex?.markStale(changes.map((change) => change.id));
      const sources = new Set(changes.flatMap((change) => [...change.before, ...change.after]));
      this.#host.sources?.touch(sources);
      const framed = new Set(frames.flatMap((frame) => (frame?.type === "note" ? [frame.note] : [])));
      const unfollowed = changes.some((change) => change.how === "side" || (removed === undefined && !framed.has(change.id)));
      if (changes.length > 0) {
        this.#log("notes.followed", { changed: changes.length, sources: sources.size, anew: unfollowed });
      }
      return unfollowed;
    } catch (error) {
      // The write is made: a follower that fails must not leave it untold. It is reported, and every device lists again.
      this.#unindexed();
      this.#host.failed(error);
      try {
        // Which sources the change touched is not known: tell them all (an over-telling, never an under-telling).
        this.#host.sources?.touch("all");
      } catch (again) {
        this.#host.failed(again);
      }
      return true;
    }
  }

  /**
   * How the note a receipt is about stands now (rules 862 and 863): `current` when it reads as the change left it (a forgotten note, as long
   * as none is kept under its number), `changed` when it reads otherwise, `gone` when a note kept or changed is out of your Sylo's notes. The
   * note itself is told only for a note kept, as `note` would tell it; the words are read here and kept nowhere.
   *
   * Lab (`oneNote`): a first save (`added`) whose words never changed since still reads as the save left it, at whatever version: a mark, a topic, a key or a
   * source it gained later is told to no chat (`keptFrame`), so it is no change here either. A note replaced since (faded) is one.
   */
  async receiptStanding(
    id: number,
    version: number,
    forgot: boolean,
    added = false,
  ): Promise<{ readonly standing: "current" | "changed" | "gone"; readonly shown?: ListedNote }> {
    const found = (await this.#host.notes.list({ limit: 1, before: id + 1 }))[0];
    const note = found?.id === id ? found : undefined;
    if (forgot) {
      return { standing: note === undefined ? "current" : "changed" };
    }
    if (note === undefined) {
      return { standing: "gone" };
    }
    // `changed` is trusted: every store sets it on any write that changes the words (`changedNote`) and a put-back gives the words back as they were, so absent means the first save's words.
    const asSaved = added && note.version > version && note.changed === undefined && note.faded !== true;
    if (note.version !== version && !asSaved) {
      return { standing: "changed" };
    }
    // A sensitive fact's words are the person's to ask for: a card that stands again shows none of them (rule 372).
    if (note.sensitive === true) {
      return { standing: "current" };
    }
    const shown = listed(note);
    return listedNoteSchema.safeParse(shown).success ? { standing: "current", shown } : { standing: "current" };
  }

  /** `#tell` for a filing, which wants no count back. */
  async #tellFiled(frames: readonly (NoteFrame | undefined)[]): Promise<void> {
    await this.#tell(frames);
  }

  /**
   * Tells the sticker desk a note was kept (or put back), by the author its words have, with `live` notes kept now as told: counted again in
   * the award's step when the telling couldn't. A note that names a subject may have brought one into use, which is counted there too.
   */
  #sawKept(note: Note | undefined, live: number | undefined): void {
    const { saw } = this.#host;
    if (saw === undefined || note === undefined) {
      return;
    }
    saw(live === undefined ? { count: "notes", by: note.by } : { fact: "note_kept", by: note.by, live });
    this.#sawNamed(note);
  }

  /** A note now names subjects: how many are in use is counted in the award's step, as it opens every note, never in the change's. */
  #sawNamed(note: Note): void {
    if (note.about !== undefined && note.about.length > 0) {
      this.#host.saw?.({ count: "subjects" });
    }
  }

  /** A filing ended with `inUse` subjects in use, as it counted them; none when its keys went before it could. */
  #sawSubjects(inUse: number): void {
    if (inUse > 0) {
      this.#host.saw?.({ fact: "subjects", inUse });
    }
  }

  /**
   * The marker of the store the note ids belong to (rule 138), made at its first use in a storage. The person's setting counts its
   * versions under the same one (rule 176).
   */
  marker(): string {
    const { kv } = this.#host.storage;
    const kept: unknown = kv.get(STORE_KEY);
    if (typeof kept === "string") {
      return kept;
    }
    const made = newMarker();
    kv.put(STORE_KEY, made);
    return made;
  }

  /**
   * What changes whenever the notes do: the store's marker and the time that stands for their latest change, ids and a number alone. What
   * is made from the notes, such as the index of their subjects, is made again when it moves on.
   */
  stamp(): string {
    return `${this.marker()}:${this.#changed()}`;
  }

  #changed(): number {
    const kept: unknown = this.#host.storage.kv.get(CHANGED_KEY);
    return typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 ? kept : 0;
  }

  /** The answer an op got when it was done, if that was less than a day ago; what is older is forgotten here. */
  #remembered(opId: string, now: number): OpResult | undefined {
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM note_ops WHERE at <= ?", now - NOTE_OP_MEMORY_MS);
    const row = sql.exec("SELECT result FROM note_ops WHERE op = ?", opId).toArray()[0];
    return typeof row?.result === "string" ? (JSON.parse(row.result) as OpResult) : undefined;
  }

  /**
   * Keeps the newest `NOTE_OPS_REMEMBERED` ops and forgets the rest (rule 150). Refusing ops while the memory is full would let an hour of
   * them, a flood's or a faulty client's, stop the person from correcting or removing a note for a day; an op forgotten early and sent again
   * is judged as new, and the version or the words it names keep all but an added note from being done twice (rule 148).
   */
  #forgetOldest(): void {
    this.#host.storage.sql.exec(
      "DELETE FROM note_ops WHERE op IN (SELECT op FROM note_ops ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)",
      NOTE_OPS_REMEMBERED,
    );
  }
}

const DEVICE: Told = Object.freeze({ cause: "device" });

/** The words of a transcript message when they are the person's own, and nothing for any other (the assistant's, a card's, a tap's, a paste's, a missing one): `theirWords`. */
export function personsWords(message: Parameters<typeof theirWords>[0]): string | undefined {
  return theirWords(message);
}

/** How many of the newest kept facts a new one is read against, to find the ones it repeats. */
const SIMILAR_LOOKED_AT = 60;

/** What a change may carry and still be only a fact said again: the citation it adds, how sure it is now, whose words they are, and how the work that gave it is marked. */
const SAID_AGAIN: readonly string[] = Object.freeze(["reinforce", "sources", "confidence", "said", "judged", "source", "outside"]);

/** Whether `change` removes, fades, replaces or rewords a note, or sets when it stops being true (what no background pass does to a note that is the person's). */
function changesTheirs(change: NoteChange): boolean {
  return (
    change.text !== undefined ||
    change.faded === true ||
    change.replacedBy !== undefined ||
    change.merged !== undefined ||
    change.importance !== undefined ||
    change.horizon !== undefined ||
    change.until !== undefined
  );
}

/**
 * Whether `change` only counts one more saying of a fact (`NoteChange.reinforce`): seen one more, last seen now, a citation added, and nothing of the
 * words, topic, subjects, importance, key, value, mark, day or fading. The Journal is a log of what your Sylo did on a day, and an import that says
 * facts again (or a sweep that reads one more message for them) did nothing to them: it would write "Updated 3 facts" for facts that did not change.
 */
function saidAgainOnly(change: NoteChange): boolean {
  return change.reinforce === true && Object.entries(change).every(([key, value]) => value === undefined || SAID_AGAIN.includes(key));
}

/**
 * Where a fact your Sylo keeps in a turn or a run was learned (rule 362): the message of the person's it answers, when a turn took one;
 * otherwise a conversation made for that run, or that turn, alone: dated by its first fact, anchored to the message that started a run, and
 * called by the run's title. The starting message is not credited with a run's facts (a task also reads pages and tool results, and nothing can
 * tell what it noted from what the person said), so no quote and no `message` source; but the conversation is its own, never the one that every
 * fact of a thread shared, so a fact shows the day it was kept and the message that began the work.
 */
/** `change` marked outside when it gives new words while outside words are in view of `work` (`Note.outside`). */
function withOutside(work: Pick<NoteWork, "outside">, change: NoteChange): NoteChange {
  return work.outside() && change.text !== undefined ? { ...change, outside: true } : change;
}

function sourceOriginOf(work: NoteWork, thread: string | undefined, seq: number | undefined, bareId: () => string): SourceOrigin {
  const where = thread === undefined ? {} : { thread };
  if (work.cause === "turn" && seq !== undefined) {
    return { kind: "message", ...where, seq };
  }
  if (work.cause === "run" && work.runId !== undefined) {
    const { since, ...rest } = work.run?.() ?? {};
    return occasionOrigin({ id: runOccasionId(work.runId, since), ...where, ...rest });
  }
  // an occasion with nothing to find it by (no turn name, no run) still gets a conversation of its own: never the shared one of rule 370
  return occasionOrigin({ id: work.cause === "turn" && work.turn !== undefined ? work.turn : bareId(), ...where });
}

/** Whether `value` is a note waiting to be filed as this desk keeps one: anything else in storage is passed over. */
function isUnfiled(value: unknown): value is Unfiled {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { id, version, store, told } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(version) || typeof store !== "string") {
    return false;
  }
  if (typeof told !== "object" || told === null) {
    return false;
  }
  const { ended } = value as Record<string, unknown>;
  if (ended !== undefined && ended !== true) {
    return false;
  }
  const { cause, thread, runId, turn } = told as Record<string, unknown>;
  return (
    (cause === "turn" || cause === "run") &&
    (thread === undefined || typeof thread === "string") &&
    (runId === undefined || typeof runId === "string") &&
    (turn === undefined || typeof turn === "string")
  );
}

/**
 * The code for what a store threw at an op, if it has one: no keys after all, as many notes as it keeps, or words or subjects it takes
 * none of. The frame's limits are the store's, so only words that are white space alone, and the subjects of rule 183, are refused; any
 * other refusal has no code of its own.
 */
function refusalOf(error: unknown): NoteCode | undefined {
  if (error instanceof SealedStoreLocked) {
    return "no_keys";
  }
  // The 4001st source: none can go, and the fact needs another (rule 359).
  if (error instanceof NotesFull || error instanceof SourcesFull) {
    return "full";
  }
  if (error instanceof NoteRefused) {
    return error.code === "text_empty" ? "empty" : wireCode(error.code);
  }
  return undefined;
}

/**
 * Why the store would refuse an op's subjects, by the store's own rule (`checkedAbout`) and in its own words, or undefined when it would
 * keep them or the op names none. A subject the frame could carry is refused for a name that is nothing once compared, for naming the
 * person, or for being an earlier one's: those codes are on the wire (rule 183). Any other of the store's is no frame's to meet.
 */
function subjectsRefusal(frame: NoteOpFrame): NoteCode | undefined {
  if (!("about" in frame) || frame.about === undefined) {
    return undefined;
  }
  try {
    checkedAbout(frame.about);
    return undefined;
  } catch (error) {
    if (!(error instanceof NoteRefused)) {
      throw error;
    }
    return wireCode(error.code);
  }
}

/** A refusal of the store's as `note_result` says it: by the same code where the wire has it (rule 183), and otherwise `refused`. */
function wireCode(code: string): NoteCode {
  return noteCodes.find((each) => each === code) ?? "refused";
}

/** 16 random bytes as an id: it names nothing, and is not the id the store's records carry at the backend. */
function newMarker(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
}

function done(ids: readonly number[]): OpResult {
  return { outcome: "done", notes: [...ids].sort((first, second) => first - second) };
}

function refused(code: NoteCode): OpResult {
  return { outcome: "refused", code };
}

/** A note as a frame lists it. Its words are the store's, made well-formed: a lone surrogate would be refused by every client. */
function listed(note: Note): ListedNote {
  const { id, version, at, by, changed, topic, from, batch, seq, about } = note;
  return {
    note: id,
    version,
    at,
    by,
    text: note.text.toWellFormed(),
    ...(changed === undefined ? {} : { changed }),
    ...(topic === undefined ? {} : { topic: topic.toWellFormed() }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(seq === undefined ? {} : { seq }),
    ...subjectsOf(about),
    ...weighed(note),
  };
}

/** What confidence a fact is told with when its store has kept none: the person's own words are sure, any other's are not (rule 380). */
const DEFAULT_CONFIDENCE = { you: 100, sylo: 70, import: 70 } as const;

/**
 * What a fact carries from 1.29 on (rules 361, 371, 373 and 380; its `until`, `claim` and `replacedBy` from 1.171, rules 1015 and 1016, and the `day` it was said from capability `fact_day`): its citations, its mark, its key and value, and how it weighs, the weight
 * as the whole percents the wire has. `importance` and `confidence` are always told, a default for a fact whose store kept none. The
 * connection's codec leaves all of it out for a minor below the one that added it (rule 377).
 */
function weighed(note: Note): Partial<ListedNote> {
  const { sources, sensitive, key, value, importanceBy, seen, lastSeen, faded, until, claim, replacedBy, day } = note;
  return {
    ...(sources === undefined
      ? {}
      : { sources: sources.map((ref) => (ref.quote === undefined ? { source: ref.source } : { source: ref.source, quote: ref.quote.toWellFormed() })) }),
    ...(sensitive === undefined ? {} : { sensitive }),
    ...(key === undefined || value === undefined ? {} : { key, value: value.toWellFormed() }),
    importance: toPercent(note.importance ?? DEFAULT_IMPORTANCE),
    confidence: note.confidence === undefined ? DEFAULT_CONFIDENCE[note.by] : toPercent(note.confidence),
    ...(importanceBy === undefined ? {} : { importanceBy }),
    ...(seen === undefined || lastSeen === undefined ? {} : { seen: Math.min(seen, MAX_SEEN), lastSeen }),
    ...(faded === undefined ? {} : { faded }),
    ...(until === undefined ? {} : { until }),
    ...(claim === undefined ? {} : { claim }),
    ...(replacedBy === undefined || faded !== true ? {} : { replacedBy }),
    // the local day it was said (the codec leaves it out below the capability `fact_day`, rule 1015)
    ...(day === undefined ? {} : { day }),
  };
}

/**
 * A note's subjects as a frame carries them (rule 179): each as the store keeps it, with the one spelling and kind it holds for that
 * subject, so a device that sent another is told what was kept. Names the store keeps are text throughout already (`about_name_not_text`).
 */
function subjectsOf(about: readonly NoteSubject[] | undefined): { readonly about?: NoteSubject[] } {
  return about === undefined || about.length === 0 ? {} : { about: about.map(({ name, kind }) => ({ name, kind })) };
}

function wordsOf(was: Note): NonNullable<NoteFrame["was"]> {
  return { text: was.text.toWellFormed(), ...(was.topic === undefined ? {} : { topic: was.topic.toWellFormed() }), ...subjectsOf(was.about) };
}

/**
 * Only your Sylo's own change carries the words before: a device's goes to every connection without them (rule 142). Nor does the change of a
 * fact that was sensitive: the words it had go to no connection in a frame that is not the fact's own, since a connection below the mark
 * is told none of them (rule 377).
 */
function wasOf(was: Note | undefined, told: Told | undefined): { readonly was?: NonNullable<NoteFrame["was"]> } {
  // Nor a told note's (what your Sylo said): no device lists one, so its words go to none, and nothing offers to put one back.
  return was === undefined || told === undefined || told.cause === "device" || was.sensitive === true || was.told !== undefined ? {} : { was: wordsOf(was) };
}

/**
 * The correction a frame tells, kept beside it for the receipts (rule 863): the frame holds no `was` for a fact that was sensitive, so it cannot say
 * by itself whether a correction only filed the fact.
 */
export interface NoteCorrection {
  /** The correction left the fact's words and topic as they were: it only filed it. */
  readonly filingOnly: boolean;
}

/** The `note` frame of a note that is kept; undefined, and counted, for one no frame can carry, which the store's limits rule out. */
function keptFrame(log: Log, note: Note, told?: Told, was?: Note, corrections?: WeakMap<NoteFrame, NoteCorrection>): NoteFrame | undefined {
  // A change that left the words as they were (a filing, a mark, a source) says nothing in the chat: no `was` and no turn, so no device makes a receipt of it. The note still syncs.
  const quiet = was !== undefined && told !== undefined && told.cause !== "device" && was.text === note.text;
  const frame = checked(
    {
      type: "note",
      ...listed(note),
      ...(quiet && told !== undefined ? { cause: told.cause, ...(told.thread === undefined ? {} : { thread: told.thread }) } : told),
      ...(quiet ? {} : wasOf(was, told)),
    },
    log,
  );
  if (frame !== undefined && was !== undefined && told?.cause !== "device") {
    corrections?.set(frame, { filingOnly: was.text === note.text && (was.topic ?? "") === (note.topic ?? "") });
  }
  return frame;
}

function goneFrame(log: Log, removed: RemovedNote, at: number, told: Told): NoteFrame | undefined {
  return checked({ type: "note", note: removed.id, version: removed.version, gone: at, ...told, ...wasOf(removed.was, told) }, log);
}

function checked(frame: NoteFrame, log: Log): NoteFrame | undefined {
  if (noteFrameSchema.safeParse(frame).success) {
    return frame;
  }
  log("notes.unsendable", { notes: 1 });
  return undefined;
}

/** The newest of `notes` that fit a page: at most 50, and 16000 code points of words, topics and subjects' names, one at least (rules 140 and 181). */
function pageOf(notes: readonly Note[], log: Log): { readonly notes: ListedNote[]; readonly more: boolean } {
  const page: ListedNote[] = [];
  let length = 0;
  let unsendable = 0;
  let read = 0;
  for (const note of notes.slice(0, MAX_PAGE_NOTES)) {
    const each = listed(note);
    const points = noteTextLength(each);
    if (page.length > 0 && length + points > MAX_PAGE_TEXT) {
      break;
    }
    read += 1;
    if (listedNoteSchema.safeParse(each).success) {
      page.push(each);
      length += points;
    } else {
      unsendable += 1;
    }
  }
  if (unsendable > 0) {
    log("notes.unsendable", { notes: unsendable });
  }
  return { notes: page, more: read < notes.length };
}

/** A note taken back as the journal hears of it: its number, and the subjects and topic it had when it was removed by its number, none otherwise. */
function forgotten(removed: RemovedNote): Pick<Note, "id" | "about" | "topic"> {
  return {
    id: removed.id,
    ...(removed.was?.about === undefined ? {} : { about: removed.was.about }),
    ...(removed.was?.topic === undefined ? {} : { topic: removed.was.topic }),
  };
}
