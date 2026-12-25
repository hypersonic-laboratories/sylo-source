// A routine's occurrences while every device sleeps (docs/specs/key-release/v1.md, rules 47 to 51; crypto objects spec, rule 86; backend API
// spec, rules 68, 76 and 82 to 84). For each occurrence the desk hands over, your Sylo redeems the routine's deposit at the key-release
// Worker, checks the release and appends its receipt to the person's Unlock Log before it opens anything with the keys, runs the routine's
// instructions as a background run under them, seals what it finds into the conversation and drops the keys when the run ends. A refusal does
// what rule 50 says; an occurrence that waits to be asked again, and a run a restart cut off, carry on from storage within the occurrence's
// window, each restart's activation with a release of its own.
//
// Storage holds content-free state and sealed data alone: each occurrence waiting or running (its routine id, times, counts and the run's id
// and status), the run and its checkpoint sealed to `core`, which every routine names, and each release's Unlock Log entry, which the crypto
// core seals to `core` too, until the backend has it. Keys live in the activation alone, and only while an occurrence is served.

import { CommandError } from "@sylo/cli/command";
import { NO_RUNS, type SyloContext } from "@sylo/cli/context";
import { endedWords } from "@sylo/cli/output";
import { ROUTINE_RUN_LIMITS, type StreamFn } from "@sylo/loop/agent-run";
import { type BriefRead, renderBrief } from "@sylo/loop/brief";
import { type RoutineRecord, routineRecordLine } from "@sylo/loop/claimed";
import { type Ceiling, canSpend, emptyLedger, type Ledger, readLedger, rolled, spend } from "@sylo/loop/extract";
import {
  afterQuiet,
  afterReplies,
  afterSend,
  type Candidate,
  type Delta,
  dueCandidate,
  EMPTY_HEADS_UP,
  HEADS_UP_ITEMS,
  type HeadsUpState,
  hasDelta,
  qualifies,
} from "@sylo/loop/heads-up";
import { fromThePerson, keptByTheirTurn } from "@sylo/loop/lately";
import { type LookReads, OccurrenceReads, type Source } from "@sylo/loop/look-reads";
import { withoutPaymentNumbers } from "@sylo/loop/masked-reads";
import { type BriefForecast, forecastPlace, homeOf } from "@sylo/loop/morning-brief";
import { headsUpWords } from "@sylo/loop/proactive-words";
import { languageName } from "@sylo/loop/prompt";
import {
  BRIEF_PAGE,
  briefSlotOfWords,
  CHANGED_IS_NEWS_LINE,
  LOOK_ITEMS,
  LOOK_RUN_LIMITS,
  localDay,
  PLAN_PAGE,
  PROSE_RUN_LINES,
  ROUTINE_BRIEF_TOKENS,
  ROUTINE_SAID,
  routineMessages,
  routineSeed,
  type SeedMessage,
} from "@sylo/loop/routine-defaults";
import {
  composeLook,
  EMPTY_RAISED,
  type HeadsUpDecided,
  localNow,
  markAnswered,
  mergeRaised,
  RAISED_TOKENS,
  type RaisedItem,
  type RaisedLedger,
  raisedBlock,
  readLook,
  readRaised,
  type SourceTold,
  saidItems,
  unansweredSeqs,
} from "@sylo/loop/routine-raised";
import { type RunReport, Runs, type RunsHost } from "@sylo/loop/runs";
import type { CheckpointStore, Committed, NoteStore, Run, RunMailStore, RunStore, Stored, SyloMessage, TranscriptStore } from "@sylo/loop/store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { QUIET_ID_PREFIX, type ServerFrame } from "@sylo/protocol/client/frames";
import type { BriefPeriod } from "@sylo/protocol/client/ui";
import { routineSource } from "@sylo/protocol/client/work-source";
import type { StateAnswer } from "@sylo/protocol/keyrelease/binding";
import { promptAutonomy } from "./autonomy.ts";
import { promptKeeping } from "./keeping.ts";
import type { Redeemed, RedeemRequest } from "./keyrelease.ts";
import { HOME_RECEIPTS, type ReceiptKeys } from "./keyrelease.ts";
import { errorName, type Log, logEvent, microUsd } from "./log.ts";
import { personSettings, syloLookOf, syloNameOf } from "./profile.ts";
import { forgetDiagnostic, noteEdgeFailures, noteOutcome, noteRetry, UNSEEN_PREFIX } from "./routine-diagnostics.ts";
import { type DefaultSlot, RAN_NOW_PREFIX, type RoutineDesk, type RoutineToRun } from "./routines.ts";
import type { RecordContext, SealedStore, Sealer } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";
import type { SyloBackend } from "./sylo-backend.ts";
import type { HeadSource, OpenedRelease, SyloKeys } from "./sylo-keys.ts";

/** How many failures on this side an occurrence that was released may have before it ends. */
export const EDGE_FAILURES_PER_OCCURRENCE = 3;

/** Why an occurrence waits to be asked again: stored and logged as the code alone. */
type RetryWhy = "unanswered" | "no_chain" | "unregistered" | "unlogged" | "threw";

/** How long to wait before asking again after the Worker or the backend gave no answer, the last repeated, while the window is open. */
export const ROUTINE_RETRY_MS: readonly number[] = Object.freeze([30_000, 60_000, 120_000, 300_000, 900_000]);
/** How long a run now waits for its session's keys to come back once they went (client protocol, rule 135): an hour from when it started. */
export const RUN_NOW_MS = 60 * 60_000;

/**
 * What a person's routines may spend in a day, with no app open to watch: a run is held to $0.25 by itself, and the day to four of those, two thirds of the
 * imports' $1.50 and five times the Feed's $0.20, since a routine is work the person asked for and repeats. A normal run costs cents, so this holds
 * dozens. Runs are counted too, whatever they report costing: 96 is twice the most times one routine may name in a day, so one routine at its busiest never
 * uses up the others' share. Includes the $0.40 and 8 runs the check-in's own day held, which look routines now share, so no routine loses a run it had.
 */
export const ROUTINE_DAY_CEILING: Ceiling = Object.freeze({ usd: 1.4, calls: 104 });

/**
 * How a routine's run is set up: one run, quiet, held to `ROUTINE_RUN_LIMITS` whatever it is (its $0.25 is what the day's ledger holds back for it). A
 * browser run, which no routine starts, would otherwise take a browser task's $3.
 */
export const ROUTINE_RUNS_OPTIONS = Object.freeze({
  maxRuns: 1,
  maxWaiting: 0,
  quiet: true,
  limits: ROUTINE_RUN_LIMITS,
  browserLimits: ROUTINE_RUN_LIMITS,
  briefTokens: ROUTINE_BRIEF_TOKENS,
});
/** A look routine's run: the same, held to the look limits, its reply held whole and its failures silent (the loop's `checkIn` option). */
export const LOOK_RUNS_OPTIONS = Object.freeze({ ...ROUTINE_RUNS_OPTIONS, limits: LOOK_RUN_LIMITS, browserLimits: LOOK_RUN_LIMITS, checkIn: true as const });

/** A look routine's reply of nothing is kept, so the gate can add the person's own news to it; any other routine's run is `ROUTINE_RUNS_OPTIONS`. */
function runsOptionsOf(look: boolean) {
  return look ? { ...LOOK_RUNS_OPTIONS, keepsNonReplies: true } : ROUTINE_RUNS_OPTIONS;
}
const limitsOf = (routine: Pick<RoutineToRun, "look">) => (routine.look ? LOOK_RUN_LIMITS : ROUTINE_RUN_LIMITS);
/** Where the day's ledger of routine runs is kept: the day (UTC, as the imports' and the sweep's are) and what the runs that ended in it spent. */
const DAY_KEY = "routines.day";
/** Where each routine's last messages are told apart, by their seqs alone (content-free): `routine.said.<routine>`. */
const SAID_PREFIX = "routine.said.";
/** Where a run now began in what the routine had said: the newest of its messages' seqs then, so the run's end can tell whether it said anything since (`routine_run_end`). */
const NOW_FROM_PREFIX = "routine.now_from.";
/** Where the raised ledger is kept, sealed to `core`: what the look routines raised, shared by all of them (`routine-raised.ts`). Never sent to the backend. */
const RAISED_KEY = "routine.raised";
const RAISED_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "routine-raised", id: "raised", version: 1 });
/** How many of the ledger's messages are looked at, each for the person's answer to it, when a run's seed is made. */
const RAISED_ANSWERS_CHECKED = 12;

/** Where the Heads-up keeps what it remembers between runs (`heads-up.ts`), sealed to `core`; never sent to the backend. */
const HEADS_UP_KEY = "routine.headsup";
const HEADS_UP_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "routine-headsup", id: "headsup", version: 1 });
/** How far ahead the next run is, at the most: the runs are two hours apart, with the jitter. */
const HEADS_UP_AHEAD_MS = 150 * 60_000;
const HOUR_MS = 60 * 60_000;
/** Where how many runs of a routine said something while no device of the person's was in session is counted (content-free): `routine.unseen.<routine>`. */
/** What a look routine is told of the others' messages today: at most this many of each, and this many in all, from at most this many routines. */
const OTHERS_EACH = 4;
const OTHERS_ALL = 12;
const OTHERS_ROUTINES = 16;
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routine_runs (
    routine TEXT PRIMARY KEY,
    occurrence INTEGER NOT NULL,
    until INTEGER NOT NULL,
    retry_at INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    run_id TEXT,
    status TEXT,
    run BLOB,
    checkpoint_key TEXT,
    checkpoint BLOB
  );
  CREATE TABLE IF NOT EXISTS routine_logs (
    receipt TEXT PRIMARY KEY,
    routine TEXT NOT NULL,
    body BLOB NOT NULL,
    logged INTEGER NOT NULL DEFAULT 0 CHECK (logged IN (0, 1))
  );
