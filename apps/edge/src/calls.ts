// The calls desk: your Sylo's side of a real phone call (docs/architecture/phone-calls.md; client protocol, rules 697 to 724; commands spec,
// rules 115 to 121). It lives in the person's own Durable Object, beside the meter and the keys, and holds every call from its proposal to its
// end:
// - the `phone` seam `sylo call start` reaches: the dial policy and the line's lookup (booked to the account's day), the Sparks start check,
//   the refused card, the dial itself under an approval or the Transcendence envelope, and the call's own run;
// - the line's events (answered, a machine, the hang-up), each taken once by its id;
// - each turn the line's assistant asks for: the transcript kept in line with what was said, the call's prompt, the model through the metered
//   layer, the answer streamed back, each turn answered once;
// - the live lines and the `call` frames to the person's connections, their notes and End;
// - the line's time booked every 30 seconds, the polite wrap-up when Sparks run low, the 15-minute cap;
// - asking the person mid-call (client protocol, rules 704 and 705): the question as a message under the call and a choice card on its run,
//   which waits; the answer, by a quick reply or in the person's own words in the call's thread, spoken at once through the line; the wait's
//   end from the person's `askWait`, with the follow-up line; a late answer recorded, never spoken;
// - the hold limit: past the person's `hold`, the call is wound up politely and hung up;
// - the end: the call's record sealed to `conversation` and copied to the backend, the run's outcome, a content-free push, the turn that files
//   what it learned; the kept calls' history (call-history.ts);
// - the person's settings (call-settings.ts) and own voice (call-voice.ts), read each time a call is proposed or answered.
//
// Where things are kept. A live call's words (the brief, the transcript, the answers given) are in this object's memory and, at rest, only in a
// checkpoint sealed by the core to the call's own key, which lives in memory and rides with the call at the line (its dynamic variables), so a
// restarted object opens it again from the next turn. The call's card (the business, the number, the topic, what it found) is sealed to
// `conversation`, or to wait while no keys are held, and so is each ask's question, quick replies and answer. In the clear: ids, states,
// times, counts, line types, an HMAC of the number for the per-number limits, and the pool number dialled from, which is ours. Logs hold ids, states, codes, counts and durations, never a word.

