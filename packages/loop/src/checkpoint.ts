// The checkpoints of the front turn and of each background run: where a restarted Sylo carries one on from, and its end, written before the end
// is said. Bytes the store keeps whole: JSON holding the person's messages, your Sylo's replies and command results, so all of it is content.
import type { Message } from "@earendil-works/pi-ai";
import type { Outcome } from "@sylo/cli/command-line";
import { screenId } from "@sylo/protocol/client/frames";
import { debriefSchema, keptTaskEnd, MAX_RUN_SUMMARY, type TaskEnd } from "@sylo/protocol/client/journal";
import { decodeAct } from "./act.ts";
import { MOST_KEPT } from "./acts-made.ts";
import { type AgentRunResult, isRunFailure, type LedgerEntry, type RunOutcome, type RunState, type RunUsage } from "./agent-run.ts";
import { ranNames } from "./provoked.ts";

export const notices = [
  "lost_thread",
  "unanswered",
  "partway",
  "out_of_room",
  "day_limit",
  "sparks_out",
  "day_limit_partway",
  "sparks_out_partway",
  "stuck",
  "stalled",
  "no_answer",
  "not_started",
  "model_refused",
  "model_no_money",
  "model_rate_limited",
  "model_overloaded",
  "model_down",
  "model_bad_model",
  "model_signed_out",
  "model_not_eligible",
  "model_plan_limit",
] as const;
/**
 * What your Sylo says itself when a turn ends without answering: it failed, ran out of steps or budget first, the day's spend or the week's Sparks are used up,
 * a browser task stood on a check it couldn't get past or moved nothing and the person did not answer, or the model could not be reached, with the kind (the client protocol, rule 926).
 */
export type Notice = (typeof notices)[number];

/** How a turn ended, kept until what it says is committed, so a restart in between can't lose the line. */
export interface TurnEnd {
  readonly result: AgentRunResult;
  /** The person's messages the turn took, steering included. */
  readonly taken: number;
  readonly notice?: Notice;
  /** The id the notice is committed under, so saying it again after a restart commits it once. */
  readonly noticeId?: string;
  /** The turn wrote a document before it ended without answering: its notice says so instead of "I stopped there". */
  readonly wrote?: true;
  /** The id the turn's lead (`TurnCheckpoint.lead`) is committed under when the turn ends with it unsent, so saying it again after a restart commits it once. */
  readonly leadId?: string;
}

export interface TurnCheckpoint {
  readonly turnId: string;
  readonly startedAt: number;
  /** The transcript's latest `seq` when the turn started: its history ends there. */
  readonly historyTo: number;
  /** The person's messages the turn started with, which its history leaves out. */
  readonly input: readonly number[];
  /** Restarts the turn was resumed from without completing a step since. */
  readonly stalls: number;
  /**
   * A turn the person's reaction started (the client protocol, rules 126 to 128): what they reacted to, as its first message says it. Its
   * `input` names each message reacted to, the latest last.
   */
  readonly reaction?: string;
  /**
   * What a reaction turn may hand on (rule 127), said as `reaction` is: the reaction that came last, when it is on the latest message of its
   * thread and a turn wrote that message. Absent when it is on anything else, which is no yes to an offer.
   */
  readonly offer?: string;
  /** The turn has reacted, which a turn does once (rule 129). */
  readonly reacted?: true;
  /**
   * The words the turn's next message quotes, as a reply (rule 261): set by `sylo chat reply`, and gone once a message carries them. The
   * person's or your Sylo's words, so content.
   */
  readonly replyTo?: string;
  /**
   * The words the turn's next message starts with, as they are (rule 78): set by `sylo about show --tell`, and gone once a message carries them, or
   * committed alone as the turn ends. Written by code from the person's own command line, never the model's.
   */
  readonly lead?: string;
  /** A reaction turn asked for an ordinary turn to do what the reaction said yes to, once it ends. */
  readonly handOff?: true;
  /** Lab: the intake's read of the person's message says they want the link to each thing (`IntakePlan.links`): the turn's words keep the links it writes, and a task it starts is told. Content-free. */
  readonly links?: true;
  /** The turn a reaction turn handed on to: the message it starts with. With no `run` yet, it hasn't started. */
  readonly handedOn?: string;
  /** The one more turn a standing promise earned: the id of the turn whose reply promised it. */
  readonly follows?: string;
  /**
   * With `follows`: the follow-up a reply earned because it told of a change the turn's commands did not show (`claimed.ts`). Its note carries the person's own
   * words, and a to-do or a reminder change is allowed in it only after a turn that read nothing from outside and only when the check of who asked finds a message they sent asked for it.
   */
  readonly claimed?: true;
  /** With `claimed`: the seqs of the person's messages the turn it follows answered, so the check of who asked reads all of them, not only the newest. */
  readonly claimedFrom?: readonly number[];
  /** With `follows`: the commands that did something in the turn it follows, as `<namespace> <action>`. */
  readonly ran?: readonly string[];
  /**
   * With `follows`: the acts (`encodeAct`) the turn it follows made or may have made, which the follow-up must not make again (`ActsMade`). Read by code at the tool
   * boundary alone: they hold the words of the acts (an address, a message), so no view, note or request ever carries them.
   */
  readonly acted?: readonly string[];
  /** With `follows`: the tasks of this chat its note named as running, by id (the commands spec, rule 82). */
  readonly named?: readonly string[];
  /**
   * Every item of the intake plan the turn began on is a question the person wants answered (`questionTurnOf`, set from the plan's compile alone): the turn answers
   * once, in one reply, in a mode with question turns. Kept here so it holds through a restart.
   */
  readonly questionTurn?: true;
  /**
   * The turn read, or was given, a message that came over Slack (`PersonRecord.via`): it is never the owner's turn, nor is any follow-up of it (`Turns.ownersTurn`, the Slack
   * gateway spec 3.2). Sticky: once set it is carried to every follow-up and kept through a restart, which a `via` read from a record alone could not promise once the message
   * has left the queue. Content-free.
   */
  readonly via?: true;
  /** A greeting turn (the client protocol, rule 216): its `input` is `GREETING_SEQ` alone, the instruction it reads first. */
  readonly greeting?: true;
  /**
   * The turn is a store build's (the commands spec, "Store builds"): the device of the message that started it was one, decided when the turn
   * began and kept here, so it holds through a restart and whatever other devices say meanwhile. Absent for any other turn.
   */
  readonly store?: true;
  /**
   * The side chat the turn started in, kept so a turn resumed after an eviction asks for the same chat's model (a chat fixed to Uncensored never falls back to the
   * turn model). Absent for the main chat.
   */
  readonly thread?: string;
  /** The turn failed on the model before it wrote anything, and is being tried once more with the same messages; absent for a first try. */
  readonly retried?: true;
  /**
   * How many alarms in a row failed in this turn's own work (the turns' drive threw while it was the turn here); absent for none. A turn that fails its alarm this often is given up
   * (`TurnsOptions.maxRetries`); an alarm that failed for something else (a task) counts nothing here.
   */
  readonly failures?: number;
  /** Lab: code's Wallet line went out under a message of this card turn: it is said once in a turn, never under each message, whichever slice writes the next. Absent until then. */
  readonly walletTold?: true;
  /** Lab: the same for the bank account's line, which tells nothing of a card that joins the turn later. */
  readonly accountTold?: true;
  /**
   * Lab: a message of this card turn could not hold the Wallet line within a frame: a later message carries it, or it goes as a message of its own as the turn ends or moves to a
   * task. Absent for none, and once the line is told.
   */
  readonly walletOwed?: true;
  /**
   * The seqs of the person's messages that were held for their next one (a failed turn put them back) when the turn began, which its history
   * leaves out, so a turn carried on or resumed in another slice still leaves them out after they are let go. Absent for none.
   */
  readonly hidden?: readonly number[];
  /** Absent until the run first saves. */
  readonly run?: RunState;
  readonly end?: TurnEnd;
}