`;

/** The tables the runs write, for checks that read all of a Sylo's storage. */
export const ROUTINE_RUN_TABLES = ["routine_runs", "routine_logs"] as const;

/** Columns added to `routine_runs` since it was first made: whether a row is an occurrence the alarm found due or a run a device asked for now, and what its begun run holds back of the day's ceiling, and the root its occurrence was released under. */
function addColumns(sql: SqlStorage): void {
  const columns = new Set(
    sql
      .exec("PRAGMA table_info(routine_runs)")
      .toArray()
      .map((column) => String(column.name)),
  );
  if (!columns.has("kind")) {
    sql.exec("ALTER TABLE routine_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'due' CHECK (kind IN ('due', 'now'))");
  }
  if (!columns.has("reserved")) {
    sql.exec("ALTER TABLE routine_runs ADD COLUMN reserved REAL NOT NULL DEFAULT 0");
  }
  if (!columns.has("released_root")) {
    sql.exec("ALTER TABLE routine_runs ADD COLUMN released_root TEXT");
  }
  if (!columns.has("last_retry")) {
    sql.exec("ALTER TABLE routine_runs ADD COLUMN last_retry TEXT");
  }
  if (!columns.has("edge_failures")) {
    sql.exec("ALTER TABLE routine_runs ADD COLUMN edge_failures INTEGER NOT NULL DEFAULT 0");
  }
}

/** What a device's `routine_run` came to (client protocol, rules 132 and 133). */
export type RunNowAnswer = { readonly outcome: "started" } | { readonly outcome: "refused"; readonly code: string };

/** Where the time the last run of a routine ended is kept as a number: `routine.last_end.<routine>`. A time and nothing else. */
const LAST_END_PREFIX = "routine.last_end.";

/** How a run ended when it ran at all: the ends that stamp a routine's last run (a cancelled, stopped or too late occurrence never ran). */
const RAN_ENDS = ["done", "failed", "step_cap", "cost_ceiling"] as const;

/** The turns whose starts `RoutineRuns.started` keeps, newest last. */
const TURNS_KEPT = 32;

/**
 * What `sylo schedule run` reads of a run now the model asked for in a turn the person is in (the commands spec, rule 77): `started`, or
 * `running` when one of the routine was already waiting or running, which is no failure; each other code of rule 133 as the model's error.
 */
export function runNowForModel(answer: RunNowAnswer): "started" | "running" {
  if (answer.outcome === "started") {
    return "started";
  }
  switch (answer.code) {
    case "running":
      return "running";
    case "unknown_routine":
      throw new CommandError({ code: "not_found", message: "No routine has that id.", hint: "sylo schedule list lists them." });
    case "stopping":
      throw new CommandError({ code: "not_allowed", message: "That routine is stopping, so it doesn't run again." });
    case "locked":
      throw new CommandError({ code: "unavailable", message: "Your Sylo holds no keys to run it now.", hint: "Tell them to open the app and ask again." });
    default:
      throw new CommandError({ code: "unavailable", message: "Routines can't run right now.", hint: "Tell them it didn't start." });
  }
}

/** The seqs a routine's memory holds: whole numbers above 0 and nothing else. */
function saidOf(held: unknown): number[] {
  return Array.isArray(held) ? held.filter((seq): seq is number => Number.isSafeInteger(seq) && seq > 0) : [];
}

const ENDED: readonly string[] = Object.freeze(["done", "failed", "stopped"]);

/** What a look run read, by kind, as the log's fields (counts alone); none for a run that is not a look. */
function readCounts(reads: LookReads | undefined): { read_mail?: number; read_note?: number; read_todo?: number; read_event?: number } {
  if (reads === undefined) {
    return {};
  }
  const { mail, note, todo, event } = reads.counts();
  return { read_mail: mail, read_note: note, read_todo: todo, read_event: event };
}

/** How a run now ended, as the device is told (`routine_run_end`): a run cut off by its routine stopping or being forgotten is a stop, one that waited out its hour `too_late`. */
function endOf(ended: string): "done" | "failed" | "stopped" | "too_late" {
  switch (ended) {
    case "done":
    case "failed":
    case "too_late":
      return ended;
    default:
      return "stopped";
  }
}
const encoder = new TextEncoder();

/** An occurrence waiting to be served, or being served. */
interface Waiting {
  readonly routine: string;
  readonly occurrence: number;
  readonly until: number;
  readonly retryAt: number;
  readonly tries: number;
  readonly status: string | undefined;
  /** An occurrence the alarm found due, or a run a device asked for now, under the session's keys (client protocol, rule 134). */
  readonly kind: "due" | "now";
  /** The id of the root this occurrence was released under, once a release was answered: a root id is public, signed data. */
  readonly releasedRoot: string | undefined;
}

/** The desk's part: the routines it keeps, and what an occurrence's end or refusal means for one. */
export type RoutineRunsDesk = Pick<
  RoutineDesk,
  | "forRun"
  | "appOf"
  | "wordsOf"
  | "cancelled"
  | "isCancelled"
  | "forgetCancelled"
  | "registered"
  | "ended"
  | "ran"
  | "refused"
  | "setReleases"
  | "receiptTaken"
  | "refresh"
  | "listFrame"
>;

/** The keys' part: checking an intent before asking, opening and dropping a release, and sealing with the keys it gave. */
export type RoutineRunsKeys = Pick<
  SyloKeys,
  | "verifyBackground"
  | "activationKeyObject"
  | "openRelease"
  | "dropRelease"
  | "sealReleaseEntry"
  | "holds"
  | "session"
  | "unlocked"
  | "seal"
  | "sealToWait"
  | "sealWaiting"
  | "open"
>;

export interface RoutineRunsHost {
  /**
   * For the Heads-up: what is new since `since` (counts alone, no mail is read) and the to-dos and reminders falling due before `until`, so a run
   * with nothing new ends before any model starts. None: the probe could not answer, which counts as new.
   */
  readonly headsUpDelta?: (since: number, until: number, signal: AbortSignal) => Promise<Delta | undefined>;
  /**
   * The forecast for a place the run named, in the person's units, which the brief draws its sky and numbers from (the model never
   * writes them). None when the place is not found or the service does not answer; the page is then the plan as it was. Absent where the deployment fetches none.
   */
  readonly forecast?: (place: string, signal: AbortSignal) => Promise<BriefForecast | undefined>;
  /** Runs the pod app function a routine of an app names (spec A.2.4); the occurrence being served is the ground it starts on (`servedApp`). Absent where the deployment runs none. */
  readonly appRun?: (routine: string, app: { readonly id: string; readonly run: string }, signal: AbortSignal) => Promise<boolean>;
  /**
   * The things the person filed or changed in a turn of their own that no run has told (`OwnChanges`), each as it is now, loaded
   * by code from the stores and never through the model: a note that is live and not sensitive, a to-do still to do, a reminder still active. The run records
   * them as read, so a look that cites one never cites what it did not read, and `composeLook` tells the ones that are news whatever the model said.
   */
  readonly ownChanged?: () => Promise<readonly Source[]>;
  /**
   * The to-dos and reminders whose card the person saw (`OwnChanges.cardedSet`), each as it is now with `carded`, whether or not any change of theirs
   * is recorded for it. The run records them as read, so what it reads of one afterwards (the to-do list) carries the mark and no entry of the run tells it (`Source.carded`).
   */
  readonly ownCarded?: () => Promise<readonly Source[]>;
  /**
   * A look's message told these own changes: each source by its id and the time the run read it. The host drops them from what it keeps
   * (`OwnChanges.told`), unless the thing was changed again after that time. Never fails the run.
   */
  readonly ownTold?: (entries: readonly { readonly id: string; readonly at: number; readonly kind?: "note" | "todo" | "reminder" }[]) => void;
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: DurableObjectStorage;
  readonly keys: RoutineRunsKeys;
  readonly desk: RoutineRunsDesk;
  readonly store: Pick<SealedStore, "transcript" | "profile" | "keeping" | "brief" | "notes" | "autonomy" | "commitWaiting">;
  /** A message a routine's run wrote, as it was committed: the host remembers the quick replies in it as offered by work that could have read outside content. */
  readonly offered?: (message: { readonly messageId: string; readonly text: string }) => void;
  /** The name the person gave your Sylo, told while a run holds its release and none once it ends: a notification's title, with no session open to hold it. */
  readonly named?: (name: string | undefined) => void;
  readonly runNowMarks?: () => boolean;
  /** The person's own zone, when known (not a browser's): a run's end in a routine's other zone names that zone. */
  readonly zone?: () => string | undefined;
  readonly backend: SyloBackend | undefined;
  /** Where newer heads of the account's chain come from. */
  readonly heads: HeadSource;
  /** The key-release Worker's public keys this build carries (key release spec, rule 5); none until the environment has the Worker. */
  /** What receipts are checked against: the build's key set, or at home the home device's key. */
  readonly keySet: ReceiptKeys | undefined;
  /** Whether this deployment has the binding to the key-release Worker. */
  readonly bound: boolean;
  /**
   * Whether the place this Sylo runs is away now: a computer asleep or updating, or its tunnel to the relay down (the home spec, rules 26 and 47). Nothing is
   * redeemed or opened meanwhile, and what waits keeps its place for the alarm that comes once it is back. Never, where absent.
   */
  readonly away?: () => boolean;
  /**
   * Whether an occurrence of `routine` may start (commands spec, rule 75): `go` at proactive, and at conservative only on the person's yes to
   * a confirm card that waits no later than `until`; otherwise how the card ended. Asked before anything is redeemed.
   */
  mayStart(routine: string, until: number): Promise<"go" | "declined" | "expired" | "closed">;
  /** The language the person set their app to so a run writes in it: a two or three letter code, or nothing before an app has said it. */
  language?(): string | undefined;
  /** While a new account's app has not yet said its language, a promise that ends when it does or after a few seconds; none otherwise (the Feed's wait, `languageAwaited`). */
  languageAwaited?(): Promise<void> | undefined;
  /** Where the person is, sealed with their other words, for the seed of the run that uses it (the Morning plan's, rule 994); nothing when none is held (`PlaceKeeper`). */
  place?(): { readonly text: string; readonly by: "network" | "you" } | undefined;
  /**
   * Whether the account's day of paid work is spent: the ceiling over every feature's, the routines' share included. Asked before an occurrence
   * asks the person or redeems anything, and by a run that ended without its findings, so either says so in the day's own words.
   */
  dayLimited?(): boolean;
  /** Whether the person's Sparks for the week are used up: an occurrence is then skipped, and says so in those words. */
  weekLimited?(): boolean;
  /** A message of a routine's run was committed: the marks a message carries with it (`Runs` host `committed`). */
  committed?(message: Committed<SyloMessage>): void;
  /**
   * Why an occurrence can't run on the person's own model: theirs had a problem a moment ago and Sylo's model may not answer in its place (they turned
   * the fallback off, or the day or Sparks are spent). Asked from the clear columns, before anything is released.
   */
  ownDown?(): string | undefined;
  /** Whether the person's own model answers and has no problem: their thinking costs no Sparks, so a week's Sparks spent does not stop the routine. */
  ownHealthy?(): boolean;
  redeem(request: RedeemRequest): Promise<Redeemed>;
  /** The per-person object's `state`; undefined without an answer. */
  state(): Promise<StateAnswer | undefined>;
  model(): StreamFn | undefined;
  /**
   * The `sylo` tool for a run of `routine.id`: its commands reach the person's data through the released keys, and a consequential action
   * goes out at once only within the routine's allowances (commands spec, rule 155). For a run now, `routine.scopes` are the routine's: of
   * the scopes sub-intents granted the session, it reaches only those (client protocol, rule 134).
   */
  tool(
    runs: ToolArguments[0],
    work: ToolArguments[1],
    routine: {
      readonly id: string;
      readonly scopes?: readonly string[];
      readonly skills?: readonly string[];
      readonly look?: true;
      /** What a look routine's run read, recorded from its own tool steps (`look-reads.ts`): the run's context is wrapped by it. */
      readonly reads?: LookReads;
    },
    resumed?: ToolArguments[2],
  ): ReturnType<RunsHost<SyloContext>["tool"]>;
  /** Sends a frame to every connection that has had its sync. */
  send(frame: ServerFrame): void;
  serialize(task: () => Promise<void>): Promise<void>;
  /** A routine's run started or ended: presence follows. */
  changed(): void;
  wakeAt(at: number): void;
  now(): number;
  newId(): string;
  /** A routine's run ended, done, failed or stopped: not one its slice cut off, which carries on. `startedClean`: what `startedClean` said of it while it went. */
  ended?(runId: string, startedClean: boolean): void;
  /**
   * Whether the messages `seqs`, which a run is about to be told (`#seed`), hold nothing that a message to a contact counts as outside words (the commands spec, rule
   * 280): the run keeps the answer (`Run.cleanStart`), and nothing else reads it. A run is not known to have started clean when absent.
   */
  seedClean?(seqs: readonly number[]): Promise<boolean>;
  /**
   * The sticker desk, told of a run that ended `done` (never failed or stopped). It queues, and never fails or holds up the run; told while
   * the person holds no session, it waits for their next one.
   */
  saw?(seen: StickerSighting): void;
  /** Something failed that the person can't see. */
  failed(error: unknown): void;
  /**
   * The journal, told what an occurrence came to (client protocol, rule 316): a run that ended, or an occurrence that wasn't served and why.
   * It seals to the public key whenever no session's keys are held, so it asks for none. It queues, and never fails or holds up the run.
   */
  readonly journal?: {
    routineFired(routine: string, title: string | undefined, outcome: "done" | "failed" | "stopped"): void;
    routineSkipped(routine: string, title: string | undefined, code: string, detail?: string): void;
  };
}

type ToolArguments = Parameters<RunsHost<SyloContext>["tool"]>;

/** How a look run passed the boundary where the person's own changes are told, as `routine.ran` carries it: none for a run the person stopped. */
function settledMark(look: LookKind | undefined, ended: string, atEnd: boolean): { readonly settled?: "reply" | "end" } {
  return look !== undefined && ended !== "stopped" ? { settled: atEnd ? "end" : "reply" } : {};
}

/** Whether a run that ended passes the end pass (`RoutineRuns.#settleLook`): a look run with a report that the person did not stop and that reached no commit. */
export function passesEnd(look: LookKind | undefined, report: { readonly ended: string } | undefined, reached: boolean): boolean {
  return look !== undefined && report !== undefined && report.ended !== "stopped" && !reached;
}