import { type Ask, type AsksState, answerAsk, askWaitMs, closeAsks, startAsk } from "@sylo/call/asks";
import { CALL_MODEL, CALL_TOOLS, type ChunkContext, completionBody, type ModelOutcome, type OwnToolCall, sseAnswer } from "@sylo/call/completions";
import {
  type DialNumber,
  type CallLine as LineKind,
  type LineType,
  limitRefusal,
  lineVerdict,
  type PlacedCall,
  type PoolDial,
  poolNumber,
  readNumber,
  voicemailAllowed,
} from "@sylo/call/dial-policy";
import {
  followUpLine,
  holdLimitSummary,
  openingLine,
  spokenName,
  type TriggerReason,
  triggerMessage,
  type VoicemailMode,
  voicemailLine,
} from "@sylo/call/lines";
import {
  CALL_CAP_MINUTES,
  type CallRates,
  type CapStep,
  capPlan,
  dueCapStep,
  hasStartReserve,
  LINE_TIME_LIMIT_SECONDS,
  type MeterState,
  meterAnswer,
  meterHangup,
  meterTick,
  nextCapAt,
  RING_TIMEOUT_SECONDS,
  SPARKS_HANGUP_MS,
  shouldWrapUp,
  TICK_MS,
} from "@sylo/call/meter";
import { type CallOutcome, type CardFacts, cardFacts, classifyOutcome, type EndedBy, lengthText } from "@sylo/call/outcome";
import { buildCallPrompt, type CallBrief } from "@sylo/call/prompt";
import { mintCallToken } from "@sylo/call/token";
import { type CallLine, diffTranscript } from "@sylo/call/transcript";
import { answered as answeredTurn, EMPTY_LEDGER, rememberAnswer, type TurnAnswer, type TurnLedger, turnKey } from "@sylo/call/turn-key";
import type { ActionMembers } from "@sylo/cli/approval";
import { CommandError } from "@sylo/cli/command";
import { CALLS_UNAVAILABLE, type CallDialled, type CallPrepared, type CallRefusal, type CallSettings, type CallView, type Phone } from "@sylo/cli/context";
import type { TraceKey } from "@sylo/crypto";
import { type ExternalRuns, isQuestion } from "@sylo/loop/runs";
import { isStopRequest } from "@sylo/loop/stop-request";
import { type PersonMessage, theirWords } from "@sylo/loop/store";
import type { OutcomeInbox, TurnOutcome } from "@sylo/loop/turns";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CALL_MINOR,
  type CallAsked,
  type CallDeleteFrame,
  type CallEndFrame,
  type CallFrame,
  type CallGetFrame,
  type CallLineFrame,
  type CallNoteFrame,
  type CallResultFrame,
  type CallState,
  type CallsListFrame,
  callVoices,
  codePoints,
  ENDED_CALLS_SYNCED,
  type CallSettings as KeptSettings,
  LIVE_LINES_SYNCED,
  liveCallStates,
  MAX_ASK_ANSWER,
  MAX_ASK_OPTION,
  MAX_ASK_OPTIONS,
  MAX_ASK_QUESTION,
  MAX_CALL_AT,
  MAX_CALL_FACT,
  MAX_CALL_LINE,
  MAX_CALL_LINE_ID,
  MAX_CALL_NAME,
  MAX_CALL_SUMMARY,
  MAX_CALL_TOPIC,
} from "@sylo/protocol/client/call";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import type { CardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { EnvelopeDesk } from "./call-envelope.ts";
import { CallHistory, HISTORY_TABLES, type KeptRecord, readRecord, recordContext } from "./call-history.ts";
import { answerTurn, type Spoken, type TurnOutcome as SpokenTurn } from "./call-turn.ts";
import { type Log, logEvent } from "./log.ts";
import type { Message, Tool } from "./model/contract.ts";
import { DEFAULT_VOICE } from "./phone/assistant.ts";
import { mintClientState } from "./phone/client-state.ts";
import type { PhoneTurn } from "./phone/desk.ts";
import type { PhoneLine } from "./phone/line.ts";
import type { ListenableCall, LiveCalls, RecordingEvent } from "./phone/live-calls.ts";
import type { CollectedRecording, KeptPart, PartPlace } from "./phone/recordings.ts";
import { TelnyxError, type TelnyxLine } from "./phone/telnyx.ts";
import type { PhoneEvent } from "./phone/webhooks.ts";
import type { RecordContext, RecordCopies } from "./sealed-store.ts";
import { SPARKS_PER_USD, sparksOf } from "./sparks.ts";
import type { SyloKeys } from "./sylo-keys.ts";
import type { CallModel } from "./turn-host.ts";
import { synced } from "./within.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS calls (
    call_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    placed TEXT CHECK (placed IN ('approval', 'envelope')),
    origin TEXT NOT NULL CHECK (origin IN ('turn', 'run')),
    work TEXT NOT NULL,
    thread TEXT,
    run_id TEXT,
    to_mac TEXT,
    pool TEXT,
    minutes INTEGER NOT NULL,
    voicemail_ok INTEGER NOT NULL DEFAULT 0,
    dial_key TEXT,
    dialed_at INTEGER,
    control_id TEXT,
    answered_at INTEGER,
    machine INTEGER NOT NULL DEFAULT 0,
    booked_ms INTEGER NOT NULL DEFAULT 0,
    meter_closed INTEGER NOT NULL DEFAULT 0,
    usd REAL NOT NULL DEFAULT 0,
    cap_step TEXT,
    wrap_at INTEGER,
    end_by TEXT,
    end_at INTEGER,
    hung_at INTEGER,
    ended_at INTEGER,
    outcome TEXT,
    seconds INTEGER,
    reason TEXT,
    left_voicemail INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL,
    waiting INTEGER NOT NULL DEFAULT 0,
    sealed BLOB NOT NULL,
    ask_wait INTEGER,
    hold_minutes INTEGER,
    hold_since INTEGER
  );
  CREATE TABLE IF NOT EXISTS call_events (call_id TEXT NOT NULL, event_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (call_id, event_id));
  CREATE TABLE IF NOT EXISTS call_lookups (at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS call_prepared (idem TEXT PRIMARY KEY, call_id TEXT NOT NULL, line TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS call_checkpoints (call_id TEXT PRIMARY KEY, version INTEGER NOT NULL, sealed BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS call_records (
    call_id TEXT PRIMARY KEY,
    opened_at INTEGER NOT NULL,
    seconds INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    audio INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL,
    waiting INTEGER NOT NULL DEFAULT 0,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS call_outcomes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    call_id TEXT NOT NULL,
    thread TEXT,
    at INTEGER NOT NULL,
    told INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS call_asks (
    call_id TEXT NOT NULL,
    ask_id INTEGER NOT NULL,
    card_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'timed_out')),
    late INTEGER NOT NULL DEFAULT 0,
    chosen TEXT,
    opened_at INTEGER NOT NULL,
    until INTEGER NOT NULL,
    followed INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL,
    waiting INTEGER NOT NULL DEFAULT 0,
    sealed BLOB NOT NULL,
    PRIMARY KEY (call_id, ask_id)
  );
`;

/** Columns later than the calls table's first shape, added to a table an earlier version made (each nullable, so old rows read as unset). */
const ADDED_COLUMNS = Object.freeze([
  ["ask_wait", "INTEGER"],
  ["hold_minutes", "INTEGER"],
  ["hold_since", "INTEGER"],
] as const);

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const CALL_TABLES = [
  "calls",
  "call_events",
  "call_lookups",
  "call_prepared",
  "call_checkpoints",
  "call_records",
  "call_outcomes",
  "call_asks",
  ...HISTORY_TABLES,
] as const;

/** States a call never leaves (client protocol, rule 699). */
const FINAL: readonly CallState[] = Object.freeze(["refused", "declined", "expired", "interrupted", "ended"]);
/** The states in which the line has answered. */
const ANSWERED: readonly CallState[] = Object.freeze(["live", "hold", "voicemail", "asking"]);
/** The states before the line answers, once the call is placed. */
const PLACED_UNANSWERED: readonly CallState[] = Object.freeze(["starting", "ringing"]);

/** How long a call card that never went out is kept (refused, declined, expired, cut off): its card is in the thread, not in the history. */
const UNPLACED_KEPT_MS = 30 * 24 * 60 * 60_000;
/** How long an event's id is kept to take it once: the line's retries come within minutes. */
const EVENTS_KEPT_MS = 2 * 24 * 60 * 60_000;
/** How long after the line should have answered or given up that a call that heard nothing is asked about. */
const RING_GRACE_MS = 60_000;
/** How long after the cap's hang-up that a call that heard nothing more is asked about. */
const CAP_GRACE_MS = 90_000;
/** How long a goodbye is given before the line is hung up, after the person's End or the model's `end_call`. */
const GOODBYE_MS = 10_000;
/** How long a voicemail is given before the line is hung up, if the line hasn't. */
const VOICEMAIL_MS = 90_000;
/** Turns a call takes in any second; more is the line misbehaving, refused with 429. */
const TURNS_PER_SECOND = 3;
/** How often an interim line of your Sylo's is sent while it grows. */
const INTERIM_EVERY_MS = 250;
/** How long after an ask's wait ran out that the person's next words in the call's thread are taken as its late answer (rule 705). */
const LATE_ANSWER_MS = 30 * 60_000;
/** What the call's run says it waits for while an ask is open: shown on devices, a fixed line. */
const ASK_LABEL = "Waiting for your answer";
/** How soon blobs of deleted calls that the backend didn't take the delete of are tried again. */
const BLOB_RETRY_MS = 10 * 60_000;
/** How long a hold past the person's limit is given to wind up before the line is hung up, as the Sparks' wrap-up is. */
const HOLD_HANGUP_MS = SPARKS_HANGUP_MS;

export type CallVoice = (typeof callVoices)[number];

/** The keys the desk uses, through the core: the call's own key, and the person's for the card and the record. */
export type CallKeys = Pick<
  SyloKeys,
  "holds" | "seal" | "sealToWait" | "sealWaiting" | "open" | "createCallKey" | "importCallKey" | "sealCallCheckpoint" | "openCallCheckpoint"
>;

/**
 * The line of a Sylo on the person's computer, which its relay runs (the home spec, rules 55 to 64): the policy, the lookup, the dial, the
 * turns and the end are the relay's, through the same desk as a Sylo in the cloud, and this desk keeps the person's side of each call.
 */
export interface RemoteLine {
  /** Whether the relay places calls now: its tunnel is open and it said so in its welcome (rule 55). */
  offered(): boolean;
  /** Whether a call placed now can be recorded there. */
  records(): boolean;
  /** Rule 56: the policy and the paid lookup, at the relay; `allowed` when the number is on the person's own list. */
  prepare(request: { readonly to: string; readonly name: string; readonly key?: string; readonly allowed: boolean }): Promise<RemotePrepared>;
  /** Rule 57: the call placed under the proof it carries, which the relay checks itself. */
  place(request: RemotePlace): Promise<RemotePlaced>;
  /** Rule 60: a note or End, answered with the relay's refusal's code, or undefined when it was carried out. */
  op(callId: string, op: "note" | "end", text?: string): Promise<CallResultFrame["code"] | undefined>;
  /** Rule 60: the person's answer to an ask of a call. */
  answer(callId: string, askId: number, text: string, chosen?: readonly string[]): void;
}

export type RemotePrepared =
  | { readonly ok: true; readonly call: string; readonly to: string; readonly line: LineKind }
  | { readonly ok: false; readonly refusal: CallRefusal }
  | { readonly ok: false; readonly error: string };

export interface RemotePlace {
  readonly call: string;
  readonly origin: "turn" | "run";
  readonly thread?: string;
  readonly askWait: number;
  /** The call's action object as the core encoded it, and the device's approval of it or the person's envelope that covers it. */
  readonly action: Uint8Array;
  readonly approval?: Uint8Array;
  readonly envelope?: Uint8Array;
}

export type RemotePlaced =
  | { readonly outcome: "dialled"; readonly run: string }
  | { readonly outcome: "refused"; readonly refusal: CallRefusal }
  | { readonly outcome: "interrupted" }
  | { readonly outcome: "unavailable" | "not_approved"; readonly code?: string };

/** What placed a call through the relay: its encoded action object and the device's approval of it (none under an envelope). */
export interface CallProof {
  readonly action: Uint8Array;
  readonly approval?: Uint8Array;
}

/** What the computer is handed of a call that ended at the relay (the home spec, rule 61): its clear members and its sealed words and record. */
export interface RemoteEnding {
  readonly callId: string;
  readonly outcome: CallOutcome;
  readonly seconds: number;
  readonly endedAt: number;
  readonly answeredAt?: number;
  readonly placed?: "approval" | "envelope";
  readonly leftVoicemail: boolean;
  readonly usd: number;
  /** The card's words, sealed with no secret to `conversation` under `version`, and the record, sealed so under version 1. */
  readonly version: number;
  readonly words: Uint8Array;
  readonly record: Uint8Array | undefined;
  readonly audio: boolean;
}

/** The turn or run that proposed a call: where its outcome goes. */
export interface CallWork {
  readonly origin: "turn" | "run";
  readonly id: string;
  thread(): string | undefined;
  /**
   * Where the work that proposed the call came from (client protocol, rule 1029), as it was when it proposed it: the card it opened seals it, and the dial,
   * which happens after the person's tap, reads it from there. Never asked of the turn or task again at the dial, by when the turn has ended and the task
   * may have too.
   */
  source(): WorkSource;
}

export interface CallsHost {
  readonly storage: DurableObjectStorage;
  readonly log?: Log;
  /** Told once when a call goes out to be dialled, under what it was placed (a count, nothing of the call). */
  readonly dialled?: (under: "approval" | "envelope") => void;
  readonly keys: CallKeys;
  /** This person's account slot, as the per-call token and the routing tag name it. */
  readonly slot: string;
  /** The phone line, or undefined where calls are off. */
  readonly line: PhoneLine | undefined;
  readonly rates: CallRates;
  readonly envelopes: Pick<EnvelopeDesk, "placedUnder">;
  /** The minute's call ops, which listen-in shares (client protocol, rule 708). */
  readonly ops: { take(now: number): boolean };
  /** The call's own object (`PhoneCall`), which keeps its recording, and the person's media desk, which takes the parts and the listen-ins. */
  readonly media: {
    /** Whether a call placed now can be recorded: its object is bound and the conversation's key known. */
    records(): boolean;
    /** Sets the call's object up at the answer, with the conversation's key; false when it can't be, and the call is not recorded. */
    setup(setup: {
      readonly call: string;
      readonly slot: string;
      readonly record: boolean;
      readonly callControlId: string;
      readonly answeredAt: number;
    }): Promise<boolean>;
    /** Ends the call's recording and takes its parts, which the call's record then names. */
    collect(call: string): Promise<CollectedRecording>;
    /** The call ended: its listen-ins end with it. */
    callEnded(call: string): Promise<void>;
    /** The call was deleted: once any store of its recording in flight is done, its parts go here, answering the blobs the backend holds. */
    forget(call: string): Promise<readonly string[]>;
  };
  readonly runs: Pick<ExternalRuns, "open" | "end" | "has" | "hold">;
  /** The person's call settings as kept now (call-settings.ts): the defaults when none are set or they can't be read. */
  readonly settings: {
    current(): KeptSettings;
    autoDelete(): number;
    /** At a relay, the ask wait the computer placed a call with (the home spec, rule 57), in place of the kept settings' own. */
    askWait?(callId: string): number | undefined;
  };
  /** The person's own voice (call-voice.ts): whether it is ready, the line's id of it, and a nudge to ask whether the provider still keeps it. */
  readonly voice: { ready(): boolean; ownVoice(): string | undefined; refresh(): void };
  /** Where kept calls' records are copied to the backend; none where this Sylo keeps no backend copies. */
  readonly copies?: RecordCopies;
  /** The outbox has a change to send. */
  sent(): void;
  /** Deletes a recording's blob at the backend under `idem`: true once it is gone there, false to try again later. */
  deleteBlob(blob: string, idem: string): Promise<boolean>;
  /** Your Sylo's own message, in the call's thread and on its run: an ask's question. */
  say(message: { readonly text: string; readonly runId?: string; readonly thread?: string }): Promise<void>;
  /**
   * A call waits on the person's answer: a `card` notification once, whoever is connected, while `open()` says the ask still waits (backend API spec,
   * rule 111). `id` is the ask's card's, so the card the call broadcasts and this are the same ask.
   */
  notifyAsk(ask: { readonly id: string; readonly question: string; readonly thread?: string; readonly open: () => boolean }): void;
  /** The devices are asked for a session. */
  rekey(): void;
  /** The account's day and the person's Sparks, which every paid call asks first and books after. */
  readonly spend: {
    allows(): boolean;
    limit(): string | undefined;
    sparks(): { readonly used: number; readonly limit: number };
    record(usd: number, calls?: number): void;
  };
  now(): number;
  /** The person's name, as the call gives it, when your Sylo knows it. */
  personName(): string | undefined;
  /** The model a call's turns call, metered against the account's day. */
  model(): CallModel | undefined;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** Posts an outcome to the run that asked; false when that run has ended. */
  toRun(runId: string, text: string): Promise<boolean>;
  /** An outcome waits in the turns' inbox. */
  toTurns(): void;
  /** Asks to be called back (`alarm`) at `at`. */
  wakeAt(at: number): void;
  /** A call ended: a content-free notification if no connection is open. */
  notify(): void;
  /** Runs `task` in the order frames are handled in. */
  serialize(task: () => Promise<void>): Promise<void>;
  /** Something failed that the person can't see. */
  failed(error: unknown): void;
  /** At home, the relay that runs the line (the home spec, rules 55 to 64); a Sylo in the cloud has none. */
  readonly remote?: RemoteLine;
  /** At home, what placed a call the gate carries out now: its action object, and the device's approval of it. */
  proof?(callId: string): CallProof | undefined;
  /** At home, the person's Transcendence envelope a call was placed under, as the device signed it. */
  envelope?(): Uint8Array | undefined;
  /** At a relay, a call ended: its words and record are handed to the computer (the home spec, rule 61). */
  ended?(callId: string): void;
}

/** The card's words, sealed: what the person's connections show, and what an ended call found and asked. */
interface Words {
  readonly name: string;
  readonly number: string;
  readonly topic: string;
  readonly voice: CallVoice;
  readonly recording: boolean;
  readonly summary?: string;
  readonly facts?: readonly string[];
  readonly asks?: readonly CallAsked[];
}

/** An ask of a call as `call_asks` keeps it: the clear columns, and its words once opened. */
interface AskRow {
  readonly callId: string;
  readonly ask: Ask;
  readonly cardId: string;
  readonly chosen: readonly string[] | undefined;
  readonly followed: boolean;
  readonly version: number;
}

/** What an ask's sealed words hold: the question, the quick replies in the card's order, and the answer once one came in time. */
interface AskWords {
  readonly question: string;
  readonly options: readonly string[];
  readonly answer?: string;
}

/** Where a message of the person's goes when it answers an ask: the call, its ask, and the call's run, whose mail it is committed to. */
export interface AskTarget {
  readonly callId: string;
  readonly askId: number;
  readonly runId: string;
}

/** A choice card of an ask, as an answer to it finds it. */
export interface AskCard {
  readonly target: AskTarget;
  readonly open: boolean;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly thread: string | undefined;
}

/** What a live call's checkpoint holds, sealed to the call's key: everything a restarted object needs to carry on. */
interface Checkpoint {
  readonly brief: CallBrief;
  readonly words: Words;
  readonly voicemail: VoicemailMode;
  readonly vmText?: string;
  readonly callback?: string;
  readonly lines: readonly CallLine[];
  readonly onHold: boolean;
  readonly ledger: TurnLedger;
  /** The model's own end of the call, from `end_call`. */
  readonly modelEnd?: { readonly outcome: ModelOutcome; readonly summary: string; readonly facts: readonly string[] };
  /** Commands sent to the line so far, for each one's own id. */
  readonly commands: number;
}

/** A live call in memory: its key, its token, its checkpoint as it is now, and the turn in flight. */
interface Live {
  readonly id: string;
  readonly key: TraceKey;
  readonly file: Uint8Array;
  readonly token: string;
  cp: Checkpoint;
  version: number;
  inFlight: { readonly key: string; readonly abort: AbortController; readonly done: Promise<TurnAnswer | undefined> } | undefined;
  turnTimes: number[];
  interimAt: number;
}

interface Row {
  readonly callId: string;
  readonly state: CallState;
  readonly openedAt: number;
  readonly placed: "approval" | "envelope" | undefined;
  readonly origin: "turn" | "run";
  readonly work: string;
  readonly thread: string | undefined;
  readonly runId: string | undefined;
  readonly toMac: string | undefined;
  readonly pool: string | undefined;
  readonly minutes: number;
  readonly voicemailOk: boolean;
  readonly dialKey: string | undefined;
  readonly dialedAt: number | undefined;
  readonly controlId: string | undefined;
  readonly answeredAt: number | undefined;
  readonly machine: boolean;
  readonly bookedMs: number;
  readonly meterClosed: boolean;
  readonly usd: number;
  readonly capStep: CapStep | undefined;
  readonly wrapAt: number | undefined;
  readonly endBy: EndedBy | undefined;
  readonly endAt: number | undefined;
  /** When we hung the line up, if we did: its hang-up event is waited for, and asked about once it's late. */
  readonly hungAt: number | undefined;
  readonly endedAt: number | undefined;
  readonly outcome: CallOutcome | undefined;
  readonly seconds: number | undefined;
  readonly reason: string | undefined;
  readonly leftVoicemail: boolean;
  readonly version: number;
  readonly waiting: boolean;
  readonly sealed: Uint8Array;
  /** The minutes an ask of this call waits (the `askWait` it was proposed with); the default when unset. */
  readonly askWait: number | undefined;
  /** The minutes it may hold (its action object's `hold`), and since when it holds now. */
  readonly holdMinutes: number | undefined;
  readonly holdSince: number | undefined;
}

/** The members of an approved or placed call's action object the dial reads (crypto objects spec, rule 162). */
interface Members {
  readonly to: string;
  readonly name: string;
  readonly topic: string;
  readonly purpose: string;
  readonly for: string;
  readonly line: LineKind;
  readonly share: readonly string[];
  readonly callback?: string;
  readonly voice: CallVoice;
  readonly voicemail: VoicemailMode;
  readonly vmText?: string;
  readonly minutes: number;
  readonly hold: number;
  readonly record: boolean;
}

/** A call's side thread as a member, absent for the main thread. */
function threadOf(work: CallWork): { readonly thread?: string } {
  const thread = work.thread();
  return thread === undefined ? {} : { thread };
}

/** Where a call op's result goes: the connection that sent it, or, at a relay, the computer or the device that asked (the home spec, rules 60 and 63). */
export type OpReply = WebSocket | ((frame: CallResultFrame) => void);

/** The refusal of the line's own request: never a reason, never a body beyond the word (design: the route's checks). */
function unauthorized(): Response {
  return new Response("Unauthorized\n", { status: 401 });
}

function tooMany(): Response {
  return new Response("Too many requests\n", { status: 429, headers: { "retry-after": "1" } });
}

export class CallsDesk implements LiveCalls {
  readonly #host: CallsHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  readonly #live = new Map<string, Live>();
  /** Calls being recovered after a restart, so two turns that come at once open the checkpoint once. */
  readonly #recovering = new Map<string, Promise<Live | undefined>>();
  /** A call refused at its dial, by the turn or run and the number, so the card that follows it is that call's own. */
  readonly #refusedAtDial = new Map<string, string>();
  readonly #history: CallHistory;
  #queue: Promise<unknown> = Promise.resolve();
  /** At home, the latest lines of each call the relay runs, by line id, kept in memory for the sync (rule 709); gone with the call. */
  readonly #remoteLines = new Map<string, Map<number, CallLineFrame>>();

  constructor(host: CallsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    const columns = new Set(
      this.#sql
        .exec("PRAGMA table_info(calls)")
        .toArray()
        .map((column) => String(column.name)),
    );
    for (const [name, type] of ADDED_COLUMNS) {
      if (!columns.has(name)) {
        this.#sql.exec(`ALTER TABLE calls ADD COLUMN ${name} ${type}`);
      }
    }
    this.#history = new CallHistory({
      sql: this.#sql,
      storage: host.storage,
      keys: host.keys,
      ...(host.log === undefined ? {} : { log: host.log }),
      ...(host.copies === undefined ? {} : { copies: host.copies }),
      now: () => host.now(),
      takeOp: (now) => host.ops.take(now),
      isLive: (callId) => {
        const row = this.#row(callId);
        return row !== undefined && liveCallStates.has(row.state);
      },
      removeRows: (callId) => {
        this.#sql.exec("DELETE FROM calls WHERE call_id = ?", callId);
        this.#sql.exec("DELETE FROM call_asks WHERE call_id = ?", callId);
      },
      forgetParts: (callId) => host.media.forget(callId),
      deleteBlob: (blob, idem) => host.deleteBlob(blob, idem),
      broadcast: (frame) => host.broadcast(frame),
      sendTo: (socket, frame) => host.sendTo(socket, frame),
      rekey: () => host.rekey(),
      sent: () => host.sent(),
    });
  }

  /** Whether this deployment places calls: the switch is on and the line configured. */
  /**
   * At home every call is the relay's (the home spec, rules 55 to 64): the computer has no line of its own, so its desk keeps the person's side
   * of each call and the relay its line.
   */
  get #relayed(): boolean {
    return this.#host.remote !== undefined;
  }

  get offered(): boolean {
    return this.#host.line !== undefined || this.#host.remote?.offered() === true;
  }

  /** Whether a call is up or on its way: the object keeps its keys and its alarm meanwhile. */
  get busy(): boolean {
    return this.#rows(`state IN (${[...liveCallStates].map(() => "?").join(", ")})`, ...liveCallStates).length > 0;
  }

  // --- The `phone` seam --------------------------------------------------------------------------------------------------------------------

  /** The phone line as the commands of the turn or run `work` reach it (commands spec, rules 115 to 121). */
  phoneFor(work: CallWork): Phone {
    return {
      prepare: (request) => (this.#host.remote === undefined ? this.#prepare(request) : this.#prepareRemote(this.#host.remote, request)),
      refuse: (card) => this.#serially(() => this.#refuseCard(work, card)),
      dial: (call, key) =>
        this.#serially(() => (this.#host.remote === undefined ? this.#dial(work, call, key) : this.#dialRemote(this.#host.remote, work, call, key))),
      get: (id) => this.#serially(async () => this.#view(id)),
    };
  }

  #line(): PhoneLine {
    const line = this.#host.line;
    if (line === undefined) {
      throw new CommandError(CALLS_UNAVAILABLE);
    }
    return line;
  }

  /**
   * The call settings a proposal is built from (client protocol, rule 714): the person's as kept, the defaults until they set any. Recording
   * is on only where the call can be recorded; the person's own voice only while it is ready (else Sylo's first voice, rule 718), and the
   * provider is asked whether it still keeps it; the callback number only when they share it.
   */
  #settings(): CallSettings {
    const kept = this.#host.settings.current();
    const own = kept.voice === "own";
    if (own) {
      this.#host.voice.refresh();
    }
    return {
      for: spokenName(this.#host.personName() ?? ""),
      voice: own && !this.#host.voice.ready() ? "aster" : kept.voice,
      voicemail: kept.voicemail,
      ...(kept.voicemail === "custom" && kept.vmText !== undefined ? { vmText: kept.vmText } : {}),
      hold: kept.hold,
      record: kept.record && (this.#host.remote?.records() ?? this.#host.media.records()),
      ...(kept.shareCallback && kept.callback !== undefined ? { callback: kept.callback } : {}),
    };
  }

  /** Rule 116's second step: the policy before the lookup, the lookup (booked), the line's verdict, a pool number, the Sparks start check. */
  async #prepare(request: { readonly to: string; readonly name: string; readonly key?: string }): Promise<CallPrepared> {
    const { line, config } = this.#line();
    const now = this.#host.now();
    const read = readNumber(request.to);
    if (!read.ok) {
      return { ok: false, refusal: read.refusal };
    }
    const { number } = read;
    const again = request.key === undefined ? undefined : this.#preparedBefore(request.key, number.e164);
    if (again !== undefined) {
      return again;
    }
    const before = await this.#beforeLookup(number, now);
    if (before !== undefined) {
      return this.#refusal(before);
    }
    const kind = await this.#kindOf(line, config, number, request.name, now);
    if (typeof kind !== "string") {
      return this.#refusal(kind.refusal);
    }
    if (poolNumber(config.numbers, number, this.#poolDials(), now) === undefined) {
      return this.#refusal("pool");
    }
    if (!this.#startReserve()) {
      return this.#refusal("sparks");
    }
    const call = newCallId();
    if (request.key !== undefined) {
      this.#sql.exec("INSERT OR IGNORE INTO call_prepared (idem, call_id, line, at) VALUES (?, ?, ?, ?)", request.key, call, kind, now);
    }
    this.#log("call.prepared", { line: kind });
    return { ok: true, call, to: number.e164, line: kind, settings: this.#settings() };
  }

  /** The answer a command a resumed run repeats gets: the same call, never a second lookup. */
  #preparedBefore(key: string, e164: string): CallPrepared | undefined {
    const held = this.#sql.exec("SELECT call_id, line FROM call_prepared WHERE idem = ?", key).toArray()[0];
    const kind = LINE_KINDS.find((each) => each === held?.line);
    return held === undefined || kind === undefined ? undefined : { ok: true, call: String(held.call_id), to: e164, line: kind, settings: this.#settings() };
  }

  /** The checks that cost nothing, before the paid lookup: the person's limits, and the account's day. */
  async #beforeLookup(number: DialNumber, now: number): Promise<CallRefusal | undefined> {
    const mac = await this.#numberMac(number.e164);
    const limit = limitRefusal({
      now,
      live: this.busy,
      calls: this.#placedCalls(mac, number.e164),
      lookups: this.#lookups(),
      to: number.e164,
    });
    // The lookup is paid: the account's day is asked first, and the lookup booked once it is made.
    return limit ?? (this.#host.spend.allows() ? undefined : "sparks");
  }

  /**
   * What line a call goes on: a number `CALL_TEST_LINES` lists as a fixed line; one on the person's own list as `allowed` where this Worker
   * honours that list (client protocol, rule 921), with no lookup and no verdict, every other check staying; else what the paid lookup finds.
   * Where the list isn't honoured, a number on it is looked up as any other, and that it was ignored is logged.
   */
  async #kindOf(
    line: TelnyxLine,
    config: PhoneLine["config"],
    number: DialNumber,
    name: string,
    now: number,
  ): Promise<LineKind | { readonly refusal: CallRefusal }> {
    if (config.testLines.has(number.e164)) {
      return this.#testLine();
    }
    if (this.#onAllowedList(number.e164)) {
      if (config.allowedLines) {
        this.#log("call.allowed_line", {});
        return "allowed";
      }
      this.#log("call.allowed_ignored", {});
    }
    return this.#lineKind(line, number, name, now);
  }

  /** Whether `e164` is on the person's own list of numbers their Sylo may call (rule 919), as their settings hold it now. */
  #onAllowedList(e164: string): boolean {
    return this.#host.settings.current().allowed?.some((each) => each.number === e164) === true;
  }

  /** A number `CALL_TEST_LINES` lists on a local or staging Worker: no lookup and no verdict, taken as a fixed line; every other check stays. */
  #testLine(): LineType {
    this.#log("call.test_line", {});
    return "fixed";
  }

  /** The paid lookup, booked once made, and the line's verdict on what it found. */
  async #lineKind(line: TelnyxLine, number: DialNumber, name: string, now: number): Promise<LineType | { readonly refusal: CallRefusal }> {
    let lookup: Awaited<ReturnType<TelnyxLine["lookup"]>>;
    try {
      lookup = await line.lookup(number.e164);
    } catch (error) {
      this.#log("call.lookup_failed", { code: error instanceof TelnyxError ? error.status : "network" });
      throw new CommandError({ ...CALLS_UNAVAILABLE, message: "The number couldn't be checked just now, so nothing was dialled." }, { cause: error });
    } finally {
      this.#sql.exec("INSERT INTO call_lookups (at) VALUES (?)", now);
    }
    this.#host.spend.record(this.#host.rates.lookupUsd);
    if (!lookup.valid) {
      return { refusal: "line" };
    }
    const verdict = lineVerdict(number, { type: lookup.lineType, callerName: lookup.callerName }, name);
    return verdict.ok ? verdict.kind : { refusal: verdict.refusal };
  }

  #refusal(refusal: CallRefusal): CallPrepared {
    this.#log("call.refused", { reason: refusal, at: "propose" });
    return { ok: false, refusal };
  }

  /** The Sparks start check (design: Sparks): three full minutes left this week, and the account's day allowing a paid call. */
  #startReserve(): boolean {
    return hasStartReserve(this.#leftUsd(), this.#host.rates) && this.#host.spend.allows();
  }

  #leftUsd(): number {
    const week = this.#host.spend.sparks();
    return Math.max(0, week.limit - week.used) / SPARKS_PER_USD;
  }

  /** Rule 117's card: the refused call in the thread with the hand-off. A number that isn't a North American one has no card to hold it. */
  async #refuseCard(work: CallWork, card: { readonly to: string; readonly name: string; readonly topic: string; readonly reason: CallRefusal }): Promise<void> {
    const read = readNumber(card.to);
    if (!read.ok || !/^\+1[2-9]\d{2}[2-9]\d{6}$/u.test(read.number.e164)) {
      this.#log("call.refused_uncarded", { reason: card.reason });
      return;
    }
    const dialled = this.#refusedAtDial.get(`${work.id}:${read.number.e164}`);
    if (dialled !== undefined) {
      this.#refusedAtDial.delete(`${work.id}:${read.number.e164}`);
      return;
    }
    const callId = newCallId();
    const settings = this.#settings();
    const words: Words = {
      name: clip(card.name, MAX_CALL_NAME) || "The business",
      number: read.number.e164,
      topic: clip(card.topic, MAX_CALL_TOPIC) || "A call",
      voice: settings.voice,
      recording: settings.record,
    };
    this.#insert(callId, { state: "refused", work, minutes: 10, reason: card.reason, words });
    this.#tellCall(callId);
  }

  /** The card of an approval the gate opened for a call: the call is `approving` until the card ends (client protocol, rule 701). */
  async cardOpened(work: CallWork, call: { readonly connection: string; readonly members: ActionMembers }): Promise<void> {
    await this.#serially(async () => {
      if (this.#row(call.connection) !== undefined) {
        return;
      }
      const members = readMembers(call.members);
      if (members === undefined) {
        return;
      }
      this.#insert(call.connection, { state: "approving", work, minutes: members.minutes, words: wordsOf(members) });
      this.#tellCall(call.connection);
    });
  }

  /** The approval card of a call ended without placing it: declined, expired, or withdrawn with its turn or run. */
  async cardEnded(connection: string, state: "declined" | "expired" | "closed"): Promise<void> {
    await this.#serially(async () => {
      const row = this.#row(connection);
      if (row?.state !== "approving") {
        return;
      }
      this.#update(connection, { state: state === "declined" ? "declined" : "expired" });
      this.#log("call.card_ended", { state });
      this.#tellCall(connection);
    });
  }

  /**
   * Rule 118: the policy and the Sparks check again, then the call's run, its key, its token and its checkpoint, then the dial. The dial's key
   * is the use's idempotency key, and it is marked before the request leaves, so a dial a restart cut off is never made again.
   */
  async #dial(work: CallWork, call: { readonly id: string; readonly run: string; readonly members: ActionMembers }, key: string): Promise<CallDialled> {
    const { line, config } = this.#line();
    const members = readMembers(call.members);
    if (members === undefined) {
      throw new Error("an approved call's object lacks its members");
    }
    const id = call.id;
    const before = this.#row(id);
    if (before?.dialKey !== undefined || (before !== undefined && FINAL.includes(before.state))) {
      this.#log("call.dial_again", { state: before.state });
      return { outcome: "interrupted" };
    }
    if (before === undefined) {
      this.#insert(id, { state: "approving", work, minutes: members.minutes, words: wordsOf(members) });
    }
    const now = this.#host.now();
    const placed = this.#host.envelopes.placedUnder(id) ? "envelope" : "approval";
    const refusal = await this.#dialRefusal(members, config, now);
    if (refusal !== undefined) {
      this.#update(id, { state: "refused", placed, reason: refusal.refusal });
      this.#refusedAtDial.set(`${work.id}:${members.to}`, id);
      this.#log("call.refused", { reason: refusal.refusal, at: "dial", placed });
      this.#tellCall(id);
      return { outcome: "refused", refusal: refusal.refusal };
    }
    const runId = crypto.randomUUID();
    await this.#host.runs.open({
      runId,
      kind: "call",
      title: `Call ${clip(members.name, 80)}`,
      brief: clip(members.topic, 80),
      source: this.#callSource(work),
    });
    await this.#openLive(id, members, config.tokenKey, now);
    const mac = await this.#numberMac(members.to);
    const from = poolNumber(config.numbers, numberOf(members.to), this.#poolDials(), now);
    if (from === undefined) {
      throw new Error("a call the policy passed has no pool number");
    }
    this.#update(id, {
      state: "starting",
      placed,
      run_id: runId,
      to_mac: mac,
      pool: from,
      voicemail_ok: voicemailAllowed(this.#placedCalls(mac, members.to), members.to, now) ? 1 : 0,
      dial_key: key,
      dialed_at: now,
      hold_minutes: members.hold,
    });
    this.#host.dialled?.(placed);
    // The dial's mark is on disk before the request leaves: a restart after this never dials the call again.
    await synced(this.#host.storage);
    this.#tellCall(id);
    return this.#sendDial({ id, runId, members, from, key, placed }, line, config);
  }

  /** A placed call's own state: its key made in the core, its token, its brief, and its first checkpoint sealed before anything is dialled. */
  async #openLive(id: string, members: Members, tokenKey: Uint8Array, now: number): Promise<void> {
    const callKey = this.#host.keys.createCallKey();
    const token = await mintCallToken(tokenKey, id, this.#host.slot, now);
    const callback = members.callback === undefined ? [] : [`${spokenName(members.for)}'s number for a call back: ${members.callback}`];
    const brief: CallBrief = {
      forName: members.for,
      business: members.name,
      topic: members.topic,
      purpose: members.purpose,
      share: [...members.share, ...callback],
      minutes: members.minutes,
      holdMinutes: members.hold,
      voicemail: members.voicemail,
      recorded: members.record,
      ownVoice: members.voice === "own",
    };
    const cp: Checkpoint = {
      brief,
      words: wordsOf(members),
      voicemail: members.voicemail,
      ...(members.vmText === undefined ? {} : { vmText: members.vmText }),
      ...(members.callback === undefined ? {} : { callback: members.callback }),
      lines: [],
      onHold: false,
      ledger: EMPTY_LEDGER,
      commands: 0,
    };
    const live: Live = { id, key: callKey, file: callKey.export(), token, cp, version: 0, inFlight: undefined, turnTimes: [], interimAt: 0 };
    this.#live.set(id, live);
    this.#saveCheckpoint(live);
  }

  /** The dial itself: ringing once the line took it; refused when it said no outright; cut off when it may or may not have gone out. */
  async #sendDial(
    call: { readonly id: string; readonly runId: string; readonly members: Members; readonly from: string; readonly key: string; readonly placed: string },
    line: TelnyxLine,
    config: PhoneLine["config"],
  ): Promise<CallDialled> {
    const { id, runId, members } = call;
    try {
      const dialled = await line.dial(config.connectionId, {
        to: members.to,
        from: call.from,
        clientState: await mintClientState(config.tokenKey, { call: id, slot: this.#host.slot }),
        timeLimitSecs: LINE_TIME_LIMIT_SECONDS,
        timeoutSecs: RING_TIMEOUT_SECONDS,
        commandId: call.key,
      });
      this.#update(id, { state: "ringing", control_id: dialled.callControlId });
      this.#log("call.placed", { placed: call.placed, line: members.line, minutes: members.minutes });
      this.#tellCall(id);
      this.#wake();
      return { outcome: "dialled" };
    } catch (error) {
      this.#dropLive(id);
      const refused = error instanceof TelnyxError && error.status >= 400 && error.status < 500;
      // Refused outright, nothing went out; any other failure may or may not have reached the line.
      this.#update(id, refused ? { state: "refused", reason: "unavailable" } : { state: "interrupted" });
      this.#log(refused ? "call.dial_refused" : "call.dial_interrupted", { code: error instanceof TelnyxError ? error.status : "network" });
      this.#tellCall(id);
      await this.#host.runs.end(runId, "failed");
      if (refused) {
        throw new CommandError({ ...CALLS_UNAVAILABLE, message: "The phone line didn't take the call, so nothing was dialled." }, { cause: error });
      }
      return { outcome: "interrupted" };
    }
  }

  /**
   * The policy again just before the dial (rule 118): hours, the person's limits, a pool number, the Sparks start check; and for a number the
   * person allowed, that it is still on their list and that this Worker still honours it (client protocol, rule 921).
   */
  async #dialRefusal(members: Members, config: PhoneLine["config"], now: number): Promise<{ readonly refusal: CallRefusal } | undefined> {
    const pool = config.numbers;
    const read = readNumber(members.to);
    if (!read.ok) {
      return { refusal: read.refusal };
    }
    if (members.line === "allowed" && !(config.allowedLines && this.#onAllowedList(read.number.e164))) {
      return { refusal: "line" };
    }
    const mac = await this.#numberMac(read.number.e164);
    const limit = limitRefusal({
      now,
      live: this.busy,
      calls: this.#placedCalls(mac, read.number.e164),
      lookups: this.#lookups(),
      to: read.number.e164,
    });
    if (limit !== undefined) {
      return { refusal: limit };
    }
    if (poolNumber(pool, read.number, this.#poolDials(), now) === undefined) {
      return { refusal: "pool" };
    }
    return this.#startReserve() ? undefined : { refusal: "sparks" };
  }

  // --- At home: the relay runs the line (the home spec, rules 55 to 64) ----------------------------------------------------------------------

  /**
   * Rule 116's second step for a Sylo on the person's computer: the policy and the paid lookup are the relay's (the home spec, rule 56), which
   * books the lookup in the account's ledger there; the settings the call is proposed with are the person's, read here.
   */
  async #prepareRemote(remote: RemoteLine, request: { readonly to: string; readonly name: string; readonly key?: string }): Promise<CallPrepared> {
    if (!remote.offered()) {
      throw new CommandError(CALLS_UNAVAILABLE);
    }
    const read = readNumber(request.to);
    if (!read.ok) {
      return { ok: false, refusal: read.refusal };
    }
    const e164 = read.number.e164;
    const again = request.key === undefined ? undefined : this.#preparedBefore(request.key, e164);
    if (again !== undefined) {
      return again;
    }
    const prepared = await remote.prepare({
      to: e164,
      name: request.name,
      allowed: this.#onAllowedList(e164),
      ...(request.key === undefined ? {} : { key: request.key }),
    });
    if (!prepared.ok) {
      if ("error" in prepared) {
        throw new CommandError({ ...CALLS_UNAVAILABLE, message: "The number couldn't be checked just now, so nothing was dialled." });
      }
      return this.#refusal(prepared.refusal);
    }
    if (request.key !== undefined) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO call_prepared (idem, call_id, line, at) VALUES (?, ?, ?, ?)",
        request.key,
        prepared.call,
        prepared.line,
        this.#host.now(),
      );
    }
    this.#log("call.prepared", { line: prepared.line, at: "relay" });
    return { ok: true, call: prepared.call, to: prepared.to, line: prepared.line, settings: this.#settings() };
  }

  /**
   * Rule 118 for a Sylo on the person's computer: the call goes to the relay with what placed it, the device's approval or the person's
   * envelope, which the relay checks again itself before it runs the policy and dials (the home spec, rule 57). The call's run opens here once
   * the relay dialled, under the id the relay gave it; what the call does after comes in the relay's frames and its ending.
   */
  async #dialRemote(
    remote: RemoteLine,
    work: CallWork,
    call: { readonly id: string; readonly run: string; readonly members: ActionMembers },
    key: string,
  ): Promise<CallDialled> {
    const members = readMembers(call.members);
    if (members === undefined) {
      throw new Error("an approved call's object lacks its members");
    }
    const id = call.id;
    const before = this.#row(id);
    if (before?.dialKey !== undefined || (before !== undefined && FINAL.includes(before.state))) {
      this.#log("call.dial_again", { state: before.state });
      return { outcome: "interrupted" };
    }
    if (before === undefined) {
      this.#insert(id, { state: "approving", work, minutes: members.minutes, words: wordsOf(members) });
    }
    const placed = this.#host.envelopes.placedUnder(id) ? "envelope" : "approval";
    const proof = this.#proofOf(id, placed);
    if (!remote.offered() || proof === undefined) {
      // Nothing the relay could check, or no relay to take it: nothing goes out.
      this.#update(id, { state: "refused", placed, reason: "unavailable" });
      this.#log("call.refused", { reason: "unavailable", at: "dial", placed, via: "relay" });
      this.#tellCall(id);
      throw new CommandError(CALLS_UNAVAILABLE);
    }
    const now = this.#host.now();
    this.#update(id, { state: "starting", placed, dial_key: key, dialed_at: now, hold_minutes: members.hold });
    this.#host.dialled?.(placed);
    // The dial's mark is on disk before the request leaves: a restart after this never asks the relay for the call again.
    await synced(this.#host.storage);
    this.#tellCall(id);
    let answer: RemotePlaced;
    try {
      answer = await remote.place({
        call: id,
        origin: work.origin,
        askWait: this.#row(id)?.askWait ?? this.#host.settings.current().askWait,
        ...proof,
        ...threadOf(work),
      });
    } catch (error) {
      this.#host.failed(error);
      answer = { outcome: "interrupted" };
    }
    return this.#placedRemotely(id, work, members, placed, answer);
  }

  /** What placed a call, as the relay checks it (the home spec, rule 57): the action object and the approval, or the envelope; none to send. */
  #proofOf(id: string, placed: "approval" | "envelope"): Pick<RemotePlace, "action" | "approval" | "envelope"> | undefined {
    const proof = this.#host.proof?.(id);
    if (proof === undefined) {
      return undefined;
    }
    if (placed === "approval") {
      return proof.approval === undefined ? undefined : { action: proof.action, approval: proof.approval };
    }
    const envelope = this.#host.envelope?.();
    return envelope === undefined ? undefined : { action: proof.action, envelope };
  }

  /**
   * Where a call's run came from: a call, in the chat and by the task that placed it, started by the person only when the work that placed it was the person's own. Failing
   * closed: a call is never started by an app (the schema refuses `{app: "call", by: "app"}`), so work an app's task or a Remote session placed is your Sylo's call, never
   * the person's.
   */
  #callSource(work: CallWork): WorkSource {
    const from = work.source();
    return {
      app: "call",
      by: from.by === "person" ? "person" : "sylo",
      ...(from.thread === undefined ? {} : { thread: from.thread }),
      ...(from.run === undefined ? {} : { run: from.run }),
    };
  }

  /** The relay's answer to a place, kept: the run opened under its id, or the call refused or cut off as the relay says. */
  async #placedRemotely(id: string, work: CallWork, members: Members, placed: "approval" | "envelope", answer: RemotePlaced): Promise<CallDialled> {
    switch (answer.outcome) {
      case "dialled":
        await this.#host.runs.open({
          runId: answer.run,
          kind: "call",
          title: `Call ${clip(members.name, 80)}`,
          brief: clip(members.topic, 80),
          source: this.#callSource(work),
        });
        this.#update(id, { run_id: answer.run });
        this.#log("call.placed", { placed, line: members.line, minutes: members.minutes, via: "relay" });
        this.#tellCall(id);
        return { outcome: "dialled" };
      case "refused":
        this.#update(id, { state: "refused", reason: answer.refusal });
        this.#refusedAtDial.set(`${work.id}:${members.to}`, id);
        this.#log("call.refused", { reason: answer.refusal, at: "dial", placed, via: "relay" });
        this.#tellCall(id);
        return { outcome: "refused", refusal: answer.refusal };
      case "interrupted":
        this.#update(id, { state: "interrupted" });
        this.#log("call.dial_interrupted", { code: "relay" });
        this.#tellCall(id);
        return { outcome: "interrupted" };
      default:
        this.#update(id, { state: "refused", reason: "unavailable" });
        this.#log("call.dial_refused", { code: answer.outcome, detail: answer.code });
        this.#tellCall(id);
        throw new CommandError({ ...CALLS_UNAVAILABLE, message: "The phone line didn't take the call, so nothing was dialled." });
    }
  }

  /**
   * A `call` frame the relay sent for a call it runs (the home spec, rule 59): its state and what it shows kept here, under the person's keys,
   * and told to every connection from here, as a Sylo in the cloud tells them. A final state is the relay's answer to the place or its ending to
   * settle (rules 57 and 61), never a frame's. A new ask opens here as it would in the cloud: the question in the thread, its card, the run
   * waiting; an ask the call no longer waits on is closed.
   */
  async remoteFrame(text: string): Promise<void> {
    const decoded = decodeServerFrame(text);
    if (!decoded.ok) {
      this.#log("call.remote_frame", { outcome: "refused" });
      return;
    }
    const { frame } = decoded;
    if (frame.type === "call_line") {
      this.#remoteLine(frame);
      return;
    }
    if (frame.type !== "call") {
      return;
    }
    await this.#serially(async () => this.#applyRemote(frame));
  }

  async #applyRemote(frame: CallFrame): Promise<void> {
    const row = this.#row(frame.callId);
    if (row === undefined || !this.#relayed || FINAL.includes(row.state) || FINAL.includes(frame.state) || frame.state === "approving") {
      return;
    }
    const changes: Record<string, SqlStorageValue> = { state: frame.state };
    if (frame.answered !== undefined) {
      changes.answered_at = frame.answered;
    }
    if (frame.runId !== undefined && row.runId === undefined) {
      changes.run_id = frame.runId;
    }
    const words = this.#wordsOf(row);
    if (words !== undefined && words.recording !== frame.recording) {
      Object.assign(changes, this.#sealedWords(row.callId, row.version + 1, { ...words, recording: frame.recording }));
    }
    this.#update(row.callId, changes);
    const fresh = this.#row(row.callId) ?? row;
    const open = this.#asks(row.callId).find((each) => each.ask.status === "open");
    if (frame.state === "asking" && frame.ask !== undefined && open?.ask.id !== frame.ask.id) {
      await this.#openRemoteAsk(fresh, frame.ask);
    } else if (frame.state !== "asking" && open !== undefined) {
      this.#sql.exec("UPDATE call_asks SET state = 'timed_out' WHERE call_id = ? AND ask_id = ? AND state = 'open'", row.callId, open.ask.id);
      this.#askEnded(fresh, open.ask.id);
    }
    this.#tellCall(row.callId);
  }

  /** An ask the relay opened (rule 704): kept here under its own card's id, said in the thread on the call's run, the run waiting on the person. */
  async #openRemoteAsk(
    row: Row,
    ask: { readonly id: number; readonly cardId: string; readonly question: string; readonly options: readonly string[]; readonly until: number },
  ): Promise<void> {
    if (row.runId === undefined) {
      return;
    }
    const { sealed, waiting } = this.#seal(
      askContext(row.callId, ask.id, 1),
      JSON.stringify({ question: ask.question, options: ask.options } satisfies AskWords),
    );
    const taken = this.#sql.exec(
      "INSERT OR IGNORE INTO call_asks (call_id, ask_id, card_id, state, opened_at, until, version, waiting, sealed) VALUES (?, ?, ?, 'open', ?, ?, 1, ?, ?)",
      row.callId,
      ask.id,
      ask.cardId,
      this.#host.now(),
      ask.until,
      waiting ? 1 : 0,
      sealed.slice().buffer,
    );
    if (taken.rowsWritten === 0) {
      return;
    }
    this.#log("call.ask", { outcome: "opened", ask: ask.id, options: ask.options.length, via: "relay" });
    await this.#host
      .say({ text: ask.question, runId: row.runId, ...(row.thread === undefined ? {} : { thread: row.thread }) })
      .catch((error: unknown) => this.#host.failed(error));
    const held = this.#asks(row.callId).find((each) => each.ask.id === ask.id);
    const card = held === undefined ? undefined : cardOf(held, row.runId);
    if (card !== undefined) {
      this.#host.broadcast(card);
    }
    await this.#host.runs.hold(row.runId, ASK_LABEL).catch((error: unknown) => this.#host.failed(error));
    this.#host.notifyAsk({
      id: ask.cardId,
      question: ask.question,
      ...(row.thread === undefined ? {} : { thread: row.thread }),
      open: () => this.#asks(row.callId).find((each) => each.ask.id === ask.id)?.ask.status === "open",
    });
  }

  /** A `call_line` frame of a call the relay runs: kept in memory for the sync, and told to every connection as it came. */
  #remoteLine(frame: CallLineFrame): void {
    const row = this.#row(frame.callId);
    if (row === undefined || !this.#relayed || !liveCallStates.has(row.state)) {
      return;
    }
    const lines = this.#remoteLines.get(frame.callId) ?? new Map<number, CallLineFrame>();
    lines.delete(frame.id);
    if (frame.gone !== true) {
      lines.set(frame.id, frame);
    }
    for (const id of [...lines.keys()].slice(0, Math.max(0, lines.size - LIVE_LINES_SYNCED))) {
      lines.delete(id);
    }
    this.#remoteLines.set(frame.callId, lines);
    this.#host.broadcast(frame);
  }

  /**
   * A call the relay ran ended (the home spec, rule 61): its card's words and its record, sealed at the relay with no secret, kept here to be
   * sealed again under the person's keys as soon as they are held; its run ended, the turn or run that asked told, a push if nobody is
   * connected. Taken once: an ending sent again after it was kept answers `kept` and changes nothing.
   */
  async remoteEnded(ending: RemoteEnding): Promise<"kept" | "unknown"> {
    return this.#serially(async () => {
      const row = this.#row(ending.callId);
      if (row === undefined || !this.#relayed) {
        return "unknown";
      }
      if (row.state === "ended") {
        return "kept";
      }
      this.#keepEnding(row, ending);
      this.#closeAsks(row);
      this.#remoteLines.delete(ending.callId);
      // Sealed again under the person's keys now if they are held, and the call's last frame told from them.
      this.keysCame();
      this.#log("call.ended", { outcome: ending.outcome, seconds: ending.seconds, via: "relay" });
      this.#tellCall(ending.callId);
      if (row.runId !== undefined) {
        const done = ending.outcome === "done" || ending.outcome === "booked";
        await this.#host.runs.end(row.runId, done ? "done" : "failed").catch((error: unknown) => this.#host.failed(error));
      }
      await this.#tellWork(row, ending.outcome, ending.seconds);
      this.#host.notify();
      return "kept";
    });
  }

  /** An ending's clear columns and its sealed words and record, kept to be sealed again under the person's keys (`keysCame`). */
  #keepEnding(row: Row, ending: RemoteEnding): void {
    this.#host.storage.transactionSync(() => {
      this.#update(ending.callId, {
        state: "ended",
        ended_at: ending.endedAt,
        outcome: ending.outcome,
        seconds: ending.seconds,
        left_voicemail: ending.leftVoicemail ? 1 : 0,
        usd: ending.usd,
        end_at: null,
        version: ending.version,
        waiting: 1,
        sealed: ending.words.slice().buffer,
        ...(ending.answeredAt === undefined ? {} : { answered_at: ending.answeredAt }),
        ...(ending.placed === undefined ? {} : { placed: ending.placed }),
      });
      if (ending.record !== undefined) {
        this.#sql.exec(
          `INSERT INTO call_records (call_id, opened_at, seconds, outcome, audio, version, waiting, sealed) VALUES (?, ?, ?, ?, ?, 1, 1, ?)
           ON CONFLICT (call_id) DO NOTHING`,
          ending.callId,
          row.openedAt,
          ending.seconds,
          ending.outcome,
          ending.audio ? 1 : 0,
          ending.record.slice().buffer,
        );
      }
    });
  }

  // --- At a relay: what the computer is handed ---------------------------------------------------------------------------------------------

  /** An ended call as the computer is handed it (the home spec, rule 61): its clear columns, and its words and record as sealed here. */
  handoff(callId: string): RemoteEnding | undefined {
    const row = this.#row(callId);
    if (row?.state !== "ended" || row.sealed.length === 0) {
      return undefined;
    }
    const record = this.#sql.exec("SELECT audio, sealed FROM call_records WHERE call_id = ?", callId).toArray()[0];
    return {
      callId,
      outcome: row.outcome ?? "failed",
      seconds: row.seconds ?? 0,
      endedAt: row.endedAt ?? row.openedAt,
      leftVoicemail: row.leftVoicemail,
      usd: row.usd,
      version: row.version,
      words: row.sealed,
      record: record?.sealed instanceof ArrayBuffer ? new Uint8Array(record.sealed) : undefined,
      audio: record?.audio === 1,
      ...(row.answeredAt === undefined ? {} : { answeredAt: row.answeredAt }),
      ...(row.placed === undefined ? {} : { placed: row.placed }),
    };
  }

  /**
   * At a relay, a call's words go from the desk's tables (the home spec, rule 13): its card's words, its record, its asks, its checkpoint and its
   * outcome's line. What stays is content-free, the columns the person's limits count (when it was dialled, an HMAC of the number, the pool
   * number, the line's time and cost).
   */
  release(callId: string): void {
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("UPDATE calls SET sealed = ?, waiting = 1 WHERE call_id = ?", new ArrayBuffer(0), callId);
      for (const table of ["call_records", "call_asks", "call_checkpoints", "call_outcomes"]) {
        this.#sql.exec(`DELETE FROM ${table} WHERE call_id = ?`, callId);
      }
    });
  }

  /** At a relay, the run a call was placed with, which the computer opens under the same id (the home spec, rule 57). */
  runOf(callId: string): string | undefined {
    return this.#row(callId)?.runId;
  }

  /** At a relay, whether a call is up or on its way, for the stop a device sends while the computer is away (the home spec, rule 63). */
  isLive(callId: string): boolean {
    const row = this.#row(callId);
    return row !== undefined && liveCallStates.has(row.state);
  }

  /** `sylo call get` (rule 121): the call of that id, or the person's latest. */
  #view(id: string | undefined): CallView | undefined {
    const row = id === undefined ? this.#rows("1 = 1 ORDER BY opened_at DESC LIMIT 1")[0] : this.#row(id);
    if (row === undefined) {
      return undefined;
    }
    const words = this.#wordsOf(row);
    const seconds = row.seconds ?? (row.answeredAt === undefined ? undefined : Math.floor((this.#host.now() - row.answeredAt) / 1000));
    return {
      id: row.callId,
      name: words?.name ?? "the business",
      state: row.state,
      ...(row.outcome === undefined ? {} : { outcome: row.outcome }),
      ...(seconds === undefined ? {} : { seconds }),
      ...(words?.summary === undefined ? {} : { summary: words.summary }),
      facts: words?.facts ?? [],
    };
  }

  // --- The line's events --------------------------------------------------------------------------------------------------------------------

  /** A signed event of the line's for one of this person's calls, taken once by its id. */
  async event(event: PhoneEvent): Promise<void> {
    await this.#serially(async () => {
      const row = this.#takeEvent(event);
      if (row === undefined) {
        return;
      }
      switch (event.type) {
        case "call.answered":
          await this.#answered(row.callId);
          return;
        case "call.machine.premium.detection.ended":
        case "call.machine.detection.ended":
          await this.#machineAnswered(row.callId, String(event.payload.result ?? ""));
          return;
        case "call.hangup":
          await this.#hungUp(row.callId, typeof event.payload.hangup_cause === "string" ? event.payload.hangup_cause : undefined);
          return;
        default:
          return;
      }
    });
  }

  /** The call an event is for, once: undefined for a call this person has no such leg of, or an event taken already. */
  #takeEvent(event: PhoneEvent): Row | undefined {
    const row = this.#row(event.target.call);
    if (row === undefined || event.target.slot !== this.#host.slot) {
      this.#log("call.event", { type: event.type, outcome: "unknown_call" });
      return undefined;
    }
    if (row.controlId !== undefined && event.callControlId !== row.controlId) {
      this.#log("call.event", { type: event.type, outcome: "other_leg" });
      return undefined;
    }
    const taken = this.#sql.exec("INSERT OR IGNORE INTO call_events (call_id, event_id, at) VALUES (?, ?, ?)", row.callId, event.id, this.#host.now());
    if (taken.rowsWritten === 0) {
      this.#log("call.event", { type: event.type, outcome: "duplicate" });
      return undefined;
    }
    if (row.controlId === undefined) {
      this.#update(row.callId, { control_id: event.callControlId });
    }
    this.#log("call.event", { type: event.type, outcome: "taken", state: row.state });
    return row;
  }

  /** The line answered: the first minute booked, the opening said by the line's assistant, which then asks us for every turn. */
  async #answered(callId: string): Promise<void> {
    const row = this.#row(callId);
    if (row === undefined || !PLACED_UNANSWERED.includes(row.state)) {
      return;
    }
    const now = this.#host.now();
    const live = this.#live.get(callId);
    const { line, config } = this.#line();
    this.#update(callId, { state: "live", answered_at: now });
    const booked = meterAnswer(meterOf(row), now, this.#host.rates);
    this.#book(callId, booked.usd, booked.state);
    if (live === undefined || row.controlId === undefined) {
      // A restart while it rang lost the call's key, so no assistant can be started for it: the line is hung up, honestly.
      this.#log("call.lost", { at: "answer" });
      await this.#hangup(callId, "failure");
      return;
    }
    // The recording starts before the opening is chosen: the opening says the call is recorded only once its object has it.
    const recorded = live.cp.brief.recorded && (await this.#setUpRecording(callId, row.controlId, now));
    if (!recorded && live.cp.brief.recorded) {
      live.cp = { ...live.cp, brief: { ...live.cp.brief, recorded: false }, words: { ...live.cp.words, recording: false } };
    }
    const greeting = openingLine({ forName: live.cp.brief.forName, recorded });
    this.#addLines(live, [{ id: nextLineId(live.cp.lines), speaker: "sylo", kind: "said", text: greeting, at: 0, final: true }]);
    const leave = row.voicemailOk ? voicemailOf(live.cp) : undefined;
    try {
      await line.startAssistant(row.controlId, {
        assistantId: config.assistantId,
        edgeOrigin: config.edgeOrigin,
        greeting,
        voice: this.#voiceOf(config.voices, live.cp.words.voice),
        variables: { sylo_call: callId, sylo_token: live.token, sylo_k: encodeBase64url(live.file) },
        voicemail: leave === undefined ? {} : { leave },
        timeLimitSecs: LINE_TIME_LIMIT_SECONDS,
        clientState: await mintClientState(config.tokenKey, { call: callId, slot: this.#host.slot }),
        commandId: `${callId}-assistant`,
      });
    } catch (error) {
      this.#log("call.assistant_failed", { code: error instanceof TelnyxError ? error.status : "network" });
      await this.#hangup(callId, "failure");
      return;
    }
    this.#saveCheckpoint(live);
    this.#log("call.answered", { ring_ms: row.dialedAt === undefined ? undefined : now - row.dialedAt });
    this.#tellCall(callId);
    this.#wake();
  }

  /** The line's voice a call speaks in: Sylo's by name, or the person's own while it is ready, else Sylo's first (a call keeps its voice: rule 718). */
  #voiceOf(voices: Readonly<Partial<Record<string, string>>>, voice: CallVoice): string {
    if (voice !== "own") {
      return voiceId(voices, voice);
    }
    const own = this.#host.voice.ownVoice();
    if (own === undefined) {
      this.#log("call.voice", { outcome: "own_unready" });
    }
    return own ?? voiceId(voices, "aster");
  }

  /** Sets the call's own object up to record from the answer; false when it can't be, so the call goes on unrecorded and says so. */
  async #setUpRecording(callId: string, callControlId: string, answeredAt: number): Promise<boolean> {
    try {
      return await this.#host.media.setup({ call: callId, slot: this.#host.slot, record: true, callControlId, answeredAt });
    } catch (error) {
      this.#log("call.recording_off", { code: error instanceof Error ? error.name : "unknown" });
      return false;
    }
  }

  // --- The recording and listen-in's questions -------------------------------------------------------------------------------------------

  /** One of the person's calls as listen-in sees it (`LiveCalls`): whether it is up or on its way, and whether it keeps audio. */
  call(callId: string): ListenableCall | undefined {
    const row = this.#row(callId);
    if (row === undefined) {
      return undefined;
    }
    const words = this.#live.get(callId)?.cp.words ?? this.#wordsOf(row);
    return { up: liveCallStates.has(row.state), records: words?.recording === true };
  }

  /** What the call's object reported of its recording: a part begun after a gap becomes a `gap` line; a stream lost for good is logged. */
  async recording(event: RecordingEvent): Promise<void> {
    await this.#serially(async () => {
      const live = this.#live.get(event.call);
      const row = this.#row(event.call);
      if (event.type === "stream_lost") {
        this.#log("call.recording_off", { code: "stream_lost" });
        return;
      }
      if (event.type !== "part_started" || event.sequence === 0 || event.gapMs <= 0 || live === undefined || row?.answeredAt === undefined) {
        return;
      }
      const at = Math.min(MAX_CALL_AT, Math.max(0, event.offsetMs - event.gapMs));
      const gap = Math.min(MAX_CALL_AT, Math.round(event.gapMs));
      this.#addLines(live, [{ id: nextLineId(live.cp.lines), speaker: "sylo", kind: "gap", text: String(gap), at, final: true }]);
      this.#saveCheckpoint(live);
    });
  }

  /** The answering-machine check heard a machine: the line's assistant leaves the voicemail, or none, and the call ends soon after. */
  async #machineAnswered(callId: string, result: string): Promise<void> {
    const row = this.#row(callId);
    if (row === undefined || FINAL.includes(row.state) || !/^(machine|fax)/u.test(result)) {
      return;
    }
    const live = this.#live.get(callId);
    const leaves = row.voicemailOk && live?.cp.voicemail !== "none";
    this.#update(callId, {
      machine: 1,
      ...(ANSWERED.includes(row.state) ? { state: "voicemail" } : {}),
      end_at: this.#host.now() + (leaves ? VOICEMAIL_MS : 0),
    });
    this.#tellCall(callId);
    if (!leaves) {
      await this.#hangup(callId, undefined);
      return;
    }
    this.#wake();
  }

  /** The line hung up: the call ends, its outcome from what happened. */
  async #hungUp(callId: string, cause: string | undefined): Promise<void> {
    const row = this.#row(callId);
    if (row === undefined || FINAL.includes(row.state)) {
      return;
    }
    await this.#end(callId, { cause });
  }

  // --- The turns ---------------------------------------------------------------------------------------------------------------------------

  /**
   * A turn the line's assistant asked for, whose bearer and token the route checked: the call must be this person's and up (the route's third
   * check), at most `TURNS_PER_SECOND` a second and one at a time (the fourth). A turn already answered is answered again with the same words.
   */
  async turn(turn: PhoneTurn): Promise<Response> {
    const admitted = await this.#admit(turn);
    if (admitted instanceof Response) {
      return admitted;
    }
    const { row, live, answeredAt } = admitted;
    const now = this.#host.now();
    const key = turnKey(turn.request.history) ?? "0-start";
    const context: ChunkContext = { id: `chatcmpl-${row.callId.slice(0, 8)}-${key}`, created: Math.floor(now / 1000), model: CALL_MODEL };
    const again = await this.#again(live, key, turn, context);
    if (again !== undefined) {
      return again;
    }
    // The callee spoke again while the last answer was still going: that answer is cut where it was.
    live.inFlight?.abort.abort();
    const elapsed = Math.max(0, now - answeredAt);
    this.#diff(live, turn.request.history, elapsed);
    const trigger = [...turn.request.history].reverse().find((message) => message.role !== "assistant" && message.role !== "tool")?.trigger;
    const asks = this.#asks(row.callId);
    const prompt = buildCallPrompt({
      brief: live.cp.brief,
      lines: live.cp.lines,
      asks: { asks: asks.map((each) => each.ask) },
      onHold: live.cp.onHold,
      elapsedMs: elapsed,
      ...(trigger === undefined ? {} : { trigger }),
      canAsk: true,
    });
    const lead = trigger === "no-answer" ? this.#followUp(row.callId, asks, live) : undefined;
    const abort = new AbortController();
    const answered = answerTurn({
      model: this.#host.model(),
      messages: modelMessages(prompt.system, prompt.messages, now),
      offered: turn.request.offeredTools,
      stream: turn.request.stream,
      context,
      signal: abort.signal,
      now: () => this.#host.now(),
      spoken: (spoken) => this.#spoken(live, spoken, answeredAt),
      ...(lead === undefined ? {} : { lead }),
    });
    const done = answered.outcome.then(
      (outcome) => this.#serially(() => this.#turnEnded(live, key, outcome, turn.fallback, now)),
      (error: unknown) => {
        this.#host.failed(error);
        return undefined;
      },
    );
    live.inFlight = { key, abort, done };
    void done.finally(() => {
      if (live.inFlight?.key === key) {
        live.inFlight = undefined;
      }
    });
    return answered.response;
  }

  /** The route's third and fourth checks: the call is this person's and up, its key opens its checkpoint, and the line isn't flooding it. */
  async #admit(turn: PhoneTurn): Promise<{ readonly row: Row; readonly live: Live; readonly answeredAt: number } | Response> {
    const row = this.#row(turn.target.call);
    if (row === undefined || turn.target.slot !== this.#host.slot || !liveCallStates.has(row.state) || row.answeredAt === undefined) {
      this.#log("call.turn", { outcome: "refused", why: row === undefined ? "unknown" : "not_live" });
      return unauthorized();
    }
    const live = this.#live.get(row.callId) ?? (await this.#recovered(row, turn.request.metadata.k));
    if (live === undefined) {
      this.#log("call.turn", { outcome: "refused", why: "no_key" });
      return unauthorized();
    }
    const now = this.#host.now();
    live.turnTimes = [...live.turnTimes.filter((at) => at > now - 1000), now];
    if (live.turnTimes.length > TURNS_PER_SECOND) {
      this.#log("call.turn", { outcome: "throttled" });
      return tooMany();
    }
    return { row, live, answeredAt: row.answeredAt };
  }

  /** A turn asked for again: answered whole with the words it got, or with those of the same turn still being answered. */
  async #again(live: Live, key: string, turn: PhoneTurn, context: ChunkContext): Promise<Response | undefined> {
    const given = answeredTurn(live.cp.ledger, key);
    if (given !== undefined) {
      this.#log("call.turn", { outcome: "again", fallback: turn.fallback });
      return whole(turn.request.stream, context, given);
    }
    if (live.inFlight?.key !== key) {
      return undefined;
    }
    const done = await live.inFlight.done;
    this.#log("call.turn", { outcome: "joined", fallback: turn.fallback });
    return whole(turn.request.stream, context, done ?? { text: "", toolCalls: [] });
  }

  /** A turn ended: its answer kept for a retry, our tools acted on, the checkpoint sealed. Undefined for a turn cut before it ended. */
  async #turnEnded(live: Live, key: string, outcome: SpokenTurn | undefined, fallback: boolean, startedAt: number): Promise<TurnAnswer | undefined> {
    if (outcome === undefined) {
      this.#log("call.turn", { outcome: "cut", fallback });
      this.#saveCheckpoint(live);
      return undefined;
    }
    const answer: TurnAnswer = { text: outcome.text, toolCalls: outcome.lineTools };
    const before = live.cp;
    live.cp = withOwnTools({ ...before, ledger: rememberAnswer(before.ledger, key, answer) }, outcome.own);
    this.#saveCheckpoint(live);
    this.#log("call.turn", {
      outcome: outcome.failed ? "failed" : "answered",
      tries: outcome.tries,
      first_word_ms: outcome.firstWordMs,
      ms: this.#host.now() - startedAt,
      tools: outcome.lineTools.length + outcome.own.length,
      fallback,
    });
    this.#afterTurn(live, live.cp.onHold !== before.onHold, outcome.failed);
    const asked = outcome.own.find((each) => each.tool === "ask_person");
    if (asked?.tool === "ask_person" && !outcome.failed && live.cp.modelEnd === undefined) {
      await this.#openAsk(live, asked);
    }
    return answer;
  }

  /** What a turn's end changes of the call: on hold or back, and the hang-up that follows a goodbye the line may not act on. */
  #afterTurn(live: Live, holdChanged: boolean, failed: boolean): void {
    const row = this.#row(live.id);
    if (row === undefined || FINAL.includes(row.state)) {
      return;
    }
    if (holdChanged) {
      // The hold limit counts from when the business put the call on hold, whatever the call shows meanwhile (an ask).
      this.#update(live.id, { hold_since: live.cp.onHold ? this.#host.now() : null });
    }
    if (holdChanged && (row.state === "live" || row.state === "hold")) {
      this.#update(live.id, { state: live.cp.onHold ? "hold" : "live" });
      this.#tellCall(live.id);
    }
    if (failed || live.cp.modelEnd !== undefined) {
      // The answer told the line to hang up; if it doesn't, our own hang-up follows the goodbye.
      this.#update(live.id, { end_by: row.endBy ?? (failed ? "failure" : "model"), end_at: this.#host.now() + GOODBYE_MS });
      this.#wake();
    }
  }

  #recovered(row: Row, k: string | undefined): Promise<Live | undefined> {
    const going = this.#recovering.get(row.callId);
    if (going !== undefined) {
      return going;
    }
    const recovery = this.#recover(row, k).finally(() => this.#recovering.delete(row.callId));
    this.#recovering.set(row.callId, recovery);
    return recovery;
  }

  /** Recovers a call a restart took out of memory: its key from the turn's variables, then its checkpoint opened in the core. */
  async #recover(row: Row, k: string | undefined): Promise<Live | undefined> {
    const file = k === undefined ? undefined : decodeBase64url(k);
    const key = file === undefined ? undefined : this.#host.keys.importCallKey(file);
    const held = this.#sql.exec("SELECT version, sealed FROM call_checkpoints WHERE call_id = ?", row.callId).toArray()[0];
    if (file === undefined || key === undefined || held === undefined || !(held.sealed instanceof ArrayBuffer)) {
      key?.drop();
      return undefined;
    }
    const version = Number(held.version);
    const opened = this.#host.keys.openCallCheckpoint(key, checkpointId(row.callId, version), new Uint8Array(held.sealed));
    const cp = opened === undefined ? undefined : readCheckpoint(opened);
    if (cp === undefined) {
      key.drop();
      return undefined;
    }
    const { config } = this.#line();
    const token = await mintCallToken(config.tokenKey, row.callId, this.#host.slot, this.#host.now());
    const live: Live = { id: row.callId, key, file, token, cp, version, inFlight: undefined, turnTimes: [], interimAt: 0 };
    this.#live.set(row.callId, live);
    this.#log("call.recovered", { lines: cp.lines.length, version });
    return live;
  }

  /** Brings the transcript in line with what the line says was said, and tells the person's devices what changed. */
  #diff(live: Live, history: PhoneTurn["request"]["history"], at: number): void {
    const diff = diffTranscript(live.cp.lines, history, { at: Math.min(at, MAX_CALL_AT) });
    if (diff.added.length === 0 && diff.revised.length === 0 && diff.unsaid.length === 0) {
      return;
    }
    live.cp = { ...live.cp, lines: diff.lines };
    for (const line of [...diff.added, ...diff.revised]) {
      this.#tellLine(live.id, line);
    }
    for (const id of diff.unsaid) {
      this.#host.broadcast({ type: "call_line", callId: live.id, id, gone: true });
    }
  }

  /** What was said in the turn going on, as it goes: fillers and keys pressed as lines, your Sylo's words growing until each clause ends. */
  #spoken(live: Live, spoken: Spoken, answeredAt: number): void {
    const now = this.#host.now();
    const at = Math.min(MAX_CALL_AT, Math.max(0, now - answeredAt));
    const lines = live.cp.lines;
    const last = lines.at(-1);
    if (spoken.kind === "filler") {
      this.#addLines(live, [{ id: nextLineId(lines), speaker: "sylo", kind: "filler", text: spoken.text, at, final: true }]);
      return;
    }
    if (spoken.kind === "press") {
      this.#addLines(live, [{ id: nextLineId(lines), speaker: "sylo", kind: "press", text: spoken.digits, at, final: true }]);
      return;
    }
    const growing = last !== undefined && last.speaker === "sylo" && last.kind === "said" && !last.final;
    const line: CallLine = growing
      ? { ...last, text: spoken.text, final: spoken.final }
      : { id: nextLineId(lines), speaker: "sylo", kind: "said", text: spoken.text, at, final: spoken.final };
    live.cp = { ...live.cp, lines: growing ? [...lines.slice(0, -1), line] : [...lines, line] };
    if (spoken.final || now - live.interimAt >= INTERIM_EVERY_MS) {
      live.interimAt = now;
      this.#tellLine(live.id, line);
    }
  }

  #addLines(live: Live, added: readonly CallLine[]): void {
    live.cp = { ...live.cp, lines: [...live.cp.lines, ...added] };
    for (const line of added) {
      this.#tellLine(live.id, line);
    }
  }

  // --- Asking the person (rules 704 and 705) ----------------------------------------------------------------------------------------------

  /**
   * The model asked the person (`ask_person`): the question goes into the thread as your Sylo's message on the call's run, with a choice card of
   * the quick replies; the call is `asking` and its run waits, so presence is `needs-you`; a push goes past the hourly limit if nobody is
   * connected. The wait is the person's `askWait` the call was proposed with. A call asks at most three times, one at a time.
   */
  async #openAsk(live: Live, call: { readonly question: string; readonly options: readonly string[] }): Promise<void> {
    const row = this.#row(live.id);
    if (row?.runId === undefined || !ANSWERED.includes(row.state) || row.state === "voicemail" || row.endBy !== undefined) {
      this.#log("call.ask", { outcome: "refused", why: "state" });
      return;
    }
    const question = clip(call.question, MAX_ASK_QUESTION);
    const options = [...new Set(call.options.map((option) => clip(option, MAX_ASK_OPTION)).filter((option) => option !== ""))].slice(0, MAX_ASK_OPTIONS);
    if (question === "" || !this.#host.keys.holds("conversation")) {
      this.#log("call.ask", { outcome: "refused", why: question === "" ? "empty" : "no_keys" });
      return;
    }
    const now = this.#host.now();
    const started = startAsk(this.#askState(live.id), { question, options, now, waitMs: askWaitMs(row.askWait) });
    if (!started.ok) {
      this.#log("call.ask", { outcome: "refused", why: started.refusal });
      return;
    }
    const { ask } = started;
    const { sealed, waiting } = this.#seal(askContext(live.id, ask.id, 1), JSON.stringify({ question, options } satisfies AskWords));
    this.#sql.exec(
      "INSERT INTO call_asks (call_id, ask_id, card_id, state, opened_at, until, version, waiting, sealed) VALUES (?, ?, ?, 'open', ?, ?, 1, ?, ?)",
      live.id,
      ask.id,
      newCallId(),
      now,
      ask.until,
      waiting ? 1 : 0,
      sealed.slice().buffer,
    );
    this.#update(live.id, { state: "asking" });
    this.#log("call.ask", { outcome: "opened", ask: ask.id, options: options.length, wait_ms: ask.until - now });
    await this.#host
      .say({ text: question, runId: row.runId, ...(row.thread === undefined ? {} : { thread: row.thread }) })
      .catch((error: unknown) => this.#host.failed(error));
    const held = this.#asks(live.id).find((each) => each.ask.id === ask.id);
    const card = held === undefined ? undefined : cardOf(held, row.runId);
    if (card !== undefined) {
      this.#host.broadcast(card);
    }
    this.#tellCall(live.id);
    await this.#host.runs.hold(row.runId, ASK_LABEL).catch((error: unknown) => this.#host.failed(error));
    if (held !== undefined) {
      this.#host.notifyAsk({
        id: held.cardId,
        question,
        ...(row.thread === undefined ? {} : { thread: row.thread }),
        open: () => this.#asks(live.id).find((each) => each.ask.id === ask.id)?.ask.status === "open",
      });
    }
    this.#wake();
  }

  /**
   * The ask a message of the person's answers, if it answers one (rules 29 and 704): an ask open and in time, on a call that is up, whose run the
   * message names or in whose thread it is written; words alone, short of a stop, a question of their own or more than an answer holds.
   */
  askFor(message: AnswerCandidate): AskTarget | undefined {
    if (!answerable(message)) {
      return undefined;
    }
    for (const held of this.#sql.exec("SELECT call_id, ask_id FROM call_asks WHERE state = 'open' AND until > ?", this.#host.now()).toArray()) {
      const row = this.#row(String(held.call_id));
      if (row?.runId === undefined || !liveCallStates.has(row.state)) {
        continue;
      }
      if (message.runId === undefined ? row.thread === message.thread : message.runId === row.runId) {
        return { callId: row.callId, askId: Number(held.ask_id), runId: row.runId };
      }
    }
    return undefined;
  }

  /** The ask a message of the person's answers late, if any: the latest of the thread's whose wait ran out with no answer, within half an hour. */
  lateFor(message: AnswerCandidate): { readonly callId: string; readonly askId: number } | undefined {
    if (!answerable(message) || message.runId !== undefined) {
      return undefined;
    }
    const since = this.#host.now() - LATE_ANSWER_MS;
    for (const held of this.#sql
      .exec("SELECT call_id, ask_id FROM call_asks WHERE state = 'timed_out' AND late = 0 AND until > ? ORDER BY until DESC", since)
      .toArray()) {
      const row = this.#row(String(held.call_id));
      if (row !== undefined && row.thread === message.thread) {
        return { callId: row.callId, askId: Number(held.ask_id) };
      }
    }
    return undefined;
  }

  /** The ask whose choice card `cardId` is, as an answer to it finds it; undefined for a card that isn't an ask's (or whose words can't be read). */
  askCard(cardId: string): AskCard | undefined {
    const found = this.#sql.exec("SELECT call_id FROM call_asks WHERE card_id = ?", cardId).toArray()[0];
    const callId = found === undefined ? undefined : String(found.call_id);
    const held = callId === undefined ? undefined : this.#asks(callId).find((each) => each.cardId === cardId);
    const row = callId === undefined ? undefined : this.#row(callId);
    if (held === undefined || row?.runId === undefined) {
      return undefined;
    }
    return {
      target: { callId: row.callId, askId: held.ask.id, runId: row.runId },
      open: held.ask.status === "open" && held.ask.until > this.#host.now() && liveCallStates.has(row.state),
      options: held.ask.options.map((label, index) => ({ id: optionId(index), label })),
      thread: row.thread,
    };
  }

  /** The card of an ask as it is now, for an answer it couldn't take (rule 36). */
  askCardFrame(cardId: string): CardFrame | undefined {
    const found = this.#sql.exec("SELECT call_id FROM call_asks WHERE card_id = ?", cardId).toArray()[0];
    const held = found === undefined ? undefined : this.#asks(String(found.call_id)).find((each) => each.cardId === cardId);
    return held === undefined ? undefined : cardOf(held, this.#row(held.callId)?.runId);
  }

  /**
   * The person answered an ask, by a quick reply (`chosen`, the options' ids) or in their own words, already committed to the thread (rule 705).
   * In time and while the call is up, it goes into the call at once: the card becomes `answered` (`closed` for words of their own), the call
   * leaves `asking`, its run goes on, and the line's assistant takes a turn to say it. Otherwise it is recorded as late and never spoken.
   */
  async answered(target: { readonly callId: string; readonly askId: number }, text: string, chosen?: readonly string[]): Promise<void> {
    await this.#serially(async () => {
      const asks = this.#asks(target.callId);
      const held = asks.find((each) => each.ask.id === target.askId);
      const row = this.#row(target.callId);
      if (held === undefined || row === undefined) {
        return;
      }
      const now = this.#host.now();
      const answer = clip(text, MAX_ASK_ANSWER);
      const result = answerAsk({ asks: asks.map((each) => each.ask) }, target.askId, answer, now);
      if (result.outcome === "ignored") {
        return;
      }
      if (result.outcome === "chat_only" || !liveCallStates.has(row.state) || answer === "") {
        this.#markLate(row, held);
        return;
      }
      const version = held.version + 1;
      const words: AskWords = { question: held.ask.question, options: held.ask.options, answer };
      const { sealed, waiting } = this.#seal(askContext(row.callId, held.ask.id, version), JSON.stringify(words));
      this.#sql.exec(
        "UPDATE call_asks SET state = 'answered', chosen = ?, version = ?, waiting = ?, sealed = ? WHERE call_id = ? AND ask_id = ?",
        chosen === undefined || chosen.length === 0 ? null : chosen.join(","),
        version,
        waiting ? 1 : 0,
        sealed.slice().buffer,
        row.callId,
        held.ask.id,
      );
      this.#askEnded(row, held.ask.id);
      this.#log("call.ask", { outcome: "answered", ask: held.ask.id, via: chosen === undefined ? "words" : "card", ms: now - held.ask.openedAt });
      await this.#speak(row, held.ask.id, answer, chosen);
      this.#wake();
    });
  }

  /** An answer in time spoken on the call: by the line's assistant's next turn, or, for a call the relay runs, by the relay (the home spec, rule 60). */
  async #speak(row: Row, askId: number, answer: string, chosen: readonly string[] | undefined): Promise<void> {
    if (this.#relayed) {
      this.#host.remote?.answer(row.callId, askId, answer, chosen);
      return;
    }
    await this.#trigger(row.callId, "answer");
  }

  /** A message of the person's came after an ask's wait (rule 705): it is a message like any other, and the ask is marked `late`. */
  async lateAnswer(target: { readonly callId: string; readonly askId: number }): Promise<void> {
    await this.#serially(async () => {
      const row = this.#row(target.callId);
      const held = this.#asks(target.callId).find((each) => each.ask.id === target.askId);
      if (row !== undefined && held !== undefined) {
        this.#markLate(row, held);
      }
    });
  }

  /** Open asks whose wait ran out (the alarm): each is `timed_out`, its card `closed`, and the line's assistant says the person will follow up. */
  async #expireAsks(now: number): Promise<void> {
    for (const due of this.#sql.exec("SELECT call_id, ask_id, opened_at FROM call_asks WHERE state = 'open' AND until <= ?", now).toArray()) {
      const callId = String(due.call_id);
      const askId = Number(due.ask_id);
      // A call the relay runs times its asks out there, and its frames say so (the home spec, rule 59).
      if (this.#relayed) {
        continue;
      }
      this.#sql.exec("UPDATE call_asks SET state = 'timed_out' WHERE call_id = ? AND ask_id = ? AND state = 'open'", callId, askId);
      const row = this.#row(callId);
      if (row === undefined) {
        continue;
      }
      this.#askEnded(row, askId);
      this.#log("call.ask", { outcome: "timed_out", ask: askId, ms: now - Number(due.opened_at) });
      if (liveCallStates.has(row.state)) {
        await this.#trigger(callId, "no-answer");
      }
    }
  }

  /** An ask stopped waiting: its card shows how it ended, the call leaves `asking` for where it was, and its run goes on. */
  #askEnded(row: Row, askId: number): void {
    const held = this.#asks(row.callId).find((each) => each.ask.id === askId);
    const card = held === undefined ? undefined : cardOf(held, row.runId);
    if (card !== undefined) {
      this.#host.broadcast(card);
    }
    if (row.state === "asking") {
      this.#update(row.callId, { state: this.#live.get(row.callId)?.cp.onHold === true ? "hold" : "live" });
      this.#tellCall(row.callId);
    }
    if (row.runId !== undefined) {
      this.#host.runs.hold(row.runId, undefined).catch((error: unknown) => this.#host.failed(error));
    }
  }

  /** The follow-up line a turn after an ask's wait ran out leads with, once for each ask (design: asking the person). */
  #followUp(callId: string, asks: readonly AskRow[], live: Live): string | undefined {
    const ask = [...asks].reverse().find((each) => each.ask.status === "timed_out" && !each.followed);
    if (ask === undefined) {
      return undefined;
    }
    this.#sql.exec("UPDATE call_asks SET followed = 1 WHERE call_id = ? AND ask_id = ?", callId, ask.ask.id);
    return followUpLine(live.cp.brief.forName);
  }

  /** An ask's answer came late: marked so, and an ended call's card and record say so too (rule 705). The answer itself is the thread's alone. */
  #markLate(row: Row, held: AskRow): void {
    if (held.ask.late === true || held.ask.status === "answered") {
      return;
    }
    this.#sql.exec("UPDATE call_asks SET late = 1, state = 'timed_out' WHERE call_id = ? AND ask_id = ?", row.callId, held.ask.id);
    this.#log("call.ask", { outcome: "late", ask: held.ask.id, ended: row.state === "ended" });
    if (row.state !== "ended") {
      return;
    }
    const late = (asks: readonly CallAsked[] | undefined): CallAsked[] | undefined =>
      asks?.map((ask) => (ask.id === held.ask.id && ask.status === "timed_out" ? { ...ask, late: true as const } : ask));
    const words = this.#wordsOf(row);
    if (words !== undefined) {
      const asks = late(words.asks);
      this.#update(row.callId, this.#sealedWords(row.callId, row.version + 1, { ...words, ...(asks === undefined ? {} : { asks }) }));
      this.#tellCall(row.callId);
    }
    this.#rewriteRecord(row.callId, (record) => {
      const asks = late(record.asks);
      return asks === undefined ? record : { ...record, asks };
    });
  }

  /** The call's open asks closed as it ends: each `timed_out`, its card `closed`. Answers every ask of the call as the record keeps it. */
  #closeAsks(row: Row): CallAsked[] {
    const asks = this.#asks(row.callId);
    for (const each of asks) {
      if (each.ask.status === "open") {
        this.#sql.exec("UPDATE call_asks SET state = 'timed_out' WHERE call_id = ? AND ask_id = ?", row.callId, each.ask.id);
        const card = cardOf({ ...each, ask: { ...each.ask, status: "timed_out" } }, row.runId);
        if (card !== undefined) {
          this.#host.broadcast(card);
        }
      }
    }
    return closeAsks({ asks: asks.map((each) => each.ask) }).asks.map(askedOf);
  }

  /** The call's asks as kept, oldest first, their words opened; those whose words can't be read now are left out. */
  #asks(callId: string): AskRow[] {
    if (!this.#host.keys.holds("conversation")) {
      return [];
    }
    return this.#sql
      .exec("SELECT * FROM call_asks WHERE call_id = ? ORDER BY ask_id", callId)
      .toArray()
      .flatMap((row): AskRow[] => {
        const askId = Number(row.ask_id);
        const version = Number(row.version);
        if (row.waiting === 1 || !(row.sealed instanceof ArrayBuffer)) {
          return [];
        }
        let words: AskWords | undefined;
        try {
          words = readAskWords(new TextDecoder().decode(this.#host.keys.open(askContext(callId, askId, version), new Uint8Array(row.sealed))));
        } catch (error) {
          this.#host.failed(error);
        }
        if (words === undefined) {
          return [];
        }
        const ask: Ask = {
          id: askId,
          question: words.question,
          options: words.options,
          openedAt: Number(row.opened_at),
          until: Number(row.until),
          status: (["open", "answered", "timed_out"] as const).find((each) => each === row.state) ?? "timed_out",
          ...(words.answer === undefined ? {} : { answer: words.answer }),
          ...(row.late === 1 ? { late: true } : {}),
        };
        const chosen = row.chosen === null ? undefined : String(row.chosen).split(",");
        return [{ callId, ask, cardId: String(row.card_id), chosen, followed: row.followed === 1, version }];
      });
  }

  #askState(callId: string): AsksState {
    return { asks: this.#asks(callId).map((each) => each.ask) };
  }

  /** The cards of the asks still open, for the sync (rule 39's open cards). */
  askCardFrames(): CardFrame[] {
    if (!this.offered) {
      return [];
    }
    return this.#sql
      .exec("SELECT DISTINCT call_id FROM call_asks WHERE state = 'open'")
      .toArray()
      .flatMap((each) => {
        const callId = String(each.call_id);
        const runId = this.#row(callId)?.runId;
        return this.#asks(callId).flatMap((held) => {
          const card = held.ask.status === "open" ? cardOf(held, runId) : undefined;
          return card === undefined ? [] : [card];
        });
      });
  }

  // --- The person's ops ---------------------------------------------------------------------------------------------------------------------

  /** Tell Sylo (rule 706): a note only your Sylo hears, in its next words on the call. At home, the relay that runs the call takes it. */
  async note(socket: OpReply, frame: CallNoteFrame): Promise<void> {
    await this.#serially(async () => {
      const refused = this.#opRefusal(frame.callId);
      if (refused !== undefined) {
        this.#answer(socket, frame.opId, refused);
        return;
      }
      if (this.#host.remote !== undefined) {
        this.#answer(socket, frame.opId, await this.#host.remote.op(frame.callId, "note", frame.text));
        return;
      }
      const live = this.#live.get(frame.callId);
      const row = this.#row(frame.callId);
      if (live === undefined || row === undefined) {
        // A restart took the call's transcript out of memory until the line's next turn brings its key back.
        this.#answer(socket, frame.opId, "refused");
        return;
      }
      const at = row.answeredAt === undefined ? 0 : Math.min(MAX_CALL_AT, this.#host.now() - row.answeredAt);
      this.#addLines(live, [{ id: nextLineId(live.cp.lines), speaker: "you", kind: "note", text: frame.text, at, final: true }]);
      this.#saveCheckpoint(live);
      this.#log("call.note", { state: row.state });
      this.#answer(socket, frame.opId);
      if (ANSWERED.includes(row.state) && row.state !== "hold") {
        await this.#trigger(frame.callId, "note");
      }
    });
  }

  /** End (rule 707): a goodbye if the call is up, then the hang-up; the call ends `you`. At home, the relay that runs the call carries it out. */
  async endCall(socket: OpReply, frame: CallEndFrame): Promise<void> {
    await this.#serially(async () => {
      const refused = this.#opRefusal(frame.callId);
      if (refused !== undefined) {
        this.#answer(socket, frame.opId, refused);
        return;
      }
      const row = this.#row(frame.callId);
      if (row === undefined) {
        return;
      }
      if (this.#host.remote !== undefined) {
        this.#answer(socket, frame.opId, await this.#host.remote.op(frame.callId, "end"));
        return;
      }
      this.#answer(socket, frame.opId);
      this.#log("call.end_asked", { state: row.state });
      if (!ANSWERED.includes(row.state)) {
        await this.#hangup(row.callId, "person");
        return;
      }
      this.#update(row.callId, { end_by: "person", end_at: this.#host.now() + GOODBYE_MS });
      await this.#trigger(row.callId, "goodbye");
      this.#wake();
    });
  }

  /** Why a note or an End isn't carried out (rule 708), in the server's order; undefined when it is. */
  #opRefusal(callId: string): CallResultFrame["code"] | undefined {
    if (!this.offered) {
      return "unavailable";
    }
    if (!this.#host.ops.take(this.#host.now())) {
      return "busy";
    }
    const row = this.#row(callId);
    if (row === undefined || row.state === "approving" || row.state === "refused" || row.state === "declined" || row.state === "expired") {
      return row === undefined ? "not_found" : "ended";
    }
    return liveCallStates.has(row.state) ? undefined : "ended";
  }

  #answer(to: OpReply, opId: string, code?: CallResultFrame["code"]): void {
    const frame: CallResultFrame = { type: "call_result", opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) };
    if (typeof to === "function") {
      to(frame);
    } else {
      this.#host.sendTo(to, frame);
    }
  }

  // --- The alarm: Sparks, caps, goodbyes, calls that went quiet ----------------------------------------------------------------------------

  /**
   * The desk's part of the object's alarm: each live call's time booked, its wrap-up, cap, hold limit and hang-up when due; asks whose wait ran
   * out; kept calls `autoDelete` takes; blobs of deleted calls still to delete at the backend.
   */
  async alarm(): Promise<void> {
    await this.#serially(async () => {
      const now = this.#host.now();
      await this.#expireAsks(now).catch((error: unknown) => this.#host.failed(error));
      for (const row of this.#rows(`state IN (${[...liveCallStates].map(() => "?").join(", ")})`, ...liveCallStates)) {
        // A call the relay runs is booked, capped and hung up there (the home spec, rule 58).
        if (this.#relayed) {
          continue;
        }
        try {
          await this.#tick(row, now);
        } catch (error) {
          this.#host.failed(error);
        }
      }
      await this.#history.expire(this.#host.settings.autoDelete()).catch((error: unknown) => this.#host.failed(error));
      this.#prune(now);
    });
    await this.#history.flushBlobs().catch((error: unknown) => this.#host.failed(error));
    this.#wake();
  }

  async #tick(row: Row, now: number): Promise<void> {
    await this.#bookLine(row, now);
    const fresh = this.#row(row.callId) ?? row;
    if (fresh.wrapAt !== undefined && now >= fresh.wrapAt + SPARKS_HANGUP_MS) {
      await this.#hangup(row.callId, "sparks");
      return;
    }
    if (await this.#capStep(fresh, now)) {
      return;
    }
    await this.#holdLimit(fresh, now);
    if (fresh.endAt !== undefined && now >= fresh.endAt) {
      // A hang-up of ours whose event never came: the line is asked whether the call is still up.
      await (fresh.hungAt === undefined ? this.#hangup(row.callId, fresh.endBy) : this.#askLine(fresh));
      return;
    }
    await this.#quiet(fresh, now);
  }

  /** Books the line time since the last booking, and starts the polite wrap-up when what is left of the person's Sparks won't last a minute. */
  async #bookLine(row: Row, now: number): Promise<void> {
    if (row.answeredAt === undefined || row.meterClosed) {
      return;
    }
    const booked = meterTick(meterOf(row), now, this.#host.rates);
    this.#book(row.callId, booked.usd, booked.state);
    const limited = this.#host.spend.limit() !== undefined;
    if (booked.usd <= 0 || row.wrapAt !== undefined || !shouldWrapUp({ limited, leftUsd: this.#leftUsd() }, this.#host.rates)) {
      return;
    }
    this.#update(row.callId, { wrap_at: now, end_by: row.endBy ?? "sparks" });
    this.#log("call.wrap_up", { why: "sparks" });
    await this.#trigger(row.callId, "wrap-up");
  }

  /** The cap's step that came due, if one did: the wrap-up and the goodbye told to the line, the hang-up made. Answers whether it hung up. */
  async #capStep(row: Row, now: number): Promise<boolean> {
    const step = row.answeredAt === undefined ? undefined : dueCapStep(capPlan(row.minutes), now - row.answeredAt, row.capStep);
    if (step === undefined) {
      return false;
    }
    this.#update(row.callId, { cap_step: step });
    this.#log("call.cap", { step });
    if (step === "hangup") {
      await this.#hangup(row.callId, "cap");
      return true;
    }
    // A call already wrapping up for Sparks is told nothing more: its own hang-up comes first.
    if (row.wrapAt === undefined) {
      await this.#trigger(row.callId, step === "wrap-up" ? "wrap-up" : "goodbye");
    }
    return false;
  }

  /** Past the person's hold limit (rule 714's `hold`): the line's assistant winds the call up politely, and the line is hung up soon after. */
  async #holdLimit(row: Row, now: number): Promise<void> {
    const due = row.holdSince === undefined || row.holdMinutes === undefined ? undefined : row.holdSince + row.holdMinutes * 60_000;
    if (due === undefined || now < due || row.endBy !== undefined || row.wrapAt !== undefined) {
      return;
    }
    this.#update(row.callId, { end_by: "hold", end_at: now + HOLD_HANGUP_MS });
    this.#log("call.hold_limit", { minutes: row.holdMinutes });
    await this.#trigger(row.callId, "hold-limit");
  }

  /** A call whose end the line never told: asked about once it should be over, and ended when the line says it is. */
  async #quiet(row: Row, now: number): Promise<void> {
    const overdue =
      row.answeredAt === undefined
        ? row.dialedAt !== undefined && now >= row.dialedAt + RING_TIMEOUT_SECONDS * 1000 + RING_GRACE_MS
        : now >= row.answeredAt + CALL_CAP_MINUTES * 60_000 + CAP_GRACE_MS;
    if (overdue) {
      await this.#askLine(row);
    }
  }

  /** Asks the line whether a call it hasn't told us the end of is still up: one that isn't ends now, one that is is hung up. */
  async #askLine(row: Row): Promise<void> {
    const cause = row.answeredAt === undefined ? "no_answer" : "normal_clearing";
    const alive = row.controlId === undefined ? false : await this.#alive(row.controlId);
    if (alive === false) {
      await this.#end(row.callId, { cause });
    } else if (alive === true) {
      this.#update(row.callId, { hung_at: null });
      await this.#hangup(row.callId, row.answeredAt === undefined ? undefined : (row.endBy ?? "cap"));
    }
  }

  /** Whether the line says a call is up; undefined when it couldn't be asked. Telnyx keeps a call 10 minutes after it ends: past that it is gone. */
  async #alive(controlId: string): Promise<boolean | undefined> {
    try {
      return (await this.#line().line.callStatus(controlId)).alive;
    } catch (error) {
      if (error instanceof TelnyxError && error.status === 404) {
        return false;
      }
      this.#log("call.status_failed", { code: error instanceof TelnyxError ? error.status : "network" });
      return undefined;
    }
  }

  /** When the desk next needs the alarm, for its live calls, its asks and its kept calls: asked of the host. */
  #wake(): void {
    const now = this.#host.now();
    const until = this.#sql.exec("SELECT min(until) AS at FROM call_asks WHERE state = 'open'").one().at;
    const times = [
      ...this.#rows(`state IN (${[...liveCallStates].map(() => "?").join(", ")})`, ...liveCallStates).flatMap((row) =>
        this.#relayed ? [] : liveDeadlines(row, now),
      ),
      typeof until === "number" ? until : undefined,
      this.#history.nextExpiry(this.#host.settings.autoDelete()),
      this.#history.blobsWaiting ? now + BLOB_RETRY_MS : undefined,
    ].filter((at): at is number => at !== undefined);
    if (times.length > 0) {
      this.#host.wakeAt(Math.max(Math.min(...times), now));
    }
  }

  /** Tells the line's assistant to take a turn now, for `reason`: a fixed marker, never the person's words (@sylo/call/lines). */
  async #trigger(callId: string, reason: TriggerReason): Promise<void> {
    const row = this.#row(callId);
    const { line, config } = this.#line();
    if (row?.controlId === undefined) {
      return;
    }
    const live = this.#live.get(callId);
    const count = (live?.cp.commands ?? 0) + 1;
    if (live !== undefined) {
      live.cp = { ...live.cp, commands: count };
    }
    try {
      await line.addMessages(row.controlId, [{ role: "developer", content: triggerMessage(reason) }], {
        triggerResponse: true,
        clientState: await mintClientState(config.tokenKey, { call: callId, slot: this.#host.slot }),
        commandId: `${callId}-${reason}-${count}-${this.#host.now()}`,
      });
    } catch (error) {
      this.#log("call.trigger_failed", { reason, code: error instanceof TelnyxError ? error.status : "network" });
    }
  }

  /** Hangs the line up, `endBy` naming why on our side; the line's hang-up event ends the call, or this does when the line has none. */
  async #hangup(callId: string, endBy: EndedBy | undefined): Promise<void> {
    const row = this.#row(callId);
    if (row === undefined || FINAL.includes(row.state)) {
      return;
    }
    this.#update(callId, { end_at: null, ...(endBy === undefined || row.endBy !== undefined ? {} : { end_by: endBy }) });
    const { line, config } = this.#line();
    if (row.controlId === undefined) {
      await this.#end(callId, { cause: "originator_cancel" });
      return;
    }
    try {
      await line.hangup(row.controlId, {
        clientState: await mintClientState(config.tokenKey, { call: callId, slot: this.#host.slot }),
        commandId: `${callId}-hangup`,
      });
      this.#log("call.hangup", { by: endBy ?? row.endBy ?? "line" });
      // Its event ends the call; one that never comes is asked about on the next alarm.
      this.#update(callId, { end_at: this.#host.now() + RING_GRACE_MS, hung_at: this.#host.now() });
      this.#wake();
    } catch (error) {
      this.#log("call.hangup_failed", { code: error instanceof TelnyxError ? error.status : "network" });
      await this.#end(callId, { cause: "normal_clearing" });
    }
  }

  // --- The end -------------------------------------------------------------------------------------------------------------------------------

  /**
   * The call ended: the rest of its time booked, its outcome from what happened, its card's words and its record sealed, its run ended with
   * the outcome, the turn or run that asked told, a push if nobody is connected; its key, token and checkpoint go.
   */
  async #end(callId: string, input: { readonly cause: string | undefined }): Promise<void> {
    const row = this.#row(callId);
    if (row === undefined || FINAL.includes(row.state)) {
      return;
    }
    const now = this.#host.now();
    const live = this.#live.get(callId);
    live?.inFlight?.abort.abort();
    const booked = meterHangup(meterOf(row), { at: now }, this.#host.rates);
    this.#book(callId, booked.usd, booked.state);
    const cp = live?.cp;
    const asked = this.#closeAsks(row);
    const facts = endFacts(row, cp, input.cause, now);
    const words = cp?.words ?? this.#wordsOf(row);
    const ended = words === undefined ? undefined : endedWords(words, facts, asked);
    const version = (this.#row(callId) ?? row).version + 1;
    this.#update(callId, {
      state: "ended",
      ended_at: now,
      outcome: facts.outcome,
      seconds: facts.seconds,
      left_voicemail: facts.outcome === "voicemail" ? 1 : 0,
      end_at: null,
      ...(ended === undefined ? {} : this.#sealedWords(callId, version, ended)),
    });
    const after = this.#row(callId) ?? row;
    const recording = await this.#collect(callId);
    if (ended !== undefined) {
      this.#keepRecord(after, ended, cp?.lines ?? [], recording);
    }
    await this.#host.media.callEnded(callId).catch((error: unknown) => this.#host.failed(error));
    this.#dropLive(callId);
    this.#sql.exec("DELETE FROM call_checkpoints WHERE call_id = ?", callId);
    this.#log("call.ended", { outcome: facts.outcome, seconds: facts.seconds, cause: input.cause, by: row.endBy, sparks: sparksOf(after.usd) });
    this.#tellCall(callId);
    if (row.runId !== undefined) {
      const done = facts.outcome === "done" || facts.outcome === "booked";
      await this.#host.runs.end(row.runId, done ? "done" : "failed").catch((error: unknown) => this.#host.failed(error));
    }
    await this.#tellWork(row, facts.outcome, facts.seconds);
    this.#host.notify();
    this.#host.ended?.(callId);
  }

  /** The call's recording, its parts taken from its object; none when it can't be reached, which loses the audio and never the call's end. */
  async #collect(callId: string): Promise<readonly KeptPart[]> {
    try {
      return (await this.#host.media.collect(callId)).parts;
    } catch (error) {
      this.#host.failed(error);
      return [];
    }
  }

  /** The call's record (client protocol, rules 711 and 712): what it was and how it went, its transcript and its recording's parts, sealed to `conversation`. */
  #keepRecord(row: Row, words: Words, lines: readonly CallLine[], parts: readonly KeptPart[]): void {
    const record = {
      name: words.name,
      number: words.number,
      topic: words.topic,
      voice: words.voice,
      opened: row.openedAt,
      ...(row.answeredAt === undefined ? {} : { answered: row.answeredAt }),
      seconds: row.seconds ?? 0,
      outcome: row.outcome ?? "failed",
      ...(row.placed === undefined ? {} : { placed: row.placed }),
      ...(words.summary === undefined ? {} : { summary: words.summary }),
      ...(words.facts === undefined ? {} : { facts: words.facts }),
      ...(words.asks === undefined ? {} : { asks: words.asks }),
      lines: lines
        .filter((line) => line.final || line.speaker !== "sylo")
        .map((line) =>
          line.kind === "gap"
            ? { id: line.id, speaker: line.speaker, kind: line.kind, at: line.at, lengthMs: gapLength(line) }
            : { id: line.id, speaker: line.speaker, kind: line.kind, text: line.text, at: line.at },
        ),
      // Each part named by its id and length, which a device checks the blob it opens against before playing it.
      parts: parts.map((part) => ({ id: part.id, blob: part.blob, scope: part.scope, offsetMs: part.offsetMs, lengthMs: part.lengthMs })),
    };
    const ctx = recordContext(row.callId, 1);
    const { sealed, waiting } = this.#seal(ctx, JSON.stringify(record satisfies KeptRecord));
    this.#host.storage.transactionSync(() => {
      const kept = this.#sql.exec(
        `INSERT INTO call_records (call_id, opened_at, seconds, outcome, audio, version, waiting, sealed) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (call_id) DO NOTHING`,
        row.callId,
        row.openedAt,
        row.seconds ?? 0,
        row.outcome ?? "failed",
        parts.length > 0 ? 1 : 0,
        waiting ? 1 : 0,
        sealed.slice().buffer,
      );
      // The record's copy at the backend, once it is sealed under the person's key; one sealed to wait is copied when keys come.
      if (kept.rowsWritten > 0 && !waiting) {
        this.#host.copies?.put(ctx, sealed);
      }
    });
    this.#host.sent();
  }

  /** A kept call's record as it is now, with its version; none without keys, while it waits to be sealed, or when it doesn't read. */
  #keptRecord(callId: string): { readonly record: KeptRecord; readonly version: number } | undefined {
    const held = this.#sql.exec("SELECT version, waiting, sealed FROM call_records WHERE call_id = ?", callId).toArray()[0];
    if (held === undefined || held.waiting === 1 || !(held.sealed instanceof ArrayBuffer) || !this.#host.keys.holds("conversation")) {
      return undefined;
    }
    const version = Number(held.version);
    try {
      const record = readRecord(new TextDecoder().decode(this.#host.keys.open(recordContext(callId, version), new Uint8Array(held.sealed))));
      return record === undefined ? undefined : { record, version };
    } catch (error) {
      this.#host.failed(error);
      return undefined;
    }
  }

  /** A kept call's record changed (an ask's late answer): sealed again at its next version, here and at the backend. Nothing without keys. */
  #rewriteRecord(callId: string, change: (record: KeptRecord) => KeptRecord): boolean {
    const kept = this.#keptRecord(callId);
    if (kept === undefined) {
      return false;
    }
    const { record, version } = kept;
    const ctx = recordContext(callId, version + 1);
    const sealed = this.#host.keys.seal(ctx, new TextEncoder().encode(JSON.stringify(change(record))));
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("UPDATE call_records SET version = ?, sealed = ? WHERE call_id = ?", version + 1, sealed.slice().buffer, callId);
      this.#host.copies?.put(ctx, sealed);
    });
    this.#host.sent();
    return true;
  }

  partNamed(callId: string, part: string): boolean {
    return this.#keptRecord(callId)?.record.parts.some((each) => each.id === part) === true;
  }

  partCut(callId: string, part: string, into: readonly PartPlace[]): boolean {
    let isNamed = false;
    const rewritten = this.#rewriteRecord(callId, (record) => {
      isNamed = record.parts.some((each) => each.id === part);
      const parts = record.parts.flatMap((each) =>
        each.id === part ? into.map(({ id, blob, scope, offsetMs, lengthMs }) => ({ id, blob, scope, offsetMs, lengthMs })) : [each],
      );
      return { ...record, parts };
    });
    return rewritten && isNamed;
  }

  /** The turn or run that asked hears how the call went, in our words: the call's id and its outcome, and where what it found is. */
  async #tellWork(row: Row, outcome: CallOutcome, seconds: number): Promise<void> {
    const text = endedText(row.callId, outcome, seconds);
    if (row.origin === "run" && (await this.#host.toRun(row.work, text).catch(() => false))) {
      return;
    }
    this.#sql.exec("INSERT INTO call_outcomes (call_id, thread, at, text) VALUES (?, ?, ?, ?)", row.callId, row.thread ?? null, this.#host.now(), text);
    this.#host.toTurns();
  }

  /** The turns' inbox: how the calls a turn placed went, and those a run placed that ended first. */
  readonly outcomes: OutcomeInbox = {
    pending: async () =>
      this.#sql
        .exec("SELECT id, thread, at, text FROM call_outcomes WHERE told = 0 ORDER BY id")
        .toArray()
        .map(
          (row): TurnOutcome => ({
            id: Number(row.id),
            text: String(row.text),
            at: Number(row.at),
            ...(row.thread === null ? {} : { thread: String(row.thread) }),
          }),
        ),
    consume: async (ids) => {
      for (const id of ids) {
        this.#sql.exec("UPDATE call_outcomes SET told = 1 WHERE id = ?", id);
      }
    },
  };

  // --- Frames ------------------------------------------------------------------------------------------------------------------------------

  /** The sync's calls (rule 709): each not in a final state and the latest that reached one, oldest first, each live one with its latest lines. */
  syncFrames(minor: number): ServerFrame[] {
    if (minor < CALL_MINOR || !this.offered) {
      return [];
    }
    const open = this.#rows(`state NOT IN (${[...FINAL].map(() => "?").join(", ")}) ORDER BY opened_at`, ...FINAL);
    const done = this.#rows(
      `state IN (${[...FINAL].map(() => "?").join(", ")}) ORDER BY coalesce(ended_at, opened_at) DESC LIMIT ?`,
      ...FINAL,
      ENDED_CALLS_SYNCED,
    );
    const frames: ServerFrame[] = [];
    for (const row of [...done.reverse(), ...open]) {
      const frame = this.#frameOf(row);
      if (frame === undefined) {
        continue;
      }
      frames.push(frame);
      const live = this.#live.get(row.callId);
      if (live !== undefined && liveCallStates.has(row.state)) {
        frames.push(...live.cp.lines.slice(-LIVE_LINES_SYNCED).flatMap((line) => lineFrameOf(row.callId, line)));
      }
      const remote = this.#remoteLines.get(row.callId);
      if (remote !== undefined && liveCallStates.has(row.state)) {
        frames.push(...remote.values());
      }
    }
    return frames;
  }

  #tellCall(callId: string): void {
    const row = this.#row(callId);
    const frame = row === undefined ? undefined : this.#frameOf(row);
    if (frame !== undefined) {
      this.#host.broadcast(frame);
    }
  }

  #tellLine(callId: string, line: CallLine): void {
    for (const frame of lineFrameOf(callId, line)) {
      this.#host.broadcast(frame);
    }
  }

  /** A call's `call` frame (rules 698 to 702), or undefined while its words (or its open ask's) are sealed away from the keys held. */
  #frameOf(row: Row): CallFrame | undefined {
    const words = this.#live.get(row.callId)?.cp.words ?? this.#wordsOf(row);
    if (words === undefined) {
      return undefined;
    }
    if (row.state !== "asking") {
      return callFrameOf(row, words);
    }
    const open = this.#asks(row.callId).find((each) => each.ask.status === "open");
    if (open === undefined) {
      return undefined;
    }
    const { ask } = open;
    return { ...callFrameOf(row, words), ask: { id: ask.id, cardId: open.cardId, question: ask.question, options: [...ask.options], until: ask.until } };
  }

  // --- Keys, storage ----------------------------------------------------------------------------------------------------------------------

  /** Keys came: the cards and records sealed to wait are sealed again under them, in the core. */
  keysCame(): void {
    for (const row of this.#rows("waiting = 1")) {
      const resealed = this.#host.keys.sealWaiting(cardContext(row.callId, row.version), row.sealed);
      if (resealed.ok) {
        this.#sql.exec("UPDATE calls SET waiting = 0, sealed = ? WHERE call_id = ?", resealed.envelope.slice().buffer, row.callId);
      }
    }
    for (const record of this.#sql.exec("SELECT call_id, version, sealed FROM call_records WHERE waiting = 1").toArray()) {
      const sealed = record.sealed instanceof ArrayBuffer ? new Uint8Array(record.sealed) : new Uint8Array();
      const ctx = recordContext(String(record.call_id), Number(record.version));
      const resealed = this.#host.keys.sealWaiting(ctx, sealed);
      if (resealed.ok) {
        this.#host.storage.transactionSync(() => {
          this.#sql.exec("UPDATE call_records SET waiting = 0, sealed = ? WHERE call_id = ?", resealed.envelope.slice().buffer, String(record.call_id));
          this.#host.copies?.put(ctx, resealed.envelope);
        });
        this.#host.sent();
      }
    }
    for (const ask of this.#sql.exec("SELECT call_id, ask_id, version, sealed FROM call_asks WHERE waiting = 1").toArray()) {
      const sealed = ask.sealed instanceof ArrayBuffer ? new Uint8Array(ask.sealed) : new Uint8Array();
      const resealed = this.#host.keys.sealWaiting(askContext(String(ask.call_id), Number(ask.ask_id), Number(ask.version)), sealed);
      if (resealed.ok) {
        this.#sql.exec(
          "UPDATE call_asks SET waiting = 0, sealed = ? WHERE call_id = ? AND ask_id = ?",
          resealed.envelope.slice().buffer,
          String(ask.call_id),
          Number(ask.ask_id),
        );
      }
    }
    void this.#history.flushBlobs().catch((error: unknown) => this.#host.failed(error));
    // What the connections couldn't be shown while the words were sealed away is shown now.
    for (const row of this.#rows(`state IN (${[...liveCallStates].map(() => "?").join(", ")})`, ...liveCallStates)) {
      this.#tellCall(row.callId);
    }
  }

  // --- The history (call-history.ts) --------------------------------------------------------------------------------------------------------

  /** `calls_list` (rule 710). */
  async list(socket: WebSocket, frame: CallsListFrame): Promise<void> {
    await this.#serially(async () => this.#history.list(socket, frame));
  }

  /** `call_get` (rule 711). */
  async get(socket: WebSocket, frame: CallGetFrame): Promise<void> {
    await this.#serially(async () => this.#history.get(socket, frame));
  }

  /** `call_delete` (rule 713), a full device's. */
  async delete(socket: WebSocket, frame: CallDeleteFrame): Promise<void> {
    await this.#serially(() => this.#history.delete(socket, frame));
  }

  /** The person erased a side thread (rule 713): its kept calls go, as a delete takes them, and so do the cards of calls that never went out. */
  async threadErased(thread: string): Promise<void> {
    await this.#serially(async () => {
      const calls = this.#rows("thread = ?", thread).filter((row) => FINAL.includes(row.state));
      await this.#history.threadErased(calls.map((row) => row.callId));
    });
  }

  /** Every call's state goes: the account's purge, or a wipe. A call still up is hung up first, if the line can be reached. */
  async forget(): Promise<void> {
    for (const live of this.#live.values()) {
      live.inFlight?.abort.abort();
      live.key.drop();
    }
    this.#live.clear();
    for (const table of CALL_TABLES) {
      this.#sql.exec(`DELETE FROM ${table}`);
    }
  }

  #insert(
    callId: string,
    input: { readonly state: CallState; readonly work: CallWork; readonly minutes: number; readonly reason?: string; readonly words: Words },
  ): void {
    const { sealed, waiting } = this.#seal(cardContext(callId, 1), JSON.stringify(input.words));
    // The ask wait it is proposed with (rule 714): a call keeps the settings it was proposed with.
    this.#sql.exec(
      `INSERT INTO calls (call_id, state, opened_at, origin, work, thread, minutes, reason, version, waiting, sealed, ask_wait)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      callId,
      input.state,
      this.#host.now(),
      input.work.origin,
      input.work.id,
      input.work.thread() ?? null,
      input.minutes,
      input.reason ?? null,
      waiting ? 1 : 0,
      sealed.slice().buffer,
      this.#host.settings.askWait?.(callId) ?? this.#host.settings.current().askWait,
    );
  }

  #sealedWords(callId: string, version: number, words: Words): Record<string, SqlStorageValue> {
    const { sealed, waiting } = this.#seal(cardContext(callId, version), JSON.stringify(words));
    return { version, waiting: waiting ? 1 : 0, sealed: sealed.slice().buffer };
  }

  /** Sealed with the person's key when it is held, else to wait for one: never in the clear. */
  #seal(ctx: RecordContext, text: string): { readonly sealed: Uint8Array; readonly waiting: boolean } {
    const plaintext = new TextEncoder().encode(text);
    if (this.#host.keys.holds(ctx.scope)) {
      return { sealed: this.#host.keys.seal(ctx, plaintext), waiting: false };
    }
    return { sealed: this.#host.keys.sealToWait(ctx, plaintext), waiting: true };
  }

  #wordsOf(row: Row): Words | undefined {
    if (row.waiting || !this.#host.keys.holds("conversation")) {
      return undefined;
    }
    try {
      return readWords(new TextDecoder().decode(this.#host.keys.open(cardContext(row.callId, row.version), row.sealed)));
    } catch (error) {
      this.#host.failed(error);
      return undefined;
    }
  }

  #saveCheckpoint(live: Live): void {
    live.version += 1;
    const sealed = this.#host.keys.sealCallCheckpoint(live.key, checkpointId(live.id, live.version), new TextEncoder().encode(JSON.stringify(live.cp)));
    this.#sql.exec(
      "INSERT INTO call_checkpoints (call_id, version, sealed) VALUES (?, ?, ?) ON CONFLICT (call_id) DO UPDATE SET version = excluded.version, sealed = excluded.sealed",
      live.id,
      live.version,
      sealed.slice().buffer,
    );
  }

  #dropLive(callId: string): void {
    const live = this.#live.get(callId);
    if (live !== undefined) {
      live.inFlight?.abort.abort();
      live.key.drop();
      this.#live.delete(callId);
    }
  }

  /** Books what the line cost, and keeps the meter where it is. */
  #book(callId: string, usd: number, meter: MeterState): void {
    if (usd > 0) {
      this.#host.spend.record(usd, 0);
    }
    this.#sql.exec(
      "UPDATE calls SET booked_ms = ?, meter_closed = ?, usd = usd + ? WHERE call_id = ?",
      Math.round(meter.bookedMs),
      meter.closed ? 1 : 0,
      Math.max(0, usd),
      callId,
    );
  }

  #prune(now: number): void {
    this.#sql.exec(`DELETE FROM calls WHERE state IN ('refused', 'declined', 'expired', 'interrupted') AND opened_at < ?`, now - UNPLACED_KEPT_MS);
    this.#sql.exec("DELETE FROM call_events WHERE at < ?", now - EVENTS_KEPT_MS);
    this.#sql.exec("DELETE FROM call_lookups WHERE at < ?", now - EVENTS_KEPT_MS);
    this.#sql.exec("DELETE FROM call_prepared WHERE at < ?", now - EVENTS_KEPT_MS);
    this.#sql.exec("DELETE FROM call_outcomes WHERE told = 1 AND at < ?", now - EVENTS_KEPT_MS);
  }

  /** An HMAC of a number under the token key, so the per-number limits are counted without the number at rest. */
  async #numberMac(e164: string): Promise<string> {
    const { config } = this.#line();
    const key = await crypto.subtle.importKey("raw", config.tokenKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`sylo/call-number/v1\n${this.#host.slot}\n${e164}`));
    return encodeBase64url(new Uint8Array(mac));
  }

  /** The person's placed calls as the limits count them: the number they rang named only when it is `e164`, whose HMAC is `mac`. */
  #placedCalls(mac: string, e164: string): PlacedCall[] {
    return this.#rows("dialed_at IS NOT NULL").map((row) => ({
      at: row.dialedAt ?? 0,
      to: row.toMac === mac ? e164 : (row.toMac ?? ""),
      ...(row.leftVoicemail ? { voicemail: true } : {}),
    }));
  }

  #lookups(): number[] {
    return this.#sql
      .exec("SELECT at FROM call_lookups")
      .toArray()
      .map((row) => Number(row.at));
  }

  #poolDials(): PoolDial[] {
    return this.#rows("dialed_at IS NOT NULL AND pool IS NOT NULL").map((row) => ({ at: row.dialedAt ?? 0, from: row.pool ?? "" }));
  }

  #row(callId: string): Row | undefined {
    return this.#rows("call_id = ?", callId)[0];
  }

  #rows(where: string, ...values: SqlStorageValue[]): Row[] {
    return this.#sql
      .exec(`SELECT * FROM calls WHERE ${where}`, ...values)
      .toArray()
      .map(readRow);
  }

  #update(callId: string, changes: Record<string, SqlStorageValue>): void {
    const names = Object.keys(changes);
    if (names.length === 0) {
      return;
    }
    this.#sql.exec(
      `UPDATE calls SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE call_id = ?`,
      ...names.map((name) => changes[name] ?? null),
      callId,
    );
  }

  /** Runs `task` after every earlier one of the desk's, so an event, a tick and a turn's end never interleave on one call. */
  #serially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}