export const runEndReasons = ["unused"] as const;
/** Why a run ended, as its `run_end` says it (the client protocol, rule 507): an opened browser that closed unused. */
export type RunEndReason = (typeof runEndReasons)[number];

export const closingCauses = ["done", "person", "signin_declined", "payment_declined", "handover_lapsed", "browser_gone"] as const;
/** What a task's one closing line says it ended for (`closingOf` in runs.ts): done with nothing written, or stopped by the person or by what asked them for something. */
export type ClosingCause = (typeof closingCauses)[number];

/** The closing line a run ends with, kept with its end: the id it is committed under is the run's, so saying it again after a restart commits it once. */
export interface ClosingMark {
  readonly cause: ClosingCause;
  readonly id: string;
}

/** How a background run ended, kept until what it says is committed, so a restart in between can't lose the line. */
export interface RunEnd {
  readonly result: AgentRunResult;
  readonly notice?: Notice;
  /** The id the notice is committed under, so saying it again after a restart commits it once. */
  readonly noticeId?: string;
  /** The run wrote a document before it ended without answering: its notice says the writing is ready, not that it stopped. */
  readonly wrote?: true;
  readonly reason?: RunEndReason;
  /** One line of what a helper found (the client protocol, rule 634), kept with the end so a restart says it too. Content. */
  readonly summary?: string;
  /** The account a done task's end wrote under its line (rule 874), kept with the end so a restart sends the same one. Content. */
  readonly debrief?: string;
  /**
   * A task that reports to the conversation (rule 82) left no message of its own: what it wrote, and for one that did not finish why, kept with
   * the end so a restart hands the conversation the same result once. Content.
   */
  readonly report?: RunReportEnd;
  /**
   * The one line a task that reports to the conversation says of its own when nothing else tells its end (a stop with nothing written, a card turned down),
   * kept with the end so a restart says it once. Absent when the notice or the conversation tells it.
   */
  readonly closing?: ClosingMark;
}

/** What a task that ended hands the conversation: its words and, if it did not finish, why. Content. */
export interface RunReportEnd {
  readonly text: string;
  readonly why?: string;
}

/** A browser task that opens the person's browser for them (the commands spec, rule 100), until a note makes it a task of its own. */
export interface OpenBrowser {
  /** The page it opens; none for a blank tab. */
  readonly url?: string;
  /** The page is open and the person was asked to take over: a restart never opens it again. */
  readonly opened?: true;
  /** Since when nobody has watched or driven it (rule 101); absent while someone does. */
  readonly idleFrom?: number;
}

/** The question a background run asked the person and waits on, or the approval card it opened, until mail reaches it. */
export interface Asked {
  /** The question's place in the transcript; 0 for a card. */
  readonly seq: number;
  /** The question; empty for a card. */
  readonly text: string;
  /** The approval card it waits on, which only a device's answer settles: no message is routed to the run as its answer. */
  readonly card?: string;
}

/** A skill a task follows: its id and the hash of the body it was started with. */
export interface FollowedRef {
  readonly id: string;
  readonly hash: string;
}