/** The line that tells a run its page is a new date's first: the whole page is wanted, not the news of the last one. */
function firstPlanLine(date: string): string {
  const day = new Date(Date.parse(`${date}T12:00:00Z`));
  const part = (options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(day);
  return `This is the first plan for ${part({ weekday: "long" })} ${part({ day: "numeric" })} ${part({ month: "long" })}: write the whole page.`;
}

/** What a look routine's reply comes to (`RoutineRuns.#composed`). */
interface Composed {
  text: string | undefined;
  kept: readonly RaisedItem[];
  told: readonly SourceTold[];
  paged?: string;
  /** The run's own local date, which every source it told is stamped with. */
  day?: string;
  read?: ReadonlyMap<string, number>;
  /** Heads-up: what code decided to show and what waits, for the state and the push. */
  headsUp?: HeadsUpDecided;
}

/** How a look routine's reply is read: as a page (the Morning plan's) or a list of items, and in which zone its dates are the person's today. */
interface LookKind {
  readonly page: boolean;
  /** The brief the page is, by the routine's slot (the Morning plan's day, the Weekly brief's week, the Monthly brief's month). */
  readonly period?: BriefPeriod | undefined;
  readonly zone: string;
  /** What the run read, which an entry's sources are checked against (`composeLook`). */
  readonly reads: LookReads;
  /** The person's own name and their Sylo's: names an entry may use though no source holds them. */
  readonly names: readonly string[];
  /** Heads-up only: the to-dos and reminders falling due before the next run, which code makes items of (`dueCandidate`). */
  readonly headsUp?: { readonly due: Candidate[] };
}

/** The routine being served now, and its run's own runs, to stop it. */
interface Serving {
  readonly routine: string;
  runs: Runs<SyloContext> | undefined;
  runId: string | undefined;
}

export class RoutineRuns {
  readonly #host: RoutineRunsHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  #serving: Serving | undefined;
  /** The app functions of the routines being served right now, each under the keys its occurrence's release opened (or the session's, for a run now). */
  readonly #servedApps = new Map<string, { readonly id: string; readonly run: string }>();
  /** What the look run being served read, held in memory for the occurrence alone (it is the person's mail and notes in the clear), and replaced when another occurrence starts. */
  readonly #reads = new OccurrenceReads();
  #driving: Promise<void> | undefined;
  /** The occurrences the person said yes to in this activation, by routine and time: a retry within the window asks again of no one. */
  readonly #confirmed = new Set<string>();
  /** The routines a chat turn's `sylo schedule run` started or found running, by turn: memory only, the newest `TURNS_KEPT` turns (`started`, `records`). */
  readonly #startedIn = new Map<string, Set<string>>();

  constructor(host: RoutineRunsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    addColumns(this.#sql);
  }

  /**
   * The routine and the time of the scheduled occurrence that `runId` serves: a routine's occurrence is their own say for its day (they signed the routine and its
   * schedule), content-free and read from storage, so a restart keeps it. None for a run no routine started, one whose occurrence is over, and a run now: a tap on Run
   * now and the model's `sylo schedule run` are not the schedule, and are held like any task.
   */
  occurrenceOf(runId: string): { readonly routine: string; readonly due: number } | undefined {
    const [row] = this.#sql.exec("SELECT routine, occurrence FROM routine_runs WHERE run_id = ? AND kind = 'due'", runId).toArray();
    return row === undefined ? undefined : { routine: String(row.routine), due: Number(row.occurrence) };
  }

  /** An occurrence is being served: keys are held for it, and the object stays awake. */
  get busy(): boolean {
    return this.#serving !== undefined;
  }

  /**
   * The desk found `occurrence` due (key release spec, rule 47): it waits here to be served until `until`. A later occurrence takes an earlier
   * one's place, whose window has ended, so a missed occurrence is never caught up.
   */
  queue(routine: string, occurrence: number, until: number): void {
    const [held] = this.#sql.exec("SELECT occurrence, kind, status, reserved FROM routine_runs WHERE routine = ?", routine).toArray();
    if (held !== undefined && Number(held.occurrence) === occurrence) {
      return;
    }
    // One run of a routine at a time: an occurrence due while a run now of it waits or runs is skipped, as a missed one is (rule 134).
    if (held?.kind === "now") {
      this.#log("routine.missed", { reason: "running_now" });
      return;
    }
    // One that waited and never began (its computer away, or no yes yet) is skipped for good, and the person told so (key release spec, rule 67).
    if (held !== undefined && held.status === null) {
      this.#log("routine.unrun", { code: "too_late" });
      this.#host.journal?.routineSkipped(routine, this.#titleOf(routine), "too_late");
    }
    this.#host.storage.transactionSync(() => {
      this.#bookDropped(held);
      this.#sql.exec("DELETE FROM routine_logs WHERE routine = ?", routine);
      this.#sql.exec(
        "INSERT OR REPLACE INTO routine_runs (routine, occurrence, until, retry_at, tries) VALUES (?, ?, ?, ?, 0)",
        routine,
        occurrence,
        until,
        this.#host.now(),
      );
    });
    this.wake();
  }

  /** Sets the alarm for the earliest occurrence that waits: after a restart too, so one cut off is asked for again within its window. */
  wake(): void {
    const next = this.#sql.exec("SELECT min(retry_at) AS next FROM routine_runs").one().next;
    if (typeof next === "number") {
      this.#host.wakeAt(next);
    }
  }

  /**
   * A device asks to run `routine` now (client protocol, rules 132 to 135): refused with the first of rule 133's codes that applies, or kept to
   * be served at once, under the session's keys, with no redemption and nothing of the routine's schedule changed. A run now is held to the day's
   * ceiling an occurrence is (`#daySpent`), so a button's repeat taps cost what scheduled runs do and no more.
   */
  runNow(routine: string, _from: "device" | "model" | "person" = "device"): RunNowAnswer {
    const host = this.#host;
    const kept = host.desk.forRun(routine);
    const refused = (code: string): RunNowAnswer => {
      this.#log("routine.run_now_refused", { code });
      return { outcome: "refused", code };
    };
    if (kept === undefined || host.desk.isCancelled(kept)) {
      return refused("unknown_routine");
    }
    if (kept.state === "stopping") {
      return refused("stopping");
    }
    if (this.#serving?.routine === routine || this.#waiting("routine = ?", routine).length > 0) {
      return refused("running");
    }
    if (!host.keys.unlocked || !host.keys.holds("core")) {
      return refused("locked");
    }
    if (host.backend === undefined || host.model() === undefined || this.#daySpent(routine)) {
      return refused("unavailable");
    }
    const now = host.now();
    host.storage.kv.put(`${NOW_FROM_PREFIX}${routine}`, this.#lastSaid(routine));
    this.#sql.exec(
      "INSERT INTO routine_runs (routine, occurrence, until, retry_at, tries, kind, reserved) VALUES (?, ?, ?, ?, 0, 'now', ?)",
      routine,
      now,
      now + RUN_NOW_MS,
      now,
      limitsOf(kept).maxCostUsd,
    );
    this.#log("routine.run_now", {});
    this.wake();
    return { outcome: "started" };
  }

  /** Whether the day or the Sparks keep a run of `routine` from starting: what `#skip` asks of an occurrence's first try, so a run now is no way round them. */
  #daySpent(routine: string): boolean {
    const host = this.#host;
    if (host.weekLimited?.() === true && host.ownHealthy?.() !== true) {
      return true;
    }
    return this.#overDay({ routine }) || host.dayLimited?.() === true;
  }

  /**
   * A chat turn's `sylo schedule run` for `routine` came back `started` or `already running`: the turn's records say so (`records`). Memory only.
   */
  started(turnId: string, routine: string): void {
    const held = this.#startedIn.get(turnId) ?? new Set<string>();
    held.add(routine);
    this.#startedIn.delete(turnId);
    this.#startedIn.set(turnId, held);
    for (const old of [...this.#startedIn.keys()].slice(0, Math.max(0, this.#startedIn.size - TURNS_KEPT))) {
      this.#startedIn.delete(old);
    }
  }

  /** When the last run of `routine` ended, once one has: the record of a run now or a scheduled one, whichever ended later. */
  lastEnd(routine: string): number | undefined {
    const host = this.#host;
    const times = [LAST_END_PREFIX, RAN_NOW_PREFIX]
      .map((prefix) => host.storage.kv.get(`${prefix}${routine}`))
      .filter((at): at is number => typeof at === "number" && Number.isSafeInteger(at) && at > 0);
    return times.length === 0 ? undefined : Math.max(...times);
  }

  /**
   * What the records hold of each routine the person has, one line each, for the chat turn `turnId` whether a run of it is going, when its last run
   * ended, and whether this turn started one. The line holds the title the person set, times and states, nothing a routine read or said. The claim check of a reply that names the
   * routine beside a run word reads it (`AgentRunOptions.routineRecords`), so no reply says a routine ran, is running or started that the records do not show.
   */
  records(turnId: string): readonly RoutineRecord[] {
    const host = this.#host;
    const listed = host.desk.listFrame();
    if (listed.type !== "routines") {
      return [];
    }
    const now = host.now();
    const mine = this.#startedIn.get(turnId);
    return listed.routines.flatMap((routine) => {
      const title = routine.title?.trim();
      if (title === undefined || title === "" || routine.state === "stopping") {
        return [];
      }
      const startedHere = mine?.has(routine.routine) === true;
      const running = this.#serving?.routine === routine.routine || this.#waiting("routine = ?", routine.routine).length > 0;
      const ended = this.lastEnd(routine.routine);
      const line = routineRecordLine(title, {
        running,
        startedHere,
        ...(ended === undefined ? {} : { ended: endedWords({ at: ended, tz: routine.schedule.tz, now, zone: host.zone?.() }) }),
      });
      return [{ id: routine.routine, title, line, started: startedHere }];
    });
  }

  /** A run ended, for the record of when a routine last ran: the time alone. */
  #markEnd(routine: string, ended: string): void {
    if ((RAN_ENDS as readonly string[]).includes(ended)) {
      this.#host.storage.kv.put(`${LAST_END_PREFIX}${routine}`, this.#host.now());
    }
  }

  /** The newest message of `routine`'s that its runs said and the main thread holds, as its seq; 0 before any. */
  #lastSaid(routine: string): number {
    return saidOf(this.#host.storage.kv.get(`${SAID_PREFIX}${routine}`)).at(-1) ?? 0;
  }

  /** The inbox switch went off: a look routine that is running stops where it is, so nothing is told after the person turned it off. */
  stopWatch(): void {
    const routine = this.#serving?.routine;
    if (routine !== undefined && this.#host.desk.forRun(routine)?.look === true) {
      this.#stopRun(routine);
    }
  }

  /** A routine was forgotten, for a cancel: what waited for it goes, and a run of it stops. */
  forget(routine: string): void {
    this.#host.storage.kv.delete(`${SAID_PREFIX}${routine}`);
    this.#host.storage.kv.delete(`${RAN_NOW_PREFIX}${routine}`);
    this.#host.storage.kv.delete(`${LAST_END_PREFIX}${routine}`);
    forgetDiagnostic(this.#host.storage.kv, routine);
    this.#clear(routine);
    this.#stopRun(routine);
  }

  /** Reads the per-person object's storage start and receipt chain head for `routines` (rule 37). Returns at once. */
  refreshReleases(): void {
    const refresh = async (): Promise<void> => {
      const state = await this.#host.state();
      if (state !== undefined) {
        await this.#host.serialize(async () => this.#host.desk.setReleases(state));
      }
    };
    refresh().catch((error: unknown) => this.#host.failed(error));
  }

  /**
   * The alarm: serves each occurrence whose time to ask has come, one routine at a time, so a run holds no other routine's keys. Resolves once
   * each is served, waits to be asked again, or yields its run to the next alarm, before `endsAt`; never rejects.
   */
  drive(endsAt: number): Promise<void> {
    this.#driving ??= this.#serveDue(endsAt).finally(() => {
      this.#driving = undefined;
    });
    return this.#driving;
  }

  async #serveDue(endsAt: number): Promise<void> {
    const away = (): boolean => this.#host.away?.() === true;
    const due = away() ? [] : this.#waiting("retry_at <= ?", this.#host.now());
    for (const waiting of due) {
      if (this.#host.now() >= endsAt || away()) {
        break;
      }
      try {
        await this.#serve(waiting, endsAt);
      } catch (error) {
        this.#log("routine.unrun", { code: "failed", error: errorName(error) });
        this.#host.failed(error);
        await this.#edgeFailed(waiting, "threw", errorName(error));
      }
    }
    // Away, the alarm isn't asked again for what waits, as it would come at once and find the same: the alarm that comes once the place is back serves it.
    if (!away()) {
      this.wake();
    }
  }

  /** One occurrence: the checks before asking, the redemption, then a release taken, or what a refusal says. */
  async #serve(waiting: Waiting, endsAt: number): Promise<void> {
    const host = this.#host;
    const routine = host.desk.forRun(waiting.routine);
    if (routine === undefined) {
      if (waiting.kind === "now") {
        this.#clearNow(waiting.routine, "cancelled");
      } else {
        this.#clear(waiting.routine);
      }
      return;
    }
    if (waiting.kind === "now") {
      await this.#serveNow(waiting, routine, endsAt);
      return;
    }
    if (!(await this.#mayAsk(waiting, routine))) {
      return;
    }
    // The watch only reads, and never asks the person's yes at any level (rule 897).
    if (!(await this.#mayStart(waiting, endsAt, routine.look))) {
      return;
    }
    const current = await this.#stillServed(waiting);
    if (current === undefined) {
      return;
    }
    const parent = current.intentId === current.rootId ? undefined : current.root;
    const intent = { intent: current.intent, ...(parent === undefined ? {} : { parent }) };
    // Your Sylo asks only under an intent that verifies in the background role, as the Worker checks it (crypto objects spec, rule 70).
    const verified = await host.keys.verifyBackground({ ...intent, cancelled: host.desk.cancelled() }, host.heads);
    if (!verified.ok && verified.code === "no_chain") {
      this.#retry(waiting, "no_chain");
      return;
    }
    if (!verified.ok) {
      await this.#refused(waiting, "intent_refused", verified.code);
      return;
    }
    if (waiting.releasedRoot !== undefined) {
      // An occurrence released before and asked for again: a new activation, whose release counts against the Worker's four for the occurrence (key release spec, rule 15).
      this.#log("routine.reasked", {
        tries: waiting.tries,
        begun: waiting.status !== undefined,
        minutes: Math.max(0, Math.floor((host.now() - waiting.occurrence) / 60_000)),
      });
    }
    // Registered before the ask: a registration that fails costs no release.
    if (!(await host.desk.registered(routine.routine))) {
      await this.#edgeFailed(waiting, "unregistered");
      return;
    }
    const redeemed = await host.redeem({ ...intent, activation: host.keys.activationKeyObject, occurrence: waiting.occurrence });
    await this.#redeemed(waiting, routine, current.rootId, intent, redeemed, endsAt);
  }

  /** What a redemption came to: asked again, a refusal, or a release taken. */
  async #redeemed(
    waiting: Waiting,
    routine: RoutineToRun,
    rootId: string,
    intent: { readonly intent: Uint8Array; readonly parent?: Uint8Array },
    redeemed: Redeemed,
    endsAt: number,
  ): Promise<void> {
    if (redeemed.kind === "unanswered") {
      this.#retry(waiting, "unanswered");
    } else if (redeemed.kind === "refused" && redeemed.code === "not_due") {
      this.#askAt(waiting, waiting.occurrence);
    } else if (redeemed.kind === "refused" && redeemed.code === "budget_exhausted" && waiting.releasedRoot === rootId) {
      // The Worker knew this occurrence under this root, so its only budget refusal is the occurrence's own four releases (rule 30, step 6): the root is not spent.
      await this.#unrun(waiting.routine, "occurrence_spent");
    } else if (redeemed.kind === "refused") {
      await this.#refused(waiting, redeemed.code, redeemed.detail);
    } else if (this.#host.away?.() === true) {
      // Answered once the computer went to sleep: let go of unopened, and asked for again as it wakes, which the keeper answers with the receipt it kept.
      this.#log("routine.waits", { reason: "away" });
      this.#markReleased(waiting, rootId);
    } else {
      this.#markReleased(waiting, rootId);
      await this.#take(
        waiting,
        routine,
        { ...intent, receipt: redeemed.receipt, release: redeemed.release, retry: redeemed.retry, logged: redeemed.logged },
        endsAt,
      );
    }
  }

  /**
   * A run now (client protocol, rules 134 and 135): under the session's keys while they're held, never a release; waiting for them, within the
   * hour, once they went; dropped once the routine stops or its hour is up.
   */
  async #serveNow(waiting: Waiting, routine: RoutineToRun, endsAt: number): Promise<void> {
    const host = this.#host;
    if (waiting.status !== undefined && ENDED.includes(waiting.status)) {
      this.#clearNow(waiting.routine, waiting.status);
      return;
    }
    if (routine.state === "stopping" || host.desk.isCancelled(routine)) {
      this.#clearNow(waiting.routine, routine.state === "stopping" ? "stopping" : "cancelled");
      return;
    }
    if (host.now() >= waiting.until) {
      this.#clearNow(waiting.routine, "too_late");
      return;
    }
    if (!host.keys.unlocked || !host.keys.holds("core") || host.model() === undefined) {
      this.#retry(waiting, "unanswered");
      return;
    }
    const app = host.appRun === undefined ? undefined : host.desk.appOf(waiting.routine);
    await (app === undefined ? this.#run(waiting, endsAt, routine.scopes, routine.skills) : this.#runApp(waiting, app));
  }

  /**
   * Whether the occurrence may be asked for now: its run didn't end before a restart let it be settled, nothing keeps it from being served
   * here, and no record of this Sylo's names the routine or its intents (rule 51).
   */
  async #mayAsk(waiting: Waiting, routine: RoutineToRun): Promise<boolean> {
    const host = this.#host;
    if (waiting.status !== undefined && ENDED.includes(waiting.status)) {
      await this.#settled(waiting.routine, waiting.status);
      return false;
    }
    const skip = this.#skip(waiting, routine);
    if (skip !== undefined) {
      await this.#unrun(waiting.routine, skip);
      return false;
    }
    if (host.desk.isCancelled(routine)) {
      // The routine is forgotten, or with only its newest renewal cancelled, asked for again under its root.
      await host.serialize(async () => host.desk.forgetCancelled());
      if (host.desk.forRun(waiting.routine) === undefined) {
        this.#clear(waiting.routine);
      } else {
        this.#askAt(waiting, host.now());
      }
      return false;
    }
    return true;
  }

  /**
   * Whether the person lets the occurrence start (commands spec, rule 75), asked before anything is redeemed, once: one already started,
   * as one a restart cut off, carries on without asking, and so does one confirmed in this activation. A no, or no answer before the
   * window or the slice ends, and it isn't run, as a missed one isn't caught up.
   */
  async #mayStart(waiting: Waiting, endsAt: number, look: boolean): Promise<boolean> {
    const occurrence = `${waiting.routine} ${waiting.occurrence}`;
    if (look || waiting.status !== undefined || this.#confirmed.has(occurrence)) {
      return true;
    }
    const start = await this.#host.mayStart(waiting.routine, Math.min(waiting.until, endsAt));
    if (start === "go") {
      this.#confirmed.add(occurrence);
      return true;
    }
    // A card withdrawn because the routine was paused, stopped or forgotten meanwhile (rule 230) ends the occurrence as that.
    if (start === "closed" && (await this.#stillServed(waiting)) === undefined) {
      return false;
    }
    await this.#unrun(waiting.routine, start === "declined" ? "declined" : "unconfirmed");
    return false;
  }

  /**
   * The routine as it is once the person let the occurrence start, which may be minutes after it was first read: a confirm card waits up to
   * three for its yes. A routine paused or stopping meanwhile is asked for no occurrence (client protocol, rules 115 and 117), one forgotten
   * goes with what waited for it, and one renewed meanwhile is asked for under its newest intent. Undefined when it isn't served.
   */
  async #stillServed(waiting: Waiting): Promise<RoutineToRun | undefined> {
    const routine = this.#host.desk.forRun(waiting.routine);
    if (routine === undefined) {
      this.#clear(waiting.routine);
      return undefined;
    }
    if (routine.state !== "active") {
      await this.#unrun(waiting.routine, routine.state);
      return undefined;
    }
    return routine;
  }

  /** Why the occurrence can't be served at all, whatever the day holds: past its window, the routine's state, no Worker, key set, backend or model, or a down own model. */
  #unfit(waiting: Waiting, routine: RoutineToRun): string | undefined {
    const host = this.#host;
    if (host.now() >= waiting.until) {
      return "too_late";
    }
    if (routine.state !== "active") {
      return routine.state;
    }
    if (!host.bound) {
      return "no_binding";
    }
    if (host.keySet === undefined) {
      return "no_key_set";
    }
    if (host.backend === undefined) {
      return "no_backend";
    }
    if (host.model() === undefined) {
      return "no_model";
    }
    return host.ownDown?.();
  }

  /**
   * Why an occurrence can't be served at all here: past its window, a routine paused or stopping, no Worker, key set, backend or model, or a
   * day spent, the routines' share of it or the account's whole.
   */
  #skip(waiting: Waiting, routine: RoutineToRun): string | undefined {
    const unfit = this.#unfit(waiting, routine);
    if (unfit !== undefined) {
      return unfit;
    }
    const host = this.#host;
    // Asked of an occurrence's first try only, before anything is redeemed: a refusal costs no release and no Unlock Log entry, and one let
    // through is not refused on a retry once the Worker may have released for it. A run already begun carries on to its end.
    if (waiting.status !== undefined || waiting.tries > 0) {
      return undefined;
    }
    if (host.weekLimited?.() === true && host.ownHealthy?.() !== true) {
      return "sparks_out";
    }
    if (this.#overDay(waiting) || host.dayLimited?.() === true) {
      return "day_limit";
    }
    this.#reserve(waiting, limitsOf(routine).maxCostUsd);
    return undefined;
  }

  /**
   * Whether the day's ceiling keeps the occurrence from starting. What the occurrences let through and the runs begun hold back counts, so
   * several that wait on the Worker, or on the person, cannot all pass it together.
   */
  #overDay(waiting: { readonly routine: string }): boolean {
    const now = this.#host.now();
    const day = rolled(this.#day(), now);
    const [flight] = this.#sql
      .exec("SELECT coalesce(sum(reserved), 0) AS usd, count(*) AS calls FROM routine_runs WHERE reserved > 0 AND routine <> ?", waiting.routine)
      .toArray();
    return !canSpend({ day: day.day, usd: day.usd + Number(flight?.usd ?? 0), calls: day.calls + Number(flight?.calls ?? 0) }, ROUTINE_DAY_CEILING, now);
  }

  /** What the routines' runs spent in the day (UTC) so far. */
  #day(): Ledger {
    return readLedger(this.#host.storage.kv.get(DAY_KEY)) ?? emptyLedger(this.#host.now());
  }

  /** A run ended: it and what it cost count toward the day, runs of occurrences and runs now alike. */
  #book(costUsd: number): void {
    const ledger = this.#day();
    this.#host.storage.kv.put(DAY_KEY, spend(ledger, costUsd, 1, this.#host.now()));
  }

  /**
   * A row is dropped: a run that began and never reported its end (its window closed, it failed every time, it was forgotten) counts as a whole
   * run's most, as a cost that is no number does. An occurrence that only waited, refused before any run began, spent nothing and counts none.
   */
  #bookDropped(row: Record<string, SqlStorageValue> | undefined): void {
    if (row !== undefined && row.status !== null && Number(row.reserved) !== 0) {
      // The sign is an older layout's (a check-in's was kept negative): its amount is what counts.
      this.#book(Math.abs(Number(row.reserved)));
    }
  }

  /**
   * An occurrence is let through, or its run begins: it holds a whole run's most (`usd`, its own limit) back of the day until it ends (kept in its row, so a
   * restart keeps it).
   */
  #reserve(waiting: Waiting, usd: number): void {
    this.#sql.exec("UPDATE routine_runs SET reserved = ? WHERE routine = ? AND occurrence = ?", usd, waiting.routine, waiting.occurrence);
  }

  /**
   * A run ended with `report`: its reservation is replaced by what it cost, or by the most a run may when that is no number. A row dropped
   * while its run worked (the routine forgotten, for a cancel) was booked as it went, at a whole run's most: its end books nothing more.
   */
  #settleCost(waiting: Waiting, costUsd: number): void {
    const [row] = this.#sql
      .exec("SELECT reserved FROM routine_runs WHERE routine = ? AND occurrence = ? AND reserved <> 0", waiting.routine, waiting.occurrence)
      .toArray();
    if (row === undefined) {
      return;
    }
    this.#sql.exec("UPDATE routine_runs SET reserved = 0 WHERE routine = ? AND occurrence = ?", waiting.routine, waiting.occurrence);
    this.#book(Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : Math.abs(Number(row.reserved)));
  }

  /**
   * A release: checked (crypto objects spec, rule 86), its receipt appended to the Unlock Log before anything is opened with its keys (key
   * release spec, rule 48), then the run, and the keys dropped however it ends. A release whose entry the backend didn't take is dropped and
   * asked for again, which the Worker answers with the kept receipt (rule 33).
   */
  async #take(
    waiting: Waiting,
    routine: RoutineToRun,
    released: {
      readonly intent: Uint8Array;
      readonly parent?: Uint8Array;
      readonly receipt: Uint8Array;
      readonly release: Uint8Array;
      readonly retry: boolean;
      /** Whether the Worker put the receipt in the Unlock Log before it answered (key release spec, rule 31). */
      readonly logged: boolean;
    },
    endsAt: number,
  ): Promise<void> {
    const host = this.#host;
    const keySet = host.keySet;
    if (keySet === undefined) {
      return;
    }
    const { logged: loggedByWorker, ...toOpen } = released;
    const opened = host.keys.openRelease({ ...toOpen, keySet });
    if (!opened.ok) {
      this.#log("routine.release_refused", { code: opened.code });
      await this.#unrun(waiting.routine, "release_refused");
      return;
    }
    this.#log("routine.released", { retry: released.retry, seq: opened.seq });
    try {
      // At home the keeper logged the release before it answered (key release spec, rules 63 and 67), and so did a Worker that says so (rule 31): it opens at once.
      if (!(await host.desk.registered(routine.routine))) {
        await this.#edgeFailed(waiting, "unregistered");
        return;
      }
      const logged = keySet === HOME_RECEIPTS || loggedByWorker || (await this.#logged(waiting.routine, opened));
      if (!logged) {
        await this.#edgeFailed(waiting, "unlogged");
        return;
      }
      const head = { seq: opened.seq, id: encodeBase64url(opened.receiptId) };
      await host.serialize(async () => host.desk.receiptTaken(head));
      this.refreshReleases();
      const app = host.appRun === undefined ? undefined : host.desk.appOf(waiting.routine);
      await (app === undefined ? this.#run(waiting, endsAt, undefined, routine.skills) : this.#runApp(waiting, app));
    } finally {
      host.keys.dropRelease(opened.live);
    }
  }

  /** The occurrence was released under `rootId`: kept, so a later `budget_exhausted` for it is told from a spent root. */
  #markReleased(waiting: Waiting, rootId: string): void {
    this.#sql.exec("UPDATE routine_runs SET released_root = ? WHERE routine = ? AND occurrence = ?", rootId, waiting.routine, waiting.occurrence);
  }

  /** The release's `release` entry in the Unlock Log (backend API spec, rules 68 and 76): kept here until taken, and sent byte for byte again. */
  async #logged(routine: string, opened: OpenedRelease): Promise<boolean> {
    const host = this.#host;
    const receipt = encodeBase64url(opened.receiptId);
    let [row] = this.#sql.exec("SELECT body, logged FROM routine_logs WHERE receipt = ?", receipt).toArray();
    if (row === undefined) {
      const sealed = host.keys.sealReleaseEntry(opened.live.receipt ?? new Uint8Array());
      if (!sealed.ok) {
        this.#log("routine.unlogged", { code: sealed.code });
        return false;
      }
      const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
      const body = encoder.encode(JSON.stringify({ id, envelope: encodeBase64url(sealed.envelope) }));
      this.#sql.exec("INSERT INTO routine_logs (receipt, routine, body) VALUES (?, ?, ?)", receipt, routine, buffer(body));
      row = { body: buffer(body), logged: 0 };
    }
    if (row.logged === 1) {
      return true;
    }
    const answer = await host.backend?.appendLog(opened.live, blob(row.body));
    if (answer?.ok !== true) {
      this.#log("routine.unlogged", { code: answer?.ok === false ? answer.code : "no_backend" });
      return false;
    }
    this.#sql.exec("UPDATE routine_logs SET logged = 1 WHERE receipt = ?", receipt);
    this.#log("routine.logged", {});
    return true;
  }

  /**
   * The routine's instructions as a background run under the released keys (key release spec, rule 49): a run of its own, the one this
   * occurrence started if a slice or a restart cut it off, which carries on from its checkpoint. What it finds is your Sylo's messages in the
   * main thread, sealed to the conversation's key or, without one, to its public key until a session comes.
   */
  async #run(waiting: Waiting, endsAt: number, scopes?: readonly string[], skills?: readonly string[]): Promise<void> {
    const host = this.#host;
    // A first daily update can fire before the app says its language: wait the short while the Feed does, so the run writes and draws in it.
    await host.languageAwaited?.();
    const kept = host.desk.forRun(waiting.routine);
    // A look routine (client protocol, rule 896) is a run like any other, with the look limits, its reply held whole and its failures silent.
    const look = kept?.look === true;
    const words = host.desk.wordsOf(waiting.routine);
    const { slot, drawn } = briefOf(kept, words);
    // A look routine's reply is a page when it is the Morning plan's, else a list of items; either way it is read as that input and nothing else.
    const page = drawn && isPageSlot(slot);
    const silenced = new Set<string>();
    // Whether this run said anything while no session of the person's was open: counted once at its end, however many messages its reply split into.
    const unread = new Set<string>();
    // The name the person gave your Sylo, sealed to `core` like the routine's words.
    const profile = await host.store.profile.get();
    // What the person set for what your Sylo keeps, sealed to `core` too, for the run's prompt: its commands are held to it as they write.
    const keeping = await host.store.keeping.get().then(promptKeeping, () => promptKeeping({ state: "unavailable", version: 0 }));
    // The person's brief, sealed to `core` too, for USER.md: a routine's run gets it as every turn and task does, and not the index of the
    // notes' subjects, which is for the conversation's turns. Read once for the run; one that can't be read leaves the slot to its seed.
    const brief = await host.store.brief.get().then(renderBrief, () => undefined);
    // The autonomy level too: its commands are held to it as each is checked, whatever the prompt said.
    const autonomy = await host.store.autonomy.get().then(
      (read) => promptAutonomy(read),
      () => promptAutonomy({ state: "unavailable", version: 0 }),
    );
    const store = new RoutineRunStore(this.#sql, host.keys, waiting.routine, waiting.occurrence);
    const reads = drawn ? this.#readsOf(`${waiting.routine}:${waiting.kind}:${waiting.occurrence}`) : undefined;
    let report: RunReport | undefined;
    const serving: Serving = { routine: waiting.routine, runs: undefined, runId: undefined };
    const runsOptions = runsOptionsOf(drawn);
    const lookKind = this.#lookKindOf(reads, { page, slot, tz: kept?.schedule.tz, name: syloNameOf(profile), personName: profile?.personName });
    if (await this.#endedQuiet(waiting, lookKind, reads)) {
      return;
    }
    // Whether a reply of this run reached its commit: a look run that ends without one still passes `#settleLook`, once.
    const gate = { reached: false };
    const runs = new Runs<SyloContext>(
      {
        transcript: this.#transcript(waiting.routine, lookKind, silenced, unread, gate),
        runs: store.runs,
        mail: NO_MAIL,
        checkpoints: store.checkpoints,
        syloName: () => syloNameOf(profile),
        syloLook: () => syloLookOf(profile),
        settings: () => personSettings(profile, host.desk.forRun(waiting.routine)?.schedule.tz, undefined, host.language?.()),
        keeping: () => keeping,
        home: async () => (brief === undefined ? undefined : { user: brief }),
        autonomy: () => autonomy,
        model: () => host.model(),
        dayLimited: () => host.dayLimited?.() === true,
        weekLimited: () => host.weekLimited?.() === true,
        committed: (message) => host.committed?.(message),
        tool: (_runs, work, resumed) =>
          host.tool(
            NO_RUNS,
            work,
            {
              id: waiting.routine,
              ...(scopes === undefined ? {} : { scopes }),
              ...(skills === undefined ? {} : { skills }),
              ...(look ? { look: true as const } : {}),
              ...(reads === undefined ? {} : { reads }),
            },
            resumed,
          ),
        // Run frames would list a task no sync shows; the person sees the routine's messages, and presence while it works.
        // A look routine's reply is held whole and its fences are drawn at commit, so its deltas (a fence's raw input among them) are not sent: the message is.
        send: (frame) => {
          if (frame.type === "message" ? !(frame.from === "sylo" && silenced.has(frame.messageId)) : frame.type === "delta" && !drawn) {
            host.send(frame);
          }
        },
        serialize: (task) => host.serialize(task),
        changed: () => host.changed(),
        requeued: () => undefined,
        now: () => host.now(),
        newId: () => host.newId(),
        driveAt: () => undefined,
        driveNext: () => undefined,
        ended: (ended) => {
          report = ended;
        },
        failed: (error) => host.failed(error),
      },
      // A run with nothing worth saying writes nothing, so nothing is notified (the commands spec, rule 212).
      runsOptions,
    );
    serving.runs = runs;
    this.#serving = serving;
    host.changed();
    // A slice that ran out, or a drive that threw, carries on with what it read; a look run that ended leaves nothing of the person's mail and notes in memory, and a
    // run that is not a look touches none of it (a look run paused partway keeps its own).
    let finished = false;
    let settledAtEnd = false;
    try {
      host.named?.(syloNameOf(profile));
      await runs.load();
      serving.runId = await this.#begin(runs, waiting, words, kept?.schedule.tz ?? "UTC", look, drawn ? slot : undefined);
      await runs.drive({ endsAt, retryCount: 0 });
      finished = report !== undefined;
      // Every look run that ends passes the boundary where the person's own changes are told, whatever its model wrote or failed to write. A run the
      // person stopped, or one cut off by its slice, passes nothing.
      const ending: RunReport | undefined = report;
      settledAtEnd = await this.#settleLook(waiting.routine, lookKind, ending, gate, serving.runId, unread);
    } finally {
      if (finished) {
        this.#reads.end(reads);
      }
      if (unread.size > 0) {
        this.#countUnseen(waiting.routine);
      }
      this.#serving = undefined;
      host.named?.(undefined);
      host.changed();
    }
    if (report === undefined) {
      // Its slice ran out: the next alarm redeems again, a retry the Worker answers with the kept receipt, and carries on from the checkpoint.
      this.#askAt(waiting, host.now());
      return;
    }
    if (serving.runId !== undefined) {
      host.ended?.(serving.runId, report.cleanStart === true);
    }
    this.#log("routine.ran", {
      ended: report.ended,
      now: waiting.kind === "now",
      steps: report.steps,
      tool_calls: report.toolCalls,
      stop_reason: report.stopReason,
      messages: report.messages,
      // how a look run passed the boundary where its own changes are told: by a reply that committed, or by the end of the run
      ...settledMark(lookKind, report.ended, settledAtEnd),
      // what a look run read, by kind (counts alone): a silent or short run shows whether it looked
      ...readCounts(reads),
      cost_micro_usd: microUsd(report.usage.costUsd),
      cost_usd: report.usage.costUsd,
    });
    this.#settleCost(waiting, report.usage.costUsd);
    host.journal?.routineFired(waiting.routine, words.title, report.ended);
    noteOutcome(host.storage.kv, waiting.routine, report.ended === "done" ? "ran" : `ran_${report.ended}`, host.now());
    if (report.ended === "done") {
      host.saw?.({ fact: "routine_ran", ...(waiting.kind === "now" ? { now: true } : {}) });
    }
    if (waiting.kind === "now") {
      this.#clearNow(waiting.routine, report.ended);
      return;
    }
    await this.#settled(waiting.routine, report.ended);
  }

  /**
   * The occurrence of a pod app's routine: the app's function runs instead of the model, posts nothing to the conversation, and the keys drop at the end as for any run
   * (spec A.2.4). The map is set only here, inside `#take`'s released keys (or a run now's session), and it is what lets `AppRuns` start on a routine.
   */
  async #runApp(waiting: Waiting, app: { readonly id: string; readonly run: string }): Promise<void> {
    const host = this.#host;
    this.#servedApps.set(waiting.routine, app);
    let done = false;
    try {
      done = (await host.appRun?.(waiting.routine, app, AbortSignal.timeout(60_000))) === true;
    } catch (error) {
      host.failed(error);
    } finally {
      this.#servedApps.delete(waiting.routine);
    }
    this.#log("routine.ran", { ended: done ? "done" : "failed", now: waiting.kind === "now", app: 1 });
    if (waiting.kind === "now") {
      this.#clearNow(waiting.routine, done ? "done" : "failed");
      return;
    }
    await this.#settled(waiting.routine, done ? "done" : "failed");
  }

  /** The app function of `routine`'s occurrence being served now, or undefined: the one ground besides a connection that starts a run. */
  servedApp(routine: string): { readonly id: string; readonly run: string } | undefined {
    return this.#servedApps.get(routine);
  }

  /** Whether the run `runId` is going and was told nothing at its start that a message to a contact counts as outside words (`seedClean`). */
  startedClean(runId: string): boolean {
    return this.#serving?.runs?.startedClean(runId) === true;
  }

  /** The run this occurrence started, or the one a slice or a restart cut off, which carries on; a new one is told what its routine said lately (`#seed`). */
  async #begin(
    runs: Runs<SyloContext>,
    waiting: Waiting,
    words: { readonly title: string; readonly instructions: string },
    zone: string,
    look: boolean,
    slot?: DefaultSlot,
  ): Promise<string | undefined> {
    const live = runs.live();
    if (live.length > 0) {
      return live[0]?.runId;
    }
    this.#reserve(waiting, (look ? LOOK_RUN_LIMITS : ROUTINE_RUN_LIMITS).maxCostUsd);
    const seed = await this.#seed(waiting.routine, zone, look || slot !== undefined, slot);
    const brief = `${words.instructions}\n\n${seed.text}`;
    const clean = (await this.#host.seedClean?.(seed.seqs).catch(() => false)) === true;
    // The routine's firing is the work's source (client protocol, rule 1029): your Sylo started it on the person's signed schedule.
    const source = routineSource(waiting.routine);
    const started = await runs
      .conversation({ source: () => source, cleanStart: () => clean })
      .start({ title: words.title, brief }, new AbortController().signal, undefined);
    return started.id;
  }

  /**
   * A run now is over: it leaves the routine as it was, its schedule, what it waits on and its last occurrence's outcome (rule 134). The devices that speak
   * `routine_run_end` are told how it ended and whether it said anything: the id, a word and a flag, no text (a look run that found nothing wrote nothing).
   */
  #clearNow(routine: string, ended: string): void {
    const from = this.#host.storage.kv.get(`${NOW_FROM_PREFIX}${routine}`);
    const said = typeof from === "number" && this.#lastSaid(routine) > from;
    this.#log("routine.run_now_ended", { ended, said });
    this.#markEnd(routine, ended);
    // A run now takes no release and so leaves no receipt: its end is marked by a time alone, which the routine's list carries as `ranNow` (capability `routine_ran_now`).
    const marked = ended === "done";
    if (marked) {
      this.#host.storage.kv.put(`${RAN_NOW_PREFIX}${routine}`, this.#host.now());
    }
    this.#clear(routine);
    if (marked) {
      this.#host.desk.refresh();
    }
    this.#host.send({ type: "routine_run_end", routine, ended: endOf(ended), said });
  }

  /**
   * The conversation the run writes to: authenticated while a key of the conversation is held, otherwise sealed to wait for one. A routine's messages are
   * told apart by their seqs, kept in the clear and content-free, the last few, so its next run can be told them (see `#seed`). A look routine's reply is read
   * as its one input and the message is what code writes from that (`#composed`); a reply that comes to no message commits nothing, as a lone period does.
   */
  #transcript(routine: string, look: LookKind | undefined, silenced: Set<string>, unread: Set<string>, gate: { reached: boolean }): TranscriptStore {
    const { store } = this.#host;
    return {
      admit: (message, at, toRun) => store.transcript.admit(message, at, toRun),
      record: (message, at) => store.transcript.record(message, at),
      commit: async (message: SyloMessage, at: number) => {
        gate.reached = true;
        const shown = await this.#composed(message.text, look);
        if (shown.text === undefined) {
          silenced.add(message.messageId);
          return { message: { ...message, seq: 0, at }, created: false };
        }
        const text = shown.text === message.text ? message : { ...message, text: shown.text };
        return this.#store(routine, quieted(text, shown), at, shown, unread);
      },
      acked: (clientMessageId) => store.transcript.acked(clientMessageId),
      latestSeq: () => store.transcript.latestSeq(),
      exists: (seqs) => store.transcript.exists(seqs),
      latest: (afterSeq, limit) => store.transcript.latest(afterSeq, limit),
      heads: (afterSeq, limit) => store.transcript.heads(afterSeq, limit),
      between: (fromAt, beforeAt, limit) => store.transcript.between(fromAt, beforeAt, limit),
      bySeqs: (seqs) => store.transcript.bySeqs(seqs),
      byId: (id) => store.transcript.byId(id),
      around: (seq, thread, before, after) => store.transcript.around(seq, thread, before, after),
      newest: (thread, count) => store.transcript.newest(thread, count),
      older: (beforeSeq, limit) => store.transcript.older(beforeSeq, limit),
      erase: (thread, at) => store.transcript.erase(thread, at),
      erasures: (afterSeq) => store.transcript.erasures(afterSeq),
      deleteMessage: (seq, at) => store.transcript.deleteMessage(seq, at),
      deletions: (afterSeq) => store.transcript.deletions(afterSeq),
    };
  }

  /** Commits what a look routine's run says, keeps its marks and the record of what it told: the one path a reply's commit and the end of a run share. */
  async #store(routine: string, message: SyloMessage, at: number, shown: Composed, unread: Set<string>): Promise<Stored<SyloMessage>> {
    const { store, keys } = this.#host;
    const stored = keys.holds("conversation") ? await store.transcript.commit(message, at) : store.commitWaiting(message, at);
    if (message.thread === undefined && stored.created) {
      this.#keepSaid(routine, stored.message.seq, unread);
      this.#keepRaised(shown.kept, shown.told, stored.message.seq, at, shown.paged, shown.day);
      this.#ownTold(shown.told, shown.read);
      if (shown.headsUp !== undefined) {
        this.#headsUpSent(stored.message.seq, at, shown.headsUp);
      }
    }
    this.#host.offered?.(stored.message);
    return stored;
  }

  /**
   * The end of a look run whose model committed no reply (it wrote nothing, a lone period the loop dropped, or words the loop held): the person's own changes are
   * told all the same, by code's words alone, through the same composing and the same commit as a reply's. Counts only are logged.
   */
  async #settleLook(
    routine: string,
    look: LookKind | undefined,
    report: RunReport | undefined,
    gate: { readonly reached: boolean },
    runId: string | undefined,
    unread: Set<string>,
  ): Promise<boolean> {
    // A run the person stopped, one that already committed a reply passes nothing here.
    if (!passesEnd(look, report, gate.reached)) {
      return false;
    }
    const host = this.#host;
    let count = 0;
    try {
      const shown = await this.#composed("", look, true);
      const text = shown.text;
      if (text !== undefined) {
        await host.serialize(async () => {
          const message: SyloMessage = { from: "sylo", messageId: host.newId(), text, ...(runId === undefined ? {} : { runId }) };
          const stored = await this.#store(routine, quieted(message, shown), host.now(), shown, unread);
          host.send({ type: "message", ...stored.message });
          host.committed?.(stored.message);
        });
        count = shown.told.length;
      }
    } catch (error) {
      host.failed(error);
    }
    this.#log("routine.look_end", { told: count });
    return true;
  }

  /**
   * What a look routine's reply comes to before it is committed: the message code writes from the one input it read, and nothing else of the reply, ever. Whether
   * an entry is shown is decided here, at the one seam, from the sources the run read and the ledger of what was told (`composeLook`). A reply that holds no readable
   * input is shown as nothing (`routine.look_unread`: counts only), and so is one whose every entry is held back (`routine.repeat_held`, with how many were held
   * and for which reason, counts alone). `text` is none for those; otherwise it is the whole of what is committed, and `kept` is what it raised.
   */
  async #composed(reply: string, look: LookKind | undefined, ended = false): Promise<Composed> {
    if (look === undefined) {
      return { text: reply, kept: [], told: [] };
    }
    const input = readLook(reply, look.page);
    // a reply with no readable input still gets the person's own news the reply left out, added by code (`composeLook`)
    if (input === undefined) {
      this.#unreadLogged(ended);
    }
    // The own changes are loaded first, and the ledger read after the last await before the gate: a run that was told a change meanwhile is seen here, so two
    // runs cannot both tell one change (`#keepRaised` merges into the ledger as it is then).
    const readAt = this.#host.now();
    const headsUp = this.#headsUpOptions(reply, look);
    const own = await this.#changed(look.reads);
    // The brief's weather is fetched by code for the place the run named, and never written by the model; with none the page is the plan as it was
    const brief = await this.#forecast(look);
    const ledger = this.#raised();
    const {
      text,
      kept,
      told: sources,
      held,
      why,
      paged,
      day,
      byCode,
      headsUp: headsUpDecided,
    } = composeLook(input, ledger, localNow(this.#host.now(), look.zone), look.reads, look.names, {
      changedIsNews: true,
      changed: own.map((source) => source.id),
      page: look.page,
      zone: look.zone,
      ...languageOption(this.#host.language?.()),
      ...(headsUp === undefined ? {} : { headsUp }),
      ...brief,
    });
    this.#afterComposed(text, kept.length, held, why, byCode, headsUpDecided);
    return {
      text,
      kept,
      told: sources,
      ...(paged === undefined ? {} : { paged }),
      ...(day === undefined ? {} : { day }),
      ...(headsUpDecided === undefined ? {} : { headsUp: headsUpDecided }),
      // A change recorded after this read is not one it told, whatever the message says of the thing: it stays.
      read: new Map(own.map((source) => [source.id, readAt])),
    };
  }

  /** A reply with no readable input is logged once. */
  #unreadLogged(ended: boolean): void {
    if (!ended) {
      this.#log("routine.look_unread", {});
    }
  }

  /** What a composed look leaves behind: a Heads-up that comes to no message still moves its state (what qualified waits for the next), and the logs. */
  #afterComposed(text: string | undefined, kept: number, held: number, why: object, byCode: boolean | undefined, decided: HeadsUpDecided | undefined): void {
    if (text === undefined && decided !== undefined) {
      this.#writeHeadsUp(afterQuiet(this.#headsUp(), this.#host.now(), decided.rest));
    }
    if (byCode === true) {
      this.#log("routine.page_by_code", { items: kept });
    }
    if (text === undefined) {
      this.#log("routine.repeat_held", { items: kept + held, held, ...why });
    }
  }

  /**
   * The ids of what the person filed or changed that no run has told: loaded by code as they are now and recorded as read, in the order they were made. A
   * load that fails is a run that tells none of them now, never a run that fails (they stay pending for the next).
   */
  async #changed(reads: LookReads): Promise<readonly Source[]> {
    try {
      const found = (await this.#host.ownChanged?.()) ?? [];
      for (const source of found) {
        reads.see(source);
      }
      // The cards the person saw are in the run's reads as such, though no change of theirs is pending for them: not `changed`, only marked.
      for (const source of (await this.#host.ownCarded?.()) ?? []) {
        reads.see(source);
      }
      // A to-do or reminder whose card the person has seen is not told (`mustInclude`), and is not kept to be: it is gone from the record now.
      this.#ownSeen(
        found.flatMap((source) =>
          source.carded === true && (source.kind === "todo" || source.kind === "reminder") ? [{ id: source.id, kind: source.kind, at: source.at ?? 0 }] : [],
        ),
      );
      return found;
    } catch {
      return [];
    }
  }

  /** Tells the host which own changes the person has already seen the card of, so it keeps none of them; never fails the run. */
  #ownSeen(entries: readonly { readonly id: string; readonly kind: "todo" | "reminder"; readonly at: number }[]): void {
    try {
      this.#host.ownTold?.(entries);
    } catch {
      // a record that keeps a change a while longer is old news at worst
    }
  }

  /** Tells the host which own changes the message just committed told, so it keeps none of them; never fails the run. */
  #ownTold(shown: readonly SourceTold[], read: ReadonlyMap<string, number> | undefined): void {
    if (read === undefined || this.#host.ownTold === undefined) {
      return;
    }
    const entries = shown.flatMap((source) => {
      const at = read.get(source.id);
      return at === undefined ? [] : [{ id: source.id, at }];
    });
    try {
      this.#host.ownTold(entries);
    } catch {
      // a record that keeps a told change a while longer is old news at worst
    }
  }

  /** What the run for this occurrence has read: a new record for another occurrence, the same for one a slice or a restart cut off and carries on. */
  #readsOf(key: string): LookReads {
    return this.#reads.of(key);
  }

  /** The seq of a message a routine just wrote, kept with the last few before it; and, with no session of the person's open to show it, its run is marked as unread. */
  #keepSaid(routine: string, seq: number, unread: Set<string>): void {
    const { kv } = this.#host.storage;
    kv.put(`${SAID_PREFIX}${routine}`, [...saidOf(kv.get(`${SAID_PREFIX}${routine}`)), seq].slice(-ROUTINE_SAID));
    if (this.#host.keys.session() === undefined) {
      unread.add(routine);
    }
  }

  /** A run that said something nobody was there to read is one more unseen, whatever the number of messages its reply was cut into at its blank lines. */
  #countUnseen(routine: string): void {
    this.#host.storage.kv.put(`${UNSEEN_PREFIX}${routine}`, this.#unseen(routine) + 1);
  }

  /** How many runs of `routine` said something since the person's last session, while none was open. */
  #unseen(routine: string): number {
    const count: unknown = this.#host.storage.kv.get(`${UNSEEN_PREFIX}${routine}`);
    return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
  }

  /** A session of the person's opened: what the routines said is there for them to read, so every routine runs again. */
  seen(): void {
    const { kv } = this.#host.storage;
    for (const [key] of [...kv.list({ prefix: UNSEEN_PREFIX })]) {
      kv.delete(key);
    }
  }

  /** The names a look's own words may carry besides what it read: the person's, the name they gave Sylo, and, for the plan, the place it is told they are in. */
  #screenNames(page: boolean, ...given: readonly (string | undefined)[]): string[] {
    return [...given, page ? this.#host.place?.()?.text : undefined].filter((each): each is string => typeof each === "string");
  }

  /**
   * What a run is told besides its words: its routine's own last eight messages in the main thread and what the person said back to them, and, for a look
   * routine, what the others told them today (`routineSeed`). Nothing else the main thread holds. A message that can't be opened is left out. `seqs`: every message
   * any of it is from, those that raised what the ledger tells it among them.
   */
  async #seed(routine: string, zone: string, look: boolean, held?: DefaultSlot): Promise<{ readonly text: string; readonly seqs: readonly number[] }> {
    const now = this.#host.now();
    const own = await routineMessages(withoutPaymentNumbers(this.#host.store.transcript), saidOf(this.#host.storage.kv.get(`${SAID_PREFIX}${routine}`))).catch(
      () => [],
    );
    // Only the Morning plan looks the weather up, so only its run is told where the person is: another look run is told nothing of it.
    const slot = this.#host.desk.forRun(routine)?.slot ?? held;
    const plan = look && slot === "plan";
    // the briefs are told where the person is too: their weather is looked up there
    const place = look && isPageSlot(slot) ? this.#host.place?.() : undefined;
    // how its page is drawn is Sylo's to say each run, not part of the words the person reads and changes
    const others = look ? await this.#othersToday(routine, zone, now) : [];
    const ledger = look ? await this.#answered(this.#raised()) : EMPTY_RAISED;
    const raised = look ? raisedBlock(ledger, zone, now, RAISED_TOKENS) : undefined;
    const seqs = [...new Set([...[...own, ...others].flatMap(({ seq }) => seq ?? []), ...ledger.items.flatMap((item) => item.seqs)])];
    const seed = routineSeed(
      own,
      others,
      zone,
      now,
      look,
      place,
      told(look, plan, briefPeriodOf(look, slot), this.#host.language?.(), look && slot === "headsup"),
      raised,
    );
    // A new date's first page: the date is the routine's own day, never the model's, and the last page may be minutes old in another zone.
    const today = localNow(now, zone).date;
    return { text: plan && ledger.paged !== today ? `${seed}\n\n${firstPlanLine(today)}` : seed, seqs };
  }

  /** The forecast for the brief of `look` (`briefForecast`). Never throws. */
  #forecast(look: LookKind): Promise<BriefDrawn> {
    return briefForecast(this.#host, look, this.#log);
  }

  /** What the Heads-up keeps between runs, opened; one that is not there or cannot be opened reads as empty and is written over at the next write. */
  #headsUp(): HeadsUpState {
    const sealed: unknown = this.#host.storage.kv.get(HEADS_UP_KEY);
    try {
      if (!(sealed instanceof ArrayBuffer || ArrayBuffer.isView(sealed))) {
        return EMPTY_HEADS_UP;
      }
      const bytes = sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : new Uint8Array(sealed.buffer, sealed.byteOffset, sealed.byteLength);
      const read: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(HEADS_UP_CONTEXT, bytes)));
      return typeof read === "object" && read !== null && (read as { v?: unknown }).v === 1 ? { ...EMPTY_HEADS_UP, ...(read as HeadsUpState) } : EMPTY_HEADS_UP;
    } catch {
      return EMPTY_HEADS_UP;
    }
  }

  /** The Heads-up's state sealed to `core` and kept in this object's storage alone; one that can't be sealed now is lost, as an empty one is. */
  #writeHeadsUp(state: HeadsUpState): void {
    try {
      this.#host.storage.kv.put(HEADS_UP_KEY, this.#host.keys.seal(HEADS_UP_CONTEXT, encoder.encode(JSON.stringify(state))));
    } catch {
      this.#log("routine.headsup_lost", {});
    }
  }

  #lookKindOf(
    reads: LookReads | undefined,
    {
      page,
      slot,
      tz,
      name,
      personName,
    }: {
      page: boolean;
      slot?: Parameters<typeof briefPeriodOf>[1];
      tz?: string | undefined;
      name?: string | undefined;
      personName?: string | undefined;
    },
  ): LookKind | undefined {
    if (reads === undefined) {
      return undefined;
    }
    return {
      page,
      period: briefPeriodOf(page, slot),
      zone: tz ?? "UTC",
      reads,
      names: this.#screenNames(page, name, personName),
      ...(!page && slot === "headsup" ? { headsUp: { due: [] } } : {}),
    };
  }

  /** Heads-up: with nothing new since the last, the run ends here, before any model starts, and says nothing (the commands spec, rule 212). */
  async #endedQuiet(waiting: Waiting, lookKind: LookKind | undefined, reads: LookReads | undefined): Promise<boolean> {
    // a "run now" still reads the state and the due items, but is never silenced
    const quiet = lookKind?.headsUp !== undefined && (await this.#headsUpQuiet(lookKind.headsUp));
    if (!quiet || waiting.kind === "now") {
      return false;
    }
    if (reads !== undefined) {
      this.#reads.end(reads);
    }
    this.#log("routine.ran", { ended: "done", now: false, quiet: 1 });
    await this.#settled(waiting.routine, "done");
    return true;
  }

  /**
   * The Heads-up's first step, before any model: the person's "Not now"s are read from their replies, what is new is asked of the host (counts alone), and the to-dos and
   * reminders falling due are made items. True when nothing is new and nothing waits, which the run ends on in silence; the state is kept either way.
   */
  async #headsUpQuiet(heads: { readonly due: Candidate[] }): Promise<boolean> {
    const host = this.#host;
    const now = host.now();
    let state = this.#headsUp();
    const seqs = [...new Set(state.offered.map((each) => each.seq))];
    const heard = await routineMessages(withoutPaymentNumbers(host.store.transcript), seqs).catch(() => []);
    state = afterReplies(
      state,
      heard.filter((message) => message.from === "person").map((message) => message.text),
    );
    state = { ...state, pending: state.pending.filter((item) => qualifies(item, now)) };
    const delta = await host
      .headsUpDelta?.(Math.max(state.checked, now - 24 * HOUR_MS), now + HEADS_UP_AHEAD_MS, AbortSignal.timeout(30_000))
      .catch(() => undefined);
    // a reminder told in an earlier heads-up is not told again by the next run's wider window
    const offeredIds = new Set([...state.offered, ...state.pending].map((each) => each.id));
    const due = (delta?.reminders ?? []).map(dueCandidate).filter((item) => !offeredIds.has(item.id));
    heads.due.push(...due);
    if (hasDelta(delta === undefined ? undefined : { ...delta, due: due.length }, state.pending)) {
      this.#writeHeadsUp(state);
      return false;
    }
    this.#writeHeadsUp(afterQuiet(state, now, state.pending));
    this.#log("routine.headsup_quiet", {});
    return true;
  }

  /** What `composeLook` is given for the Heads-up: the state, the model's items by key, and the reminders falling due. */
  #headsUpOptions(reply: string, look: LookKind): NonNullable<Parameters<typeof composeLook>[5]>["headsUp"] {
    if (look.headsUp === undefined) {
      return undefined;
    }
    return { state: this.#headsUp(), said: saidItems(reply), due: look.headsUp.due, at: this.#host.now() };
  }

  /** Whether `text` is exactly the "Not now" a Heads-up offered for an item that is still offered (so a repeated send of it is not one). */
  isHeadsUpLater(text: string): boolean {
    return this.#headsUp().offered.some((each) => each.text === text);
  }

  /** The person tapped a Heads-up's "Not now": the item goes and its sender counts a strike, in code, with no run and no model. */
  headsUpLater(text: string): void {
    this.#writeHeadsUp(afterReplies(this.#headsUp(), [text]));
    this.#log("routine.headsup_dismissed", {});
  }

  /** A Heads-up reached the chat as `seq`: its items are offered their "Not now", what waits is kept and the day's counts move. */
  #headsUpSent(seq: number, at: number, decided: HeadsUpDecided): void {
    this.#writeHeadsUp(afterSend(this.#headsUp(), at, seq, decided.shown, decided.rest, decided.push, headsUpWords(this.#host.language?.())));
    this.#log("routine.headsup_sent", { items: decided.shown.length, waiting: decided.rest.length, push: decided.push });
  }

  /** The raised ledger, opened. One that is not there, cannot be opened or is not a ledger reads as empty and is written over at the next write: it is memory, never a reason for a run to fail. */
  #raised(): RaisedLedger {
    const sealed: unknown = this.#host.storage.kv.get(RAISED_KEY);
    try {
      if (!(sealed instanceof ArrayBuffer || ArrayBuffer.isView(sealed))) {
        return readRaised(undefined);
      }
      const bytes = sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : new Uint8Array(sealed.buffer, sealed.byteOffset, sealed.byteLength);
      return readRaised(JSON.parse(new TextDecoder().decode(this.#host.keys.open(RAISED_CONTEXT, bytes))));
    } catch {
      return readRaised(undefined);
    }
  }

  /** The ledger sealed to `core` and kept in this object's storage alone (the backend never has it); a ledger that can't be sealed now is lost, as an empty one is. */
  #writeRaised(ledger: RaisedLedger): void {
    try {
      this.#host.storage.kv.put(RAISED_KEY, this.#host.keys.seal(RAISED_CONTEXT, encoder.encode(JSON.stringify(ledger))));
    } catch {
      this.#log("routine.raised_lost", {});
    }
  }

  /**
   * A look routine's message was committed as `seq`: what it raised joins the ledger (and the date of the page, when it was one, is the last paged), and the log says
   * how many were new, changed and repeated, counts alone.
   */
  #keepRaised(items: readonly RaisedItem[], sources: readonly SourceTold[], seq: number, at: number, paged?: string, day?: string): void {
    if (items.length === 0 && paged === undefined) {
      return;
    }
    // The ledger as it is now, not as the look was composed from: a run that told something while this message was being committed keeps its record.
    const { ledger: next, fresh, changed, repeated, sources: kept, retold } = mergeRaised(this.#raised(), items, seq, at, sources, paged, day);
    this.#writeRaised(next);
    this.#log("routine.raised", { items: items.length, fresh, changed, repeated, sources: kept, ...(retold > 0 ? { retold } : {}) });
  }

  /**
   * The ledger with the person's answers noted: for the few newest messages that raised something unanswered, whether the person said something back to it
   * (`routineMessages`, the routine's own rule for a reply). At most `RAISED_ANSWERS_CHECKED` messages are looked at, each in one bounded read.
   */
  async #answered(ledger: RaisedLedger): Promise<RaisedLedger> {
    const replied = new Set<number>();
    for (const seq of unansweredSeqs(ledger, RAISED_ANSWERS_CHECKED)) {
      const heard = await routineMessages(withoutPaymentNumbers(this.#host.store.transcript), [seq]).catch(() => []);
      if (heard.some((message) => message.from === "person")) {
        replied.add(seq);
      }
    }
    if (replied.size === 0) {
      return ledger;
    }
    const next = markAnswered(ledger, replied);
    this.#writeRaised(next);
    return next;
  }

  /** The other routines' messages from today in the person's zone: a few of each one's last, the newest few in all. */
  async #othersToday(routine: string, zone: string, now: number): Promise<SeedMessage[]> {
    const today = localDay(now, zone).date;
    const found: SeedMessage[] = [];
    for (const [key, value] of this.#host.storage.kv.list({ prefix: SAID_PREFIX, limit: OTHERS_ROUTINES + 1 })) {
      if (key === `${SAID_PREFIX}${routine}`) {
        continue;
      }
      const kept = await this.#host.store.transcript.bySeqs(saidOf(value).slice(-OTHERS_EACH)).catch(() => []);
      for (const message of kept) {
        if (message.from === "sylo" && message.thread === undefined && localDay(message.at, zone).date === today) {
          found.push({ from: "sylo", text: message.text, at: message.at, seq: message.seq });
        }
      }
    }
    return found.sort((a, b) => a.at - b.at).slice(-OTHERS_ALL);
  }

  /** The occurrence is over: its run ended, so whatever the routine waited on a device for has come. */
  async #settled(routine: string, ended: string): Promise<void> {
    this.#markEnd(routine, ended);
    this.#clear(routine);
    await this.#host.serialize(async () => {
      this.#host.desk.ran(routine);
      this.#host.desk.ended(routine, ended === "done" ? "ran" : ended);
    });
  }

  /** The routine's title for the journal, if keys hold it now (a session's, or the release an occurrence runs under); none otherwise, and never a key asked for. */
  #titleOf(routine: string): string | undefined {
    const { keys, desk } = this.#host;
    if (!keys.holds("core")) {
      return undefined;
    }
    try {
      return desk.wordsOf(routine).title;
    } catch {
      return undefined;
    }
  }

  /** An occurrence the desk found due too soon after the routine's last, and so didn't hand over: told to the journal, content-free. */
  skipped(routine: string, code: string): void {
    this.#host.journal?.routineSkipped(routine, this.#titleOf(routine), code);
  }

  /** A refusal: nothing more is asked for the occurrence, and the desk does what rule 50 says for the routine. */
  async #refused(waiting: Waiting, code: string, detail?: string): Promise<void> {
    this.#log("routine.unrun", { code, ...(detail === undefined ? {} : { detail }) });
    noteOutcome(this.#host.storage.kv, waiting.routine, code, this.#host.now());
    this.#host.journal?.routineSkipped(waiting.routine, this.#titleOf(waiting.routine), code, detail);
    this.#clear(waiting.routine);
    const at = this.#host.now();
    await this.#host.serialize(() => this.#host.desk.refused(waiting.routine, code, detail, at));
  }

  /** An occurrence that won't be served, and why, content-free. */
  async #unrun(routine: string, code: string, why?: RetryWhy): Promise<void> {
    this.#log("routine.unrun", why === undefined ? { code } : { code, why });
    noteOutcome(this.#host.storage.kv, routine, code, this.#host.now());
    this.#host.journal?.routineSkipped(routine, this.#titleOf(routine), code);
    this.#clear(routine);
    await this.#host.serialize(async () => this.#host.desk.ended(routine, code));
  }

  /** No answer, or a backend that didn't take what it needed: asked again, waiting longer each time, while the window is open (rule 50). */
  #retry(waiting: Waiting, why: RetryWhy, error?: string): void {
    const tries = waiting.tries + 1;
    const at = this.#host.now() + (ROUTINE_RETRY_MS[Math.min(tries, ROUTINE_RETRY_MS.length) - 1] ?? 0);
    if (at >= waiting.until) {
      this.#log("routine.unrun", { code: "unavailable", tries });
      noteOutcome(this.#host.storage.kv, waiting.routine, "unavailable", this.#host.now());
      if (waiting.kind === "due") {
        this.#host.journal?.routineSkipped(waiting.routine, this.#titleOf(waiting.routine), "unavailable");
      }
      if (waiting.kind === "now") {
        this.#clearNow(waiting.routine, "too_late");
        return;
      }
      this.#clear(waiting.routine);
      this.#host.desk.ended(waiting.routine, "unavailable");
      return;
    }
    this.#log("routine.retry", error === undefined ? { tries, why } : { tries, why, error });
    noteRetry(this.#host.storage.kv, waiting.routine, why, tries, at);
    this.#sql.exec(
      "UPDATE routine_runs SET retry_at = ?, tries = ?, last_retry = ? WHERE routine = ? AND occurrence = ?",
      at,
      tries,
      why,
      waiting.routine,
      waiting.occurrence,
    );
    this.#host.wakeAt(at);
  }

  /**
   * A failure on this side. Once the Worker has released for the occurrence, each further try after a restart costs a release and a failure of ours
   * won't heal in the window, so the third ends the occurrence; before any release, or for an away Worker, it waits as usual.
   */
  async #edgeFailed(waiting: Waiting, why: "unregistered" | "unlogged" | "threw", error?: string): Promise<void> {
    // Read from the row: `waiting` was read before this try's release was marked.
    const [row] = this.#sql
      .exec("SELECT released_root, edge_failures FROM routine_runs WHERE routine = ? AND occurrence = ?", waiting.routine, waiting.occurrence)
      .toArray();
    if (row === undefined || row.released_root === null || waiting.kind !== "due") {
      this.#retry(waiting, why, error);
      return;
    }
    const failures = Number(row.edge_failures) + 1;
    if (failures >= EDGE_FAILURES_PER_OCCURRENCE) {
      await this.#unrun(waiting.routine, "failed", why);
      return;
    }
    this.#sql.exec("UPDATE routine_runs SET edge_failures = ? WHERE routine = ? AND occurrence = ?", failures, waiting.routine, waiting.occurrence);
    noteEdgeFailures(this.#host.storage.kv, waiting.routine, failures);
    this.#retry(waiting, why, error);
  }

  /** Asked again at `at`, which isn't a failed try: `not_due` at the occurrence's time, or a run's next slice. */
  #askAt(waiting: Waiting, at: number): void {
    this.#sql.exec("UPDATE routine_runs SET retry_at = ? WHERE routine = ? AND occurrence = ?", at, waiting.routine, waiting.occurrence);
    this.#host.wakeAt(at);
  }

  #clear(routine: string): void {
    this.#host.storage.kv.delete(`${NOW_FROM_PREFIX}${routine}`);
    this.#host.storage.transactionSync(() => {
      const [held] = this.#sql.exec("SELECT status, reserved FROM routine_runs WHERE routine = ?", routine).toArray();
      this.#bookDropped(held);
      this.#sql.exec("DELETE FROM routine_runs WHERE routine = ?", routine);
      this.#sql.exec("DELETE FROM routine_logs WHERE routine = ?", routine);
    });
  }

  #stopRun(routine: string): void {
    const serving = this.#serving;
    if (serving?.routine === routine && serving.runs !== undefined && serving.runId !== undefined) {
      // A routine's run is quiet (`ROUTINE_RUN_LIMITS`), so it says no closing line; the cause is the true one, the routine being cleared.
      serving.runs.stop(serving.runId, "erased");
    }
  }

  #waiting(where: string, ...values: SqlStorageValue[]): Waiting[] {
    return this.#sql
      .exec(
        `SELECT routine, occurrence, until, retry_at, tries, status, kind, released_root FROM routine_runs WHERE ${where} ORDER BY retry_at, routine`,
        ...values,
      )
      .toArray()
      .map((row) => ({
        routine: String(row.routine),
        occurrence: Number(row.occurrence),
        until: Number(row.until),
        retryAt: Number(row.retry_at),
        tries: Number(row.tries),
        status: row.status === null ? undefined : String(row.status),
        kind: row.kind === "now" ? "now" : "due",
        releasedRoot: row.released_root === null ? undefined : String(row.released_root),
      }));
  }
}