/** When a call up or on its way next needs the alarm: its booking tick, its cap's steps, its quiet check, its wrap-up, its end, its hold limit. */
function liveDeadlines(row: Row, now: number): (number | undefined)[] {
  const holdEnds =
    row.holdSince === undefined || row.holdMinutes === undefined || row.endBy !== undefined ? undefined : row.holdSince + row.holdMinutes * 60_000;
  const ends = [row.wrapAt === undefined ? undefined : row.wrapAt + SPARKS_HANGUP_MS, row.endAt, holdEnds];
  if (row.answeredAt !== undefined) {
    const cap = nextCapAt(capPlan(row.minutes), row.capStep);
    return [now + TICK_MS, cap === undefined ? undefined : row.answeredAt + cap, row.answeredAt + CALL_CAP_MINUTES * 60_000 + CAP_GRACE_MS, ...ends];
  }
  return [row.dialedAt === undefined ? undefined : row.dialedAt + RING_TIMEOUT_SECONDS * 1000 + RING_GRACE_MS, ...ends];
}

/** A turn already answered, given whole: the same words and tools again, never a second model call. */
function whole(stream: boolean, context: ChunkContext, answer: TurnAnswer): Response {
  if (!stream) {
    return Response.json(completionBody(context, answer.text, answer.toolCalls));
  }
  return new Response(sseAnswer(context, answer.text, answer.toolCalls), { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

/** What the turn or run that asked reads when the call ends: ours alone, with no word the call heard (that is `sylo call get`'s, outside content). */
export function endedText(callId: string, outcome: CallOutcome, seconds: number): string {
  const how: Readonly<Record<CallOutcome, string>> = {
    done: "done",
    booked: "done, with a booking",
    failed: "not done",
    voicemail: "it reached voicemail",
    no_answer: "nobody answered",
    busy: "the line was busy",
    sparks: "it was ended as their Sparks ran low",
    you: "they ended it",
  };
  return `call ${callId} ended: ${how[outcome]}, after ${lengthText(seconds)}. Run sylo call get --call ${callId} for what it found, tell them how it went, and keep what matters with sylo note add.`;
}

/** The checkpoint after our tools the model called: on hold or off it, and the model's own end of the call. */
function withOwnTools(cp: Checkpoint, own: readonly OwnToolCall[]): Checkpoint {
  let next = cp;
  for (const call of own) {
    if (call.tool === "hold") {
      next = { ...next, onHold: call.on };
    } else if (call.tool === "end_call") {
      next = { ...next, modelEnd: { outcome: call.outcome, summary: call.summary, facts: call.facts } };
    }
  }
  return next;
}

/** The voicemail a call leaves, from its settings: the AI line and the topic, or the person's own words after it; none for `none`. */
function voicemailOf(cp: Checkpoint): string | undefined {
  return voicemailLine({
    mode: cp.voicemail,
    forName: cp.brief.forName,
    topic: cp.brief.topic,
    ...(cp.vmText === undefined ? {} : { text: cp.vmText }),
    ...(cp.callback === undefined ? {} : { callback: cp.callback }),
  });
}

/** How a call went, from what happened (@sylo/call/outcome): its outcome, and the card's summary, facts and length. */
function endFacts(row: Row, cp: Checkpoint | undefined, cause: string | undefined, now: number): CardFacts {
  const calleeSpoke = cp === undefined ? row.answeredAt !== undefined : cp.lines.some((line) => line.speaker === "them" && line.kind === "said");
  const modelEnd = cp?.modelEnd;
  const outcome = classifyOutcome({
    answered: row.answeredAt !== undefined,
    machine: row.machine,
    ...(cause === undefined ? {} : { hangupCause: cause }),
    ...(row.endBy === undefined ? {} : { endedBy: row.endBy }),
    ...(modelEnd === undefined ? {} : { modelOutcome: modelEnd.outcome }),
    calleeSpoke,
  });
  // A call hung up for the hold limit says so when the model gave no summary of its own.
  const summary = modelEnd?.summary ?? (row.endBy === "hold" && row.holdMinutes !== undefined ? holdLimitSummary(row.holdMinutes) : undefined);
  return cardFacts({
    outcome,
    ...(summary === undefined ? {} : { summary }),
    facts: modelEnd?.facts ?? [],
    asks: [],
    ...(row.answeredAt === undefined ? {} : { answeredAt: row.answeredAt }),
    endedAt: now,
  });
}

/** The card's words once the call ended: what it found, each one line as a frame takes it, and each ask and how it went. */
function endedWords(words: Words, facts: CardFacts, asked: readonly CallAsked[]): Words {
  const found = facts.facts.map((fact) => clip(fact, MAX_CALL_FACT)).filter((fact) => fact !== "");
  return {
    ...words,
    ...(facts.summary === undefined ? {} : { summary: clip(facts.summary, MAX_CALL_SUMMARY) }),
    ...(found.length === 0 ? {} : { facts: found }),
    ...(asked.length === 0 ? {} : { asks: asked }),
  };
}

/** A call's `call` frame (rules 698 to 702) from what is kept of it: each member its state holds, and none it doesn't. */
function callFrameOf(row: Row, words: Words): CallFrame {
  const state = row.state;
  const placedShown = row.placed !== undefined && !(state === "approving" || state === "declined" || state === "expired");
  const answered = row.answeredAt !== undefined && (ANSWERED.includes(state) || state === "ended");
  return {
    type: "call",
    callId: row.callId,
    state,
    opened: row.openedAt,
    name: words.name,
    number: words.number,
    topic: words.topic,
    voice: words.voice,
    recording: words.recording,
    minutes: Math.min(15, Math.max(1, row.minutes)),
    ...(row.runId === undefined ? {} : { runId: row.runId }),
    ...(row.thread === undefined ? {} : { thread: row.thread }),
    ...(placedShown ? { placed: row.placed } : {}),
    ...(state === "refused" ? { reason: refusedReason(row.reason) } : {}),
    ...(answered ? { answered: row.answeredAt } : {}),
    ...(state === "ended" ? endedMembers(row, words) : {}),
  };
}

/** The members only an ended call's frame holds: when it ended, its length, its outcome, what it found and what it drew. */
function endedMembers(row: Row, words: Words): Partial<CallFrame> {
  const summary = words.summary ?? "";
  const facts = words.facts ?? [];
  return {
    ended: row.endedAt ?? row.openedAt,
    seconds: Math.min(MAX_CALL_AT / 1000, row.seconds ?? 0),
    outcome: row.outcome ?? "failed",
    ...(summary === "" ? {} : { summary }),
    ...(facts.length === 0 ? {} : { facts: facts.slice(0, 8) }),
    ...(words.asks === undefined || words.asks.length === 0 ? {} : { asks: [...words.asks] }),
    sparks: sparksOf(row.usd),
  };
}

/** The call's prompt as the model reads it: our system message with the call's tools, then the transcript. */
function modelMessages(system: string, messages: readonly { readonly role: "user" | "assistant"; readonly content: string }[], now: number): Message[] {
  const tools: Tool[] = CALL_TOOLS.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
  return [
    { role: "system", content: system, toolsAdded: tools, timestamp: now },
    ...messages.map(
      (message): Message =>
        message.role === "user"
          ? { role: "user", content: message.content, timestamp: now }
          : {
              role: "assistant",
              content: [{ type: "text", text: message.content }],
              api: "openai-completions",
              provider: "sylo",
              model: CALL_MODEL,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "stop",
              timestamp: now,
            },
    ),
  ];
}

/** A line as the `call_line` frame carries it (rule 703); none when it holds nothing a frame can (empty words, an id past the limit). */
function lineFrameOf(callId: string, line: CallLine): CallLineFrame[] {
  if (line.id > MAX_CALL_LINE_ID) {
    return [];
  }
  const at = Math.min(MAX_CALL_AT, Math.max(0, Math.round(line.at)));
  if (line.kind === "gap") {
    return [{ type: "call_line", callId, id: line.id, speaker: "sylo", kind: "gap", at, lengthMs: gapLength(line), final: true }];
  }
  const text = line.kind === "press" ? line.text.replace(/[^0-9*#]/gu, "").slice(0, 32) : clip(line.text, MAX_CALL_LINE);
  if (text === "") {
    return [];
  }
  const final = line.speaker === "sylo" && line.kind === "said" ? line.final : true;
  return [
    {
      type: "call_line",
      callId,
      id: line.id,
      speaker: line.speaker,
      kind: line.kind,
      text,
      at,
      final,
    },
  ];
}

/** A `gap` line's length in ms: the transcript keeps it as the line's text, the frames and the record as `lengthMs`. */
function gapLength(line: CallLine): number {
  const length = Number(line.text);
  return Number.isSafeInteger(length) && length > 0 ? Math.min(MAX_CALL_AT, length) : 1;
}

function nextLineId(lines: readonly CallLine[]): number {
  return lines.reduce((max, line) => Math.max(max, line.id), 0) + 1;
}

/** Words one line long, cut to `max` code points: no control character and no space at either end, as a frame takes them. */
function clip(text: string, max: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters and line separators are exactly what is taken out.
  const control = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu;
  const flat = text.replace(control, " ").replace(/\s+/gu, " ").trim();
  const points = [...flat];
  return points.length <= max ? flat : points.slice(0, max).join("").trimEnd();
}

function newCallId(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
}

function checkpointId(callId: string, version: number): string {
  return `${callId}-v${version}`;
}

function cardContext(callId: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: "call", id: callId, version };
}

function askContext(callId: string, askId: number, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: "call-ask", id: `${callId}-${askId}`, version };
}

/** A message of the person's as asking weighs it: its words, where it was written, and what else it carries. */
export type AnswerCandidate = PersonMessage;

/** Whether a message could be an ask's answer: the person's own words alone (never a card's answer, a tap or a paste), short of a stop, a question of their own or more than an answer holds. */
function answerable(message: AnswerCandidate): boolean {
  const text = theirWords(message)?.trim();
  return (
    text !== undefined && message.attachments === undefined && text !== "" && codePoints(text) <= MAX_ASK_ANSWER && !isStopRequest(text) && !isQuestion(text)
  );
}

/** The id of an ask's quick reply on its card, by its place: content-free. */
function optionId(index: number): string {
  return `o${index + 1}`;
}

/** An ask's choice card (rules 33 to 37) as it stands: open, `answered` with the quick reply, or `closed`; none for an ask with no quick replies. */
function cardOf(held: AskRow, runId: string | undefined): CardFrame | undefined {
  if (held.ask.options.length === 0) {
    return undefined;
  }
  const options = held.ask.options.map((label, index) => ({ id: optionId(index), label }));
  const chosen = held.chosen?.filter((id) => options.some((option) => option.id === id));
  const picked = held.ask.status === "answered" && chosen !== undefined && chosen.length > 0;
  let state: CardFrame["state"] = picked ? "answered" : "closed";
  if (held.ask.status === "open") {
    state = "open";
  }
  return {
    type: "card",
    cardId: held.cardId,
    kind: "choice",
    state,
    title: held.ask.question,
    options,
    multiple: false,
    ...(state === "answered" && chosen !== undefined ? { chosen } : {}),
    ...(runId === undefined ? {} : { runId }),
  };
}

/** An ask as an ended call's card and record keep it (rule 705): answered with its answer, or timed out, `late` when an answer came after. */
function askedOf(ask: Ask): CallAsked {
  if (ask.status === "answered" && ask.answer !== undefined) {
    return { id: ask.id, question: ask.question, status: "answered", answer: ask.answer };
  }
  return { id: ask.id, question: ask.question, status: "timed_out", ...(ask.late === true ? { late: true } : {}) };
}

function readAskWords(text: string): AskWords | undefined {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const words = value as Record<string, unknown>;
  if (typeof words.question !== "string" || !Array.isArray(words.options)) {
    return undefined;
  }
  return {
    question: words.question,
    options: words.options.filter((option): option is string => typeof option === "string"),
    ...(typeof words.answer === "string" ? { answer: words.answer } : {}),
  };
}

function voiceId(voices: Readonly<Partial<Record<string, string>>>, voice: CallVoice): string {
  return voices[voice] ?? DEFAULT_VOICE;
}

function numberOf(e164: string): NonNullable<Extract<ReturnType<typeof readNumber>, { ok: true }>["number"]> {
  const read = readNumber(e164);
  if (!read.ok) {
    throw new Error("an approved call's number doesn't read");
  }
  return read.number;
}

function refusedReason(reason: string | undefined): NonNullable<CallFrame["reason"]> {
  const known: readonly NonNullable<CallFrame["reason"]>[] = [
    "invalid",
    "outside",
    "emergency",
    "short",
    "premium",
    "reserved",
    "mobile",
    "voip",
    "line",
    "hours",
    "live",
    "daily",
    "number",
    "lookups",
    "pool",
    "sparks",
    "unavailable",
  ];
  return known.find((each) => each === reason) ?? "unavailable";
}

function meterOf(row: Row): MeterState {
  return {
    dialedAt: row.dialedAt ?? row.openedAt,
    ...(row.answeredAt === undefined ? {} : { answeredAt: row.answeredAt }),
    bookedMs: row.bookedMs,
    closed: row.meterClosed,
  };
}

function wordsOf(members: Members): Words {
  return {
    name: clip(members.name, MAX_CALL_NAME) || "The business",
    number: members.to,
    topic: clip(members.topic, MAX_CALL_TOPIC) || "A call",
    voice: members.voice,
    recording: members.record,
  };
}

const VOICES: readonly CallVoice[] = Object.freeze([...callVoices]);
/** The lines a call's object may name (crypto objects spec, rules 162 and 263). */
const LINE_KINDS: readonly LineKind[] = Object.freeze(["fixed", "toll_free", "voip", "allowed"]);

/** The members a call's object holds, as rule 162 has them; undefined for an object missing any. */
function readMembers(members: ActionMembers): Members | undefined {
  const member = (key: string): string | undefined => (typeof members[key] === "string" ? (members[key] as string) : undefined);
  const amount = (key: string): number | undefined => (typeof members[key] === "number" ? (members[key] as number) : undefined);
  const to = member("to");
  const name = member("name");
  const topic = member("topic");
  const purpose = member("purpose");
  const forName = member("for");
  const line = LINE_KINDS.find((each) => each === member("line"));
  const voice = VOICES.find((each) => each === member("voice"));
  const voicemail = (["standard", "custom", "none"] as const).find((each) => each === member("voicemail"));
  const minutes = amount("minutes");
  const hold = amount("hold");
  const record = members.record;
  const share = Array.isArray(members.share) ? members.share.filter((each): each is string => typeof each === "string") : [];
  if (
    to === undefined ||
    name === undefined ||
    topic === undefined ||
    purpose === undefined ||
    forName === undefined ||
    line === undefined ||
    voice === undefined ||
    voicemail === undefined ||
    minutes === undefined ||
    hold === undefined ||
    typeof record !== "boolean"
  ) {
    return undefined;
  }
  const callback = member("callback");
  const vmText = member("vmText");
  return {
    to,
    name,
    topic,
    purpose,
    for: forName,
    line,
    share,
    ...(callback === undefined ? {} : { callback }),
    voice,
    voicemail,
    ...(vmText === undefined ? {} : { vmText }),
    minutes,
    hold,
    record,
  };
}

function readWords(text: string): Words | undefined {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const voice = VOICES.find((each) => each === record.voice);
  if (typeof record.name !== "string" || typeof record.number !== "string" || typeof record.topic !== "string" || voice === undefined) {
    return undefined;
  }
  return {
    name: record.name,
    number: record.number,
    topic: record.topic,
    voice,
    recording: record.recording === true,
    ...(typeof record.summary === "string" ? { summary: record.summary } : {}),
    ...(Array.isArray(record.facts) ? { facts: record.facts.filter((fact): fact is string => typeof fact === "string") } : {}),
    ...(Array.isArray(record.asks) ? { asks: record.asks as CallAsked[] } : {}),
  };
}

function readCheckpoint(bytes: Uint8Array): Checkpoint | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const cp = value as Checkpoint;
    return typeof cp.brief === "object" && Array.isArray(cp.lines) && typeof cp.ledger === "object" ? cp : undefined;
  } catch {
    return undefined;
  }
}

function readRow(row: Record<string, SqlStorageValue>): Row {
  const num = (value: SqlStorageValue | undefined): number | undefined => (value === null || value === undefined ? undefined : Number(value));
  const str = (value: SqlStorageValue | undefined): string | undefined => (value === null || value === undefined ? undefined : String(value));
  return {
    callId: String(row.call_id),
    state: String(row.state) as CallState,
    openedAt: Number(row.opened_at),
    placed: row.placed === "approval" || row.placed === "envelope" ? row.placed : undefined,
    origin: row.origin === "run" ? "run" : "turn",
    work: String(row.work),
    thread: str(row.thread),
    runId: str(row.run_id),
    toMac: str(row.to_mac),
    pool: str(row.pool),
    minutes: Number(row.minutes),
    voicemailOk: row.voicemail_ok === 1,
    dialKey: str(row.dial_key),
    dialedAt: num(row.dialed_at),
    controlId: str(row.control_id),
    answeredAt: num(row.answered_at),
    machine: row.machine === 1,
    bookedMs: Number(row.booked_ms),
    meterClosed: row.meter_closed === 1,
    usd: Number(row.usd),
    capStep: (["wrap-up", "goodbye", "hangup"] as const).find((each) => each === row.cap_step),
    wrapAt: num(row.wrap_at),
    endBy: (["model", "person", "sparks", "cap", "failure", "hold"] as const).find((each) => each === row.end_by),
    endAt: num(row.end_at),
    hungAt: num(row.hung_at),
    endedAt: num(row.ended_at),
    outcome: str(row.outcome) as CallOutcome | undefined,
    seconds: num(row.seconds),
    reason: str(row.reason),
    leftVoicemail: row.left_voicemail === 1,
    version: Number(row.version),
    waiting: row.waiting === 1,
    sealed: row.sealed instanceof ArrayBuffer ? new Uint8Array(row.sealed) : new Uint8Array(),
    askWait: num(row.ask_wait),
    holdMinutes: num(row.hold_minutes),
    holdSince: num(row.hold_since),
  };
}