export interface RunCheckpoint {
  readonly runId: string;
  /** What the run is for, as the conversation handed it over. */
  readonly brief: string;
  readonly startedAt: number;
  /** Restarts the run was resumed from without completing a step since. */
  readonly stalls: number;
  readonly asked?: Asked;
  /** It waits for one of the person's devices to connect, until this time: it carries on once one does, or then. */
  readonly hostWait?: number;
  /** It ended its last step to wait on the person or a device: it carries on once mail reaches it, or the device connects. */
  readonly paused?: boolean;
  /** The turn that started it was the person's own, live (rule 372): the run may read their sensitive facts. Absent for any other start. */
  readonly readsSensitive?: true;
  /** With `readsSensitive`: that turn had read no outside content, so the brief is the person's request (the commands spec, rule 85). */
  readonly ownBrief?: true;
  /** With `readsSensitive`: the person's own words asked for an app, decided once at the start (`RunsOptions.appAsk`). Content-free. Absent for any other start. */
  readonly appAsk?: true;
  /** A browser task the person asked to open its first page in their own Chrome (the commands spec, rule 140): a preference, not a binding. */
  readonly place?: "chrome";
  /** With `place`: the name of the one of their browsers the task was asked to work in, as they said it (the commands spec, rule 140). Absent: the one they chose. */
  readonly on?: string;
  /** With `place`: the task is in your own browser now (a command took it there), so nothing names their Chrome for it. */
  readonly missedChrome?: true;
  /** With `place`: their Chrome could not take what the person asked for, so the task may not go to your own browser until their own message reaches it (the commands spec, rule 140). */
  readonly chromeHeld?: true;
  /** With `chromeHeld`: when the hold was set, so only a message of the person's sent after it lifts it. */
  readonly chromeHeldAt?: number;
  /** The seq of the person's message the starting turn had taken. Read at a launch by a task the chat window is closed to, as the one message of the chat it reads; the run's facts cite its conversation. Absent when the starting turn had taken none (an outcome or a reaction alone started it), for a routine's run, and when malformed (a field that is no positive count is dropped, never the checkpoint). */
  readonly startedBy?: number;
  /**
   * The person's own words that started the task (rule 82), verbatim and cut only past `MAX_START_WORDS`: the messages their live turn answered, with no
   * outside content read. The task reads them beside its brief, and the press judge takes them as the request. Absent for any other start. Content.
   */
  readonly startWords?: string;
  /**
   * What finished looks like, from those words alone, as the intake plan wrote it for the task it started (and as a steer it passed on changed it): a line the task
   * reads under its words and the outcome check takes as the goal. Only with `startWords`' marks. Absent for any other start. Content.
   */
  readonly done?: string;
  /** A browser task's box time so far, in milliseconds: the time its calls took, never the time it waited on the person. */
  readonly boxMs?: number;
  /**
   * The newest `seq` of the chat the task started in that it reads as history: the last messages up to it, in the chat it started in. Absent for
   * a run that reads no chat (a routine's, an import's), for one the chat search is closed to (a browser task, an opened browser, one the person's own
   * live turn did not start, one that follows a skill: it reads only the message of the person's in `startedBy`), and for one saved before this mark.
   */
  readonly historyTo?: number;
  /** The ids of the person's pictures the task was given (`NewRun.pictures`, and those of a second start of its message), shown to it at every launch. Absent when it was given none. */
  readonly pictures?: readonly string[];
  /** A browser task asked the person to take over (the client protocol, rule 342), until they answer it. */
  readonly handover?: true;
  /** Lab: the turn that started it had its own watch act's routine card open and unsigned (`NewRun.watchCard`): a met target it finds takes that card back. Content-free. */
  readonly watchCard?: true;
  /** Lab: the person wants the link to each thing (`NewRun.links`, from the intake's read): the task's words keep the links it writes. Content-free. */
  readonly links?: true;
  /** It waits for a place among the tasks that go at once (the commands spec, rule 82), and has not launched. */
  readonly roomWait?: true;
  /** The person holds a browser task's browser (rule 341): it makes no call until they hand it back or answer it in words. */
  readonly control?: true;
  /** With `control`: the screen that holds it (capability `screen_holds`), random and content-free; words only. Written and cleared with `control`. */
  readonly heldBy?: string;
  /**
   * The person's hold (`control`) is the hand-over the task asked for (rule 342), taken: a page leaving a sign-in, and the long wait for a screen that is gone, are for
   * it, and not for a take the person began on their own. Saved with the hold, so a restart does not turn one into the other.
   */
  readonly handedOver?: true;
  /** A browser task stood on a check for people, or moved nothing, and the person was asked at `at`; it stops if they don't answer in time. */
  readonly stuck?: { readonly at: number; readonly why: "blocked" | "challenge" | "stalled"; readonly handover?: true; readonly again?: true };
  /** A browser opened for the person, which no agent works in until their note (the commands spec, rules 100 to 102). */
  readonly open?: OpenBrowser;
  /** The skill the run that started it was following, by id and body hash: the task follows it too, restricted the same way (the commands spec, rule 184). */
  readonly skill?: FollowedRef;
  /**
   * The acts (`encodeAct`) the run that started it was barred from, which the task is barred from too (`ActsMade`): a task is no way round a bar. Set by the loop when it
   * starts the task, never by a command; absent when the starting run had none. The newest `MOST_KEPT`.
   */
  readonly barred?: readonly string[];
  /**
   * What the task kept for the person with `sylo task finish` (client protocol, rule 634): copied to its record, its live end and the conversation's
   * report when it ends, whatever the outcome. Content, sealed with the checkpoint, so a restart keeps it. Absent when it kept none; a malformed one is dropped, never the checkpoint.
   */
  readonly finish?: TaskEnd;
  /** Absent until the run first saves. */
  readonly run?: RunState;
  readonly end?: RunEnd;
}

/**
 * The most bytes a checkpoint may take: a Durable Object row holds 2 MB, and the checkpoint's seal and key take a little of that. A run keeps
 * its saves far under it (`SAVED_RESULT_CHARS`); one past it is refused here, which fails the run that made it, before the store sees it.
 */