/** What a brief slot's run is given to draw its card from: its period, and the forecast or why there is none. */
export interface BriefDrawn {
  readonly period?: BriefPeriod;
  readonly noWeather?: "place" | "forecast";
  readonly brief?: { readonly period: BriefPeriod; readonly forecast: BriefForecast };
}

/** What of the run's own store the brief's place is read from, under the run's intent. */
export interface BriefPlaceStore {
  readonly brief: { get(): Promise<BriefRead> };
  readonly notes: Pick<NoteStore, "search">;
  readonly profile: { get(): Promise<{ readonly personName?: string } | undefined> };
}

/** The words a note stating where the person lives holds one of, for the notes' own search. */
const HOME_WORDS = "lives live based resides home";
/** The most notes the search reads for it: the person's own among those about other people's homes. */
const HOME_NOTES = 50;

/**
 * The home the person's own live notes state, newest first, and else the one their brief's identity lines state: a note is the fact as it was kept, at once, and the
 * brief is composed from the notes later. Only a note whose words are theirs or that their own turn kept (`fromThePerson`, `keptByTheirTurn`), never a sensitive or
 * replaced one or one outside words wrote. Read through the run's own store, under its intent; one that can't be read is no home.
 */
async function statedHome(store: BriefPlaceStore): Promise<string | undefined> {
  const [notes, read, profile] = await Promise.all([
    store.notes.search(HOME_WORDS, HOME_NOTES, { leaveOutFaded: true, leaveOutSensitive: true }).catch(() => []),
    store.brief.get().catch(() => undefined),
    store.profile.get().catch(() => undefined),
  ]);
  const names = profile?.personName === undefined ? [] : [profile.personName];
  const own = notes
    .filter((note) => note.sensitive !== true && note.faded !== true && note.outside !== true && (fromThePerson(note) || keptByTheirTurn(note)))
    .sort((a, b) => (b.changed ?? b.at) - (a.changed ?? a.at))
    .map((note) => note.text);
  const identity = read?.state === "set" ? read.brief.entries.filter((entry) => entry.section === "identity").map((entry) => entry.text) : [];
  return homeOf(own, names) ?? homeOf(identity, names);
}

/**
 * Where the person is by their own word, for a map's lookups (client protocol, rule 1098): the place they set, else the home their notes or brief state, as the brief's
 * forecast reads them, and never their device's zone, whose city names a region ("Los Angeles" for San Francisco) that would place every street line wrongly.
 */
export async function ownPlace(host: Pick<RoutineRunsHost, "place"> & { readonly store: BriefPlaceStore }): Promise<string | undefined> {
  const set = host.place?.();
  return forecastPlace({ set: set?.by === "you" ? set.text : undefined, home: await statedHome(host.store) });
}

/**
 * The forecast for the brief of `look`, from the person's own place only, never one the model wrote: what they set, else the home their own notes or their brief state
 * (`statedHome`), else the zone their device is in. A reply with no readable input still gets its card: the slot is the routine's.
 */
export async function briefForecast(
  host: Pick<RoutineRunsHost, "place" | "zone" | "forecast"> & { readonly store: BriefPlaceStore },
  look: Pick<LookKind, "period" | "page" | "zone">,
  log: NonNullable<RoutineRunsHost["log"]>,
): Promise<BriefDrawn> {
  if (look.period === undefined || !look.page) {
    return look.period === undefined ? {} : { period: look.period };
  }
  const set = host.place?.();
  const place = forecastPlace({ set: set?.by === "you" ? set.text : undefined, home: await statedHome(host.store), zone: host.zone?.() ?? look.zone });
  if (place === undefined || host.forecast === undefined) {
    return { period: look.period, noWeather: place === undefined ? "place" : "forecast" };
  }
  try {
    const forecast = await host.forecast(place, AbortSignal.timeout(BRIEF_FORECAST_MS));
    return forecast === undefined ? { period: look.period, noWeather: "forecast" } : { period: look.period, brief: { period: look.period, forecast } };
  } catch {
    log("routine.forecast_failed", {});
    return { period: look.period, noWeather: "forecast" };
  }
}