export const MAX_CHECKPOINT_BYTES = 1_900_000;

/** A checkpoint too large for the row it would be kept in. Says only how large, never what it holds. */
export class CheckpointTooLargeError extends Error {
  readonly bytes: number;

  constructor(bytes: number) {
    super(`A checkpoint of ${bytes} bytes is over the ${MAX_CHECKPOINT_BYTES} a row holds.`);
    this.name = "CheckpointTooLargeError";
    this.bytes = bytes;
  }
}

const VERSION = 1;
const OUTCOMES: readonly RunOutcome[] = ["done", "stopped", "step_cap", "cost_ceiling", "failed", "yielded", "paused"];
const ROLES: readonly string[] = ["user", "assistant", "toolResult", "system"];

export function encodeCheckpoint(checkpoint: TurnCheckpoint): Uint8Array {
  return withinRow(new TextEncoder().encode(JSON.stringify({ v: VERSION, ...checkpoint })));
}

function withinRow(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_CHECKPOINT_BYTES) {
    throw new CheckpointTooLargeError(bytes.length);
  }
  return bytes;
}

/** The checkpoint in `bytes`, or undefined when they aren't one this version writes. */
export function decodeCheckpoint(bytes: Uint8Array): TurnCheckpoint | undefined {
  const value = readVersioned(bytes);
  if (value === undefined) {
    return undefined;
  }
  const { turnId, startedAt, historyTo, input, stalls } = value;
  if (typeof turnId !== "string" || !isCount(startedAt) || !isCount(historyTo) || !isCountArray(input) || !isCount(stalls)) {
    return undefined;
  }
  const run = value.run === undefined ? undefined : readRunState(value.run);
  const end = value.end === undefined ? undefined : readEnd(value.end);
  if ((value.run !== undefined && run === undefined) || (value.end !== undefined && end === undefined)) {
    return undefined;
  }
  const marks = readMarks(value);
  const extras = readExtras(value);
  if (marks === undefined || extras === undefined) {
    return undefined;
  }
  return {
    turnId,
    startedAt,
    historyTo,
    input,
    stalls,
    ...marks,
    ...extras,
    ...(run === undefined ? {} : { run }),
    ...(end === undefined ? {} : { end }),
  };
}

/** `retried`, `failures`, `walletTold`, `accountTold`, `walletOwed`, `hidden` and `links` as this version writes them; undefined when any isn't. */
function readExtras(
  value: Record<string, unknown>,
): Pick<TurnCheckpoint, "retried" | "failures" | "walletTold" | "accountTold" | "walletOwed" | "hidden" | "links"> | undefined {
  const { retried, failures, hidden, links } = value;
  const wallet = readWallet(value);
  if (
    wallet === undefined ||
    (retried !== undefined && retried !== true) ||
    (failures !== undefined && !isCount(failures)) ||
    (hidden !== undefined && !isCountArray(hidden)) ||
    (links !== undefined && links !== true)
  ) {
    return undefined;
  }
  return {
    ...(retried === true ? { retried } : {}),
    ...(isCount(failures) && failures > 0 ? { failures } : {}),
    ...wallet,
    ...(isCountArray(hidden) && hidden.length > 0 ? { hidden } : {}),
    ...(links === true ? { links } : {}),
  };
}

/** `walletTold`, `accountTold` and `walletOwed` as this version writes them (absent, or true); undefined when any isn't. */
function readWallet(value: Record<string, unknown>): Pick<TurnCheckpoint, "walletTold" | "accountTold" | "walletOwed"> | undefined {
  const { walletTold, accountTold, walletOwed } = value;
  if ([walletTold, accountTold, walletOwed].some((flag) => flag !== undefined && flag !== true)) {
    return undefined;
  }
  return {
    ...(walletTold === true ? { walletTold } : {}),
    ...(accountTold === true ? { accountTold } : {}),
    ...(walletOwed === true ? { walletOwed } : {}),
  };
}

type TurnMarks = Pick<
  TurnCheckpoint,
  | "reaction"
  | "offer"
  | "reacted"
  | "handOff"
  | "handedOn"
  | "follows"
  | "claimed"
  | "claimedFrom"
  | "ran"
  | "acted"
  | "named"
  | "greeting"
  | "questionTurn"
  | "store"
  | "via"
  | "thread"
  | "replyTo"
  | "lead"
>;

/**
 * What tells a reaction turn, the turn it handed on to, or a greeting turn from any other, and what a turn has used of what it may do once or a few times;
 * undefined when a member isn't what this version writes.
 */
function readMarks(value: Record<string, unknown>): TurnMarks | undefined {
  const {
    reaction,
    offer,
    reacted,
    handOff,
    handedOn,
    follows,
    claimed,
    claimedFrom,
    ran,
    acted,
    named,
    greeting,
    questionTurn,
    store,
    via,
    thread,
    replyTo,
    lead,
  } = value;
  const texts = [reaction, offer, handedOn, follows, replyTo, lead, thread].every((text) => text === undefined || typeof text === "string");
  const flags = [reacted, handOff, greeting, questionTurn, store, claimed, via].every((flag) => flag === undefined || flag === true);
  const lists = listsOf(named, ran, acted);
  const from = isCountArray(claimedFrom) ? claimedFrom : undefined;
  if (!texts || !flags || lists === undefined) {
    return undefined;
  }
  return {
    ...lists,
    ...(Object.fromEntries(Object.entries({ reaction, offer, handedOn, follows, replyTo, lead }).filter(([, text]) => typeof text === "string")) as Pick<
      TurnMarks,
      "reaction" | "offer" | "handedOn" | "follows" | "replyTo" | "lead"
    >),
    ...(from === undefined || from.length === 0 ? {} : { claimedFrom: from }),
    ...(typeof thread === "string" && thread !== "" ? { thread } : {}),
    ...(Object.fromEntries(Object.entries({ reacted, handOff, claimed, greeting, questionTurn, store, via }).filter(([, flag]) => flag === true)) as Pick<
      TurnMarks,
      "reacted" | "handOff" | "claimed" | "greeting" | "questionTurn" | "store" | "via"
    >),
  };
}

/** The `named`, `ran` and `acted` members a follow-up's checkpoint keeps, each only when it holds something; undefined when any is not a list of strings. The acts are those that read as acts, the newest `MOST_KEPT`. */
function listsOf(named: unknown, ran: unknown, acted: unknown): Pick<TurnMarks, "named" | "ran" | "acted"> | undefined {
  const ids = idsOf(named);
  const names = idsOf(ran);
  const acts = idsOf(acted);
  if (ids === undefined || names === undefined || acts === undefined) {
    return undefined;
  }
  const kept = { named: ids, ran: ranNames(names), acted: acts.filter((each) => decodeAct(each) !== undefined).slice(-MOST_KEPT) };
  return Object.fromEntries(Object.entries(kept).filter(([, list]) => list.length > 0));
}

/** A list of ids as a checkpoint keeps it: none when absent, undefined when it is anything else. */
function idsOf(value: unknown): readonly string[] | undefined {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) && value.every((id) => typeof id === "string") ? (value as string[]) : undefined;
}

/** The longest reply a run keeps held as progress: a reply past the hold (400 characters) is content and was committed. */
const MAX_HELD = 2_000;

/** The longest name of a browser a run keeps: a name is held to 40 characters when it is matched, and the text the model wrote may be longer. */
const MAX_BROWSER_NAME = 160;
export function encodeRunCheckpoint(checkpoint: RunCheckpoint): Uint8Array {
  return withinRow(new TextEncoder().encode(JSON.stringify({ v: VERSION, ...checkpoint })));
}

/** The run checkpoint in `bytes`, or undefined when they aren't one this version writes. */
export function decodeRunCheckpoint(bytes: Uint8Array): RunCheckpoint | undefined {
  const value = readVersioned(bytes);
  if (value === undefined) {
    return undefined;
  }
  const {
    runId,
    brief,
    startedAt,
    stalls,
    paused,
    readsSensitive,
    ownBrief,
    place,
    on,
    missedChrome,
    chromeHeld,
    chromeHeldAt,
    handover,
    control,
    handedOver,
    startWords,
    done,
  } = value;
  if (typeof runId !== "string" || typeof brief !== "string" || !isCount(startedAt) || !isCount(stalls) || !optionalMarks(value)) {
    return undefined;
  }
  const asked = readOptional(value.asked, readAsked);
  const run = readOptional(value.run, readRunState);
  const end = readOptional(value.end, readRunEnd);
  const open = readOptional(value.open, readOpen);
  if (asked === INVALID || run === INVALID || end === INVALID || open === INVALID) {
    return undefined;
  }
  return {
    runId,
    brief,
    startedAt,
    stalls,
    ...(asked === undefined ? {} : { asked }),
    ...(paused === true ? { paused } : {}),
    ...(readsSensitive === true ? { readsSensitive } : {}),
    ...ownWordsOf(readsSensitive, ownBrief, startWords, done, value.appAsk),
    ...placeOf(place, on, missedChrome, chromeHeld, chromeHeldAt),
    ...countsOf(value),
    ...(handover === true ? { handover } : {}),
    ...heldOf(control, handedOver, value.heldBy),
    ...(value.roomWait === true ? { roomWait: true as const } : {}),
    ...(value.watchCard === true ? { watchCard: true as const } : {}),
    ...(value.links === true ? { links: true as const } : {}),
    ...stuckOf(value),
    ...(open === undefined ? {} : { open }),
    ...followedOf(value),
    ...barredOf(value.barred),
    ...picturesOf(value),
    ...finishOf(value),
    ...(run === undefined ? {} : { run }),
    ...(end === undefined ? {} : { end }),
  };
}

/** The pictures a task was started with, as a member to spread; a malformed list is dropped, never the checkpoint. */
function picturesOf({ pictures }: Record<string, unknown>): Pick<RunCheckpoint, "pictures"> {
  return isStringArray(pictures) && pictures.length > 0 ? { pictures } : {};
}

/** What a checkpoint kept for the person at its end, as a member to spread: only well-formed lists, through the one function that makes them. */
function finishOf({ finish }: Record<string, unknown>): { readonly finish?: TaskEnd } {
  const kept = isRecord(finish) ? keptTaskEnd(finish) : {};
  return Object.keys(kept).length === 0 ? {} : { finish: kept };
}

/** What a person's hold keeps: that it is held, and whether it is the hand-over the task asked for (a flag with no hold is none). */
function heldOf(control: unknown, handedOver: unknown, heldBy: unknown): { control?: true; handedOver?: true; heldBy?: string } {
  if (control !== true) {
    return {};
  }
  // (the client protocol's own shape of a screen id, so the two never drift)
  const named = screenId.safeParse(heldBy);
  return { control, ...(handedOver === true ? { handedOver } : {}), ...(named.success ? { heldBy: named.data } : {}) };
}

/** The bar a task was started with, as a member to spread: the acts that read as acts, the newest `MOST_KEPT`; none when there are none. */
function barredOf(value: unknown): { barred?: string[] } {
  const acts = isStringArray(value) ? value.filter((each) => decodeAct(each) !== undefined).slice(-MOST_KEPT) : [];
  return acts.length === 0 ? {} : { barred: acts };
}