/** How long the brief's forecast may take: the page is the plan as it was past this. */
const BRIEF_FORECAST_MS = 15_000;

/**
 * The slot a run draws its card for, and whether its reply is read as a look's input (a card, never the model's prose). A routine of the person's own that is a
 * morning, weekly or monthly brief by its words (one they asked for in chat, or signed before the slots) draws the Brief card too.
 */
function briefOf(
  kept: Pick<RoutineToRun, "look" | "slot"> | undefined,
  words: { readonly title: string; readonly instructions: string },
): { readonly slot: DefaultSlot | undefined; readonly drawn: boolean } {
  if (kept?.slot !== undefined || kept === undefined) {
    return { slot: kept?.slot, drawn: kept?.look === true };
  }
  const slot = briefSlotOfWords(words.title, words.instructions);
  return { slot, drawn: kept.look || slot !== undefined };
}

/** The default slots whose run draws a page: the Morning plan, the Weekly and Monthly briefs too. */
const isPageSlot = (slot: DefaultSlot | undefined): boolean => slot === "plan" || slot === "week" || slot === "month";

/** The brief a page slot draws. */
const BRIEF_OF_SLOT: Readonly<Partial<Record<DefaultSlot, BriefPeriod>>> = Object.freeze({ plan: "day", week: "week", month: "month" });
const briefPeriodOf = (on: boolean, slot: DefaultSlot | undefined): BriefPeriod | undefined => (on && slot !== undefined ? BRIEF_OF_SLOT[slot] : undefined);

/** A routine's run takes no mail: no message of the person's reaches it, and it asks them nothing. */
const NO_MAIL: RunMailStore = Object.freeze({
  relay: () => Promise.reject(new Error("a routine's run takes no mail")),
  pending: async () => [],
  consume: async () => undefined,
  release: async () => ({ queued: [], relayed: [] }),
  claim: async () => false,
});

/** A Heads-up that does not push lands in the chat without a notification: its id says so (`isQuietMessage`), on every path that stores it. */
function quieted(message: SyloMessage, shown: Composed): SyloMessage {
  return shown.headsUp?.push === false ? { ...message, messageId: `${QUIET_ID_PREFIX}${message.messageId}` } : message;
}

/** How a look run is told to answer: the Morning plan with a page, any other look routine with a list of items, and an ordinary routine not at all. */
function told(look: boolean, plan: boolean, period?: BriefPeriod, language?: string, headsUp = false): string | undefined {
  if (!look) {
    return PROSE_RUN_LINES;
  }
  if (headsUp) {
    return `${HEADS_UP_ITEMS}${pageLanguage(language)}`;
  }
  const how = plan ? PLAN_PAGE : LOOK_ITEMS;
  return `${period === undefined ? how : BRIEF_PAGE}\n${CHANGED_IS_NEWS_LINE}${pageLanguage(language)}`;
}