/** The skill mark of a checkpoint that passed `optionalMarks`, as a member to spread. */
function followedOf({ skill }: Record<string, unknown>): { skill?: FollowedRef } {
  const followed = readFollowed(skill);
  return followed === undefined ? {} : { skill: followed };
}

function readFollowed(value: unknown): FollowedRef | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.hash !== "string") {
    return undefined;
  }
  return /^[a-z0-9][a-z0-9-]{0,47}$/u.test(value.id) && /^[0-9a-f]{64}$/u.test(value.hash) ? { id: value.id, hash: value.hash } : undefined;
}

// Where a task's first page opens: only the person's own browser is kept, with the name of the one they named and whether it went to your own browser since. A `scope` an older version kept is read and ignored.
function placeOf(
  place: unknown,
  on: unknown,
  missedChrome: unknown,
  chromeHeld: unknown,
  chromeHeldAt: unknown,
): { place?: "chrome"; on?: string; missedChrome?: true; chromeHeld?: true; chromeHeldAt?: number } {
  if (place !== "chrome") {
    return {};
  }
  return {
    place,
    ...(typeof on === "string" ? { on } : {}),
    ...(missedChrome === true ? { missedChrome } : {}),
    ...(chromeHeld === true ? { chromeHeld, ...(isCount(chromeHeldAt) ? { chromeHeldAt } : {}) } : {}),
  };
}

function readOpen(value: unknown): OpenBrowser | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { url, opened, idleFrom } = value;
  if ((url !== undefined && typeof url !== "string") || !isOptionalFlag(opened) || !optionalCount(idleFrom)) {
    return undefined;
  }
  return {
    ...(typeof url === "string" ? { url } : {}),
    ...(opened === true ? { opened } : {}),
    ...(isCount(idleFrom) ? { idleFrom } : {}),
  };
}

function optionalCount(value: unknown): boolean {
  return value === undefined || isCount(value);
}

/** A member that is absent or `true`. */
function isOptionalFlag(value: unknown): boolean {
  return value === undefined || value === true;
}

/** The JSON object in `bytes` if it's of this version. */
function readVersioned(bytes: Uint8Array): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  return isRecord(value) && value.v === VERSION ? value : undefined;
}

const INVALID = Symbol("invalid");

/** Whether `value` is absent or a list of strings. */
function isOptionalStrings(value: unknown): value is readonly string[] | undefined {
  return value === undefined || isStringArray(value);
}

/** Whether `value` is a reply held as progress as a run writes it: absent, or a string no longer than a held reply can be. */
function isHeld(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= MAX_HELD);
}

/** Whether the run's marks are as a run writes them: each absent or a boolean. */
function areMarks(marks: readonly unknown[]): boolean {
  return marks.every((mark) => mark === undefined || typeof mark === "boolean");
}

/** An optional member: absent, read, or present and unreadable. */
function readOptional<T>(value: unknown, read: (value: unknown) => T | undefined): T | undefined | typeof INVALID {
  if (value === undefined) {
    return undefined;
  }
  return read(value) ?? INVALID;
}

function readAsked(value: unknown): Asked | undefined {
  if (!isRecord(value) || !isCount(value.seq) || typeof value.text !== "string" || (value.card !== undefined && typeof value.card !== "string")) {
    return undefined;
  }
  return {
    seq: value.seq,
    text: value.text,
    ...(value.card === undefined ? {} : { card: value.card }),
  };
}

/** A run's saved state as it was written, or undefined when it is not one. */
export function readRunState(value: unknown): RunState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const {
    messages,
    taken,
    phase,
    steps,
    toolCalls,
    unpricedUsd,
    answered,
    capped,
    stopped,
    failed,
    failure,
    committed,
    replies,
    partial,
    partialRunsOn,
    manuals,
    told,
    stood,
    silent,
    held,
    toldWaited,
    toldStarted,
  } = value;
  const usage = readUsage(value.usage);
  const ledger = readLedger(value.ledger);
  const acts = readActs(value);
  const valid =
    Array.isArray(messages) &&
    messages.every(isMessage) &&
    isCountArray(taken) &&
    (phase === "main" || phase === "wrap_up") &&
    isCount(steps) &&
    isCount(toolCalls) &&
    (unpricedUsd === undefined || (typeof unpricedUsd === "number" && Number.isFinite(unpricedUsd) && unpricedUsd >= 0)) &&
    isCount(committed) &&
    typeof answered === "boolean" &&
    typeof stopped === "boolean" &&
    typeof failed === "boolean" &&
    (capped === undefined || capped === "steps" || capped === "cost") &&
    isStringArray(partial) &&
    isStringArray(manuals) &&
    isOptionalStrings(told) &&
    isHeld(held) &&
    areMarks([stood, silent, toldWaited, toldStarted]);
  if (!valid || usage === undefined || ledger === undefined || acts === undefined) {
    return undefined;
  }
  return {
    messages,
    taken,
    phase,
    steps,
    toolCalls,
    usage,
    ...(typeof unpricedUsd === "number" && unpricedUsd > 0 ? { unpricedUsd } : {}),
    answered,
    ...(capped === undefined ? {} : { capped }),
    stopped,
    failed,
    ...(failed && isRunFailure(failure) ? { failure } : {}),
    committed,
    ...readReplies(replies, committed),
    partial,
    ...readRunsOn(partialRunsOn, partial as readonly string[]),
    ledger,
    manuals,
    ...(told === undefined ? {} : { told }),
    ...setMarks({ stood, silent, toldWaited, toldStarted }),
    ...(held ? { held } : {}),
    ...acts,
  };
}

/** A run's saved `replies`: a count of its committed messages, kept only when there are some; anything else is dropped, which only loses which were an answer's. */
function readReplies(value: unknown, committed: number): Pick<RunState, "replies"> {
  return isCount(value) && value > 0 && value <= committed ? { replies: value } : {};
}

/** The joins beside a run's partial reply (`RunState.partialRunsOn`) when they are one for each of its messages; none otherwise, which only loses where they join. */
function readRunsOn(value: unknown, partial: readonly string[]): { partialRunsOn?: readonly (string | null)[] } {
  return Array.isArray(value) &&
    value.length === partial.length &&
    value.every((space) => space === null || (typeof space === "string" && /^\s*$/u.test(space)))
    ? { partialRunsOn: value as (string | null)[] }
    : {};
}

/** The run's marks that are set, each as `true`: a mark that is not set is left out, as the run writes it. */
function setMarks<K extends string>(marks: Readonly<Record<K, unknown>>): Partial<Record<K, true>> {
  return Object.fromEntries(Object.entries(marks).filter(([, value]) => value === true)) as Partial<Record<K, true>>;
}

/** The acts a run saved (`RunState.barred`, `RunState.made`, `RunState.pressed`): none, or the lists as stored; undefined when one is not a list of words. */
function readActs(value: Record<string, unknown>): Pick<RunState, "barred" | "made" | "pressed"> | undefined {
  const { barred, made, pressed } = value;
  if ((barred !== undefined && !isStringArray(barred)) || (made !== undefined && !isStringArray(made)) || (pressed !== undefined && !isStringArray(pressed))) {
    return undefined;
  }
  return {
    ...(barred === undefined || barred.length === 0 ? {} : { barred }),
    ...(made === undefined || made.length === 0 ? {} : { made }),
    ...(pressed === undefined || pressed.length === 0 ? {} : { pressed }),
  };
}

function readEnd(value: unknown): TurnEnd | undefined {
  const end = readRunEnd(value);
  if (end === undefined || !isRecord(value) || !isCount(value.taken)) {
    return undefined;
  }
  return {
    ...end,
    taken: value.taken,
    ...(typeof value.leadId === "string" && value.leadId !== "" ? { leadId: value.leadId } : {}),
  };
}

/** Whether `value` is no summary at all, or one line the client protocol allows (rule 634): a summary is kept whole, up to the protocol's bound. */
function isSummary(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && value !== "" && Array.from(value).length <= MAX_RUN_SUMMARY);
}

/** Whether `value` is no debrief at all, or the account a done task's end wrote (rule 874): plain text on one line, within the protocol's bound. */
function isDebrief(value: unknown): boolean {
  return value === undefined || debriefSchema.safeParse(value).success;
}

/** Whether a notice's id is none or a string, and what says the run had written a document is none or `true`. */
function isNoticeMark(noticeId: unknown, wrote: unknown): boolean {
  return (noticeId === undefined || typeof noticeId === "string") && (wrote === undefined || wrote === true);
}

/** The marks of a task started from their own live turn: its brief is theirs, and so are their words kept beside it. */
function ownWordsOf(
  readsSensitive: unknown,
  ownBrief: unknown,
  startWords: unknown,
  done: unknown,
  appAsk: unknown,
): { readonly ownBrief?: true; readonly appAsk?: true; readonly startWords?: string; readonly done?: string } {
  if (readsSensitive !== true) {
    return {};
  }
  // The app decision rests on the person's own words, so it is kept even where the brief is not theirs (outside content was in view).
  if (ownBrief !== true) {
    return appAsk === true ? { appAsk: true } : {};
  }
  return {
    ownBrief: true,
    ...(appAsk === true ? { appAsk: true as const } : {}),
    ...(typeof startWords === "string" && startWords !== "" ? { startWords } : {}),
    ...(typeof done === "string" && done !== "" ? { done } : {}),
  };
}

function readRunEnd(value: unknown): RunEnd | undefined {
  if (!isRecord(value) || !isRecord(value.result)) {
    return undefined;
  }
  const { notice, noticeId, reason, summary, debrief, wrote, report, closing } = value;
  const { outcome, steps, toolCalls, messages, answered, failure } = value.result;
  const usage = readUsage(value.result.usage);
  const known = OUTCOMES.find((candidate) => candidate === outcome);
  const knownNotice = notices.find((candidate) => candidate === notice);
  const knownReason = runEndReasons.find((candidate) => candidate === reason);
  const valid =
    known !== undefined &&
    isCount(steps) &&
    isCount(toolCalls) &&
    isCount(messages) &&
    typeof answered === "boolean" &&
    (notice === undefined || knownNotice !== undefined) &&
    isNoticeMark(noticeId, wrote) &&
    (reason === undefined || knownReason !== undefined) &&
    isSummary(summary) &&
    isDebrief(debrief) &&
    isReportEnd(report);
  if (!valid || usage === undefined) {
    return undefined;
  }
  return {
    result: { outcome: known, steps, toolCalls, messages, answered, usage, ...(known === "failed" && isRunFailure(failure) ? { failure } : {}) },
    ...(knownNotice === undefined ? {} : { notice: knownNotice }),
    ...(typeof noticeId === "string" ? { noticeId } : {}),
    ...(wrote === true ? { wrote } : {}),
    ...(knownReason === undefined ? {} : { reason: knownReason }),
    ...(typeof summary === "string" ? { summary } : {}),
    ...(typeof debrief === "string" ? { debrief } : {}),
    ...reportOf(report),
    ...closingMarkOf(closing),
  };
}

/** A run end's closing mark as a member to spread, when it has one a build knows: an unknown cause is dropped, not a reason to lose the end. */
function closingMarkOf(value: unknown): { readonly closing?: ClosingMark } {
  if (!isRecord(value) || typeof value.id !== "string") {
    return {};
  }
  const cause = closingCauses.find((candidate) => candidate === value.cause);
  return cause === undefined ? {} : { closing: { cause, id: value.id } };
}