/**
 * The form and the routine's own words are English (that is how a default is seeded), and the plain language line before them yields to a person's words in another language,
 * so a theme or a day's note came back English. This closes the page's form in the person's language; nothing for English or when none is held.
 */
export function pageLanguage(language: string | undefined): string {
  const name = languageName(language);
  return name === undefined
    ? ""
    : `\nThe form and the routine's words above are English, which is not the language to answer in: write every title, theme, note, detail and idea of the input in ${name}. Keys, ids, dates, times and src stay as the form says.`;
}

/**
 * The run of one occurrence and its checkpoint, in that occurrence's row: the run's id and status in the clear, the run (its title) and the
 * checkpoint sealed to `core`. Kept here alone, never sent to the backend.
 */
class RoutineRunStore {
  readonly runs: RunStore;
  readonly checkpoints: CheckpointStore;
  readonly #sql: SqlStorage;
  readonly #sealer: Sealer;
  readonly #routine: string;
  readonly #occurrence: number;

  constructor(sql: SqlStorage, sealer: Sealer, routine: string, occurrence: number) {
    this.#sql = sql;
    this.#sealer = sealer;
    this.#routine = routine;
    this.#occurrence = occurrence;
    this.runs = {
      put: async (run) => this.#putRun(run),
      get: async (runId) => this.#rows("run_id = ? AND run IS NOT NULL", runId).map((row) => this.#openRun(row.run))[0],
      unfinished: async () => this.#rows("status IN ('running', 'waiting') AND run IS NOT NULL").map((row) => this.#openRun(row.run)),
    };
    this.checkpoints = {
      put: async (key, checkpoint) => this.#putCheckpoint(key, checkpoint),
      get: async (key) => this.#rows("checkpoint_key = ? AND checkpoint IS NOT NULL", key).map((row) => this.#open("checkpoint", row.checkpoint))[0],
      delete: async (key) => {
        this.#sql.exec(
          "UPDATE routine_runs SET checkpoint_key = NULL, checkpoint = NULL WHERE routine = ? AND occurrence = ? AND checkpoint_key = ?",
          this.#routine,
          this.#occurrence,
          key,
        );
      },
    };
  }

  #putRun(run: Run): void {
    const sealed = this.#sealer.seal(this.#context("routine-run"), encoder.encode(JSON.stringify(run)));
    this.#sql.exec(
      "UPDATE routine_runs SET run_id = ?, status = ?, run = ? WHERE routine = ? AND occurrence = ?",
      run.runId,
      run.status,
      buffer(sealed),
      this.#routine,
      this.#occurrence,
    );
  }

  /** One checkpoint per occurrence, under its run's key. */
  #putCheckpoint(key: string, checkpoint: Uint8Array): void {
    const sealed = this.#sealer.seal(this.#context("checkpoint"), checkpoint);
    this.#sql.exec(
      "UPDATE routine_runs SET checkpoint_key = ?, checkpoint = ? WHERE routine = ? AND occurrence = ?",
      key,
      buffer(sealed),
      this.#routine,
      this.#occurrence,
    );
  }

  #openRun(sealed: SqlStorageValue | undefined): Run {
    return JSON.parse(new TextDecoder().decode(this.#open("routine-run", sealed))) as Run;
  }

  #open(kind: "routine-run" | "checkpoint", sealed: SqlStorageValue | undefined): Uint8Array {
    return this.#sealer.open(this.#context(kind), blob(sealed));
  }

  #rows(where: string, ...values: SqlStorageValue[]): Record<string, SqlStorageValue>[] {
    return this.#sql.exec(`SELECT * FROM routine_runs WHERE routine = ? AND occurrence = ? AND ${where}`, this.#routine, this.#occurrence, ...values).toArray();
  }

  #context(kind: "routine-run" | "checkpoint"): RecordContext {
    return { use: "record", scope: "core", kind, id: `${this.#routine}-${this.#occurrence}`, version: 1 };
  }
}

function blob(value: SqlStorageValue | undefined): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array();
}

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/** The person's language for a look's own words (nothing when none is held, so the options stay as they were). */
const languageOption = (language: string | undefined): { readonly language?: string } => (language === undefined ? {} : { language });