/** Whether `value` is absent or a task's report as it ends: its words, and for one that did not finish why. */
function isReportEnd(value: unknown): boolean {
  return value === undefined || (isRecord(value) && typeof value.text === "string" && (value.why === undefined || typeof value.why === "string"));
}

/** A run end's report as a member to spread, when it has one. */
function reportOf(value: unknown): { readonly report?: RunReportEnd } {
  return isRecord(value) && typeof value.text === "string"
    ? { report: { text: value.text, ...(typeof value.why === "string" ? { why: value.why } : {}) } }
    : {};
}

function readUsage(value: unknown): RunUsage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { input, output, cacheRead, cacheWrite, costUsd } = value;
  const numbers = [input, output, cacheRead, cacheWrite, costUsd];
  if (!numbers.every((number) => typeof number === "number" && Number.isFinite(number))) {
    return undefined;
  }
  return { input: Number(input), output: Number(output), cacheRead: Number(cacheRead), cacheWrite: Number(cacheWrite), costUsd: Number(costUsd) };
}

function readLedger(value: unknown): Readonly<Record<string, LedgerEntry>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const ledger: Record<string, LedgerEntry> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      return undefined;
    }
    if (entry.outcome === undefined) {
      ledger[key] = entry.asking === true ? { asking: true } : {};
      continue;
    }
    const outcome = readOutcome(entry.outcome);
    if (outcome === undefined) {
      return undefined;
    }
    ledger[key] = { outcome };
  }
  return ledger;
}

// JSON drops members whose value is undefined, and an outcome has three that may be (`ran` and `manual` are marks, absent unless true). The card its handler
// opened (`card`) is kept too, so a call a restart replays is the card it was: no words of the result are read for it.
function readOutcome(value: unknown): Outcome | undefined {
  if (!isRecord(value) || typeof value.text !== "string") {
    return undefined;
  }
  const { error, action } = value;
  if ((error !== undefined && typeof error !== "string") || (action !== undefined && typeof action !== "string")) {
    return undefined;
  }
  const card = value.card === "approval" || value.card === "routine" ? value.card : undefined;
  return {
    text: value.text,
    error,
    action,
    ...(value.ran === true ? { ran: true } : {}),
    ...(value.manual === true ? { manual: true } : {}),
    ...(card === undefined ? {} : { card }),
  };
}

/** pi's messages are written by the run and read back whole; this checks only what tells them apart. */
function isMessage(value: unknown): value is Message {
  return isRecord(value) && typeof value.role === "string" && ROLES.includes(value.role) && typeof value.timestamp === "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// A run checkpoint's optional counts that are there: when it waits for a device until, the message that started it, a browser task's box time.
function countsOf({ hostWait, startedBy, boxMs, historyTo }: Record<string, unknown>): Pick<RunCheckpoint, "hostWait" | "startedBy" | "boxMs" | "historyTo"> {
  return {
    ...(isCount(hostWait) ? { hostWait } : {}),
    ...(isCount(startedBy) && startedBy > 0 ? { startedBy } : {}),
    ...(isCount(boxMs) ? { boxMs } : {}),
    ...(isCount(historyTo) ? { historyTo } : {}),
  };
}

// The mark of a browser task the person was asked about, as a member to spread; a malformed one is dropped, never the checkpoint.
function stuckOf({ stuck }: Record<string, unknown>): Pick<RunCheckpoint, "stuck"> {
  if (!isRecord(stuck) || !isCount(stuck.at) || (stuck.why !== "blocked" && stuck.why !== "challenge" && stuck.why !== "stalled")) {
    return {};
  }
  return {
    stuck: {
      at: stuck.at,
      why: stuck.why,
      ...(stuck.handover === true ? { handover: true as const } : {}),
      ...(stuck.again === true ? { again: true as const } : {}),
    },
  };
}

// A run checkpoint's optional marks, each absent or well-formed.
function optionalMarks({
  paused,
  readsSensitive,
  ownBrief,
  appAsk,
  place,
  on,
  missedChrome,
  chromeHeld,
  chromeHeldAt,
  scope,
  hostWait,
  boxMs,
  handover,
  control,
  handedOver,
  roomWait,
  watchCard,
  links,
  skill,
  startWords,
  done,
  barred,
}: Record<string, unknown>): boolean {
  return (
    // A bar that cannot be read is not dropped (a task would then run unbarred): its checkpoint is refused.
    (barred === undefined || isStringArray(barred)) &&
    (startWords === undefined || typeof startWords === "string") &&
    (done === undefined || typeof done === "string") &&
    // A task that followed a skill it can no longer name is not run unrestricted: its checkpoint is refused.
    (skill === undefined || readFollowed(skill) !== undefined) &&
    isOptionalFlag(paused) &&
    isOptionalFlag(readsSensitive) &&
    isOptionalFlag(ownBrief) &&
    isOptionalFlag(appAsk) &&
    (place === undefined || place === "chrome") &&
    isOptionalFlag(missedChrome) &&
    isOptionalFlag(chromeHeld) &&
    optionalCount(chromeHeldAt) &&
    (scope === undefined || typeof scope === "string") &&
    (on === undefined || (typeof on === "string" && on !== "" && on.length <= MAX_BROWSER_NAME)) &&
    (hostWait === undefined || isCount(hostWait)) &&
    (boxMs === undefined || isCount(boxMs)) &&
    isOptionalFlag(handover) &&
    isOptionalFlag(control) &&
    isOptionalFlag(handedOver) &&
    isOptionalFlag(roomWait) &&
    isOptionalFlag(watchCard) &&
    isOptionalFlag(links)
  );
}

function isCountArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isCount);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
