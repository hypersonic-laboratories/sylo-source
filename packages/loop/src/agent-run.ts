// One pi Agent per turn or run: the model through the stream function the host gives, the `sylo` tool, replies streamed to the person,
// steering taken at the next step, a step cap with one tool-less wrap-up call, a cost ceiling, and a stop that reaches whatever is in flight.
// A durable run saves its progress after every step, command and committed message, and a restarted object carries it on from there. A
// background run speaks only its answers, and can pause after a step until there's more for it.
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type AgentTurnContext,
  type AgentTurnDecision,
  type BeforeToolCallResult,
  type StreamFn,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Message,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { CommandError } from "@sylo/cli/command";
import type { CommandLine, Outcome } from "@sylo/cli/command-line";
import { ManualsRead } from "@sylo/cli/run";
import { commandOfCall, SYLO_TOOL } from "@sylo/cli/tool";
import type { ComputerWord } from "@sylo/protocol/client/frames";
import { type ModelProblemKind, modelProblemFrom, type SpendLimitKind, spendLimitFrom } from "@sylo/protocol/client/model";
import { DashStream, plainDashes } from "@sylo/protocol/client/plain-dashes";
import type { OpRow } from "@sylo/protocol/work-ledger";
import type { SameAct } from "./act.ts";
import { ActsMade, type ActsSaved } from "./acts-made.ts";
import { lastStepPicturesWithin, toldPages, withoutPageForm } from "./browser-context.ts";
import {
  CLAIMED_REPORTED_LINE_POINTS,
  claimedLine,
  opLedgerLines,
  type RoutineRecord,
  routineRecordLines,
  SESSION_READ_COMMAND,
  sessionReadDigest,
} from "./claimed.ts";
import { type FitLimits, fitContext, heldChars, OUTCOME_ID, RoomFit, SAVED_RESULT_CHARS } from "./context-fit.ts";
import { type BlockerClass, commandsOf, failureOf } from "./failure-outcome.ts";
import type { FirstCall, FirstRequest } from "./first-call.ts";
import type { GoalReason, GoalVerdict } from "./goal-check.ts";
import { userContent } from "./history.ts";
import { withoutInventedMonth } from "./invented-month.ts";
import { latestWindowsOnly } from "./mac-windows.ts";
import { OFFER_END_ASK_MS, type OfferEndAsk, trailingQuestions } from "./offer-end.ts";
import {
  announcesWork,
  claimsDoingNow,
  claimsDone,
  claimsNoted,
  claimsSaved,
  claimsStarted,
  commitsToWork,
  promisesAction,
  promisesFollowUp,
} from "./promises.ts";
import {
  EARLY_STEP_LEFT,
  EARLY_STEP_NOTE,
  isToldNote,
  LAST_STEP_NOTE,
  limitNamedNote,
  quoted,
  resumeNote,
  TOLD_QUOTE_MAX,
  toldNote,
  unfinishedPageNote,
  WRAP_UP_NOTE,
  WRAP_UP_UNSAID,
  type WrapUpKind,
} from "./prompt.ts";
import { type ReplyTarget, ReplyWriter, type Streaming, TAKEN_BACK_LABEL, type UiBlockReport, withoutMarkup, withoutTypedCommands } from "./reply.ts";
import { deniesMemory, deniesSend, IdStream, type MustSay, mustSayMissing, mustSayNote, withoutMemoryDenial, withoutRunIds } from "./reply-facts.ts";
import { type PageSeen, pagesOf } from "./reply-sources.ts";
import { type RunCompaction, RunCompactor } from "./run-compaction.ts";
import type { SlackTurn } from "./slack-tier.ts";
import { type StallCall, stallLaps } from "./stall.ts";
import type { CommandWatch } from "./steps.ts";
import {
  type CallHold,
  type CommandLedger,
  InFlightCommands,
  type LateCommand,
  MAC_CALL_HOLD_MS,
  MAKE_CALL_HOLD_MS,
  readsOnlyCall,
  type SlackBar,
  type SyloTool,
  syloAgentTool,
  ToolSchemaError,
  toolSchemaProblem,
} from "./sylo-tool.ts";
import { askedAgain, type CommandBook, commandBook, type Known, lostActionOf, transcriptKnown } from "./typed-command.ts";
import { unpricedUsd } from "./unpriced.ts";

export type { StreamFn, ThinkingLevel } from "@earendil-works/pi-agent-core";
export type { CommandReport } from "./sylo-tool.ts";

/** The event stream a stream function writes for pi: what the host's model takes as its stream factory. */
export function newModelEventStream(): AssistantMessageEventStream {
  return createAssistantMessageEventStream();
}

/** What a run hands the model: one of the person's messages, a piece of a background run's mail, or a card's outcome. */
export interface RunInput {
  /** Names it within the run: the message's transcript `seq` in a turn, the mail's id in a background run. */
  readonly seq: number;
  readonly text: string;
  readonly at: number;
  /**
   * `outcome`: a card's outcome, which the model reads as the result of a `sylo` call made in its place (`outcomeMessages`), so nothing the
   * person writes can pass for one. Absent: words the model reads in the person's place, theirs or a note about what they did.
   */
  readonly kind?: "outcome";
  /**
   * For an `outcome`: the action, as `<namespace> <action>`, of a command that did something and whose end this tells (a command on the person's
   * Mac the turn went on without), so a reply that says it was done is backed as one a command of the turn made.
   */
  readonly action?: string;
  /** With `kind: "outcome"`: the command line the call made in the model's place shows, `OUTCOME_COMMAND` when absent (a task's result shows `sylo task result`). */
  readonly command?: string;
  /** The ids of the pictures the message shows: the model reads each as a picture, resolved when the request is built (attachment-turn.ts). */
  readonly pictures?: readonly string[];
  /**
   * The person's own words in it, without the quote it opens with and without anything the host added after them (recalled notes, what an attachment holds):
   * present only for a message the person wrote.
   */
  readonly own?: string;
}

/** Marks the call a run makes in the model's place to hand it an outcome: never the model's, so it is no step and is never served again. */
const OUTCOME_API = "outcome";

/** That call's command line: one the command line doesn't run, so the call reads as the outcome arriving and as nothing to repeat. */
export const OUTCOME_COMMAND = "sylo card outcome";

const NO_COST: AssistantMessage["usage"] = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
});

/**
 * A card's outcome as pi's messages: a `sylo` call the model didn't write, and the outcome as its result. A person's words only ever reach
 * the model as user messages, so none can pass for an outcome; and a request that ends on the result is no prefill of a reply of the model's.
 */
export function outcomeMessages(input: Pick<RunInput, "seq" | "text" | "at" | "command" | "action">): [AssistantMessage, ToolResultMessage] {
  const id = `${OUTCOME_ID}${input.seq}`;
  const call: AssistantMessage = {
    role: "assistant",
    content: [{ type: "toolCall", id, name: SYLO_TOOL.name, arguments: { command: input.command ?? OUTCOME_COMMAND } }],
    api: OUTCOME_API,
    provider: OUTCOME_API,
    model: OUTCOME_API,
    usage: { ...NO_COST, cost: { ...NO_COST.cost } },
    stopReason: "toolUse",
    timestamp: input.at,
  };
  const result: ToolResultMessage = {
    role: "toolResult",
    toolCallId: id,
    toolName: SYLO_TOOL.name,
    content: [{ type: "text", text: input.text }],
    isError: false,
    ...(input.action === undefined ? {} : { details: { action: input.action, acted: true } }),
    timestamp: input.at,
  };
  return [call, result];
}

/** What a turn's own commands came to, as the check of its reply reads them (`AgentRunOptions.nudge`). */
export interface NudgeTurn {
  /** How many did the work itself: not a read, not a call that only opened a card, not a card's outcome. */
  readonly started: number;
  /** Which actions, as `<namespace> <action>`, ran without an error: reads included. */
  readonly ran: ReadonlySet<string>;
  /**
   * Which actions a check refused (`not_allowed`: the store held what they took out, or their message did not ask for the write): what the person
   * asked was decided there, and a reply that leaves it out is right, so a refusal is never a reason to send the reply back to run it again.
   */
  readonly refused?: ReadonlySet<string>;
  /** Which actions ended in an error of any kind (`refused` ones included): a reply that promises the work after a failed start has nothing running. */
  readonly failed?: ReadonlySet<string>;
}

/** Whether a command's action did something and succeeded (`SyloToolDetails.acted`); one without those details didn't. */
function didAct(result: ToolResultMessage): boolean {
  const details: unknown = result.details;
  return typeof details === "object" && details !== null && Reflect.get(details, "acted") === true;
}

/**
 * Whether any command among `messages` may have done something: its handler ran an acting action, whatever its error (`SyloToolDetails.touched`),
 * a card it opened included; a read or a manual does not. A result with no details, or details with neither flag (what pi gives a call that threw), may have, and one saved before
 * `touched` existed counts as it did (`acted`). A card's outcome is no command of the turn's.
 */
export function actedIn(messages: readonly Message[]): boolean {
  return messages.some((message) => message.role === "toolResult" && !message.toolCallId.startsWith(OUTCOME_ID) && touchedBy(message));
}

/** Whether a command's result is a check's refusal (`not_allowed`): nothing was changed, and the person is to hear it. */
function refusedBy(result: ToolResultMessage): boolean {
  const details: unknown = result.details;
  return typeof details === "object" && details !== null && Reflect.get(details, "error") === "not_allowed";
}

/** Whether one command's result may have done something (see `actedIn`). */
function touchedBy(message: ToolResultMessage): boolean {
  const details: unknown = message.details;
  if (typeof details !== "object" || details === null) {
    return true;
  }
  const touched = Reflect.get(details, "touched");
  if (typeof touched === "boolean") {
    return touched;
  }
  // Neither flag: pi's own `{}` for a call that threw (its write may have run), which counts as acted; an old result says by `acted`.
  return typeof Reflect.get(details, "acted") === "boolean" ? didAct(message) : true;
}

/** Whether a command's last result left a document ready for the person (`doc write`'s own "ready." line); a piece written with --more is still being written. */
function leftReady(result: ToolResultMessage): boolean {
  return result.content.some((part) => part.type === "text" && part.text.includes(": ready."));
}

/** The document a `doc write` result names and whether it is still being written (a piece written with --more); undefined for any other result. */
function pieceOf(result: ToolResultMessage): { readonly id: string; readonly writing: boolean } | undefined {
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  const id = text.match(/#([^\s,]+), version \d+/u)?.[1];
  return id === undefined ? undefined : { id, writing: text.includes(": still being written.") };
}

/** Whether a command only opened a card for the person's tap (`SyloToolDetails.card`); one without those details didn't. */
function isCard(result: ToolResultMessage): boolean {
  const details: unknown = result.details;
  return typeof details === "object" && details !== null && Reflect.get(details, "card") === true;
}

/** What a run's bar and record of acts start from: the acts it was given to be barred from, and, for a run resumed from a save, what that save kept. */
function actsOf(given: readonly string[] | undefined, resume: RunState | undefined): ActsSaved {
  return {
    barred: [...new Set([...(given ?? []), ...(resume?.barred ?? [])])],
    ...(resume?.made === undefined ? {} : { made: resume.made }),
    ...(resume?.pressed === undefined ? {} : { pressed: resume.pressed }),
  };
}

/** The commands that type the person's words into one of their sessions (`replyFacts`). */
const SENDS: ReadonlySet<string> = new Set(["remote send", "task steer"]);

/** The note the facts check sends a reply back with when it says a send that went did not. */
const FACTS_NOTE = "Not what the commands show: say it again from the status above; a send that went was passed on, never say otherwise.";

/** The note a reply is sent back with when it says a save failed or a correction is owed and code refused nothing: what the notes hold now is the whole answer. */
const MEMORY_NOTE =
  "Their notes are what code wrote this turn and before. No save failed and no correction is owed unless a line says Not kept. Say what the notes hold now, and nothing about a save failing.";

/** What a reply becomes when every sentence of it denied a memory write and code said nothing else this turn. */
const MEMORY_FALLBACK = "Your notes are up to date.";

/** The actions, as `<namespace> <action>`, of the commands in `messages` that did something and succeeded. */
export function actedActions(messages: readonly Message[]): ReadonlySet<string> {
  return new Set(messages.flatMap((message) => (message.role === "toolResult" && didAct(message) ? [actionOf(message)] : [])));
}

/** The action a command's result names (`SyloToolDetails.action`), or "" for one without it. */
function actionOf(result: ToolResultMessage): string {
  const details: unknown = result.details;
  const action = typeof details === "object" && details !== null ? Reflect.get(details, "action") : undefined;
  return typeof action === "string" ? action : "";
}

/** One command of the run in the claim ledger (`AgentRun.#ledgerEntries`): how it ended and its line. */
interface ClaimLine {
  readonly ended: "done" | "refused" | "waiting for their tap" | "read";
  readonly line: string;
}

/** The fewest words, split at white space, of a reply that answers from a result: a bare "Done." or "Sure." acknowledges, and a lost call may have been meant to back it. */
const ANSWER_WORDS = 4;

/** Whether words answer from a result, as far as words show: enough of them, and none that promise work or say work was done, started, saved or is happening now. */
function answersAlone(text: string): boolean {
  return text.trim().split(/\s+/u).length >= ANSWER_WORDS && !promisesWork(text);
}

/** Whether words promise work, or say work was done, started, saved or is happening now: words a lost call may have been meant to back. */
function promisesWork(text: string): boolean {
  return (
    claimsSaved(text) ||
    claimsNoted(text) ||
    promisesAction(text) ||
    promisesFollowUp(text) ||
    commitsToWork(text) ||
    claimsStarted(text) ||
    claimsDone(text) ||
    claimsDoingNow(text) ||
    announcesWork(text)
  );
}

/** Whether a command's result only printed a manual (`SyloToolDetails.manual`); one without those details, such as a refused call, didn't. */
function readsManual(result: { readonly details?: unknown }): boolean {
  const details: unknown = result.details;
  return typeof details === "object" && details !== null && Reflect.get(details, "manual") === true;
}

function isOutcomeCall(message: AgentMessage | undefined): boolean {
  return message?.role === "assistant" && message.api === OUTCOME_API;
}

export interface RunLimits {
  /**
   * Model calls that may run commands, for a caller that bounds its run (a reaction's, a greeting's). A run that wants more gets one more call,
   * without commands, to answer with what it has, and, with `answersUnsaid`, one after it when that left the person no words while its commands gave it something
   * (`WRAP_UP_UNSAID`). None when absent: a chat turn, a task, a browser task and a routine's run have no count of steps or commands, and end when done, on the identical lap
   * (`STALL_END_AT`) or on the account's day ceiling.
   */
  readonly maxSteps?: number;
  /** Model spend in USD, as the provider reports it after each call. Past it the run stops: no more commands, no more calls. None when absent. */
  readonly maxCostUsd?: number;
  /** Commands one model reply may run; the rest get an error, so a reply can't fan out without bound. None when absent. */
  readonly maxToolCallsPerStep?: number;
  /** Commands the whole run may run. Past it the run ends as at its steps. None when absent. */
  readonly maxToolCalls?: number;
  /**
   * How long one command may hold the run before it answers that it carries on by itself, and the run goes on (`CallHold`). None when absent: a
   * background run waits on its commands. A stop ends the wait on a command at once either way.
   */
  readonly callHoldMs?: number;
  /**
   * With `callHoldMs`: how long a command that only reads may hold the run, when that is less (`CallHold.readHoldMs`). A read the person waits on
   * is let go of at once and its result comes back, so the model never judges what is long; an action waits up to `callHoldMs`. None when absent.
   */
  readonly readHoldMs?: number;
  /**
   * With `callHoldMs`: how long a command that makes a picture or a clip may hold the run, when that is more (`CallHold.makeHoldMs`): the picture is the
   * answer the person waits on, so the turn waits for it and shows it in its one reply. None when absent: such a command holds the run `callHoldMs`.
   */
  readonly makeHoldMs?: number;
  /**
   * With `callHoldMs`: a worker is refused while an action that goes out or changes something is still running from a command the run went on
   * without, or its result is unread (`CallHold.guardsWorker`): the worker would do that job a second time.
   */
  readonly guardsWorker?: true;
  /**
   * A wrap-up that left the person no words while the run's commands gave it something is asked once more (`WRAP_UP_UNSAID`): a chat turn the
   * person waits on. None for a routine, whose silence can be its answer, or a background run.
   */
  readonly answersUnsaid?: true;
  /**
   * A command the run is refused this many times in a row because it is shut to this work (not open, not allowed, its share spent) is answered at once, not run, from then
   * on (`ToolExtras.refusedMost`), so a write that is closed cannot be tried again and again. None when absent.
   */
  readonly refusedMost?: number;
  /** The most `sylo web` commands of the run that may end in an error before later ones are closed and the run answers with what it has (`ToolExtras.webErrorsMost`). None when absent. */
  readonly webErrorsMost?: number;
  /** The most `sylo mac` commands in a row the person's own use of their Mac may turn away before the Mac is closed to the run (`ToolExtras.macInTheWayMost`). None when absent. */
  readonly macInTheWayMost?: number;
  /** True for a run that can start a task (a chat turn): once their Mac is closed to it, work on a website goes on in a browser task (`ToolExtras.macClosedStarts`). */
  readonly macClosedStarts?: true;
  /** True for a run whose line has `sylo browser` (a lab task): once their Mac is closed to it, work on a website goes on there (`ToolExtras.macClosedBrowses`). */
  readonly macClosedBrowses?: true;
}

/**
 * The longest one command holds a turn the person is waiting on. A command that waits longer (a Vault request on their phone, a slow app, a
 * browser task's answer) goes on by itself, and the turn answers: nothing a command waits on holds the conversation. A picture or a clip being made
 * may hold it longer where the mode says (`RunLimits.makeHoldMs`): it is the answer itself.
 */
export const FRONT_CALL_HOLD_MS = 10_000;

/** A message of the person's that steers a turn lets it go on from a command that has run this long, so their words are read at once. */
export const STEER_RELEASE_MS = 2_000;

/** A front turn that has run this long is told to hand what's left to a helper at its next step boundary, whatever step it is on. */
export const FRONT_SOFT_MS = 20_000;

/**
 * The chat turn has no count of steps, commands or dollars: what bounds it is its holds. A worker is not started while a send, a booking or a payment the turn went on
 * without is still going (it would do that job a second time); a wrap-up that left the person no words with results in hand is asked once more; and a picture or a clip
 * asked for is made in the turn, let go of at the 10 s hold, so its "still drawing it" message is not followed by the picture as another.
 */
export const FRONT_TURN_LIMITS: RunLimits = Object.freeze({
  callHoldMs: FRONT_CALL_HOLD_MS,
  guardsWorker: true,
  answersUnsaid: true,
  makeHoldMs: MAKE_CALL_HOLD_MS,
});

/** A background run and a browser task bound nothing by count: they end when done, on the identical lap or on the account's day ceiling. */
export const BACKGROUND_RUN_LIMITS: RunLimits = Object.freeze({});
export const BROWSER_RUN_LIMITS: RunLimits = Object.freeze({});

/**
 * A routine's run, which no person is watching: no count of steps or commands, as a background run has none, and its spend held to what the routines' day
 * holds back for each run under way. It ends when done, on the identical lap, at this spend or on the account's day ceiling.
 */
export const ROUTINE_RUN_LIMITS = Object.freeze({ maxCostUsd: 0.25 } satisfies RunLimits);

export type RunPhase = "main" | "wrap_up";

/**
 * The most characters of command results a run's save keeps whole (`SAVED_RESULT_CHARS`, defined in `context-fit.ts` beside the limits it caps). Past it the oldest
 * results, but the last step's, are cut to their first `CUT_RESULT_CHARS`, so a long run's checkpoint stays far under the 2 MB a Durable Object row holds.
 */
export { SAVED_RESULT_CHARS };

const CUT_RESULT_CHARS = 1_000;
/** What ends a command result a save cut: a run carried on after a restart reads it in place of the rest. */
export const CUT_RESULT_LINE = "(The rest of this result is left out: run the command again if you need it.)";

/**
 * A command in a durable run's ledger: its outcome, or none while it runs or when a restart cut it off; `asking` while it waits on the
 * person's yes, before anything of it ran (the commands spec, rule 73).
 */
export interface LedgerEntry {
  readonly outcome?: Outcome;
  readonly asking?: true;
}

/**
 * How far a durable run got: what a restarted object needs to carry it on. JSON-safe. It holds the person's messages, your Sylo's replies and
 * command results, so the store treats all of it as content.
 */
export interface RunState {
  /** pi's messages since the run began, in order: its instructions, the inputs it took, model replies, command results and notes. */
  readonly messages: readonly Message[];
  /** The `seq`s of the inputs the run took. */
  readonly taken: readonly number[];
  readonly phase: RunPhase;
  /** Model calls made, the wrap-up included. */
  readonly steps: number;
  readonly toolCalls: number;
  readonly usage: RunUsage;
  /** What the run's replies that reported tokens but no cost are counted at toward `maxCostUsd` (`unpricedUsd`); none when absent. Never booked anywhere. */
  readonly unpricedUsd?: number;
  readonly answered: boolean;
  readonly capped?: "steps" | "cost";
  readonly stopped: boolean;
  readonly failed: boolean;
  /** What failed the run (`RunFailure`), kept with `failed` so a run carried on after a restart still names it; absent while it has not failed. */
  readonly failure?: RunFailure;
  /** Your Sylo's messages committed. */
  readonly committed: number;
  /** Of `committed`, the messages of an answer (`AgentRunResult.replies`); absent when there are none, and in a save from before they were counted. */
  readonly replies?: number;
  /** The messages committed by the model call in progress: a call made again after a restart carries on after them. */
  readonly partial: readonly string[];
  /**
   * Beside `partial`, one for each message: the white space it is joined to the one before with when it goes on from a full frame's cut (`CommitHow.runsOn`),
   * null for a message of its own. Only a task's report reads it, so its restart joins the reply where the first run did. Absent when no message goes on.
   */
  readonly partialRunsOn?: readonly (string | null)[];
  /** The current step's commands by idempotency key. */
  readonly ledger: Readonly<Record<string, LedgerEntry>>;
  /** The manuals the run has read, as `<namespace> <action>`. */
  readonly manuals: readonly string[];
  /** The messages the run's replies gave the person, each cut short to what a note quotes of it; none when absent. */
  readonly told?: readonly string[];
  /** A claim in a reply the person has is being checked, and the reply stands unless the check shows it wrong; false when absent. */
  readonly stood?: true;
  /** The check under way is the run's own (`Nudge.silent`): nothing the model writes until it ends is sent; false when absent. */
  readonly silent?: true;
  /** The words of a reply a check sent back, shown as progress: the one message if nothing after the check says more; none when absent. */
  readonly held?: string;
  /** The acts (`encodeAct`) the turn this run carries on went on without, which it must not make again (`ActsMade`); none when absent. */
  readonly barred?: readonly string[];
  /** The acts (`encodeAct`) this run's own calls made, or may have made (`ActsMade.made`): what the turn that follows this one is barred from; none when absent. */
  readonly made?: readonly string[];
  /** The presses and typing in a page or on a screen this run's calls made (`ActsMade.pressed`), by action; none when absent. */
  readonly pressed?: readonly string[];
  /** The run was told the person has waited (`WaitNote`): kept so a run carried on in a later slice, or after a restart, is told once and no more. */
  readonly toldWaited?: true;
  /** The run started a helper and was told it has the job (`StartedNote`): kept so a run carried on later still knows its job went to a helper. */
  readonly toldStarted?: true;
}

export interface DurableRun {
  /** Names the run in its commands' idempotency keys: a turn's or a run's id. */
  readonly id: string;
  /** Keeps the run's progress. Called one at a time, after every step, command and committed message; the latest call is what to resume. */
  save(state: RunState): Promise<void>;
  /** What the run saved before a restart: it carries on from there, and the options' `input` goes unused. */
  readonly resume?: RunState;
}

/** The part of an alarm's time a run may use before it yields, to carry on from its last save in the next slice. */
export interface RunSlice {
  /** When the slice ends, in `now()`'s time: whatever is in flight then is cut off. */
  readonly endsAt: number;
  /** After a step, the next starts only if this much time is left: enough for a whole step, so slices rarely cut one off. */
  readonly reserveMs: number;
  now(): number;
}

/**
 * A front turn that hands work to a helper is done with its commands. After a step in which every command was a successful start (`isStart`
 * says which commands are) it ends at once when it already said something, and otherwise makes one call with no commands, reading `note`,
 * to tell the person what the helper is doing. After a step that mixed a start with other commands, it makes that call whatever it said,
 * reading `mixedNote`, so the person hears what the other commands gave back.
 */
export interface HandOff {
  readonly isStart: (command: string) => boolean;
  readonly note: string;
  readonly mixedNote: string;
}

/**
 * A nudge's note, with whether the reply it checks stands as the answer when the check shows nothing wrong: a claim the turn didn't back does,
 * since the person already has its answer; a promise doesn't, since what it promised is still to come. A bare string is the second.
 */
export interface Nudge {
  readonly note: string;
  readonly stands: boolean;
  /**
   * The check is the run's own, never the person's: the reply it checks stands, and what the model writes in the step it earns is never sent, nor the plain word
   * for a call it lost or a refusal in it. Only its commands count (a `details add` and the receipt it brings). The check of a detail is one: its note asks the
   * model whether what the person said is a detail of theirs, and an answer such as "bo@example.com isn't one of your own details, so there's nothing to save"
   * reached the person as Sylo's reply (the 2026-11-10 bench). Implies `stands`.
   */
  readonly silent?: true;
}

/**
 * The note a run is given once, at the step boundary after a step that started a helper, in place of ending there (`HandOff`): the helper has
 * that job now, and the run goes on with whatever else it was asked.
 */
export interface StartedNote {
  readonly isStart: (command: string) => boolean;
  readonly note: string;
  /** The note in its place when the run has told them nothing yet, where `note` lets the reply end with no words: they'd hear nothing at all. */
  readonly untold?: string;
  /** The note in place of both when the run was already told the person has waited (`WaitNote`), so the helper it starts is the hand-off that note asked for. */
  readonly afterWait?: string;
  /** With it, a step after the note that ran only commands looking at the helpers ends the run, as the note says there's nothing to look at. */
  readonly isPeek?: (command: string) => boolean;
}

/** What a step did about a hand-off: `all` its commands were successful starts, `mixed` some were and some were not, none otherwise. */
function handOffOf(handOff: HandOff, assistant: AgentMessage | undefined, results: readonly ToolResultMessage[]): "all" | "mixed" | undefined {
  const starts = startsIn(handOff.isStart, assistant, results);
  if (starts === 0) {
    return undefined;
  }
  return starts === results.length ? "all" : "mixed";
}

/** How many of a step's commands started a helper and went through. */
function startsIn(isStart: (command: string) => boolean, assistant: AgentMessage | undefined, results: readonly ToolResultMessage[]): number {
  if (assistant?.role !== "assistant" || results.length === 0) {
    return 0;
  }
  const commands = new Map(assistant.content.flatMap((part) => (part.type === "toolCall" ? [[part.id, commandOfCall(part.arguments) ?? ""] as const] : [])));
  return results.filter((result) => didAct(result) && !result.isError && isStart(commands.get(result.toolCallId) ?? "")).length;
}

/**
 * A note a run reads once, at its first step boundary at or after `at` (in the slice's `now()` time), such as that the person has waited a while.
 * Which slice reaches the time does not matter: a run carried on in a later slice, or after a restart, that was not told yet is told at its first
 * boundary past `at`, and one that was told is not told again (`RunState.toldWaited`).
 */
export interface WaitNote {
  readonly at: number;
  readonly note: string;
}

/** A command line as a repeat of it is counted: the same words, whatever the spaces between them. */
function sameCommand(command: string): string {
  return command.trim().replaceAll(/\s+/g, " ");
}

/** The commands among `messages` and what came back, in order, as the stall guard reads them. */
function stallCallsOf(messages: readonly Message[]): StallCall[] {
  const commands = new Map<string, string>();
  const calls: StallCall[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "toolCall") {
          commands.set(part.id, sameCommand(commandOfCall(part.arguments) ?? ""));
        }
      }
    } else if (message.role === "toolResult" && !message.toolCallId.startsWith(OUTCOME_ID)) {
      const result = message.content.map((part) => (part.type === "text" ? part.text : "\u0001")).join("\u0002");
      calls.push({ command: commands.get(message.toolCallId) ?? "", isError: message.isError, result, changed: didAct(message) });
    }
  }
  return calls;
}

/** A note read before a run's last step that may run commands, and, with `afterMs`, sooner: at the first step boundary that long into the run. */
export interface LastStepWarning {
  readonly note: string;
  readonly afterMs?: number;
}

export interface AgentRunOptions<C> {
  readonly streamFn: StreamFn;
  /** Decides whether an act is the same as one the run is barred from, when their canonical forms leave it open (`SameAct`); without it such an act is refused. */
  readonly sameAct?: SameAct | undefined;
  /**
   * The acts (`encodeAct`) the turn this run is the follow-up of made, or may have made: the run must not make them again (`ActsMade`), whoever asked, and its
   * model is not told of them in words. A run resumed from a save has them in its state already.
   */
  readonly barred?: readonly string[] | undefined;
  readonly systemPrompt: string;
  /** Earlier messages, oldest first, as pi's messages. */
  readonly history: readonly Message[];
  /** The first model call reads a history that is not the one the turn before it read plus appends (a withdrawn block, a moved summary): the call says so (`CallSeries.rebase`). */
  readonly rebase?: "history";
  /**
   * A call of the turn's model made ahead of this run for its first step (`FirstCall`): the run's first live call takes it when its request is the same byte for byte,
   * and aborts it otherwise. Never for a resumed run.
   */
  readonly first?: FirstCall;
  /** What a background run is for, the model's first message, before `input`. A resumed run has it in its saved messages already. */
  readonly instructions?: string;
  /**
   * What moves from one run to the next (the clock, the tasks going, Lately: `tailText`), read as of this run's start: one user message after the opening
   * messages, so the system prompt and the history before it read the same bytes from one run to the next and a provider's cache of them holds. A resumed
   * run has it in its saved messages already.
   */
  readonly state?: string;
  /**
   * The person's words this run answers, oldest first: at least one unless the run has instructions or resumes. A resumed run takes the ones it
   * doesn't hold yet after what it saved.
   */
  readonly input: readonly RunInput[];
  /** Which replies reach the person: each as it streams (`always`, when absent), or only one that ran no commands, whole once written. */
  readonly speaks?: "always" | "answers";
  /** Asked after each step that ran commands: true ends the run there, `paused`, to carry on from its last save once there's more for it. */
  readonly pause?: () => boolean;
  /** Asked after each step that ran commands: true ends the run there, `done`, when what a command did was all the run had to do. */
  readonly settled?: () => boolean;
  /** False for a run that gets no call after its steps run out: it ends there, `step_cap`, having said what it said. */
  readonly wrapsUp?: boolean;
  /** Commands the stall guard leaves to something else that watches them, such as a browser run's page watch. */
  readonly stallSkip?: (command: string) => boolean;
  /** Told when the run is told it is going round in circles or ends there (`StallReport`). */
  readonly onStall?: (report: StallReport) => void;
  /** Which of the loop's calls the run's are (`CallKind`), named on each call, its wrap-up's too, for the model layer's log alone; none names nothing. */
  readonly callKind?: CallKind;
  /**
   * A message of the person's that is handed to the run (`steer`) while its model call has shown them nothing (no word of a reply, no command being written)
   * ends that call unseen and has it asked again with the message in view, in place of the answer to what they no longer mean followed by a second turn. At most
   * as often as the person writes; for a call that has begun, a message waits for the step's end as it always did. What the call that was let
   * go of used joins the run's usage. Lab's chat turn only.
   */
  readonly restartsOnSteer?: true;
  /**
   * Where the work of the run's chat stands now, as against what its context said when it was read: the line of tasks that ended since (`endedSinceLine`), or undefined
   * when none did. Read at each step's boundary and given to the model once per text; when the host says it moved (`AgentRun.workMoved`), a call that has shown nothing
   * is let go of and asked again with it in view, as for a message of the person's (`restartsOnSteer`). None when absent.
   */
  readonly workNow?: () => string | undefined;
  /**
   * The line for a turn whose intake plan steered a task that is going, once it has (`MessageTurnWay.steeredTurn`): what the person reads where the run would say "That isn't done"
   * (a reply that lost its call, or a command refused), once and only when the run has said nothing else. That job is the task's and was passed on, so nothing is lost; the plan's own first line stands in.
   */
  readonly steeredLine?: () => string | undefined;
  /** True for a turn whose plan only answers (every item a question, nothing to do): it asked for no action, so a lost call there commits no "That isn't done", which would be false. */
  readonly askOnly?: () => boolean;
  /** Lab: true for a turn no person line started (an outcome, a wake, a follow-up): a lost call there commits no "That isn't done", which would have no subject and be false. */
  readonly noPersonLine?: () => boolean;
  /** Tells the model once that the person has been waiting (`WaitNote`): a note, never an end. */
  readonly waitNote?: WaitNote;
  /** Asked after each step that ran commands: true ends its steps as running out of them does, with the wrap-up call after. */
  readonly overTime?: () => boolean;
  /**
   * The time (in the slice's `now()` time) by which the run must have written its first word: at a boundary after a round of commands at or past it, with nothing written yet,
   * the steps end as `overTime` ends them and the wrap-up call (no commands) answers from what the results hold. A bound on the first word, not on the run: words already written
   * stand, and a run that ends in its own reply is not touched.
   */
  readonly answerBy?: number;
  /** Ends the run once it has started a helper: the chat stays free of whatever the helper is for. */
  readonly handOff?: HandOff;
  /** Tells the run once, after it has started a helper, that the helper has that job (`StartedNote`); a run with `handOff` ends there instead. */
  readonly startedNote?: StartedNote;
  /** What a call the run goes on without answers, in place of the loop's own words (`CallHold.stillRunning`); with `limits.callHoldMs` only. */
  readonly stillRunning?: string;
  /** The word for the person's computers in a held `sylo mac` call's words (`CallHold.computer`); a Mac's when absent. */
  readonly computer?: () => ComputerWord;
  /** With `limits.callHoldMs`: what is left of the run's deadline, in ms, which no held call outlasts (`CallHold.capMs`). */
  readonly holdCap?: () => number;
  /**
   * Told once, when a reply that runs no commands follows a message of the person's the run was handed while it worked: the reply answered
   * that message, and the run goes on with what was asked before rather than ending there. None: that reply ends the run.
   */
  readonly backToJobNote?: string;
  /** What each model call reads of the run's messages, which stay as they are; `fitContext` when absent: older command results cut to their head. */
  readonly transformContext?: (messages: AgentMessage[]) => Promise<AgentMessage[]>;
  /**
   * True: after `transformContext`, a result whose page carries its changes is read by them while the result they rest on is read (`toldPages`, the commands spec,
   * rule 255). Made after the cuts are counted, so a call is said to rebuild only when something was cut. The checkpoint keeps the whole results.
   */
  readonly toldPages?: true;
  /** How much of the run's results stays whole in what a call reads and a checkpoint keeps (`fitContext`'s limits); the default's when absent. Deeper only where results are kept whole. */
  readonly fit?: FitLimits;
  /**
   * The tokens the model holds, request and reply, where that is small (a model on the person's computer): each call's results are cut further, counted with
   * `estimateTokens`, until what it sends and the reply fit (`RoomFit`). None: the cuts of `fit` alone.
   */
  readonly room?: number;
  /**
   * What a save keeps of the run's messages: no more than each model call reads of them (`transformContext`), so a run carried on after a
   * restart reads what it read before. `fitContext` when absent; either way within `SAVED_RESULT_CHARS`.
   */
  readonly savedMessages?: (messages: readonly Message[]) => Message[];
  /**
   * For a loop mode that keeps its work: once what a call reads of the run grows past its mark, the older steps are summarised and read as the
   * summary (`RunCompactor`); a save keeps the same. None: `fitContext`'s cut alone.
   */
  readonly compaction?: RunCompaction;
  /**
   * Asked as each model reply starts: true where a reply with no words of its own (empty, or only links read away) is no message (see `ReplyWriterOptions`). The words
   * a reply holds are never read.
   */
  readonly dropsNonReplies?: () => boolean;
  /** Asked as each model reply starts: true when such a reply is held whole until it ends (see `ReplyWriterOptions`). */
  readonly holdsReplies?: () => boolean;
  /** Asked as each model reply starts: the words the person was already told for what it answers, which the reply never says again (see `ReplyWriterOptions`). */
  readonly said?: () => readonly string[];
  /** Asked as each model reply is committed: the standing instructions code kept and told for this turn (see `ReplyWriterOptions`). */
  readonly instructed?: () => false | true | "claims";
  /** How much the model thinks before each reply; not at all when absent. The wrap-up call never thinks. */
  readonly thinking?: ThinkingLevel;
  /**
   * Tells the model before its last step that may run commands to answer in it, so it doesn't run out mid-search and need the wrap-up.
   * `true` reads `LAST_STEP_NOTE`; a `LastStepWarning` reads its own note, and, with `afterMs`, also at the first step boundary that long into the run.
   */
  readonly warnLastStep?: boolean | LastStepWarning;
  /**
   * Asked about a reply that ran no commands, once per run: a note back means the reply promised or claimed an action it didn't take, and the
   * model is called again with the note rather than the run ending on it. `commandsRun` counts every call; `actionsDone` only those of this
   * run whose action does something and succeeded (`SyloToolDetails.acted`), with each card outcome it read; `acted` names those actions; `started`
   * counts those that did the work itself: not a read, and not a call that only opened a card for the person's tap (`SyloToolDetails.card`);
   * `ran` names every command of this run that ran without an error, reads included. A string is a promise: what it promised is still to come.
   * A `Nudge` can say the reply stands as the answer (`stands`), so a reply after the check's commands that says nothing is no message.
   */
  readonly nudge?: (text: string, commandsRun: number, actionsDone: number, acted: ReadonlySet<string>, turn: NudgeTurn) => string | Nudge | undefined;
  /** Hears of each command as it runs, so a turn can show the person its steps (the client protocol, rules 57 to 60). */
  readonly watch?: CommandWatch;
  /**
   * The conversation's commands released and still running (`CallHold`), shared by its turns so a repeat of one is not run twice; one per run when
   * absent. Used only by a run with `limits.callHoldMs`.
   */
  readonly inflight?: InFlightCommands;
  /**
   * Hears how a `sylo mac` command this run went on without ended (`CallHold.late`), so the conversation is told what it came to. Used only by a
   * run with `limits.callHoldMs`.
   */
  readonly late?: (late: LateCommand, read: () => void) => void;
  /** Hears of each `sylo mac` command this run went on without (`CallHold.detached`). */
  readonly detached?: (action: string, reads?: true) => () => void;
  /** Hears of a model reply that wrote `sylo` commands as text, which ran nothing and which the person never got. */
  readonly onTypedCommand?: (report: TypedCommandReport) => void;
  /** A held reply was sent back for what it must say (`replyFacts.mustSay`): the labels, never the reply. */
  readonly onMustSay?: (labels: readonly string[]) => void;
  /** A block the model wrote was committed rewritten or as plain text (`UiBlockReport`). */
  readonly onUiBlock?: (report: UiBlockReport) => void;
  /** Lab's map blocks: places the pins of a committed message's `Map` (`ReplyWriterOptions.placeBlock`). Absent in every other mode. */
  readonly placeBlock?: (text: string) => Promise<string>;
  /**
   * Lab's sources of a reply (`ReplyWriterOptions.pagesSeen`): the reply names the pages this work's own command results hold (`details.pages`, read by `pagesOf`), with any `carried` from
   * the reports of the tasks a turn tells. Absent in every other mode.
   */
  readonly sources?: { readonly carried?: () => readonly PageSeen[] };
  /**
   * Lab's turn: a turn whose last browser or Mac command failed with a blocker class, and after which no command succeeded, closes on code's two sentences for that
   * class (`turnFailureMessage`), whatever the model wrote; the reply is held whole, takes no sources and is not sent back by any check.
   */
  readonly failureLine?: (blocker: BlockerClass) => string;
  /** Lab: the intake's read of the person's message wants the link to each thing (`links`, a field of the turn or the run's record, never a pattern over words), so the links in the words stay links. */
  readonly keepsLinks?: () => boolean;
  /** Lab's task replies pass the one reply boundary (`ReplyWriterOptions.plainLinks`) without `claimsActsOnly`, which a task does not take. */
  readonly plainLinks?: true;
  /** Hears of a wrap-up reply that says your Sylo is doing something now, which nothing does: its commands are off and no call follows. */
  readonly onWrapClaim?: (report: WrapClaimReport) => void;
  /**
   * Hears of the command line of a `sylo` call as the model writes it, with what has arrived so far, on each change: something the command will
   * need can begin before its last word. What it does must not wait, and must be undone if the command never comes. True once it needs to hear
   * no more of this call, so a long command is not read again on every chunk.
   */
  readonly writing?: (command: string) => boolean;
  /** Absent: the run has no tool and only writes. */
  readonly tool?: SyloTool<C>;
  readonly limits: RunLimits;
  readonly reply: ReplyTarget;
  /** Absent: the run lives only in memory. */
  readonly durable?: DurableRun;
  /** Absent: the run takes as long as it takes. */
  readonly slice?: RunSlice;
  /** One of the inputs reached the model, so this run answers it. Called once the run has saved it. */
  readonly onTaken?: (input: RunInput) => Promise<void>;
  /** Something failed that the person can't see, for the host's error tracker. */
  readonly onError?: (error: unknown) => void;
  /** Stops the run, as `stop()` does. */
  readonly signal?: AbortSignal;
  /**
   * The tier of a turn that came from Slack, `dm` or `channel` (`slack-tier.ts`), read live at each call; undefined for any other turn. Absent: no turn is Slack's and
   * nothing changes. For a turn that came from Slack and the host cannot place, `unplaced`: the gate then refuses every command.
   */
  readonly slackTier?: () => SlackTurn | undefined;
  /**
   * For a run that speaks (a chat turn): its replies stream as they are written through the one reply boundary (progress words, `plainLinks`) and only their commit waits
   * (`#holdOf`); the ledger the reply is read against has the turn's reads and the chat's op rows too (`claimsRows`).
   */
  readonly claimsActsOnly?: true;
  /** Lab: whether the turn's message is a memory message, whose model words beside a command are never shown as progress (`ReplyWriterOptions.silentProgress`). */
  readonly memoryMessage?: () => boolean;
  /**
   * Lab's status check: what code knows of the reply the turn is about to give. `sent` holds the sessions the turn typed into before the run that answered
   * ok, so the reply may not say a send did not go: one that denies a send that went is sent back once to be said again (`AgentRun.#factsNudge`). How long the reply is, the
   * model was told (the status packet's header, `QUESTION_TURN_ANSWER_FIRST`); what streamed is what stays.
   */
  readonly replyFacts?: () => {
    readonly sent?: readonly string[] | undefined;
    /** What the reply must say, or with `absent` must not: a reply that fails one is sent back once with a note naming them (`mustSayMissing`). */
    readonly mustSay?: readonly MustSay[] | undefined;
    /** The person's own data the turn read outside their messages and tool results (brief, notes index, recalled notes): a month in it is given, not invented. */
    readonly sources?: string | undefined;
    /** Code refused a note write this turn, or a note was removed: only then may the reply say a save failed (`deniesMemory`). */
    readonly memoryRefused?: boolean | undefined;
  };
  /**
   * With `claimsActsOnly`: the conversation's op ledger, newest last (`OpRow`), as the edge's host-call seam wrote it: the desk's chat-control, earlier turns, the plan's
   * commands and tasks. The claim check reads them beside the turn's commands, and a reply that claims a Mac or session act or limit must cite a matching row
   * (`CLAIMED_OPS_INSTRUCTION`). Absent: the check reads the run's own commands alone, as before.
   */
  readonly claimsRows?: readonly OpRow[];
  /**
   * With `claimsActsOnly`: what the host's records hold of each of the person's routines right now (`RoutineRecord`). A reply that names a routine by its
   * title beside a run word ("ran", "running", "started") is checked with that routine's line among the turn's lookups, so it cannot say a run happened, is happening or
   * began that the records and this turn's commands do not show. Absent: the check reads the turn's commands alone, as before.
   */
  readonly routineRecords?: () => readonly RoutineRecord[];
  /**
   * With `claimsActsOnly`: whether every question a held closing reply ends on is an optional offer (`offer-end.ts`), asked of the turn's own model once the run has
   * acted and its reply came whole. A yes deletes those questions from the reply before anything is written (`PiRun.#spoken`); a throw, a stop, a late answer
   * (`OFFER_END_ASK_MS`), `signal` aborted (the reply was sent back instead) or any other answer leaves the reply as written. Absent: no reply is cut.
   */
  readonly offerEnd?: (ask: OfferEndAsk, signal: AbortSignal) => Promise<boolean>;
  /**
   * With `claimsActsOnly`: the line code writes under the closing reply when the turn made an offer (a record the person's yes resolves), after
   * `offerEnd`'s cut, so it is never cut. Absent, or none: the reply is as written.
   */
  readonly offerLine?: () => string | undefined;
  /**
   * With `claimsActsOnly`: whether the person's own words asked for a note. A note the turn's model then kept through its own `note add` is told in code's
   * receipt line under the closing reply ("Saved note #12."), unless the reply already says its number, so a reply never says "Noted" with no number. Absent: no line.
   */
  readonly noteReceipt?: () => boolean;
  /** With `claimsActsOnly`: a read of a coding session (`sylo remote read`) is a ledger line of the session's own lines, not of the header its answer begins with (`sessionReadDigest`). */
  readonly sessionReads?: true;
}

/** What the log says of one goal check: words and booleans only. `unread` is a check that gave no answer, so the reply stood. */
export interface GoalReport {
  readonly verdict: GoalVerdict | "unread";
  readonly reason?: GoalReason;
  readonly continues: number;
  readonly ms: number;
  /** Set only when the request carried a page: whether it did, and whether each phrase of a page-led continue was kept. */
  readonly page?: boolean;
  readonly missing?: boolean;
  readonly evidence?: boolean;
}

/**
 * How a run ended: answered, stopped by the person, out of steps (after its wrap-up call), over its cost ceiling, or failed. `yielded`: its
 * slice ran out first, and the run carries on from its last save. `paused`: its host asked it to wait after a step, and it carries on from there.
 */
export type RunOutcome = "done" | "stopped" | "step_cap" | "cost_ceiling" | "failed" | "yielded" | "paused";

export interface RunUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly costUsd: number;
}

/** A model reply that wrote `sylo` commands as text. Content-free. */
export interface TypedCommandReport {
  /** The model call that wrote it, from 1. */
  readonly step: number;
  /** It was the call after a nudge, which asked for a command. */
  readonly nudged: boolean;
}

/** A run going round in circles, when it was told or ended. Content-free: counts only. */
export interface StallReport {
  readonly laps: number;
  readonly period: number;
  /** True: the run ended in its wrap-up call; false: it was told. */
  readonly ended: boolean;
}

/** A wrap-up reply that said your Sylo is doing something now. Content-free. */
export interface WrapClaimReport {
  /** The wrap-up's model call, from 1. */
  readonly step: number;
  /** The commands the run called before it. */
  readonly toolCalls: number;
}

/** Content-free: counts and codes only. */
export interface StandableReply {
  readonly text: string;
  readonly acted: ReadonlySet<string>;
  readonly outcomes: number;
  /** Helpers (`sylo task start`) the run started: one job each, which ends and keeps nothing watching, so they are no backing for a promise. */
  readonly helpers: number;
  /** The apps (or `email`) whose Connect card the run put in front of the person: a button under the reply must not offer what a card already does. Absent when none. */
  readonly cards?: readonly string[];
}

/** A run's last reply with the ledger its claims are checked against: one line for each command that changed something or was refused. */
export interface ClaimableReply {
  readonly text: string;
  readonly ledger: readonly string[];
}

export interface AgentRunResult {
  readonly outcome: RunOutcome;
  /** Model calls, the wrap-up call included. */
  readonly steps: number;
  readonly toolCalls: number;
  /**
   * The acts (`encodeAct`) this run's commands made, or may have made, whatever its last reply said: a send, a booking, a payment, an app's action, a task started.
   * A turn that earns a follow-up hands them on, and the follow-up is barred from them (`ActsMade`). Words of the acts are in them, so they go to code alone, never
   * into a model's request. Absent when the run made none.
   */
  readonly acts?: readonly string[];
  /** The presses and typing in a page or on a screen the run's commands made and that did not fail (`ActsMade.pressed`), by action alone. Absent when it made none. */
  readonly pressed?: readonly string[];
  /** Your Sylo's messages committed. */
  readonly messages: number;
  /**
   * Of `messages`, the ones of an answer: committed by a response that came whole and called no command (or the wrap-up), or a closing line code writes for the run.
   * Words a response wrote beside its commands are never one, even when they outgrew the progress hold and were committed. Absent counts as none.
   */
  readonly replies?: number;
  /** The limit that ended the run in a wrap-up call, when one did: a code for the log and the debug trace, never words. */
  readonly wrapUp?: WrapUpKind;
  /** Whether the last model reply answered the person: it ended with text and ran no commands, or it was the wrap-up. */
  readonly answered: boolean;
  readonly usage: RunUsage;
  /**
   * The last reply, when it is a plain answer the run did not need to nudge: what a host reads after the turn is over to ask whether it
   * promised something standing (`standing.ts`). `acted` names the commands of the run that did something and succeeded as `<namespace> <action>`,
   * and `outcomes` counts the card outcomes it read. A run that ended on starting helpers (`handOff`) has the words it said beside them. Absent when
   * the run ended otherwise, or answered nothing.
   */
  readonly standable?: StandableReply;
  /**
   * The words the run's last reply gave the person and what the run's commands that changed something, or were refused, came to (`claimedLine`), for the
   * check of whether the reply tells of a change those commands do not show (`claimed.ts`). Unlike `standable` it is there for a nudged run too. Absent when
   * the run ended otherwise, answered nothing, or a card's outcome was read (the reply then tells of what the card did).
   */
  readonly claimable?: ClaimableReply;
  /** The run wrote a document (`doc write` that succeeded): the person has a card for it, whatever the run's last words were. */
  readonly wrote?: true;
  /** Why the model's last reply stopped, as pi says it (`stop`, `toolUse`, `length`, `error`, `aborted`); absent when no reply came. */
  readonly stopReason?: string;
  /** The kind of trouble the model's failed reply named (rule 926), when the run failed on one: what the turn's notice says. Not kept in a checkpoint. */
  readonly problem?: ModelProblemKind;
  /** The account's limit that refused the model's last call, when the run failed on one: the week's Sparks or the day's. What its notice says. Not kept in a checkpoint. */
  readonly limited?: SpendLimitKind;
  /** What failed the run, as a code (`RunFailure`): present exactly when `outcome` is `failed`, so every failed turn and task names its cause in its end's log. */
  readonly failure?: RunFailure;
}

/**
 * What failed a run, content-free: the model's failed reply (`model:<kind>` with the kind it named, `model:error` with none), the account's limit that refused
 * the call (`limit:<day|week>`), or a throw, by the thrown error's class and, for a command's refusal, its code (`threw:<Class>` or `threw:<Class>:<code>`).
 * A host that gives a turn up names why (`given_up:<cause>`). Never an error's message, a reply's words or a command's output: a field of the log (`isCode`).
 */
export type RunFailure = string;

/** The longest code a log field holds (`isCode`), and so the longest `RunFailure`. */
const FAILURE_MOST = 64;
const FAILURE = new RegExp(`^[A-Za-z0-9_.:-]{1,${FAILURE_MOST}}$`, "u");

/** Whether a stored value is a `RunFailure` as the run writes one: a code a log field may hold, never words. */
export function isRunFailure(value: unknown): value is RunFailure {
  return typeof value === "string" && FAILURE.test(value);
}

const CLASS_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u;
const ERROR_CODE = /^[a-z][a-z0-9_]{0,23}$/u;

/**
 * A throw as a `RunFailure`: the error's class, and a command's refusal's code (`CommandError`), which are names in code; a value that is no Error is `threw`. The class
 * name is cut so the whole code fits a log field (`FAILURE_MOST`): a longer one would be dropped from the log and read back as `unrecorded`.
 */
export function thrownFailure(error: unknown): RunFailure {
  if (!(error instanceof Error)) {
    return "threw";
  }
  const code = error instanceof CommandError ? error.error.code : undefined;
  const tail = typeof code === "string" && ERROR_CODE.test(code) ? `:${code}` : "";
  const name = CLASS_NAME.test(error.name) ? error.name : "Error";
  return `threw:${name.slice(0, FAILURE_MOST - "threw:".length - tail.length)}${tail}`;
}

/** What failed a saved run, as it is put back: its kept code, or, for a save from before codes were kept, that none was; none for a run that has not failed. */
function restoredFailure(state: RunState): RunFailure | undefined {
  if (state.messages.length === 0) {
    return "empty_state";
  }
  return state.failed ? (state.failure ?? "unrecorded") : undefined;
}

/** A failed model reply as a `RunFailure`: the account's limit that refused it, else the kind of trouble it named, else none named. */
function modelFailure(problem: ModelProblemKind | undefined, limited: SpendLimitKind | undefined): RunFailure {
  if (limited !== undefined) {
    return `limit:${limited}`;
  }
  return problem === undefined ? "model:error" : `model:${problem}`;
}

export interface AgentRun {
  /** Settles when the run has ended and committed what it wrote; never rejects. */
  readonly done: Promise<AgentRunResult>;
  /**
   * Hands the run more of the person's messages, which the model reads at its next step. False once the run can't answer them (it has
   * answered, or it's wrapping up, stopped or over its ceiling): they stay with the caller. A message the run already holds is skipped.
   * One the run holds but never read, because its next reply answered without running commands, also stays with the caller.
   */
  steer(messages: readonly RunInput[]): boolean;
  /**
   * The person wrote while the run goes on, whether or not it takes their message (a turn wrapping up, or a message with a picture, waits for the
   * next turn): a command holding the run is let go of after `STEER_RELEASE_MS`, so their words are not left behind it (`CallHold`).
   */
  personWrote(): void;
  /**
   * Where the work of the run's chat stands moved (a task of the chat ended): a model call that has shown nothing yet is answering from what is no longer so, and is let
   * go of and asked again with the line that says it (`AgentRunOptions.workNow`). A call that has begun goes on, and the line is given at its step's end.
   */
  workMoved(): void;
  /** Stops the run: the reply being streamed ends with what was written, and no other call or command starts. */
  stop(): void;
  /** The message being streamed, if any. */
  streaming(): Streaming | undefined;
  /**
   * Saves the run as it stands, in order with its own saves: for a host that keeps something of its own in the same checkpoint and needs it
   * durable before it acts on it. False once the run has ended, when nothing is saved.
   */
  save(): Promise<boolean>;
}

export function startAgentRun<C>(options: AgentRunOptions<C>): AgentRun {
  return new PiRun(options);
}

const END: AgentTurnDecision = Object.freeze({ action: "end" });
const GO_ON: AgentTurnDecision = Object.freeze({ action: "continue" });

/**
 * A model call the run may still let go of (`AgentRunOptions.restartsOnSteer`): whether anything of its reply has reached the run (a word, or a command being
 * written, which may already have started ahead of its end), whether it was let go of, and what ends it alone, leaving the run going.
 */
interface LiveCall {
  begun: boolean;
  dropped: boolean;
  readonly end: AbortController;
}

/** What stands where a call that was let go of would have left a reply: no words and no call, and what the call used. */
function standIn(model: Parameters<StreamFn>[0], used: AssistantMessage["usage"]): AssistantMessage {
  return { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: used, stopReason: "stop", timestamp: Date.now() };
}

/** Whether an input is the person's own words: not a card's outcome, a task's result or a note of the host's. */
function isTheirs(input: RunInput | undefined): boolean {
  return input !== undefined && input.kind !== "outcome" && input.own !== undefined;
}

/** The events of a reply that the person, or a command started ahead, could have had something of: thinking alone shows nothing. */
function showsReply(event: AssistantMessageEvent): boolean {
  return event.type !== "start" && event.type !== "thinking_start" && event.type !== "thinking_delta" && event.type !== "thinking_end";
}
/** The line for a signed routine card's outcome (`routineOutcomeText`): that it is set and when it next runs, said in the routine's zone by that text. */
export function signedRoutineLine(outcome: string): string {
  const [, when, tz] = [...outcome.matchAll(/next runs (.+) \(([^()]+)\)\.$/gu)].at(-1) ?? [];
  if (when === undefined || tz === undefined) {
    return "Done: it's signed and set.";
  }
  const place = tz.split("/").at(-1)?.replaceAll("_", " ") ?? tz;
  const zone = /^(?:UTC|GMT|Etc)$/iu.test(place) ? "UTC" : `${place} time`;
  return `Done: it's signed and set. It next runs ${when} (${zone}).`;
}
/**
 * What the person reads when a reply lost its action (a command typed as text, or call markup), the model was asked to make the call and did not, and nothing ran: that
 * it is not done, in plain words, after any words that came first ("On it."). Never silence and never a false claim, and no promise: a model that lost the call twice
 * loses it the same way on a resend, so it offers no retry.
 */
export const LOST_ACTION_FALLBACK = "That isn't done: I wasn't able to carry it out just now.";
/** What the person reads when a reply the claim check sent back (`AgentRunOptions.claimed`) is answered with nothing: the held claim is never committed, and nothing shows it was made. */
export const CLAIM_UNSAID = "Nothing I ran shows that anything was made or sent for this, so treat it as not done.";
/** What the person reads when a lab turn's reply the claim check sent back is answered with nothing: its commands went through, so it says that and plainly not the rest (`claimsHeld`). */
export const CLAIM_UNSAID_TURN = "What I ran went through, but nothing I saw shows the rest, so treat the rest as not done.";
/**
 * What a run is told once the commands of a response that wrote words are done: those words showed only while the commands ran and are not kept, so the person
 * has read nothing from the run yet, and its reply now is the whole answer, not a line that follows them.
 */
export const PROGRESS_GONE_NOTE = "Your line before those commands showed only while they ran and is gone: your reply now is the whole answer.";
/**
 * What the person reads when a run ends with a page it wrote in pieces still unfinished, after the run was sent back to finish it: the page stops partway, in plain
 * words, and what is written is kept.
 */
export const UNFINISHED_PAGE_SAID = "I couldn't finish writing that page. It stops partway, and what's written so far is saved.";
const NO_MORE_COMMANDS = "error limit_reached: This reply can't run more commands; answer with what you have.";
const RESUMED_SECTION = "resumed";
/** The most messages of this turn the model is told the person already has: the latest. */
const MAX_TOLD = 4;
const MAX_TIMER_MS = 2 ** 31 - 1;
const NO_USAGE: RunUsage = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });

type Phase = RunPhase | "closed";

/** How a run starts: with messages for the model, by calling it on what it holds, or not at all, when a resumed run had already ended. */
type Opening = { readonly kind: "prompt"; readonly messages: AgentMessage[] } | { readonly kind: "continue" } | { readonly kind: "settled" };

/** The longest reply held as progress that a checkpoint keeps (the reader refuses more); a reply past the hold is content and was committed. */
const MAX_HELD_WORDS = 2_000;

class PiRun<C> implements AgentRun {
  readonly done: Promise<AgentRunResult>;
  readonly #options: AgentRunOptions<C>;
  readonly #agent: Agent;
  readonly #writer: ReplyWriter;
  /** The command catalogue, which tells a command a reply typed from words about sylo, and the commands this run ran from the ones it may name. */
  readonly #book: CommandBook;
  readonly #manuals: ManualsRead;
  /** What summarises the run's older steps once it grows long, for a mode that keeps its work; none otherwise. */
  readonly #compactor: RunCompactor | undefined;
  /** What keeps a call within a small room, when the run has one (`AgentRunOptions.room`). */
  readonly #roomFit: RoomFit | undefined;
  /** The acts the turn this run carries on went on without, which it must not make again. */
  readonly #acts: ActsMade;
  /** The pi message made for each input this run holds, by identity, so the run knows when the model took it. */
  readonly #held = new Map<AgentMessage, RunInput>();
  readonly #seqs = new Set<number>();
  /** What hears each message of the person's this run is handed: a command holding the run lets it go (`CallHold`). */
  readonly #steered = new Set<() => void>();
  /** What hears this run's stop: the calls a stop ends the wait on (`StopWatch`). */
  readonly #stopListeners = new Set<() => void>();
  /** The calls of the reply being written that `writing` needs to hear no more of, by their place in it. */
  readonly #heardCalls = new Set<number>();
  /** The raw arguments of each call of the reply being written, by its place in the reply, for `writing`. */
  readonly #writtenCalls = new Map<number, string>();
  /** The names of the tools this run's model is given, `sylo` and the typed tools if its mode gives any. */
  readonly #toolNames: ReadonlySet<string>;
  #phase: Phase = "main";
  #stopped: boolean = false;
  #failed: boolean = false;
  /** The first cause that failed the run (`RunFailure`); a later one, such as a throw while the failed reply is wound up, does not replace it. */
  #failure: RunFailure | undefined;
  /** The kind of trouble the model's last failed reply named. */
  #problem: ModelProblemKind | undefined;
  /** The account's limit that refused the model's last failed call. */
  #limited: SpendLimitKind | undefined;
  /** pi has been told to end the loop: no more steering reaches this run. */
  #ending: boolean = false;
  #answered: boolean = false;
  #capped: "steps" | "cost" | undefined;
  /** The limit the wrap-up call was made for; memory only, so a run restored mid wrap-up reports none. */
  #wrappedFor: WrapUpKind | undefined;
  /** The slice ran out: the run ends here, to carry on from its last save. */
  #yielded: boolean = false;
  /** Its host asked it to wait after a step: it ends here, to carry on from its last save. */
  #paused: boolean = false;
  /** The note for the call a promise without a command earned, until it's given; one per run. */
  #nudge: string | undefined;
  #wasNudged: boolean = false;
  /** How many times the run was sent back to finish a page it wrote in pieces (`unfinishedPage`): its own count, apart from the one nudge a check earns. */
  #pageSent: number = 0;
  #pageNudge: Nudge | undefined;
  /** The send-back of `replyFacts`, and whether it was made: once per run. */
  #factsNudge: Nudge | undefined;
  #factsHeld: string | undefined;
  /** The model call under way started with a change in the run's ledger that the claim check will read its closing reply against (`claimsHeld`): its words are held. */
  #claimsHeldNow: boolean = false;
  /** The model call under way is a gated reply (`#holdOf`): it streams as it is written, and only its commit waits for the claim check. */
  #gatedNow: boolean = false;
  /** Lab: the class the turn's failure is told by (`AgentRunOptions.failureLine`) while a reply that may be its closing one is held whole. */
  #failedNow: BlockerClass | undefined;
  /** The claim check took back the reply that streamed: the send-back step shows the "checking" line until its reply begins (`TAKEN_BACK_LABEL`). */
  #takenBack: boolean = false;
  /** The reply that stands had a month cut from a date (`#closingText`): a gated reply streamed it, so it is taken back and written again without it. */
  #monthCut: boolean = false;
  /** The model call under way was held whole, nothing of it streamed (`#on`): the one reply `offerEnd` may shorten, as no frame of it was sent. */
  #wholeNow: boolean = false;
  /** The run's last reply while it stands as the answer; see `AgentRunResult.standable`. */
  #standable: StandableReply | undefined;
  /** The last reply that answered the person, as they got it: what the check of its claims reads (`AgentRunResult.claimable`). */
  #answerText = "";
  /** The last words the model said in this process, as the person gets them: what a hand-off may read a promise from, said beside the start or in a step before it. */
  #lastText = "";
  /** The last-step note was given: a free step after it leaves the count where it was, and the note isn't given twice. */
  #warned: boolean = false;
  #warnedEarly: boolean = false;
  #toldWaited: boolean = false;
  #toldStarted: boolean = false;
  /** The run was handed a message of the person's after it had run commands; and whether it was told to go back to its job since. */
  #interjected: boolean = false;
  #toldBackToJob: boolean = false;
  /** The summary the next model call's messages were rebuilt for, if it is the call right after one was made (`CallSeries.rebase`). */
  #rebase: CallRebase | undefined;
  /** How many results the last call read as a stand-in (`fitContext`'s cut), to tell a call that cut more. */
  #cuts: number = 0;
  /** A response's words were shown as progress (`ReplyWriter.end`) and its commands are running: the run is told, once they are done, that the line is gone (`PROGRESS_GONE_NOTE`). */
  #progressGone: boolean = false;
  /** The reply a check sent back was shown as progress, not committed: if the reply after the check adds nothing, it is the one message (`#heldAnswer`). */
  #promiseHeld: boolean = false;
  /** Messages committed when the person last wrote to it while it worked, and before the reply being decided: words between say it went on. */
  #committedAtSteer = 0;
  #committedBeforeReply = 0;
  /** Messages committed when the person's latest message was taken: a reply held as progress is the answer only if nothing was committed for that message since. */
  #committedAtInput = 0;
  /** The note the wrap-up call reads when the run ended by handing work to a helper, which never counts as running out of steps. */
  #handOffNote: string | undefined;
  /** When the run began, in its slice's time when it has one: where a last-step warning's `afterMs` counts from. */
  readonly #beganAt: number;
  /** The text of the reply that earned the nudge, until the next reply shows whether it was the answer. */
  #promised: string | undefined;
  /** How many commands the run had run when a reply last lost its action (a command typed as text, call markup): the person's action is undone while none has run since. */
  #lostAt: number | undefined;
  /** A claim in a reply the person has was sent back for a check: that reply stands as the answer unless the check shows it wrong. */
  #stood: boolean = false;
  /** The check under way is the run's own (`Nudge.silent`): no word of its step reaches the person, until a reply ends it or the person writes again. */
  #silent: boolean = false;
  /** The words of the last response that were shown as progress while its commands ran; see `#sayHeld`. */
  #progressWords: string = "";
  /** The words of a reply a check sent back, held as progress and saved with the run: the one message if nothing after the check commits one (`#sayHeldReply`). */
  #sentBackWords: string = "";
  /** The messages this run's replies gave the person, oldest first: what the model is told they already have once commands have run. */
  readonly #told: string[] = [];
  /** The slice ended with a call or command in flight, which was aborted and isn't saved. */
  #cutOff: boolean = false;
  #steps = 0;
  #toolCalls = 0;
  /** The count before the current reply's commands, saved until they've all run, so a reply served again counts them once. */
  #toolCallsBefore: number | undefined;
  #stepToolCalls = 0;
  /** The model's words of the reply being streamed, made plain as they come. */
  readonly #dashes = new DashStream();
  /** The same words with no run id or UUID, which the person never reads (`IdStream`). */
  readonly #ids = new IdStream();
  #committed = 0;
  /** Of `#committed`, the messages of an answer (`AgentRunResult.replies`). */
  #replies = 0;
  /** `#committed` where the writer last ended a response: what is committed after it belongs to the response being written. */
  #endedAt = 0;
  #usage: RunUsage = NO_USAGE;
  /** The replies that reported tokens but no cost (a model on the person's computer, their own model with no price), at the dear rates: for `maxCostUsd` alone. */
  #unpricedUsd = 0;
  #stopReason: string | undefined;
  #messages: Message[] = [];
  /** The call made ahead for this run's first step, until its first live call has taken it or let it go. */
  #first: FirstCall | undefined;
  /** The conversation before this run, which the model is shown ahead of the run's own messages. */
  readonly #history: readonly Message[];
  #taken: number[] = [];
  #partial: string[] = [];
  /** Beside `#partial`, one for each (`RunState.partialRunsOn`). */
  #partialRunsOn: (string | null)[] = [];
  #ledger = new Map<string, LedgerEntry>();
  /** The model reply whose commands run now: its tool calls' places name them in idempotency keys. */
  #current: AssistantMessage | undefined;
  /** A saved reply whose commands a restart cut off: served again instead of calling the model, so its commands run from the ledger. */
  #replay: AssistantMessage | undefined;
  #replaying: boolean = false;
  /** The model call under way that a message of the person's may still end unseen (`restartsOnSteer`); none while no such call is out. */
  #live: LiveCall | undefined;
  /** The stand-ins for the calls let go of so: no reply of the model's, so each is counted for what it used and is otherwise no part of the run. */
  readonly #letGo = new WeakSet<AgentMessage>();
  /** How many calls the run let go of for a message of the person's. */
  #restarts = 0;
  /** The last line of where the chat's work stands that the run was given (`#noteWork`). */
  #workGiven: string | undefined;
  /** The call let go of took the run over its ceiling: the wrap-up call reads the message it was let go of for, which no step will. */
  #wrapsUpSteered: boolean = false;
  /** Steering that came while a saved reply is replayed: it reaches pi once the reply is back in place, so it stays in order. */
  readonly #deferred: AgentMessage[] = [];
  #saving: Promise<void> = Promise.resolve();
  /**
   * How many saves were asked for by name (`#save`) so far. A save for a message that was committed (`#saveSoon`) waits in `#saving`, not yet
   * started, with this number as it was when it was queued in `#soonAt`: one is enough for every commit that comes before it starts, and a save
   * asked for by name after it is queued behind it.
   */
  #asked = 0;
  #soonAt: number | undefined;
  readonly #cutTimer: ReturnType<typeof setTimeout> | undefined;

  #replyWriter(options: AgentRunOptions<C>): ReplyWriter {
    const { dropsNonReplies, holdsReplies, said, instructed } = options;
    // The reply after a check's commands says nothing when they changed nothing in the reply it checked, which the person has: that is no message.
    // So is one after the worker-started note, which asks for no words: a "[Waiting on the check]" would reach them as a bubble.
    return new ReplyWriter(this.#replyTarget(options.reply), {
      book: this.#book,
      // Every check's note offers a reply of nothing ("reply with nothing"), so a reply to one that says only that is no message either (`#promised`).
      dropsNonReplies: () => this.#stood || this.#promised !== undefined || this.#toldStarted || this.#toldBackToJob || dropsNonReplies?.() === true,
      ...(holdsReplies === undefined ? {} : { holdsReplies }),
      ...(said === undefined ? {} : { said }),
      ...(instructed === undefined ? {} : { instructed }),
      known: () => this.#known(),
      ...(options.onUiBlock === undefined ? {} : { onBlock: options.onUiBlock }),
      ...(options.placeBlock === undefined ? {} : { placeBlock: options.placeBlock }),
      ...(options.sources === undefined
        ? {}
        : { pagesSeen: () => pagesOf(this.#messages, options.sources?.carried?.() ?? []), keepsLinks: () => options.keepsLinks?.() === true }),
      gated: () => this.#gatedNow,
      holdsOffer: () => this.#gatedNow && this.#offerEndOpen(),
      holdsProgress: () => options.claimsActsOnly === true,
      silentProgress: () => options.memoryMessage?.() === true,
      // Lab's one reply boundary: read where lab's other reply rules are.
      plainLinks: () => options.claimsActsOnly === true || options.plainLinks === true,
    });
  }

  constructor(options: AgentRunOptions<C>) {
    this.#compactor = options.compaction === undefined ? undefined : new RunCompactor(options.compaction);
    this.#roomFit = roomFitOf(options.room, options.tool);
    this.#options = options;
    this.#rebase = options.rebase;
    this.#first = options.durable?.resume === undefined ? options.first : undefined;
    // A resumed run reads its saved messages: a call made ahead for a fresh one is no use to it.
    if (this.#first === undefined) {
      options.first?.discard("stopped");
    }
    // the person's own line may hold more than the catalogue: their Hub apps' commands are commands too
    this.#book = commandBook(options.tool?.commandLine.catalog.actions);
    this.#history = options.history;
    this.#beganAt = options.slice?.now() ?? Date.now();
    const { durable } = options;
    this.#manuals = new ManualsRead(durable?.resume?.manuals ?? []);
    this.#acts = new ActsMade(actsOf(options.barred, durable?.resume), options.sameAct);
    const ledger = durable === undefined ? undefined : this.#commandLedger(durable.id);
    const hold = this.#callHold(options);
    const sylo =
      options.tool === undefined
        ? undefined
        : syloAgentTool(options.tool, this.#manuals, {
            ledger,
            watch: options.watch,
            hold,
            acts: this.#acts,
            slack: this.#slackBar(options),
            refusedMost: options.limits.refusedMost,
            webErrorsMost: options.limits.webErrorsMost,
            macInTheWayMost: options.limits.macInTheWayMost,
            macClosedStarts: options.limits.macClosedStarts,
            macClosedBrowses: options.limits.macClosedBrowses,
            stop: { stopped: () => this.#stopped, onStop: (listener) => this.#onStop(listener) },
          });
    // A mode that gives its model typed tools gives them beside `sylo`, which runs every one of them and any line they do not write.
    const tools = toolsOf(sylo, options.tool);
    this.#toolNames = new Set(tools.map((tool) => tool.name));
    const problem = toolSchemaProblem(tools);
    if (problem !== undefined) {
      throw new ToolSchemaError(problem);
    }
    this.#writer = this.#replyWriter(options);
    const opening: Opening = durable?.resume === undefined ? this.#open(options) : this.#withInput(this.#restore(durable.resume), options.input);
    this.#agent = new Agent({
      streamFn: (model, context, streamOptions) => {
        const replay = this.#replay;
        if (replay !== undefined) {
          this.#replay = undefined;
          this.#replaying = true;
          this.#letGoFirst();
          return replayed(replay);
        }
        const call = this.#phase === "wrap_up" ? wrapUpOptions(streamOptions) : streamOptions;
        const rebase = this.#rebase;
        this.#rebase = undefined;
        const placed = rebase === undefined ? call : withCallSeries(call, { rebase });
        const asked = asRunCall(placed, { finishesCut: this.#roomToGoOn(), kind: options.callKind });
        return this.#made(model, context, asked);
      },
      initialState: {
        systemPrompt: options.systemPrompt,
        messages: [...options.history, ...this.#messages],
        tools,
        ...(options.thinking === undefined ? {} : { thinkingLevel: options.thinking }),
      },
      steeringMode: "all",
      transformContext: async (all) => {
        // A call let go of left a stand-in where pi keeps a reply: the model never reads it.
        const messages = this.#restarts === 0 ? all : all.filter((message) => !this.#letGo.has(message));
        const fit = options.transformContext ?? (async (each: AgentMessage[]) => fitContext(each, options.fit));
        const windows = cutsWindows(options.tool?.commandLine);
        const summaries = this.#compactor?.summaries ?? 0;
        const viewed = this.#compactor === undefined ? messages : await this.#compactor.view(messages, runStart(messages, options.history));
        const shown = this.#inRoom(viewed, await fit(viewed));
        // Counted before the earlier windows are cut: a new window cuts the one before it, which is no rebuild of what the trims cut.
        this.#declareRebase(viewed, shown, summaries);
        const read = windows(shown);
        return options.toldPages === true ? toldPages(read) : read;
      },
      beforeToolCall: async () => this.#beforeToolCall(),
      finishTurn: (turn) => this.#finishTurn(turn),
    });
    this.#agent.subscribe((event) => this.#on(event));
    const { slice } = options;
    const sliceMs = slice === undefined ? Number.POSITIVE_INFINITY : slice.endsAt - slice.now();
    // Timers fire at once past their limit instead of never, so a slice longer than that gets none.
    if (sliceMs <= MAX_TIMER_MS) {
      this.#cutTimer = setTimeout(() => this.#cut(), Math.max(0, sliceMs));
    }
    // Attached before the first await: a stop that lands while the run starts still counts.
    const { signal } = options;
    const onAbort = (): void => this.stop();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted === true) {
      onAbort();
    }
    this.done = this.#drive(opening).finally(() => {
      this.#letGoFirst();
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(this.#cutTimer);
    });
  }

  /**
   * Makes a live model call. The run's first is the one a call made ahead may stand for; whatever that does not take is made as always. A call the run may let go
   * of (`#opensLive`) answers to a signal of its own, which the run's stop also ends, so letting go of it ends nothing else. The call names the ids of the run's
   * calls its request no longer shows (`withHiddenCallIds`).
   */
  #made(model: Parameters<StreamFn>[0], context: Parameters<StreamFn>[1], asked: Parameters<StreamFn>[2]): ReturnType<StreamFn> {
    const first = this.#first;
    this.#first = undefined;
    const live = this.#opensLive(asked?.signal);
    // A message of theirs handed over after pi last looked for one (while the step was saved or fitted) is not in this request: it is stale before it is asked.
    if (live !== undefined && this.#agent.peekQueuedMessages().some((queued) => isTheirs(this.#held.get(queued)))) {
      first?.discard("stopped");
      live.dropped = true;
      this.#live = undefined;
      this.#restarts += 1;
      return this.#passedOver(model, NO_COST);
    }
    const named = withHiddenCallIds(asked, [...this.#history, ...this.#messages], context.messages);
    const sent = live === undefined ? named : { ...named, signal: live.end.signal };
    const taken = this.#phase === "main" ? first?.take(model, context, sent) : undefined;
    if (taken === undefined) {
      first?.discard("stopped");
    }
    const source = taken ?? this.#options.streamFn(model, context, sent);
    return live === undefined ? source : this.#watched(live, source, model);
  }

  /** A call's messages within the run's small room, when it has one: `raw` are they before the fit, `shown` after it. */
  #inRoom(raw: readonly AgentMessage[], shown: AgentMessage[]): AgentMessage[] {
    return this.#roomFit === undefined ? shown : this.#roomFit.fit(raw, shown);
  }

  /** A call made ahead that the run never took (it ended, was stopped or restarted first) is aborted. After a take it does nothing. */
  #letGoFirst(): void {
    const first = this.#first;
    this.#first = undefined;
    first?.discard("stopped");
  }

  steer(messages: readonly RunInput[]): boolean {
    if (this.#phase !== "main" || this.#ending || this.#stopped || this.#failed || this.#yielded) {
      return false;
    }
    const fresh: RunInput[] = [];
    for (const message of messages) {
      if (this.#seqs.has(message.seq)) {
        continue;
      }
      fresh.push(message);
      for (const held of this.#hold(message)) {
        if (this.#replay === undefined && !this.#replaying) {
          this.#agent.steer(held);
        } else {
          this.#deferred.push(held);
        }
      }
    }
    if (fresh.length > 0) {
      if (this.#toolCalls > 0) {
        this.#interjected = true;
        this.#committedAtSteer = this.#committed;
      }
      this.personWrote();
      this.#letGoStale(fresh);
    }
    return true;
  }

  /**
   * A model call that may be let go of for a message of the person's (`restartsOnSteer`): one of the run's own steps, asked of the model now. Not the wrap-up,
   * a saved reply served again, or a step a check sent back or holds (its note asks for one thing, and its words are ruled on as they stand).
   */
  #opensLive(stop: AbortSignal | undefined): LiveCall | undefined {
    if (this.#options.restartsOnSteer !== true || this.#phase !== "main" || this.#promised !== undefined || this.#silent || this.#wasNudged) {
      this.#live = undefined;
      return undefined;
    }
    const end = new AbortController();
    if (stop?.aborted === true) {
      end.abort();
    } else {
      stop?.addEventListener("abort", () => end.abort(), { once: true });
    }
    this.#live = { begun: false, dropped: false, end };
    return this.#live;
  }

  /**
   * The person wrote and the run took their message: a model call that has shown them nothing is answering what they no longer mean, so it is ended, unseen, and
   * the step is asked again once pi has handed the message over (`#afterLetGo`). A call that has begun (a word, or a command being written) goes on as it always
   * did. Only the person's own words do this: a card's outcome or a task's result is read at the step's end.
   */
  #letGoStale(fresh: readonly RunInput[]): void {
    const messages = fresh;
    const live = this.#live;
    if (live === undefined || !messages.some(isTheirs) || live.begun || live.dropped || this.#stopped || this.#yielded) {
      return;
    }
    live.dropped = true;
    this.#restarts += 1;
    live.end.abort();
  }

  /**
   * `source` as the run reads it while the call may still be let go of. Once it is, nothing more of it reaches the run: whatever it had still to say is read to
   * its end only for what it used, and the stream ends on a stand-in with no words and no call (`#letGo`), which the run counts and then passes over.
   */
  #watched(live: LiveCall, source: ReturnType<StreamFn>, model: Parameters<StreamFn>[0]): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    void this.#forward(live, source, out)
      .catch((error: unknown) => {
        if (!live.dropped) {
          const failed: AssistantMessage = {
            ...standIn(model, NO_COST),
            stopReason: "error",
            errorMessage: error instanceof Error ? error.message : "the call failed",
          };
          out.push({ type: "error", reason: "error", error: failed });
        }
        return NO_COST;
      })
      .then((used) => {
        if (live.dropped) {
          const message = standIn(model, used);
          this.#letGo.add(message);
          out.push({ type: "done", reason: "stop", message });
        }
        if (this.#live === live) {
          this.#live = undefined;
        }
        out.end();
      });
    return out;
  }

  /** The stream of a call that was never asked because it was stale already: its stand-in alone, which the run passes over as it does one let go of (`#letGo`). */
  #passedOver(model: Parameters<StreamFn>[0], used: AssistantMessage["usage"]): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    const message = standIn(model, used);
    this.#letGo.add(message);
    out.push({ type: "done", reason: "stop", message });
    out.end();
    return out;
  }

  /** Hands `source`'s events on to `out` until the call is let go of; what it says after that is read only for what the call used, which is on its last event. */
  async #forward(live: LiveCall, source: ReturnType<StreamFn>, out: AssistantMessageEventStream): Promise<AssistantMessage["usage"]> {
    let used: AssistantMessage["usage"] = NO_COST;
    for await (const event of await source) {
      if (!live.dropped) {
        live.begun ||= showsReply(event);
        out.push(event);
      } else if (event.type === "done") {
        used = event.message.usage;
      } else if (event.type === "error") {
        used = event.error.usage;
      }
    }
    return used;
  }

  /** After a call that was let go of: the run goes on to the message that ended it, unless it has stopped, spent its ceiling or run out its slice meanwhile. */
  #afterLetGo(): AgentTurnDecision {
    if (this.#phase !== "main" || this.#stopped || this.#yielded) {
      return END;
    }
    if (this.#overCeiling()) {
      // The run ends at its ceiling as at any other step: its wrap-up call, where it has one, reads the message that ended the call (`#wrapUp`).
      this.#capped = "cost";
      this.#wrapsUpSteered = true;
      return END;
    }
    if (this.#sliceSpent()) {
      this.#yielded = true;
      return END;
    }
    return GO_ON;
  }

  personWrote(): void {
    for (const listener of [...this.#steered]) {
      listener();
    }
  }

  workMoved(): void {
    const live = this.#live;
    if (live === undefined || live.begun || live.dropped || this.#stopped || this.#yielded || this.#ending || this.#workDue() === undefined) {
      return;
    }
    live.dropped = true;
    this.#restarts += 1;
    live.end.abort();
  }

  /** The line of where the chat's work stands (`AgentRunOptions.workNow`) when the run was not given it yet in these words; none when nothing moved. */
  #workDue(): string | undefined {
    const text = this.#options.workNow?.();
    if (text === undefined || text === this.#workGiven) {
      return undefined;
    }
    // A run carried on after a restart was given it before, in its messages.
    if (this.#messages.some((message) => message.role === "system" && message.content === text)) {
      this.#workGiven = text;
      return undefined;
    }
    return text;
  }

  /** Gives the line of where the chat's work stands at a boundary the run goes on from, once per text. */
  #noteWork(): void {
    const text = this.#workDue();
    if (text !== undefined) {
      this.#workGiven = text;
      this.#agent.steer({ role: "system", content: text, timestamp: Date.now() });
    }
  }

  /** Hears this run's stop, once; returns what stops the hearing. */
  #onStop(listener: () => void): () => void {
    this.#stopListeners.add(listener);
    return () => this.#stopListeners.delete(listener);
  }

  stop(): void {
    if (!this.#stopped) {
      this.#stopped = true;
      this.#agent.abort();
      for (const listener of [...this.#stopListeners]) {
        listener();
      }
      if (this.#phase !== "closed") {
        this.#save().catch((error: unknown) => this.#options.onError?.(error));
      }
    }
  }

  streaming(): Streaming | undefined {
    return this.#writer.streaming();
  }

  async save(): Promise<boolean> {
    if (this.#phase === "closed") {
      return false;
    }
    await this.#save();
    return true;
  }

  #open(options: AgentRunOptions<C>): Opening {
    return { kind: "prompt", messages: openingMessages(options, (input) => this.#hold(input)) };
  }

  /** A resumed run takes the inputs it doesn't hold yet after what it saved: after a replayed reply's commands, or as its next prompt. */
  #withInput(opening: Opening, input: readonly RunInput[]): Opening {
    const fresh = input.filter((item) => !this.#seqs.has(item.seq)).flatMap((item) => this.#hold(item));
    if (fresh.length === 0 || opening.kind === "settled") {
      return opening;
    }
    if (this.#replay !== undefined) {
      this.#deferred.push(...fresh);
      return opening;
    }
    return { kind: "prompt", messages: [...(opening.kind === "prompt" ? opening.messages : []), ...fresh] };
  }

  /** Puts a saved run back: its counters, its messages for pi, and how to carry on. */
  #restore(state: RunState): Opening {
    this.#phase = state.phase;
    this.#steps = state.steps;
    this.#toolCalls = state.toolCalls;
    this.#usage = { ...state.usage };
    this.#unpricedUsd = state.unpricedUsd ?? 0;
    this.#answered = state.answered;
    this.#capped = state.capped;
    this.#stopped = state.stopped;
    this.#failed = state.failed || state.messages.length === 0;
    this.#failure = restoredFailure(state);
    this.#committed = state.committed;
    this.#replies = state.replies ?? 0;
    // The messages of the call in progress (`partial`) belong to the response the call made again carries on.
    this.#endedAt = state.committed - state.partial.length;
    this.#partial = [...state.partial];
    this.#partialRunsOn = joinsOf(state);
    this.#told.push(...(state.told ?? []).slice(-MAX_TOLD));
    this.#stood = state.stood === true;
    this.#silent = state.silent === true;
    this.#sentBackWords = state.held ?? "";
    this.#toldWaited = state.toldWaited === true;
    this.#toldStarted = state.toldStarted === true;
    this.#ledger = new Map(Object.entries(state.ledger));
    this.#taken = [...state.taken];
    for (const seq of state.taken) {
      this.#seqs.add(seq);
    }
    this.#messages = [...state.messages];
    // The summary a save holds is the compactor's again, so the run's next summary folds it in.
    this.#compactor?.restore(this.#messages);
    // A call made in the model's place is saved with its outcome; saved alone, a restart came between them, and its caller still holds the outcome.
    if (isOutcomeCall(this.#messages.at(-1))) {
      this.#messages.pop();
    }
    const tail = this.#messages.at(-1);
    if (this.#stopped || this.#failed || tail === undefined) {
      return { kind: "settled" };
    }
    if (tail.role === "assistant") {
      if (!tail.content.some((part) => part.type === "toolCall")) {
        return { kind: "settled" };
      }
      // Its commands were cut off: the reply is served again, and the ledger answers each command that already ran.
      this.#replay = tail;
      this.#messages.pop();
      return { kind: "continue" };
    }
    if (this.#partial.length > 0) {
      const note: Message = { role: "system", content: "", sections: { [RESUMED_SECTION]: resumeNote(this.#partial) }, timestamp: Date.now() };
      return { kind: "prompt", messages: [note] };
    }
    // The step had ended and its commands had run; the decision on what comes next was never saved, so it's made again. An outcome the run
    // took ended no step: the model is called to read it.
    const outcome = isOutcomeCall(this.#messages.at(-2));
    return this.#resumeAtResults(tail, outcome);
  }

  /** How a restored run whose last message is a step's results (or a card's outcome) goes on: it ends there, or reads the note due, or is called as it was. */
  #resumeAtResults(tail: Message, outcome: boolean): Opening {
    const ends = tail.role === "toolResult" && !outcome && this.#phase === "main" && this.#endsAfterStep();
    // The note of what the person has, which a step's boundary gives before the next call (`#noteTold`), is given now when the restart came before it was read.
    const due = ends || tail.role !== "toolResult" || outcome ? undefined : this.#toldDue();
    if (due !== undefined) {
      return { kind: "prompt", messages: [{ role: "system", content: due, timestamp: Date.now() }] };
    }
    return { kind: ends ? "settled" : "continue" };
  }

  /** Whether a restored run whose last step's commands had all run ends there: its host says so, or it is over its ceiling or out of steps. */
  #endsAfterStep(): boolean {
    if (
      this.#options.settled?.() === true ||
      this.#handsOff(
        this.#messages.findLast((message) => message.role === "assistant"),
        this.#lastResults(),
      )
    ) {
      return true;
    }
    if (this.#overCeiling()) {
      this.#capped = "cost";
      return true;
    }
    return this.#endsForRoom();
  }

  /**
   * This run's commands that did something and succeeded, and the card outcomes it read, which say a device signed or approved: counted from
   * its own messages, so a run carried on after a restart counts what it did before it.
   */
  #actionsDone(): number {
    return this.#messages.filter((message) => message.role === "toolResult" && (message.toolCallId.startsWith(OUTCOME_ID) || didAct(message))).length;
  }

  /**
   * How many of this run's commands did the work itself: they did something and succeeded, and did not stop at a card for the person's tap
   * (`SyloToolDetails.card`), whose work has not happened yet. A read, a manual, a reaction and a card's outcome (which only says what the person did) start nothing.
   */
  #started(): number {
    return this.#startedActions().length;
  }

  /** The actions, as `<namespace> <action>`, of the commands counted by `#started`, in order. */
  #startedActions(among: readonly AgentMessage[] = this.#messages): string[] {
    return among.flatMap((message) =>
      message.role === "toolResult" && !message.toolCallId.startsWith(OUTCOME_ID) && didAct(message) && !isCard(message) && actionOf(message) !== "chat react"
        ? [actionOf(message)]
        : [],
    );
  }

  /** The card outcomes the run read. */
  #outcomes(): number {
    return this.#messages.filter((message) => message.role === "toolResult" && message.toolCallId.startsWith(OUTCOME_ID)).length;
  }

  /** The actions, as `<namespace> <action>`, of this run's commands that ran without an error, reads and searches included; a manual printed, or a call refused, is not one. */
  #ran(): ReadonlySet<string> {
    return new Set(
      this.#messages.flatMap((message) =>
        message.role === "toolResult" && !message.isError && !readsManual(message) && actionOf(message) !== "" ? [actionOf(message)] : [],
      ),
    );
  }

  /** The actions, as `<namespace> <action>`, of this run's commands a check refused (`NudgeTurn.refused`). */
  #refused(): ReadonlySet<string> {
    return new Set(
      this.#messages.flatMap((message) => (message.role === "toolResult" && refusedBy(message) && actionOf(message) !== "" ? [actionOf(message)] : [])),
    );
  }

  /** The actions, as `<namespace> <action>`, of this run's commands that ended in an error (`NudgeTurn.failed`). */
  #errored(): ReadonlySet<string> {
    return new Set(
      this.#messages.flatMap((message) => (message.role === "toolResult" && message.isError && actionOf(message) !== "" ? [actionOf(message)] : [])),
    );
  }

  /** The actions, as `<namespace> <action>`, of this run's commands that did something and succeeded. */
  #acted(): ReadonlySet<string> {
    return actedActions(this.#messages);
  }

  /** Whether the run's last `doc write` left its document ready: the card is finished, not a piece still being written. */
  #wroteReady(): boolean {
    const last = this.#messages.findLast((message) => message.role === "toolResult" && didAct(message) && actionOf(message) === "doc write");
    return last?.role === "toolResult" && leftReady(last);
  }

  /**
   * The id of a page this run began in pieces (`doc write --more`) and has not finished: its last write to that document left it still being written. Read from
   * the commands' own results, so no word of the reply or of anything outside counts.
   */
  #unfinishedPage(): string | undefined {
    const open = new Set<string>();
    for (const message of this.#messages) {
      if (message.role === "toolResult" && didAct(message) && !message.isError && actionOf(message) === "doc write") {
        const piece = pieceOf(message);
        if (piece !== undefined) {
          open[piece.writing ? "add" : "delete"](piece.id);
        }
      }
    }
    return [...open].at(-1);
  }

  /** The command results that end the run's messages: the last step's. */
  #lastResults(): ToolResultMessage[] {
    const results: ToolResultMessage[] = [];
    for (const message of this.#messages.toReversed()) {
      if (message.role !== "toolResult") {
        break;
      }
      results.unshift(message);
    }
    return results;
  }

  /**
   * Whether the call about to be made may be followed by one more to finish a cut reply (`AgentRunOptions.finishesCut`): the run is at its steps, with room for
   * this call and that one, and under its ceiling of spend. A run at either limit, and its wrap-up call, ends on the reply as it comes.
   */
  #roomToGoOn(): boolean {
    return this.#phase === "main" && this.#steps + 2 <= this.#maxSteps() && this.#capUsd() < (this.#options.limits.maxCostUsd ?? Number.POSITIVE_INFINITY);
  }

  /** The most steps the run's caller bounds it to; none (unbounded) for a chat turn, a task and a browser task. */
  #maxSteps(): number {
    return this.#options.limits.maxSteps ?? Number.POSITIVE_INFINITY;
  }

  /** What the wrap-up call reads: the hand-off's note when the run ended by starting a helper, else the loop's own, with the cause where going round in circles or the spending ceiling ended it. */
  #wrapUpNote(): string {
    if (this.#handOffNote !== undefined) {
      return this.#handOffNote;
    }
    const kind = this.#limitKind();
    const named = kind === "stuck" || kind === "cost" ? limitNamedNote(kind) : "";
    return `${WRAP_UP_NOTE} ${named}`.trimEnd();
  }

  /** Which limit ended the run's steps: its ceiling of spend, its steps, its commands (which also end it as at its steps), its box time, else none: it went in circles. */
  #limitKind(): WrapUpKind {
    if (this.#capped === "cost") {
      return "cost";
    }
    if (this.#steps >= this.#maxSteps()) {
      return "steps";
    }
    if (this.#overCalls()) {
      return "commands";
    }
    return this.#options.overTime?.() === true || this.#overAnswerBy() ? "time" : "stuck";
  }

  async #drive(opening: Opening): Promise<AgentRunResult> {
    try {
      const calls = opening.kind !== "settled" && !this.#stopped;
      if (calls) {
        await this.#call(() => (opening.kind === "prompt" ? this.#agent.prompt(opening.messages) : this.#agent.continue()));
      }
      if (this.#phase === "main" && this.#cappedToWrapUp() && !this.#stopped && !this.#failed && !this.#yielded && this.#options.wrapsUp !== false) {
        // A slice's first call always runs, so no clock can stall a run; after that, the wrap-up waits for a slice with room for it.
        if (calls && this.#sliceSpent()) {
          this.#yielded = true;
        } else {
          await this.#wrapUp();
        }
      }
      await this.#sayHeld();
    } catch (error) {
      this.#failThrown(error);
    } finally {
      this.#phase = "closed";
    }
    await this.#settleWriter();
    await this.#saving;
    this.#writer.endProgress();
    this.#absorbSpend();
    const outcome = this.#outcome();
    return {
      outcome,
      steps: this.#steps,
      toolCalls: this.#toolCalls,
      messages: this.#committed,
      ...this.#repliesMember(),
      answered: this.#answered,
      usage: this.#usage,
      ...this.#actsMember(),
      ...(this.#wrappedFor === undefined ? {} : { wrapUp: this.#wrappedFor }),
      ...(this.#standable === undefined || !this.#answered ? {} : { standable: this.#withCards(this.#standable) }),
      ...this.#claimableMember(),
      ...(this.#wroteReady() ? { wrote: true as const } : {}),
      ...(this.#stopReason === undefined ? {} : { stopReason: this.#stopReason }),
      ...this.#problemMember(),
      ...this.#failureMember(outcome),
    };
  }

  /** The result's `failure`: what failed the run, present exactly when it ended failed. */
  #failureMember(outcome: RunOutcome): Pick<AgentRunResult, "failure"> {
    return outcome === "failed" ? { failure: this.#failure ?? "unrecorded" } : {};
  }

  /** The run failed on a throw: the first cause is kept as its code (`RunFailure`), and the host is told. */
  #failThrown(error: unknown): void {
    this.#failed = true;
    this.#failure ??= thrownFailure(error);
    this.#options.onError?.(error);
  }

  /** Ends the writer's work: a gated reply the run failed before it could be ruled on is taken back, and paragraphs still being stored are waited for. */
  async #settleWriter(): Promise<void> {
    // A gated reply the run failed before it could be ruled on is no reply: what of it streamed is taken back, so no screen keeps words nothing will commit.
    if (this.#failed && this.#writer.gatedPending) {
      this.#writer.takeBack();
    }
    // A reply cut off before its end leaves paragraphs still being stored: the run is over when they are, so nothing the turn writes after it
    // is stored before them. Every path that ends a reply today waits for them already (`ReplyWriter.end`), so no test can tell this wait from
    // its absence; it stays so a path that ends a run without ending its reply (`ReplyWriter.end` raising before it waits) can't leave any behind.
    try {
      await this.#writer.settled();
    } catch (error) {
      this.#failThrown(error);
    }
  }

  /** `standable` with the Connect cards the run has put on screen: the writer adds the loop's own after the reply's words, so they are read as the result is made. */
  #withCards(standable: StandableReply): StandableReply {
    const cards = this.#writer.cards();
    return cards.length === 0 ? standable : { ...standable, cards };
  }

  /** The last reply with the ledger of what the run's commands did, for the check of its claims; none when there is nothing to check. */
  #claimableMember(): { readonly claimable?: ClaimableReply } {
    // A reply the claim check read before it was committed is not read again: no second turn speaks about it.
    if (!this.#answered || this.#answerText.trim() === "" || this.#options.speaks === "answers" || this.#outcomes() > 0) {
      return {};
    }
    // Lab: only an act in the run's ledger makes a reply claimable; a run that only read something is never checked, so no check answers in place of the person's reply.
    if (this.#options.claimsActsOnly === true && !this.#hasLedger()) {
      return {};
    }
    // A lab reply that is read after it is written is judged beside the chat's op rows too, as a held one is, so a claim citing a desk row is not called unbacked.
    return { claimable: { text: this.#answerText, ledger: [...opLedgerLines(this.#options.claimsRows), ...this.#ledgerLines(true, this.#answerText)] } };
  }

  /**
   * One line for each of this run's commands that changed something or was refused, in order: the command, how it ended and the first line it answered. With `reads`
   * (a turn's own check) each command that only looked something up has a line too, "read": a reply that says something is already so is backed by what the turn
   * found, which no change shows. A task's ledger has none (`reads` false): its closing reply is checked against what it made.
   */
  #ledgerLines(reads = false, reply?: string): string[] {
    const lines = this.#ledgerEntries(reads).map((entry) => entry.line);
    return reads && reply !== undefined ? [...lines, ...this.#recordLines(reply)] : lines;
  }

  /**
   * The records of the routines named by title, in `reply` or in the person's words it answers, beside a run word in `reply` (`routineRecords`), each as a lookup of the turn: it shows what the host holds of that routine
   * now, which never backs a run the reply says happened in this turn. None for a reply that names no routine or no run, and for a host that offers none.
   */
  #recordLines(reply: string): string[] {
    const records = this.#options.routineRecords;
    return records === undefined
      ? []
      : routineRecordLines(
          records,
          this.#options.input.map((each) => each.text),
          reply,
        );
  }

  /** The ledger's commands, each with how it ended and its line (`#ledgerLines`). */
  #ledgerEntries(reads: boolean): ClaimLine[] {
    const commands = new Map<string, string>();
    for (const message of this.#messages) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall") {
            commands.set(part.id, commandOfCall(part.arguments) ?? "");
          }
        }
      }
    }
    return this.#messages.flatMap((message) => {
      if (message.role !== "toolResult" || message.toolCallId.startsWith(OUTCOME_ID) || readsManual(message)) {
        return [];
      }
      // A command that may have changed something, or was refused where it could have; a read only when asked for, and a manual never. A command that
      // found nothing to change because it was refused (an error that touched nothing) is no read: it looked nothing up.
      const read = !touchedBy(message);
      if (read && (!reads || message.isError)) {
        return [];
      }
      const answer = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      let ended: "done" | "refused" | "waiting for their tap" | "read" = "done";
      if (read) {
        ended = "read";
      } else if (message.isError) {
        ended = "refused";
      } else if (isCard(message)) {
        ended = "waiting for their tap";
      }
      return [
        {
          ended,
          line: this.#ledgerLine(commands.get(message.toolCallId) ?? actionOf(message), ended, answer),
        },
      ];
    });
  }

  /**
   * One line of the ledger. A read of a coding session is the session's own lines (`sessionReads`): the first line of its answer is a fixed header that says nothing of what
   * the session did.
   */
  #ledgerLine(command: string, ended: "done" | "refused" | "waiting for their tap" | "read", answer: string): string {
    if (ended === "read" && this.#options.sessionReads === true && SESSION_READ_COMMAND.test(command)) {
      return claimedLine(command, ended, sessionReadDigest(answer), CLAIMED_REPORTED_LINE_POINTS);
    }
    return claimedLine(command, ended, answer);
  }

  /** The kind of trouble the model named (rule 926), and the account's limit that refused its call, when the run failed on one. */
  #problemMember(): { readonly problem?: ModelProblemKind; readonly limited?: SpendLimitKind } {
    if (!this.#failed) {
      return {};
    }
    return { ...(this.#problem === undefined ? {} : { problem: this.#problem }), ...(this.#limited === undefined ? {} : { limited: this.#limited }) };
  }

  /** What a failed reply named of why it failed: the trouble with the model (rule 926), or the account's limit that refused the call. */
  #troubleOf(message: AssistantMessage): void {
    if (message.stopReason === "error") {
      this.#problem = modelProblemFrom(message.rawStopReason);
      this.#limited = spendLimitFrom(message.rawStopReason);
      this.#failure ??= modelFailure(this.#problem, this.#limited);
    }
  }

  /** Starts one call of the agent. A stop that landed between two calls found nothing to abort, so the call it lets start is aborted at once. */
  async #call(start: () => Promise<void>): Promise<void> {
    const running = start();
    if (this.#stopped || this.#cutOff) {
      this.#agent.abort();
    }
    await running;
  }

  /** The slice ended with work in flight: it's aborted, and the next slice redoes it from the last save. */
  #cut(): void {
    if (!this.#stopped && !this.#yielded && this.#phase !== "closed") {
      this.#yielded = true;
      this.#cutOff = true;
      this.#agent.abort();
    }
  }

  #sliceSpent(): boolean {
    const { slice } = this.#options;
    return slice !== undefined && slice.now() + slice.reserveMs > slice.endsAt;
  }

  /** The pi messages for one input; the one the model reads it in is held, so the run knows when the model took it. */
  #hold(input: RunInput): AgentMessage[] {
    this.#seqs.add(input.seq);
    const messages = inputMessages(input);
    this.#held.set(messages.at(-1) as AgentMessage, input);
    return messages;
  }

  async #on(event: AgentEvent): Promise<void> {
    if (this.#passesOver(event)) {
      return;
    }
    // The reply to a nudge waits until it's whole, as what it writes before its commands is dropped.
    if (event.type === "message_start" && event.message.role === "assistant") {
      this.#dashes.flush();
      this.#claimsHeldNow = this.#holdsClaim();
      this.#gatedNow = this.#claimsHeldNow && this.#holdOf() === "gated";
      this.#failedNow = this.#failureOf();
    }
    // A reply held whole shows nothing until it is written; a gated one streams, and only its commit waits for the claim check.
    const holds =
      this.#options.speaks === "answers" ||
      this.#promised !== undefined ||
      this.#silent ||
      (this.#claimsHeldNow && !this.#gatedNow) ||
      this.#failedNow !== undefined;
    if (event.type === "message_start" && event.message.role === "assistant") {
      this.#wholeNow = holds;
    }
    // A run with no tool, or one wrapping up, runs no command after its reply: there is nothing to start ahead of.
    if (this.#options.writing !== undefined && this.#options.tool !== undefined && this.#phase !== "wrap_up") {
      this.#writing(event);
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && !holds) {
      await this.#stream(event.assistantMessageEvent.delta);
    } else if (event.type === "message_end") {
      await this.#streamEnd();
      await this.#ended(event.message);
    } else if (event.type === "turn_end") {
      await this.#stepEnded(event.toolResults);
    }
  }

  /** Whether an event is the end of a call that was let go of (`#letGo`), which is no reply and no step: only what the call used is the run's. */
  #passesOver(event: AgentEvent): boolean {
    if ((event.type !== "message_end" && event.type !== "turn_end") || event.message.role !== "assistant" || !this.#letGo.has(event.message)) {
      return false;
    }
    if (event.type === "message_end") {
      this.#count(event.message.usage);
    }
    return true;
  }

  /** The model's next words to the person's reply, made plain first (what a dash holds back waits for the next word or the reply's end). */
  async #stream(delta: string): Promise<void> {
    const words = this.#ids.push(this.#dashes.push(delta));
    if (words !== "") {
      await this.#writer.append(words);
    }
  }

  /** The reply is whole: what a dash held back is the end of what the person has streamed. */
  async #streamEnd(): Promise<void> {
    const rest = this.#ids.push(this.#dashes.flush());
    const tail = rest + this.#ids.flush();
    if (tail !== "") {
      await this.#writer.append(tail);
    }
  }

  #writing(event: AgentEvent): void {
    if (event.type === "message_start") {
      this.#writtenCalls.clear();
      this.#heardCalls.clear();
      return;
    }
    if (event.type !== "message_update" || event.assistantMessageEvent.type !== "toolcall_delta") {
      return;
    }
    const { contentIndex, delta, partial } = event.assistantMessageEvent;
    const block = partial.content[contentIndex];
    if (block?.type !== "toolCall" || !this.#toolNames.has(block.name) || this.#heardCalls.has(contentIndex)) {
      return;
    }
    const raw = (this.#writtenCalls.get(contentIndex) ?? "") + delta;
    this.#writtenCalls.set(contentIndex, raw);
    const command = streamedCommand(raw);
    if (command !== undefined && this.#options.writing?.(command) === true) {
      this.#heardCalls.add(contentIndex);
    }
  }

  async #ended(message: AgentMessage): Promise<void> {
    if (message.role === "user" || message.role === "system" || (message.role === "toolResult" && this.#held.has(message))) {
      await this.#took(message);
      return;
    }
    if (message.role !== "assistant") {
      return;
    }
    if (isOutcomeCall(message)) {
      // Saved with the outcome that follows it, so no save ends on a call nothing answers.
      this.#messages.push(message);
      return;
    }
    if (this.#replaying) {
      // Already counted and committed before the restart; its commands run next, from the ledger.
      this.#replaying = false;
      this.#current = message;
      this.#toolCallsBefore = this.#toolCalls;
      this.#stepToolCalls = 0;
      this.#messages.push(message);
      for (const deferred of this.#deferred.splice(0)) {
        this.#agent.steer(deferred);
      }
      return;
    }
    if (this.#cutOff && message.stopReason === "aborted") {
      // Cut off by the slice: what it streamed is committed, so the call made again carries on after it rather than repeating it.
      await this.#endWriting(this.#textOf(message), false);
      return;
    }
    await this.#replied(message);
  }

  /** A model reply came whole: it's counted, what of it the person gets is committed, and it's saved. */
  async #replied(message: AssistantMessage): Promise<void> {
    // a reply the model was asked again for took two model calls, and the budget counts both
    this.#steps += askedAgain(message.rawStopReason) ? 2 : 1;
    this.#stopReason = message.stopReason;
    this.#stepToolCalls = 0;
    this.#count(message.usage);
    this.#failed ||= message.stopReason === "error";
    this.#troubleOf(message);
    const finished = message.stopReason === "stop" || message.stopReason === "length" || message.stopReason === "toolUse";
    const answers = this.#phase === "wrap_up" || !message.content.some((part) => part.type === "toolCall");
    const { text: words, typed } = this.#wordsOf(message, answers && finished);
    // The step a check of the run's own earned (`Nudge.silent`) says nothing to the person: whatever it writes is as if it wrote nothing, which the note allows.
    const silent = this.#silent;
    const text = silent ? "" : words;
    const nudged = this.#promised !== undefined;
    // A reply that came of the model layer's ask is held to the same checks as any other: what a check's note asks of the model is only what the person asked
    // (`aboutReply`), so a reply that describes text it read is never sent back to act on it, and a false "Done" after the ask is caught like one without it.
    const failure = this.#failureSaid(answers && finished, message);
    const spoken = failure ?? (await this.#spoken(text, answers, finished, message));
    // A reply to the nudge that runs its commands says nothing before them: the person has the promise, and the task's card or its result
    // follows. One that runs none is the honest word the note asks for.
    const given = nudged && !answers ? "" : spoken;
    // What a gated reply streamed is cut at the end the host cut (`#closing`), so the offer is not committed with the rest.
    const cut = this.#gatedNow && spoken !== text && spoken.trim() !== "" && text.startsWith(spoken) ? spoken : undefined;
    const { owes, tail } = this.#closingExtras(failure, { answers, finished }, message, given);
    this.#takeBackMonth(given);
    await this.#write(given, finished, answers, owes, cut, tail, failure !== undefined);
    await this.#sayUndone(answers && finished, given);
    // the reply that ends the check's step ends the check: what comes after it (a new message's reply) is said
    if (silent && answers && finished) {
      this.#silent = false;
    }
    this.#report(text, typed, nudged);
    this.#current = message;
    this.#toolCallsBefore = this.#toolCalls;
    this.#messages.push(message);
    this.#partial = [];
    this.#partialRunsOn = [];
    await this.#save();
  }

  /** A gated reply that streamed an invented month (`#monthCut`) is taken back, so the words without it are written in its place. */
  #takeBackMonth(given: string): void {
    if (this.#monthCut && this.#gatedNow && given.trim() !== "") {
      this.#writer.takeBack();
    }
    this.#monthCut = false;
  }

  /** The line code writes under a closing reply when the turn made an offer (`AgentRunOptions.offerLine`): only a reply that stands, after the cut, and not one sent back. */
  #offerTail(answers: boolean, finished: boolean, message: AssistantMessage, given: string): string | undefined {
    if (!(answers && finished && this.#promised === undefined && message.stopReason === "stop" && given.trim() !== "")) {
      return undefined;
    }
    const receipts = this.#noteReceipts(given);
    const offer = this.#options.offerLine?.();
    return [receipts, offer].filter((each) => each !== undefined).join("\n\n") || undefined;
  }

  /** The receipt line of each note the turn's model kept (`AgentRunOptions.noteReceipt`) whose number the reply does not say; none when it kept none. */
  #noteReceipts(given: string): string | undefined {
    if (this.#options.noteReceipt?.() !== true) {
      return undefined;
    }
    const lines: string[] = [];
    for (const message of this.#messages) {
      if (message.role !== "toolResult" || message.isError || actionOf(message) !== "note add") {
        continue;
      }
      const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      const found = /^(Saved note|Already in your notes as) #(\d+)\b/u.exec(text) as RegExpExecArray | null;
      const [label, number] = [found?.[1], found?.[2]];
      if (number !== undefined && !new RegExp(`#${number}(?!\\d)`, "u").test(given) && !lines.some((each) => each.includes(`#${number}.`))) {
        lines.push(label === "Saved note" ? `Saved note #${number}.` : `Already in your notes as #${number}.`);
      }
    }
    return lines.length === 0 ? undefined : lines.join("\n");
  }

  /**
   * One reply per turn: a response's words are its message only when it is an answer, the one that calls no command and that no check sent back. A reply a
   * check sent back that stands as the answer (`stands`) is the answer the person already has. Any other response's words are progress, shown while its
   * commands run (`ReplyWriter.end`); the run is then told that line is gone, in place of being told the person has read it.
   */
  async #write(given: string, finished: boolean, answers: boolean, owes: readonly string[], cut?: string, tail?: string, failure = false): Promise<void> {
    const sentBack = this.#promised !== undefined;
    // A reply that was taken back shows the step line until the send-back step's reply begins; a gated reply's cut end (an optional offer) is not committed.
    const line = this.#takenBack ? TAKEN_BACK_LABEL : undefined;
    this.#takenBack = false;
    const progress = await this.#endWriting(given, finished, owes, {
      answer: answers && finished && !sentBack,
      calls: !answers,
      ...(line === undefined ? {} : { line }),
      ...(cut === undefined ? {} : { cut }),
      ...(tail === undefined ? {} : { tail }),
      ...(failure ? { noSources: true as const } : {}),
    });
    this.#promiseHeld = sentBack && progress;
    this.#holdWords(given, { progress, finished, answers, sentBack });
    // Only words the person has: progress they never kept is not what a claim check or the hand-off reads as the run's reply (`#handsOff`).
    if (!progress && given.trim() !== "") {
      this.#lastText = given;
    }
    if (!finished) {
      return;
    }
    if (progress) {
      this.#progressGone ||= !answers && given.trim() !== "";
    } else {
      this.#tell(given);
    }
    if (answers && given.trim() !== "") {
      this.#answerText = given;
    }
  }

  /**
   * Ends what the writer has of a response or a line (`ReplyWriter.end`). The messages committed since the last end are an answer's (`#replies`) when what ended came whole and
   * called no command (`calls`): told by how it was written, never by its words. Counted when the end throws too, as what was committed before the throw reached the person.
   */
  async #endWriting(...end: Parameters<ReplyWriter["end"]>): Promise<boolean> {
    const [, finished, , how] = end;
    try {
      return await this.#writer.end(...end);
    } finally {
      if (finished && how?.calls !== true) {
        this.#replies += this.#committed - this.#endedAt;
      }
      this.#endedAt = this.#committed;
    }
  }

  /** The result's and the saved state's `replies`: present only when there are some. */
  #repliesMember(): Pick<AgentRunResult, "replies"> {
    return this.#replies > 0 ? { replies: this.#replies } : {};
  }

  /** Keeps the words a response showed only as progress, for the places that make them the one message if nothing after them says more (`#sentBackWords`, `#sayHeld`). */
  #holdWords(given: string, how: { readonly progress: boolean; readonly finished: boolean; readonly answers: boolean; readonly sentBack: boolean }): void {
    const words = given.trim() !== "";
    if (how.progress && how.finished && !how.answers && words) {
      this.#progressWords = given;
    } else if (how.answers && words) {
      this.#progressWords = "";
    }
    if (how.sentBack && how.progress && how.finished && words) {
      this.#sentBackWords = given.slice(0, MAX_HELD_WORDS);
    }
  }

  /** What the transcript the model is shown says about the words it writes (`transcriptKnown`): its earlier turns' calls, and what every tool result held. */
  #known(): Known {
    return transcriptKnown([...this.#history, ...this.#messages], this.#book);
  }

  /**
   * What of a reply's words the person may get, and whether it typed a command. A command typed as text, or the model's own call markup, is no message: the
   * person never gets it, and it answers and promises nothing. The model layer cuts the command out of the words it hands over and says so in the stop
   * reason (`lostActionOf`); a host that does not leaves it in the words. Where a reply that says nothing is no message, it is as if it had no text.
   * `final`: the reply answers, and it came whole.
   */
  #wordsOf(message: AssistantMessage, final: boolean): { readonly text: string; readonly typed: boolean } {
    const raw = this.#textOf(message);
    const { text: written, typed } = withoutTypedCommands(withoutMarkup(raw), this.#book, this.#known());
    const cut = lostActionOf(message.rawStopReason);
    // the reply's action is lost still: a command typed as text or call markup, which ran nothing, and the model was asked (or could not be) and made no call
    const lostStill = typed > 0 || withoutMarkup(raw) !== raw || cut !== undefined;
    // a reply the model was asked again for, that came with nothing to say and no call, ends in the plain word too: the ask took the person's action, and silence is no answer
    const lost = lostStill || askedAgain(message.rawStopReason);
    // a check of the run's own lost nothing of the person's: its step says nothing, the plain word included
    if (lostStill && this.#canCall() && !this.#silent) {
      this.#lostAt = this.#toolCalls;
    }
    return { text: this.#wordsAfterLost(lost && !this.#silent, written, final), typed: typed > 0 || cut === "typed" };
  }

  /** The words of a model reply that the person may get: its text, free of en and em dashes where the run asks (`AgentRunOptions.plainDashes`). */
  #textOf(message: AssistantMessage): string {
    const text = textOf(message);
    return withoutRunIds(plainDashes(text, { en: true }));
  }

  /** Whether a run's reply can make a call: not a run with no tool. */
  #canCall(): boolean {
    return this.#options.tool !== undefined && this.#phase === "main";
  }

  /**
   * A reply that lost its action and has nothing to say beside it: the person gets a plain word instead of silence, even after a promise the nudge sent the run back
   * for (the promise stands kept by nothing). `final`: the reply answers, and it came whole.
   */
  #wordsAfterLost(lost: boolean, text: string, final: boolean): string {
    return lost && this.#canCall() && final && text.trim() === "" && !this.#lostNothing("") && this.#options.noPersonLine?.() !== true && !this.#askedNoAct()
      ? this.#lostLine()
      : text;
  }

  /** Whether the turn only asked (`AgentRunOptions.askOnly`) and the run ran no act command: a run that did act, a failed booking included, still owes "That isn't done". */
  #askedNoAct(): boolean {
    return this.#options.askOnly?.() === true && !actedIn(this.#sinceInput());
  }

  /**
   * The plain word for a lost action: "That isn't done" (`LOST_ACTION_FALLBACK`), or, for a turn whose intake plan steered a task that is going (`AgentRunOptions.steeredLine`), the plan's
   * own first line, since the job went to that task and nothing the person asked for is lost.
   */
  #lostLine(): string {
    return this.#signedLine() ?? this.#options.steeredLine?.() ?? LOST_ACTION_FALLBACK;
  }

  /**
   * What a run that read the outcome of a signed routine card says when its own reply was lost: the routine is kept, so "That isn't done" is false, and code says it is set and
   * when it next runs, from the outcome's own words (`routineOutcomeText`). Undefined when the run read no signed outcome.
   */
  #signedLine(): string | undefined {
    // A chat turn's only (`claimsActsOnly`); a task keeps the plain word.
    if (this.#options.claimsActsOnly !== true) {
      return undefined;
    }
    const since = this.#sinceInput();
    const at = since.findLastIndex((message) => message.role === "toolResult" && message.toolCallId.startsWith(OUTCOME_ID) && !message.isError);
    const outcome = since[at];
    // A command after the outcome that failed or was refused is a different lost action: the plain word stands for it.
    const later = since.slice(at + 1).some((message) => message.role === "toolResult" && (message.isError || refusedBy(message)));
    const text = outcome?.role === "toolResult" ? outcome.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
    return text.startsWith("signed: ") && !later ? signedRoutineLine(text) : undefined;
  }

  /** Whether the run is for a turn whose plan steered a task (`AgentRunOptions.steeredLine`) and it has already said something: no line follows it, which would be a second message for the ask. */
  #steeredSaid(given: string): boolean {
    return this.#options.steeredLine?.() !== undefined && (this.#committed > this.#committedAtInput || given.trim() !== "");
  }

  /**
   * Whether a reply's lost call took nothing the person is owed, so the plain word that it is not done would be false. The run already did something for their
   * message, a card it opened for their tap included: the action was not lost (the 2026-11-10 bench: a test send's card waited while they read "That isn't done").
   * Or the words they have (`given`) stand on a command's result and promise nothing more: a status answer that gave the whole result, then lost a call it did
   * not need. Words that promise or claim work ("On it.", "Done."), or that rest on no result ("It's noon."), still get the plain word.
   */
  #lostNothing(given: string): boolean {
    const results = this.#sinceInput().filter(
      (message): message is ToolResultMessage => message.role === "toolResult" && !message.toolCallId.startsWith(OUTCOME_ID),
    );
    if (results.some(didAct)) {
      return true;
    }
    const read = results.some((result) => !result.isError && !readsManual(result) && actionOf(result) !== "");
    return read && answersAlone(given);
  }

  /** The person's action was lost and nothing ran since: whatever words they have ("On it."), they read plainly that it is not done, as a message of its own. */
  async #sayUndone(final: boolean, given: string): Promise<void> {
    const line = this.#lostLine();
    if (this.#options.noPersonLine?.() !== true && !this.#askedNoAct() && this.#undone(final, given) && !given.includes(line) && !this.#steeredSaid(given)) {
      await this.#endWriting(line, true);
      this.#tell(line);
    }
    await this.#sayUnfinished(final);
  }

  /**
   * A run that ends having committed nothing, though a reply was held as progress, says it: the reply a check sent back (the check ended with nothing more, or a reply cut off), or, where it reacted, the words its last response wrote beside its commands. No later response put them anywhere else.
   */
  async #sayHeld(): Promise<void> {
    const words = this.#heldWords();
    if (words.trim() === "") {
      return;
    }
    this.#sentBackWords = "";
    this.#progressWords = "";
    this.#stood = false;
    await this.#endWriting(words, true, [], { answer: true });
    this.#tell(words);
    this.#answered = true;
  }

  /** What `#sayHeld` says: none when the run committed something, is not over, or kept nothing. */
  #heldWords(): string {
    if (this.#committed > this.#committedAtInput || this.#stopped || this.#failed || this.#yielded || this.#paused) {
      return "";
    }
    if (this.#sentBackWords.trim() !== "") {
      return this.#sentBackWords;
    }
    return this.#reacted() ? this.#progressWords : "";
  }

  /** The run ends on a page it began in pieces and could not finish (it was sent back for it): the person reads plainly that it stops partway. */
  async #sayUnfinished(final: boolean): Promise<void> {
    if (final && this.#promised === undefined && this.#unfinishedPage() !== undefined) {
      await this.#endWriting(UNFINISHED_PAGE_SAID, true);
      this.#tell(UNFINISHED_PAGE_SAID);
    }
  }

  /**
   * Whether the person's action is lost for good in the reply that just ended: a reply lost it (`lostStill`) and no command has run since, and this reply answers
   * and sends nothing back, so nothing is on its way to do it. Words that came first (a reply's "On it.") do not stand for it: the person reads that it is not done.
   */
  #undone(final: boolean, given: string): boolean {
    return final && this.#promised === undefined && this.#lostAt !== undefined && this.#toolCalls === this.#lostAt && !this.#lostNothing(given);
  }

  /** Tells the host of a reply that typed commands as text, or that wrapped up saying it does something now. */
  #report(text: string, typed: boolean, nudged: boolean): void {
    if (typed) {
      this.#options.onTypedCommand?.({ step: this.#steps, nudged });
    }
    if (this.#phase === "wrap_up" && this.#handOffNote === undefined && announcesWork(text)) {
      this.#options.onWrapClaim?.({ step: this.#steps, toolCalls: this.#toolCalls });
    }
  }

  /**
   * What of a finished model reply the person gets, and whether it answered them. A background run's working-out stays with it. A reply
   * that only promises an action gets one nudge: the run is called again with a note instead of ending on the promise, and a background
   * run holds the promise back until it's known to be its answer.
   */
  async #spoken(text: string, answers: boolean, finished: boolean, message: AssistantMessage): Promise<string> {
    // Asked at once, beside the claim check that is the long pole of a lab reply; a reply sent back instead never uses the answer (`offer.stop`).
    const offer = this.#offerEndStart(text, answers, finished, message);
    try {
      return await this.#spokenAs(text, answers, finished, message, offer);
    } finally {
      offer?.stop();
    }
  }

  async #spokenAs(text: string, answers: boolean, finished: boolean, message: AssistantMessage, offer: OfferEndCall | undefined): Promise<string> {
    const quiet = this.#options.speaks === "answers";
    const promised = this.#promised;
    this.#promised = undefined;
    const nudge = this.#nudgeFor(text, answers, finished) ?? this.#factsNudgeFor(text, answers, message);
    if (nudge !== undefined) {
      return this.#sentBack(nudge, text, quiet);
    }
    if (this.#settlesOnStood(text, promised !== undefined, answers, finished)) {
      return "";
    }
    // Nothing more after the nudge: the reply before it stood as the answer, unless the claim check sent it back (its claim is not backed, so a plain word stands in its place).
    if (promised !== undefined && answers && finished && text.trim() === "") {
      this.#answered = promised.trim() !== "";
      this.#standable = undefined;
      return this.#closing(this.#heldAnswer(promised, text, quiet), offer, answers, finished, message);
    }
    // A run that told them something, then was told a worker has the job or to go back to its own, may end with no words: what it said stands.
    const handedOn = (this.#toldStarted || this.#toldBackToJob) && this.#committed > 0;
    // The reply stands: a trailing optional offer is cut from it here, once, so everything downstream (frames, the message, the claim ledger, chips) reads the same words.
    const stands = await this.#closing(this.#closingText(text, answers), offer, answers, finished, message);
    this.#answered = finished && answers && (stands.trim() !== "" || handedOn || this.#askedCard());
    this.#standable = this.#standableAnswer(stands, quiet);
    return quiet && !answers ? "" : stands;
  }

  /** A nudge sends the reply back. When the claim check said its streamed words are not backed, they are taken back first, before anything of them is committed (`ReplyWriter.takeBack`). */
  #sentBack(nudge: Nudge, text: string, quiet: boolean): string {
    if (nudge === this.#factsNudge && this.#gatedNow) {
      this.#writer.takeBack();
      this.#takenBack = true;
    }
    return this.#sendBackWords(nudge, text, quiet);
  }

  /**
   * Starts the offer-end call (`AgentRunOptions.offerEnd`) for a reply that may end on an optional offer, or nothing. Every condition holds or the reply is never touched, and
   * each stands alone (agent-run-offer-end.test.ts holds each to a test): the host wired the call (`offerEnd`, the only lab gate); the reply came whole with nothing streamed
   * (`#wholeNow`) or streamed gated, its last short paragraph held back until the reply ended (`#gatedNow`, `ReplyWriterOptions.holdsOffer`); it is a main or wrap-up phase reply
   * that answers and stopped on its own; a command did something since the person's latest message (a ledger line does not count); the last command that did or was refused
   * since then went through; no card since then; and its last paragraph ends in a question (`trailingQuestions`) with words before it.
   */
  #offerEndStart(text: string, answers: boolean, finished: boolean, message: AssistantMessage): OfferEndCall | undefined {
    const ask = this.#options.offerEnd;
    if (ask === undefined || !answers || !finished || message.stopReason !== "stop" || !(this.#wholeNow || this.#gatedNow) || !this.#offerEndOpen()) {
      return undefined;
    }
    const sinceInput = this.#sinceInput();
    const did = this.#startedActions(sinceInput).filter((action) => !action.startsWith("ledger "));
    const found = trailingQuestions(text);
    if (found === undefined) {
      return undefined;
    }
    const asked = this.#messages.flatMap((each) => {
      const input = this.#held.get(each);
      // The person's own words when the input holds them, else what the input says (a task's mail), never a card's outcome.
      const words = [input?.own, input?.kind === "outcome" ? undefined : input?.text].find((said) => said !== undefined && said.trim() !== "");
      return words === undefined ? [] : [words];
    });
    const request: OfferEndAsk = { asked: asked.slice(-3), did, reply: found.head, end: found.end };
    const controller = new AbortController();
    const unlisten = this.#onStop(() => controller.abort());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, OFFER_END_ASK_MS);
    });
    const answer = Promise.race([ask(request, controller.signal).catch(() => false), late]);
    return {
      head: found.head,
      text,
      answer,
      stop: () => {
        controller.abort();
        clearTimeout(timer);
        unlisten();
      },
    };
  }

  /**
   * The conditions of an offer-end call that hold before a reply is written, so a gated reply can hold its last paragraph back for it: the host wired the call, the run is not
   * over, a command did something since the person's latest message, the last that did or was refused went through, and no card was opened since.
   */
  #offerEndOpen(): boolean {
    if (this.#options.offerEnd === undefined || this.#phase === "closed") {
      return false;
    }
    const sinceInput = this.#sinceInput();
    const did = this.#startedActions(sinceInput).filter((action) => !action.startsWith("ledger "));
    return did.length > 0 && !sinceInput.some((each) => each.role === "toolResult" && isCard(each)) && !this.#askedCard() && this.#lastActWent(sinceInput);
  }

  /**
   * The one place a model-written closing reply is decided (`#spokenAs`, both exits that commit model words): `words` without a trailing optional offer, or as they are. The call
   * `offer` was started early, beside the claim check, for the reply as the model wrote it; when other words stand (the reply the claim check sent back, answered with nothing, so
   * the promised one stands) a fresh call is made on them, under the same deadline. Any no, throw or late answer leaves the words unchanged.
   */
  async #closing(words: string, offer: OfferEndCall | undefined, answers: boolean, finished: boolean, message: AssistantMessage): Promise<string> {
    if (offer?.text === words) {
      return this.#withoutOffer(words, offer);
    }
    const fresh = words.trim() === "" ? undefined : this.#offerEndStart(words, answers, finished, message);
    if (fresh === undefined) {
      return words;
    }
    try {
      return await this.#withoutOffer(words, fresh);
    } finally {
      fresh.stop();
    }
  }

  /** The last command since the person's latest message that did something or was refused went through: not a refusal and not an error, so the person has nothing left to hear of. A card is no such command (`isCard`): it is the card gate's; with none, there is nothing to veto (the act gate's). */
  #lastActWent(since: readonly AgentMessage[]): boolean {
    const last = since.findLast(
      (each): each is ToolResultMessage =>
        each.role === "toolResult" &&
        !each.toolCallId.startsWith(OUTCOME_ID) &&
        !actionOf(each).startsWith("ledger ") &&
        actionOf(each) !== "chat react" &&
        !readsManual(each) &&
        !isCard(each) &&
        (didAct(each) || refusedBy(each) || touchedBy(each)),
    );
    return last === undefined || (didAct(last) && !last.isError);
  }

  /** `text` without the questions the call found optional, or as it is: only a yes from a run still going, to an exact suffix of the reply. */
  async #withoutOffer(text: string, offer: OfferEndCall): Promise<string> {
    const optional = await offer.answer;
    if (optional !== true || this.#stopped || this.#yielded || text !== offer.text || !text.startsWith(offer.head) || offer.head.trim() === "") {
      return text;
    }
    return offer.head.trimEnd();
  }

  /** The run set a reaction on the person's message (`sylo chat react`). */
  #reacted(): boolean {
    return this.#sinceInput().some((message) => message.role === "toolResult" && !message.isError && actionOf(message) === "chat react");
  }

  /** What goes with a closing reply besides its words: the Connect card of each app a command found not connected (client protocol, rule 291), written by code, and the offer's tail. Neither goes with code's failure outcome, a reply sent back with a nudge, or a run that speaks only its answers. */
  #closingExtras(
    failure: string | undefined,
    reply: { readonly answers: boolean; readonly finished: boolean },
    message: AssistantMessage,
    given: string,
  ): { readonly owes: readonly string[]; readonly tail: string | undefined } {
    if (failure !== undefined) {
      return { owes: [], tail: undefined };
    }
    const { answers, finished } = reply;
    const owes = answers && finished && this.#promised === undefined && this.#options.speaks !== "answers" ? this.#manuals.owed() : [];
    return { owes, tail: this.#offerTail(answers, finished, message, given) };
  }

  /** Code's failure sentences for the reply that closes a turn that ended on a failed browser or Mac command (`AgentRunOptions.failureLine`); undefined for any other reply. */
  #failureSaid(closes: boolean, message: AssistantMessage): string | undefined {
    return this.#failedNow !== undefined && closes && message.stopReason === "stop" ? this.#options.failureLine?.(this.#failedNow) : undefined;
  }

  /** The class a turn's failure is told by (`AgentRunOptions.failureLine`): its browser or Mac commands since the person's latest input, read as `failureOf` does. */
  #failureOf(): BlockerClass | undefined {
    if (this.#options.failureLine === undefined) {
      return undefined;
    }
    return failureOf(commandsOf(this.#sinceInput()));
  }

  /** What the run has read and done since the person's latest message it took: an earlier message's card or reaction is not the answer to this one. */
  #sinceInput(): AgentMessage[] {
    return this.#messages.slice(this.#messages.findLastIndex((message) => message.role === "user") + 1);
  }

  /** The run opened a card of choices for the person (`sylo chat ask`): the card is the question, so a reply with no words after it is the turn's answer. */
  #askedCard(): boolean {
    return this.#sinceInput().some((message) => message.role === "toolResult" && !message.isError && actionOf(message) === "chat ask");
  }

  /** The words that stand when the reply after a nudge says nothing: the reply before it, a quiet run's held words, unless it is the one the claim check sent back (`CLAIM_UNSAID`). */
  #heldAnswer(promised: string, text: string, quiet: boolean): string {
    const held = this.#promiseHeld;
    this.#promiseHeld = false;
    // The rewrite the facts check asked for said nothing: the reply it replaced stands.
    if (this.#factsNudge !== undefined && promised === this.#factsHeld) {
      return this.#closingText(promised, true);
    }
    return quiet || held ? promised : text;
  }

  /** What an answer with words stands on, for the check of who asked; none for an answer without words, a nudged one, or a quiet run's. */
  #standableAnswer(text: string, quiet: boolean): StandableReply | undefined {
    const said = text;
    const stands = this.#answered && said.trim() !== "" && (this.#phase === "main" || this.#handOffNote !== undefined) && !this.#wasNudged && !quiet;
    return stands ? this.#standing(said) : undefined;
  }

  /** Notes words the person now has from this turn, for the note the next call after commands carries. Only the latest few are ever told. */
  #tell(words: string): void {
    if (words.trim() === "") {
      return;
    }
    this.#told.push(quoted(words, TOLD_QUOTE_MAX));
    this.#told.splice(0, this.#told.length - MAX_TOLD);
  }

  /**
   * The run is sent back with `nudge`: the words of the reply the person has, which are none for a background run and none for a lost call's plain word when the page
   * is what sent the run back (the call is being made again).
   */
  #sendBackWords(nudge: Nudge, text: string, quiet: boolean): string {
    const page = nudge === this.#pageNudge;
    const said = page && text === this.#lostLine() ? "" : text;
    // A page's step is no check of the reply's words: it does not hold the run to reads.
    // The step a facts check earns is no check of the reply's words either, so it neither holds the run to reads nor bars the claim check from reading what it writes.
    this.#sendBack(nudge, said, quiet, !page && nudge !== this.#factsNudge);
    // A turn's reply the claim check or the facts check sent back was held: the person has not read it, and does not.
    return quiet || nudge === this.#factsNudge ? "" : said;
  }

  /** The run is called again with `nudge` instead of ending on `text`, which the person has unless the run is a background one's, held back. */
  #sendBack(nudge: Nudge, text: string, quiet: boolean, provoke = true): void {
    this.#nudge = nudge.note;
    if (provoke) {
      this.#wasNudged = true;
    }
    this.#promised = text;
    this.#stood = (nudge.stands || nudge.silent === true) && !quiet;
    this.#silent = nudge.silent === true;
    this.#answered = false;
    this.#standable = undefined;
  }

  /** The tier of a Slack turn, when the host places them (`AgentRunOptions.slackTier`); none otherwise, and the tool's calls are as ever. */
  #slackBar(options: AgentRunOptions<C>): SlackBar | undefined {
    const tier = options.slackTier;
    return tier === undefined ? undefined : { tier };
  }

  /** The note a nudge sends a reply back with, when the reply earns one: a plain answer, in the main phase, and the run's only nudge. */
  #nudgeFor(text: string, answers: boolean, finished: boolean): Nudge | undefined {
    // A page left unfinished is sent back first: it is a fact of the run's own commands, not of the reply's words, so nothing is held back for it (`#sendBack`).
    const page = this.#pageSendBack(answers, finished);
    if (page !== undefined) {
      return page;
    }
    const canNudge = answers && finished && this.#phase === "main" && !this.#wasNudged && this.#steps < this.#maxSteps();
    const nudge = canNudge
      ? this.#options.nudge?.(text, this.#toolCalls, this.#actionsDone(), this.#acted(), {
          started: this.#started(),
          ran: this.#ran(),
          refused: this.#refused(),
          failed: this.#errored(),
        })
      : undefined;
    return typeof nudge === "string" ? { note: nudge, stands: false } : nudge;
  }

  /**
   * The facts check of a held lab reply (`replyFacts`), before the claim check and with its own send-back: a reply that says a send that went did not, that says a save failed
   * when none did, or that misses a must-say, is sent back once with a note, and the rewrite is read by the claim check as any reply. The same conditions as the claim check's
   * for a step to be left; a reply the host gives no facts for, or that holds nothing, is not asked.
   */
  #factsNudgeFor(text: string, answers: boolean, message: AssistantMessage): Nudge | undefined {
    const facts = this.#options.replyFacts?.();
    if (
      facts === undefined ||
      this.#factsHeld !== undefined ||
      !answers ||
      message.stopReason !== "stop" ||
      text.trim() === "" ||
      this.#phase !== "main" ||
      this.#stopped ||
      this.#steps >= this.#maxSteps() ||
      this.#overCeiling() ||
      this.#overCalls()
    ) {
      return undefined;
    }
    const sent = [...(facts.sent ?? []), ...this.#sessionSends()];
    const missing = mustSayMissing(text, facts.mustSay ?? []);
    const denied = sent.length > 0 && deniesSend(text);
    const forgot = deniesMemory(text) && !this.#memoryRefused(facts);
    if (!denied && !forgot && missing.length === 0) {
      return undefined;
    }
    this.#factsHeld = text;
    this.#factsNudge = {
      note: [denied ? FACTS_NOTE : "", forgot ? MEMORY_NOTE : "", missing.length === 0 ? "" : mustSayNote(missing)].filter((part) => part !== "").join(" "),
      stands: false,
    };
    return this.#factsNudge;
  }

  /** Code refused a note write this turn (the plan's, or one of the run's), or a note was removed: the only cases a reply may say a save failed. */
  #memoryRefused(facts: { readonly memoryRefused?: boolean | undefined }): boolean {
    return (
      facts.memoryRefused === true ||
      this.#ledgerEntries(false).some((entry) => /^(?:refused: sylo note |done: sylo note (?:remove|forget|delete))/u.test(entry.line))
    );
  }

  /** The sessions this run typed into that answered ok, one word each: the commands that type are `remote send` and `task steer`. */
  #sessionSends(): string[] {
    return this.#messages.flatMap((message) => (message.role === "toolResult" && !message.isError && SENDS.has(actionOf(message)) ? ["a session"] : []));
  }

  /** The closing reply `text` as it stands: with a month no source gave, or a save failure code never had, taken out of it. */
  #closingText(text: string, answers: boolean): string {
    const facts = this.#options.replyFacts?.();
    // Lab only (`replyFacts`): a month the turn's sources never gave is cut from a date in the reply, in place, so the day stands as written.
    if (!answers || facts === undefined) {
      return text;
    }
    const dated = withoutInventedMonth(text, `${this.#givenText()}\n${facts.sources ?? ""}`);
    // A rewrite that still says a save failed, with no refusal of code's behind it, loses those sentences; left with none, code's own line this turn stands, else a plain one.
    const cut = deniesMemory(dated) && !this.#memoryRefused(facts) ? withoutMemoryDenial(dated) || (this.#committed > 0 ? "" : MEMORY_FALLBACK) : dated;
    this.#monthCut = cut !== text;
    return cut;
  }

  /**
   * What the person and the tools gave this turn: their own words (not the lines the host and the model added after them: the intake ack, the packet, hints), and every result
   * (mail, documents, notes); never the model's own earlier replies. A message with no own words (an imported one, a tap) is read whole, as it is a source.
   */
  #givenText(): string {
    const earlier = this.#history.filter((message) => message.role === "user");
    const results = this.#history.filter((message) => message.role === "toolResult");
    const mine = this.#messages.map((message) => {
      const own = message.role === "user" ? this.#held.get(message)?.own : undefined;
      return own === undefined ? message : userContent(own, { lines: [], pictures: [] }, message.timestamp);
    });
    return [...earlier, ...results, ...mine]
      .flatMap((message) => (message.role === "user" || message.role === "toolResult" ? [message.content] : []))
      .map((content) => (typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join(" ")))
      .join("\n");
  }

  /**
   * Whether the reply the model call that is starting is held to the one-reply rule: a chat turn's (`claimsActsOnly`) reply is streamed as it is written with only its commit
   * waiting, whether or not a check reads it (`#holdOf`).
   */
  #holdsClaim(): boolean {
    return (
      this.#options.claimsActsOnly === true &&
      this.#options.speaks !== "answers" &&
      this.#phase === "main" &&
      !this.#wasNudged &&
      !this.#stopped &&
      this.#steps < this.#maxSteps() &&
      !this.#overCeiling()
    );
  }

  /**
   * How a chat turn's reply is held for the claim check, decided as it starts and failing closed. `whole`: nothing of it shows until the check has ruled (where the target
   * cannot take back what it streamed). `gated`: every reply streams as it is written and the check reads it once it is written; only its commit waits for the check, and a yes
   * takes the streamed words back (`ReplyWriter.takeBack`) before the one send-back step answers in the same message.
   */
  #holdOf(): "whole" | "gated" {
    return this.#writer.takesBack() ? "gated" : "whole";
  }

  /** The run has a command in its ledger that changed something or was refused. */
  #hasLedger(): boolean {
    return this.#ledgerEntries(false).length > 0;
  }

  /**
   * The note that sends a reply that would end the run back to finish the page it began in pieces (`unfinishedPage`): its next piece was lost or never written. Whatever
   * other check sent the run back, and only while the run has the steps for it.
   */
  #pageSendBack(answers: boolean, finished: boolean): Nudge | undefined {
    if (!answers || !finished || this.#phase !== "main" || this.#steps >= this.#maxSteps()) {
      return undefined;
    }
    const id = this.#unfinishedPage();
    if (id === undefined) {
      return undefined;
    }
    this.#pageSent += 1;
    this.#pageNudge = { note: unfinishedPageNote(id), stands: false };
    return this.#pageNudge;
  }

  /**
   * Whether a reply ends the check a nudge sent a reply back for. The check ran commands and, once their results were in, the reply added
   * nothing to what the person has: their reply stands as the answer. A reply that says something ends the check too, being what the person
   * reads next; what a check's reply says before its commands is dropped, so it speaks for nothing and the reply it checks still stands.
   */
  #settlesOnStood(text: string, nudgeReply: boolean, answers: boolean, finished: boolean): boolean {
    if (this.#stood && !nudgeReply && answers && finished && text.trim() === "") {
      this.#stood = false;
      // The reply the check let stand is the answer only if it was kept (`#sayHeldReply` commits it): with none, nothing was said and the turn is not answered.
      this.#answered = this.#committed > this.#committedAtInput || this.#sentBackWords !== "" || this.#askedCard();
      this.#standable = undefined;
      return true;
    }
    if (answers && finished) {
      this.#stood = false;
    }
    return false;
  }

  /** A reply that stands as the answer, with what the run did that backs a promise in it. */
  #standing(text: string, latest: readonly ToolResultMessage[] = []): StandableReply {
    return { text, acted: this.#acted(), outcomes: this.#outcomes(), helpers: this.#helpers(latest) };
  }

  /** How many helpers the run started, counted from its own messages and the `latest` step's results, which it may not hold yet. */
  #helpers(latest: readonly ToolResultMessage[]): number {
    const { handOff } = this.#options;
    return handOff === undefined ? 0 : this.#startsSoFar(handOff.isStart, latest);
  }

  /**
   * How many commands that `isStart` names went through in the run's whole record: its saved messages (so a start in a step the run left by
   * any exit, a yielded slice or a restart included, still counts) and the `latest` step's results, which it may not hold yet.
   */
  #startsSoFar(isStart: (command: string) => boolean, latest: readonly ToolResultMessage[]): number {
    const commands = new Map(
      this.#messages.flatMap((message) =>
        message.role === "assistant"
          ? message.content.flatMap((part) => (part.type === "toolCall" ? [[part.id, commandOfCall(part.arguments) ?? ""] as const] : []))
          : [],
      ),
    );
    const results = new Map<string, ToolResultMessage>();
    for (const message of [...this.#messages, ...latest]) {
      if (message.role === "toolResult") {
        results.set(message.toolCallId, message);
      }
    }
    return [...results.values()].filter((result) => didAct(result) && !result.isError && isStart(commands.get(result.toolCallId) ?? "")).length;
  }

  /** The model read an input or a note: it's saved, and an input leaves its caller's keeping. */
  async #took(message: Extract<AgentMessage, { role: "user" | "system" | "toolResult" }>): Promise<void> {
    this.#messages.push(message);
    const held = this.#held.get(message);
    if (held !== undefined) {
      this.#taken.push(held.seq);
      if (message.role === "user") {
        // A new message from the person starts what is to be answered next: what they were told before it is not what its answer stands on.
        this.#stood = false;
        this.#silent = false;
        this.#sentBackWords = "";
        this.#progressWords = "";
        this.#committedAtInput = this.#committed;
        this.#told.length = 0;
      }
    }
    // Saved before it leaves the queue, so a restart in between finds it in one place or both, never neither.
    await this.#save();
    if (held !== undefined) {
      await this.#options.onTaken?.(held);
    }
  }

  /** A model reply's commands have all run: their results are saved with the step, and the ledger starts over for the next. */
  async #stepEnded(results: readonly ToolResultMessage[]): Promise<void> {
    if (this.#cutOff) {
      return;
    }
    this.#toolCallsBefore = undefined;
    // The commands are done: the progress line their response wrote is done with them.
    this.#writer.endProgress();
    if (results.length === 0 && this.#ledger.size === 0) {
      return;
    }
    this.#messages.push(...results);
    this.#ledger.clear();
    await this.#save();
  }

  #count(usage: AssistantMessage["usage"]): void {
    const total = this.#usage;
    this.#usage = {
      input: total.input + usage.input,
      output: total.output + usage.output,
      cacheRead: total.cacheRead + usage.cacheRead,
      cacheWrite: total.cacheWrite + usage.cacheWrite,
      costUsd: total.costUsd + usage.cost.total,
    };
    // A reply that reported tokens but no cost is not free to the run's cap: a model that never prices its calls would otherwise run to no end of spend.
    const tokens = usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
    if (!(usage.cost.total > 0) && tokens > 0) {
      this.#unpricedUsd += unpricedUsd(usage.input + usage.cacheRead + usage.cacheWrite, usage.output);
    }
  }

  /** What the run has spent toward `maxCostUsd`: what it was charged, and its unpriced replies at the dear rates. */
  #capUsd(): number {
    return this.#usage.costUsd + this.#unpricedUsd;
  }

  /** What the commands spent outside the model's replies (a search's fee) joins the run's cost. */
  #absorbSpend(): void {
    const spent = this.#options.tool?.spend?.take() ?? 0;
    if (spent > 0) {
      this.#usage = { ...this.#usage, costUsd: this.#usage.costUsd + spent };
    }
  }

  /** The run has run its commands' most (`maxToolCalls`). */
  #overCalls(): boolean {
    const { maxToolCalls } = this.#options.limits;
    return maxToolCalls !== undefined && this.#toolCalls >= maxToolCalls;
  }

  #overCeiling(): boolean {
    this.#absorbSpend();
    return this.#capUsd() > (this.#options.limits.maxCostUsd ?? Number.POSITIVE_INFINITY);
  }

  async #beforeToolCall(): Promise<BeforeToolCallResult | undefined> {
    if (this.#phase !== "main" || this.#overCeiling() || this.#overCalls()) {
      return { block: true, reason: NO_MORE_COMMANDS, terminate: true };
    }
    const { maxToolCallsPerStep } = this.#options.limits;
    if (maxToolCallsPerStep !== undefined && this.#stepToolCalls >= maxToolCallsPerStep) {
      return { block: true, reason: `error limit_reached: One reply runs at most ${maxToolCallsPerStep} commands; run the rest next.` };
    }
    this.#stepToolCalls += 1;
    this.#toolCalls += 1;
    return undefined;
  }

  // Called after each model reply and the commands it ran, before pi looks for steering or calls the model again.
  #finishTurn(turn: AgentTurnContext): AgentTurnDecision | undefined {
    const decision = this.#letGo.has(turn.message) ? this.#afterLetGo() : this.#decide(turn);
    this.#ending ||= decision === END;
    if (decision !== END && turn.toolResults.length > 0) {
      this.#noteTold();
    }
    if (decision !== END) {
      this.#noteWork();
    }
    return decision;
  }

  /** Whether the run ends at a step's results: its host says so or it handed its work to helpers. */
  #endsAtResults(assistant: AgentMessage | undefined, results: readonly ToolResultMessage[]): boolean {
    return this.#options.settled?.() === true || this.#handsOff(assistant, results);
  }

  #decide(turn: AgentTurnContext): AgentTurnDecision | undefined {
    // pi would call the model again after a command that finished despite a stop; the stopped call would end at once, but it isn't made.
    if (this.#phase !== "main" || this.#stopped || this.#yielded) {
      return END;
    }
    if (turn.toolResults.length > 0 && this.#options.pause?.() === true) {
      this.#paused = true;
      return END;
    }
    if (turn.toolResults.length > 0 && this.#endsAtResults(turn.message, turn.toolResults)) {
      return END;
    }
    if (this.#overCeiling()) {
      this.#capped = "cost";
      return END;
    }
    if (this.#nudge !== undefined) {
      this.#agent.steer({ role: "system", content: this.#nudge, timestamp: Date.now() });
      this.#nudge = undefined;
      return undefined;
    }
    // A reply that ran no commands answered the person. Messages that came while it was written are a new exchange: they wait for the next
    // run, with its own steps and ceiling, rather than this one calling the model again.
    if (turn.toolResults.length === 0) {
      return this.#endOrBackToJob();
    }
    this.#committedBeforeReply = this.#committed;
    if (this.#endsForRoom()) {
      return END;
    }
    if (this.#sliceSpent()) {
      this.#yielded = true;
      return END;
    }
    return this.#betweenSteps(turn);
  }

  /**
   * Whether the steps end here for want of room: the wrap-up call follows, as it does for its steps, commands or time.
   */
  #endsForRoom(): boolean {
    if (this.#steps >= this.#maxSteps() || this.#options.overTime?.() === true || this.#overAnswerBy() || this.#overCalls()) {
      this.#capped = "steps";
      return true;
    }
    return false;
  }

  /**
   * Where a reply ran no commands: the end, unless it followed a message the person sent while the run worked, which it answered: then the run is
   * told once to go on with what was asked before (`backToJobNote`), within its steps. A run whose job went to a helper has none to go back to.
   */
  #endOrBackToJob(): AgentTurnDecision | undefined {
    const note = this.#options.backToJobNote;
    // Words it wrote beside its commands since the person wrote ("391. Back to the bikes now.") show it went back to its job by itself.
    const wentOn = this.#committedBeforeReply > this.#committedAtSteer;
    const handedOn = this.#toldStarted;
    if (note === undefined || !this.#interjected || wentOn || handedOn || this.#toldBackToJob || this.#steps >= this.#maxSteps()) {
      return END;
    }
    this.#toldBackToJob = true;
    this.#agent.steer({ role: "system", content: note, timestamp: Date.now() });
    return undefined;
  }

  /** At a boundary the run goes on from: it ends going round in circles or looking at the helper that has its job, else it reads the notes due. */
  #betweenSteps(turn: AgentTurnContext): AgentTurnDecision | undefined {
    if (this.#stalled(turn)) {
      // Always the wrap-up call: what it said beside its commands was progress, not an answer to what went wrong.
      this.#capped = "steps";
      return END;
    }
    if (this.#peekedAfterStarted(turn.message)) {
      // Like a hand-off: words already said stand as its answer; a run that said nothing gets the wrap-up call.
      if (this.#committed === 0) {
        this.#capped = "steps";
      } else {
        this.#answered = true;
      }
      return END;
    }
    this.#warnLastStep();
    // A step that started the helper by itself already took the hand-off the wait note would have asked for.
    this.#noteStarted(turn.toolResults);
    this.#noteWaited();
    return undefined;
  }

  /** Gives the waiting note once, at the first boundary at or after its time, whichever slice reaches it. */
  #noteWaited(): void {
    const wait = this.#options.waitNote;
    if (wait === undefined || this.#toldWaited || this.#toldStarted || (this.#options.slice?.now() ?? Date.now()) < wait.at) {
      return;
    }
    this.#toldWaited = true;
    this.#agent.steer({ role: "system", content: wait.note, timestamp: Date.now() });
  }

  /** Whether the run, told its helper has the job, just ran a step of nothing but looks at the helpers (`StartedNote.isPeek`). */
  #peekedAfterStarted(assistant: AgentMessage | undefined): boolean {
    const isPeek = this.#options.startedNote?.isPeek;
    if (isPeek === undefined || !this.#toldStarted || assistant?.role !== "assistant") {
      return false;
    }
    const commands = assistant.content.flatMap((part) => (part.type === "toolCall" ? [commandOfCall(part.arguments) ?? ""] : []));
    return commands.length > 0 && commands.every(isPeek);
  }

  /**
   * Gives the started note once, at the first boundary at or after a start that went through, read from the run's whole record: a step that
   * left by another exit (its slice ended, a restart) is told at the next one, so the wait note never asks it to start a second.
   */
  #noteStarted(results: readonly ToolResultMessage[]): void {
    const started = this.#options.startedNote;
    if (started === undefined || this.#toldStarted || this.#startsSoFar(started.isStart, results) === 0) {
      return;
    }
    this.#toldStarted = true;
    this.#agent.steer({ role: "system", content: this.#startedNoteText(started), timestamp: Date.now() });
  }

  /** The started note the run reads: the wait note's hand-off if it was told that, else the untold one if they've heard nothing, else the plain one. */
  #startedNoteText(started: StartedNote): string {
    if (this.#toldWaited && started.afterWait !== undefined) {
      return started.afterWait;
    }
    return this.#committed === 0 && started.untold !== undefined ? started.untold : started.note;
  }

  /** Whether the run is past `answerBy` with no word written: its next call is the wrap-up. */
  #overAnswerBy(): boolean {
    const by = this.#options.answerBy;
    return by !== undefined && this.#committed === 0 && (this.#options.slice?.now() ?? Date.now()) >= by;
  }

  /** The call with no commands after the run's steps, with the note for why they ended; asked once more when it left the person no words (`#wrapUpUnsaid`). */
  async #wrapUp(): Promise<void> {
    this.#phase = "wrap_up";
    this.#wrappedFor = this.#handOffNote === undefined ? this.#limitKind() : undefined;
    // Messages that came too late for a step that could act on them stay with the caller, for a run that can. The one a call was let go of for is read here:
    // the person was promised an answer to it, and the wrap-up is the only call left to give one.
    const steered = this.#wrapsUpSteered ? this.#agent.peekQueuedMessages() : [];
    this.#agent.clearSteeringQueue();
    const note = this.#wrapUpNote();
    await this.#call(() => this.#agent.prompt([...steered, { role: "system", content: note, timestamp: Date.now() }]));
    if (this.#wrapUpUnsaid()) {
      await this.#call(() => this.#agent.prompt({ role: "system", content: WRAP_UP_UNSAID, timestamp: Date.now() }));
    }
  }

  /**
   * Whether the wrap-up call of a run out of steps left the person no words while its commands gave it something to answer from: it is asked once more. A
   * model that still wants a command writes one (a provider that ignores the bar on calls, or call markup written as words, which is cut), and the turn
   * would end on the notice that it ran out of room with every result in hand. A run whose commands gave nothing, or whose wrap-up names a helper, is not.
   */
  #wrapUpUnsaid(): boolean {
    return (
      this.#options.limits.answersUnsaid === true &&
      this.#phase === "wrap_up" &&
      this.#capped === "steps" &&
      this.#handOffNote === undefined &&
      !this.#answered &&
      !this.#stopped &&
      !this.#failed &&
      this.#ran().size > 0
    );
  }

  /** Whether the limit that ended the run's steps is one the wrap-up call follows: running out of steps, and its ceiling where it asks for one. */
  #cappedToWrapUp(): boolean {
    return this.#capped === "steps" || this.#capped === "cost";
  }

  /** The run's messages and the step that just ended, which is saved only after its boundary. */
  #unsaved(turn: AgentTurnContext): readonly Message[] {
    const saved = new Set<unknown>(this.#messages);
    return [
      ...this.#messages,
      ...(turn.message.role === "assistant" && !saved.has(turn.message) ? [turn.message] : []),
      ...turn.toolResults.filter((result) => !saved.has(result)),
    ];
  }

  /** Whether the run has gone round the same commands with the same results `STALL_END_AT` times (`stallLaps`), read from its messages so a run carried on from a save ends the same. */
  #stalled(turn: AgentTurnContext): boolean {
    const skip = this.#options.stallSkip;
    const reading = stallLaps(stallCallsOf(this.#unsaved(turn)), skip === undefined ? {} : { skip });
    if (reading === undefined) {
      return false;
    }
    this.#options.onStall?.({ ...reading, ended: true });
    return true;
  }

  /**
   * A summary made for this call, or older results cut for it, rebuild the messages on purpose, rarely and far: the call says so, and the cache watch names the
   * break for what it is. A cut is never undone, so more results cut than the call before read is a new one.
   */
  #declareRebase(viewed: readonly AgentMessage[], shown: readonly AgentMessage[], summariesBefore: number): void {
    // A browser task's fold reads a block of messages as one note, so the count is then of the messages no longer read as they are.
    const read = shown.length === viewed.length ? undefined : new Set(shown);
    const cuts = read === undefined ? shown.filter((message, at) => message !== viewed[at]).length : viewed.filter((message) => !read.has(message)).length;
    const cut = cuts > this.#cuts;
    this.#cuts = cuts;
    if ((this.#compactor?.summaries ?? 0) > summariesBefore) {
      this.#rebase = "summary";
    } else if (cut) {
      this.#rebase = "cut";
    }
  }

  /**
   * Tells the run, once, what of this turn the person already has: a reply a check sent back for a command, or words said beside one, stood as they were
   * written, and the model who reads the results tends to say them again. The note goes into the transcript where the results end, when those words are not
   * the ones the last such note quoted, and every later call reads it right there, byte for byte: a note rebuilt at the end of each call would be a change to
   * the request that call's cache reads from, one for every step (`docs/architecture/loop-history.md`, "One series").
   */
  #noteTold(): void {
    const text = this.#toldDue();
    if (text !== undefined) {
      this.#agent.steer({ role: "system", content: text, timestamp: Date.now() });
    }
    // A response's words that were shown as progress are gone with its commands: the call after them writes the whole answer.
    if (this.#progressGone) {
      this.#progressGone = false;
      this.#agent.steer({ role: "system", content: PROGRESS_GONE_NOTE, timestamp: Date.now() });
    }
  }

  /** The note of what the person has when the run was not given it yet in these words; none when they have nothing, or the call reads only the person's side. */
  #toldDue(): string | undefined {
    if (this.#told.length === 0) {
      return undefined;
    }
    const text = toldNote(this.#told, this.#stood);
    const given = this.#messages.findLast((message) => message.role === "system" && typeof message.content === "string" && isToldNote(message.content));
    return given?.content === text ? undefined : text;
  }

  /**
   * Whether the run ends here for having started helpers (`handOff`): at once when the step only started them and the run already said
   * something, else with the one call with no commands that tells the person.
   */
  #handsOff(assistant: AgentMessage | undefined, results: readonly ToolResultMessage[]): boolean {
    const { handOff } = this.#options;
    const verdict = handOff === undefined ? undefined : handOffOf(handOff, assistant, results);
    if (handOff === undefined || verdict === undefined) {
      return false;
    }
    this.#handOffNote = verdict === "all" ? handOff.note : handOff.mixedNote;
    if (verdict === "mixed" || this.#committed === 0) {
      this.#capped = "steps";
    } else {
      // What it said beside the command that started the helper is its answer, and it may promise to keep watching: a helper does one job and ends.
      this.#answered = true;
      // `#lastText` is this process's only: a run restored at this boundary has no reply of its own to ask about, and it has lost whether the reply was withheld.
      const said = this.#lastText;
      this.#standable =
        said.trim() !== "" && this.#phase === "main" && !this.#wasNudged && this.#options.speaks !== "answers" ? this.#standing(said, results) : undefined;
    }
    return true;
  }

  /** Gives the run's last-step note once: before its last step that may run commands, or sooner once it has run past the note's `afterMs`. */
  #warnLastStep(): void {
    const warning = this.#options.warnLastStep;
    if (warning === undefined || warning === false || this.#warned) {
      return;
    }
    // A background run (`true`) that is asked for a page is told, with a few steps left, to write it, not to keep researching until the last note forbids more commands.
    if (warning === true && !this.#warnedEarly && this.#steps === this.#maxSteps() - EARLY_STEP_LEFT) {
      this.#warnedEarly = true;
      this.#agent.steer({ role: "system", content: EARLY_STEP_NOTE, timestamp: Date.now() });
    }
    const { note, afterMs }: LastStepWarning = warning === true ? { note: LAST_STEP_NOTE } : warning;
    const late = afterMs !== undefined && (this.#options.slice?.now() ?? Date.now()) - this.#beganAt > afterMs;
    // The same note comes before the step that may run the run's last commands (`maxToolCalls`), so it answers then, not cut off mid-search.
    const { maxToolCalls, maxToolCallsPerStep } = this.#options.limits;
    const lastCalls = maxToolCalls !== undefined && Number.isFinite(maxToolCalls) && this.#toolCalls + (maxToolCallsPerStep ?? 1) >= maxToolCalls;
    if (late || lastCalls || this.#steps === this.#maxSteps() - 1) {
      this.#warned = true;
      this.#agent.steer({ role: "system", content: note, timestamp: Date.now() });
    }
  }

  #outcome(): RunOutcome {
    if (this.#stopped) {
      return "stopped";
    }
    if (this.#yielded) {
      return "yielded";
    }
    if (this.#paused) {
      return "paused";
    }
    if (this.#failed) {
      return "failed";
    }
    if (this.#capped === "cost") {
      return "cost_ceiling";
    }
    return this.#capped === "steps" && this.#handOffNote === undefined ? "step_cap" : "done";
  }

  /**
   * The writer's target, which also keeps count of what the run committed. The save that follows a commit is not waited for: the writer is
   * already streaming the next message, and the model reply's end (`#replied`) saves, and waits, all the same.
   */
  #replyTarget(reply: ReplyTarget): ReplyTarget {
    return {
      send: (frame, how) => reply.send(frame, how),
      ...(reply.takesBack === true ? { takesBack: true as const } : {}),
      newMessageId: () => reply.newMessageId(),
      ...(reply.progress === undefined ? {} : { progress: (text: string) => reply.progress?.(text) }),
      ...(reply.stale === undefined ? {} : { stale: (text: string) => reply.stale?.(text) === true }),
      ...(reply.emptied === undefined ? {} : { emptied: (afterCut?: boolean) => reply.emptied?.(afterCut) }),
      commit: async (message, how) => {
        try {
          await reply.commit(message, how);
        } catch (error) {
          // pi turns a throw here into a failed reply that names nothing: the code names the commit's own failure first.
          this.#failure ??= thrownFailure(error);
          throw error;
        }
        this.#committed += 1;
        this.#partial.push(message.text);
        this.#partialRunsOn.push(how?.runsOn ?? null);
        this.#saveSoon();
      },
    };
  }

  /** How long a call may hold the run, for a run the person waits on (`limits.callHoldMs`); none for one they don't. */
  #callHold(options: AgentRunOptions<C>): CallHold | undefined {
    const { callHoldMs, readHoldMs, makeHoldMs, guardsWorker } = options.limits;
    if (callHoldMs === undefined) {
      return undefined;
    }
    return {
      holdMs: callHoldMs,
      ...(readHoldMs === undefined ? {} : { readHoldMs }),
      ...(makeHoldMs === undefined ? {} : { makeHoldMs }),
      ...(guardsWorker === true ? { guardsWorker } : {}),
      steerAfterMs: STEER_RELEASE_MS,
      macHoldMs: MAC_CALL_HOLD_MS,
      ...(options.computer === undefined ? {} : { computer: options.computer }),
      ...(options.stillRunning === undefined ? {} : { stillRunning: options.stillRunning }),
      ...(options.holdCap === undefined ? {} : { capMs: options.holdCap }),
      late: options.late,
      detached: options.detached,
      inflight: options.inflight ?? new InFlightCommands(),
      steered: (listener) => {
        this.#steered.add(listener);
        return () => this.#steered.delete(listener);
      },
    };
  }

  #commandLedger(id: string): CommandLedger {
    return {
      key: (toolCallId) => {
        const calls = this.#current?.content.filter((part) => part.type === "toolCall") ?? [];
        const place = calls.findIndex((call) => call.id === toolCallId);
        return `${id}:${this.#steps}:${place === -1 ? toolCallId : place}`;
      },
      recorded: (key) => {
        const entry = this.#ledger.get(key);
        if (entry === undefined) {
          return undefined;
        }
        return entry.outcome ?? (entry.asking === true ? "unconfirmed" : "interrupted");
      },
      started: (key) => {
        this.#ledger.set(key, {});
        return this.#save();
      },
      asking: (key) => {
        this.#ledger.set(key, { asking: true });
        return this.#save();
      },
      finished: (key, outcome) => {
        this.#ledger.set(key, { outcome });
        // A command the run went on without may end after the run has: its save would bring back a turn that is over.
        return this.#phase === "closed" ? Promise.resolve() : this.#save();
      },
    };
  }

  /**
   * Saves the run once the saves before it are written, with the state it has then: for a message just committed, whose save nothing waits
   * for. Commits that come while it waits share it, so a slow store is written at its own pace, not a message's. A failure goes to `onError`,
   * as a save nobody waits for does.
   *
   * Saves never go backward: what is written last holds every message committed before it. A save asked for by name takes the state it has when
   * asked, so it is queued behind a waiting save for a message only when it holds that message too, and a commit that comes after it gets a save
   * of its own queued behind it, not a place in the one before it.
   */
  #saveSoon(): void {
    const { durable } = this.#options;
    if (durable === undefined || this.#soonAt === this.#asked) {
      return;
    }
    const at = this.#asked;
    this.#soonAt = at;
    const saving = this.#saving.then(async () => {
      // Only the newest waiting save is the one commits join; one that came before it has been overtaken and leaves that to it.
      if (this.#soonAt === at) {
        this.#soonAt = undefined;
      }
      // A save asked for after this one was queued is behind it and holds these commits; writing this first would only be overwritten.
      if (this.#asked !== at) {
        return;
      }
      await durable.save(this.#state());
    });
    this.#saving = saving.catch((error: unknown) => this.#options.onError?.(error));
  }

  /** Saves the run as it stands now. Saves are taken in call order and written one at a time, so the last one written is the newest. */
  #save(): Promise<void> {
    const { durable } = this.#options;
    if (durable === undefined) {
      return Promise.resolve();
    }
    this.#asked += 1;
    const state = this.#state();
    const saving = this.#saving.then(() => durable.save(state));
    this.#saving = saving.catch(() => undefined);
    return saving;
  }

  /** The acts the run keeps, as the fields of its saved state: none where there are none. */
  #actsSaved(): Pick<RunState, "barred" | "made" | "pressed"> {
    const { barred, made = [], pressed = [] } = this.#acts.checkpoint();
    return { ...(barred.length === 0 ? {} : { barred }), ...(made.length === 0 ? {} : { made }), ...(pressed.length === 0 ? {} : { pressed }) };
  }

  /** The acts the run made, and its presses, as the members of its result (`AgentRunResult.acts`, `pressed`): none where there are none. */
  #actsMember(): Pick<AgentRunResult, "acts" | "pressed"> {
    const acts = this.#acts.made();
    const pressed = this.#acts.pressed();
    return { ...(acts.length === 0 ? {} : { acts }), ...(pressed.length === 0 ? {} : { pressed }) };
  }

  #state(): RunState {
    this.#absorbSpend();
    const { savedMessages } = this.#options;
    return {
      messages: withinSavedChars(
        (savedMessages ?? ((each) => fitContext(each, this.#options.fit)))(
          this.#compactor === undefined ? this.#messages : this.#compactor.saved(this.#messages),
        ),
      ),
      taken: [...this.#taken],
      phase: this.#phase === "wrap_up" ? "wrap_up" : "main",
      steps: this.#steps,
      toolCalls: this.#toolCallsBefore ?? this.#toolCalls,
      usage: this.#usage,
      ...(this.#unpricedUsd > 0 ? { unpricedUsd: this.#unpricedUsd } : {}),
      answered: this.#answered,
      ...(this.#capped === undefined ? {} : { capped: this.#capped }),
      stopped: this.#stopped,
      failed: this.#failed,
      ...(this.#failed && this.#failure !== undefined ? { failure: this.#failure } : {}),
      committed: this.#committed,
      ...this.#repliesMember(),
      partial: [...this.#partial],
      ...(this.#partialRunsOn.some((space) => space !== null) ? { partialRunsOn: [...this.#partialRunsOn] } : {}),
      ledger: Object.fromEntries(this.#ledger),
      manuals: this.#manuals.checkpoint(),
      ...this.#actsSaved(),
      ...(this.#told.length === 0 ? {} : { told: [...this.#told] }),
      ...(this.#stood ? { stood: true as const } : {}),
      ...(this.#silent ? { silent: true as const } : {}),
      ...(this.#sentBackWords === "" ? {} : { held: this.#sentBackWords }),
      ...(this.#toldWaited ? { toldWaited: true as const } : {}),
      ...(this.#toldStarted ? { toldStarted: true as const } : {}),
    };
  }
}

/**
 * The wrap-up call keeps the tool declared, so the transcript replays as it is, and forbids calling it. It doesn't think: a model thinking
 * before it may ignore the forbidden tool and reply with a call and no text, leaving the run without an answer.
 */
function wrapUpOptions(options: Parameters<StreamFn>[2]): NonNullable<Parameters<StreamFn>[2]> {
  const { reasoning: _thinking, ...rest } = options ?? {};
  return { ...rest, toolChoice: "none" };
}

/** The metadata keys a call names its place in the cache with (`callSeries`, `withCallSeries`). Metadata is pi's own extension point for options the library does not know. */
const SERIES_KEY = "cacheSeries";
const REBASE_KEY = "cacheRebase";

/** Why a call's messages are rebuilt on purpose: a run's older steps became a summary or older results were cut, or a turn's history no longer replays what it did. */
export type CallRebase = "summary" | "cut" | "history";

/** What a call says of its place in a cache series: `head` is a side call (not the series' next step), `rebase` a declared rebuild of its messages. */
export interface CallSeries {
  readonly series?: "head";
  readonly rebase?: CallRebase;
}

/** The options with the call's place in its cache series declared (read by the model layer's cache watch and pin). */
export function withCallSeries(options: Parameters<StreamFn>[2], series: CallSeries): NonNullable<Parameters<StreamFn>[2]> {
  return {
    ...options,
    metadata: {
      ...options?.metadata,
      ...(series.series === undefined ? {} : { [SERIES_KEY]: series.series }),
      ...(series.rebase === undefined ? {} : { [REBASE_KEY]: series.rebase }),
    },
  };
}

/** The metadata key a run's call asks with for a reply cut at its length limit to be finished (`withCutFinished`). */
const CUT_KEY = "cutReply";

/**
 * The options of a call whose reply the model layer finishes when it stops at its length limit with words and no call: asked once more to go on from where
 * it stopped, in the same message (`finishesCut`). A run asks it of its own replies (`AgentRunOptions.finishesCut`); a call that names a short cut on purpose
 * (a phone call's line, a plan read by code) does not.
 */
export function withCutFinished(options: Parameters<StreamFn>[2]): NonNullable<Parameters<StreamFn>[2]> {
  return { ...options, metadata: { ...options?.metadata, [CUT_KEY]: "finish" } };
}

/** The metadata key a run's call says it may start fast with (`withFastStart`). */
const START_KEY = "startsFast";

/**
 * The options of a call that may start fast (lab's): on Sylo's own models the model layer gives it 30 s to a first delta and asks for
 * endpoints that stream at a pace (`startsFast`). A call without it is sent and waited for as it always was.
 */
export function withFastStart(options: Parameters<StreamFn>[2]): NonNullable<Parameters<StreamFn>[2]> {
  return { ...options, metadata: { ...options?.metadata, [START_KEY]: true } };
}

/** Whether a call said it may start fast (`withFastStart`). */
export function startsFast(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[START_KEY] === true;
}

/** The metadata key a call names its kind with (`withCallKind`). */
const KIND_KEY = "callKind";

/**
 * Which of the loop's calls a model call is, for the model layer's `model.call` log alone (it changes nothing sent): a turn's as `TurnKind` names it (`message`,
 * `reaction`, `greeting`) or `question` for a question turn, a run's as its place (`task`, `browser`), or the intake's plan (`intake`).
 */
export type CallKind = "message" | "reaction" | "greeting" | "question" | "task" | "browser" | "intake";

const CALL_KINDS: ReadonlySet<string> = new Set<CallKind>(["message", "reaction", "greeting", "question", "task", "browser", "intake"]);

/** The options with the call's kind named (`CallKind`). */
export function withCallKind(options: Parameters<StreamFn>[2], kind: CallKind): NonNullable<Parameters<StreamFn>[2]> {
  return { ...options, metadata: { ...options?.metadata, [KIND_KEY]: kind } };
}

/** The kind a call named (`withCallKind`); a value that is not one of the fixed codes is none. */
export function callKind(metadata: Readonly<Record<string, unknown>> | undefined): CallKind | undefined {
  const kind = metadata?.[KIND_KEY];
  return typeof kind === "string" && CALL_KINDS.has(kind) ? (kind as CallKind) : undefined;
}

/** A run's call with what the run asks of the model layer declared, in one order, so a call made ahead and the run's own are the same request (`FirstCall`). */
function asRunCall<O extends Parameters<StreamFn>[2]>(
  options: O,
  asks: { readonly finishesCut: boolean; readonly kind?: CallKind | undefined },
): NonNullable<Parameters<StreamFn>[2]> {
  const started = withFastStart(options);
  const finished = asks.finishesCut ? withCutFinished(started) : started;
  const told = withOrphansUnknown(finished);
  return asks.kind === undefined ? told : withCallKind(told, asks.kind);
}

/** The metadata key a run's call names the ids of its hidden calls with (`withHiddenCallIds`). */
const CALL_IDS_KEY = "callIds";
/** The most ids a call names: far past a run's most commands, and a bound on what is read back. */
const MAX_CALL_IDS = 2_000;

/** What of a message the ids of its calls are read from: pi's messages, and the model layer's own of the same shape. */
interface HoldsCalls {
  readonly role: string;
  readonly toolCallId?: string;
  readonly content?: unknown;
}

/** The ids of the calls a list of messages holds: the model's own, and those of the results (a call made in its place has only its result's). */
function callIdsIn(messages: readonly HoldsCalls[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult" && message.toolCallId !== undefined) {
      ids.add(message.toolCallId);
    }
    const parts: readonly unknown[] = message.role === "assistant" && Array.isArray(message.content) ? message.content : [];
    for (const part of parts as readonly { readonly type?: unknown; readonly id?: unknown }[]) {
      if (part.type === "toolCall" && typeof part.id === "string") {
        ids.add(part.id);
      }
    }
  }
  return ids;
}

/**
 * The options of a call that names the ids of the calls in `record` (the run's own messages and its history) that `view`, the request, no longer shows: older
 * steps summarised or left out of it. The run still pairs results with calls by those ids, so the model layer must not hand one out again
 * (`takenCallIds`). A call whose request shows every call of the record, as nearly every call does, is left as it is and names nothing.
 */
export function withHiddenCallIds<O extends Parameters<StreamFn>[2]>(
  options: O,
  record: readonly HoldsCalls[],
  view: readonly HoldsCalls[],
): O | NonNullable<Parameters<StreamFn>[2]> {
  const shown = callIdsIn(view);
  const hidden = [...callIdsIn(record)].filter((id) => !shown.has(id)).slice(-MAX_CALL_IDS);
  return hidden.length === 0 ? options : { ...options, metadata: { ...options?.metadata, [CALL_IDS_KEY]: hidden } };
}

/** The ids a call named as taken by calls its request does not show (`withHiddenCallIds`); none for a call that named none, or named them wrongly. */
export function takenCallIds(metadata: Readonly<Record<string, unknown>> | undefined): readonly string[] {
  const ids = metadata?.[CALL_IDS_KEY];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(-MAX_CALL_IDS) : [];
}

/** The metadata key a run's call says a command with no recorded result is unknown with (`withOrphansUnknown`). */
const ORPHANS_KEY = "orphans";

/**
 * The options of a call whose transcript's commands with no recorded result are told as unknown (lab's): the model layer closes each
 * with words that say it may or may not have run (`orphansUnknown`). A call without it closes them as it always did.
 */
export function withOrphansUnknown(options: Parameters<StreamFn>[2]): NonNullable<Parameters<StreamFn>[2]> {
  return { ...options, metadata: { ...options?.metadata, [ORPHANS_KEY]: "unknown" } };
}

/** Whether a call said its commands with no recorded result are unknown (`withOrphansUnknown`). */
export function orphansUnknown(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[ORPHANS_KEY] === "unknown";
}

/** Whether a call asked for its cut reply to be finished (`withCutFinished`). */
export function finishesCut(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[CUT_KEY] === "finish";
}

/** The place in its cache series a call declared (`withCallSeries`); a value that is not one of the fixed codes is none. */
export function callSeries(metadata: Readonly<Record<string, unknown>> | undefined): CallSeries {
  const series = metadata?.[SERIES_KEY];
  const rebase = metadata?.[REBASE_KEY];
  return {
    ...(series === "head" ? { series } : {}),
    ...(rebase === "summary" || rebase === "cut" || rebase === "history" ? { rebase } : {}),
  };
}

/** A saved model reply, served to pi as if the model had just sent it. Nothing streams: the person already has its text. */
function replayed(message: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const reason = message.stopReason === "stop" || message.stopReason === "length" ? message.stopReason : "toolUse";
  stream.push({ type: "start", partial: message });
  stream.push({ type: "done", reason, message });
  stream.end();
  return stream;
}

/**
 * `messages` with command results over `SAVED_RESULT_CHARS` in all cut, oldest first, until they fit. The last step's are kept whole, as a
 * restart may come before the model has read them, and so are cards' outcomes, which are short and say what a device signed. The budget counts in the measure
 * the limits of a call do (`heldChars`: a result already cut to its head counts as nothing) plus a picture's bytes, so a save cuts nothing that a call, within
 * its series' limits (`seriesFit`), reads whole. The heads it does not count are at most `OLD_RESULT_CHARS` and a line each, one per result of a run that is held to
 * its step limits, so they stay far under the 2 MB a row holds.
 */
function withinSavedChars(all: readonly Message[]): Message[] {
  // The last step's results are kept whole below, but for its pictures: several full-size looks made in one step are held to what a save holds in all.
  const messages = lastStepPicturesWithin(all, SAVED_RESULT_CHARS);
  let chars = 0;
  for (const message of messages) {
    chars += message.role === "toolResult" ? savedChars(message) : 0;
  }
  if (chars <= SAVED_RESULT_CHARS) {
    return [...messages];
  }
  let lastStep = messages.length;
  while (lastStep > 0 && messages[lastStep - 1]?.role === "toolResult") {
    lastStep -= 1;
  }
  return messages.map((message, at) => {
    if (chars <= SAVED_RESULT_CHARS || at >= lastStep || message.role !== "toolResult" || message.toolCallId.startsWith(OUTCOME_ID)) {
      return message;
    }
    const cut = cutResult(message);
    chars -= savedChars(message) - savedChars(cut);
    return cut;
  });
}

/** What a result weighs against `SAVED_RESULT_CHARS`: what a call holds of it whole, the bytes of its pictures, which a row holds as they are, and what its details carry. */
function savedChars(result: ToolResultMessage): number {
  return heldChars(result) + result.content.reduce((sum, part) => sum + (part.type === "text" ? 0 : part.data.length), 0) + detailsChars(result.details);
}

// What a result's details hold beyond their few fixed fields: the lines of its page's changes (`SyloToolDetails.page`), up to half a page. Read without serialising, as a
// save weighs every result each step.
function detailsChars(details: unknown): number {
  const page: unknown = typeof details === "object" && details !== null ? Reflect.get(details, "page") : undefined;
  const told: unknown = typeof page === "object" && page !== null ? Reflect.get(page, "told") : undefined;
  return Array.isArray(told) ? told.reduce((sum: number, line: unknown) => sum + (typeof line === "string" ? line.length + 3 : 0), 0) : 0;
}

function resultChars(result: ToolResultMessage): number {
  return result.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : part.data.length), 0);
}

/** The trim of earlier Mac windows (`latestWindowsOnly`) where the run's command line has `sylo mac do`; a line without it reads what it read before. */
function cutsWindows<C>(commandLine: CommandLine<C> | undefined): <M extends AgentMessage>(messages: M[]) => M[] {
  const hasMacDo = commandLine?.catalog.actions.some((action) => action.namespace === "mac" && action.action === "do") === true;
  return hasMacDo ? latestWindowsOnly : (messages) => messages;
}

/** A command result cut to its first `CUT_RESULT_CHARS` and the line that says so; its details, which say what it did, kept. */
function cutResult(result: ToolResultMessage): ToolResultMessage {
  if (resultChars(result) <= CUT_RESULT_CHARS + CUT_RESULT_LINE.length) {
    return result;
  }
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  // Never between the two halves of a surrogate pair.
  const end = /[\uD800-\uDBFF]/.test(text.charAt(CUT_RESULT_CHARS - 1)) ? CUT_RESULT_CHARS - 1 : CUT_RESULT_CHARS;
  // A cut result is never read by its changes: the lines its page's form carries go with the rest (`withoutPageForm`).
  return withoutPageForm({ ...result, content: [{ type: "text", text: `${text.slice(0, end)}\n${CUT_RESULT_LINE}` }] });
}

/** What keeps a run's calls within its room, when it has a small one: it may cut only the results of calls the catalogue says only read. */
function roomFitOf<C>(room: number | undefined, tool: SyloTool<C> | undefined): RoomFit | undefined {
  return room === undefined ? undefined : new RoomFit(room, { reads: (args) => tool !== undefined && readsOnlyCall(tool.commandLine, args) });
}

/**
 * Where the run's own messages begin among those pi holds: after the history, found by its last message, and after the system message pi puts first
 * when the history has none (`pi-agent-core`'s agent state). Counted by length alone, the history's last message (Sylo's reply) passed as the run's own.
 */
function runStart(messages: readonly AgentMessage[], history: readonly Message[]): number {
  const last = history.at(-1);
  const at = last === undefined ? -1 : messages.indexOf(last);
  if (at >= 0) {
    return at + 1;
  }
  return history.length + (messages[0]?.role === "system" && history[0]?.role !== "system" ? 1 : 0);
}

/** The pi messages for one input; the one the model reads it in is the last. */
function inputMessages(input: RunInput): AgentMessage[] {
  if (input.kind === "outcome") {
    const [call, result] = outcomeMessages(input);
    return [call, result];
  }
  return [userContent(input.text, { lines: [], pictures: input.pictures ?? [] }, input.at)];
}

/** The messages a fresh run opens with: what it is for, its inputs, then the state it is told. */
function openingMessages(options: Pick<AgentRunOptions<never>, "instructions" | "state" | "input">, hold: (input: RunInput) => AgentMessage[]): AgentMessage[] {
  const { instructions } = options;
  const first: AgentMessage[] = instructions === undefined ? [] : [{ role: "user", content: instructions, timestamp: Date.now() }];
  const state: AgentMessage[] = options.state === undefined ? [] : [{ role: "user", content: options.state, timestamp: Date.now() }];
  return [...first, ...options.input.flatMap(hold), ...state];
}

/** What `firstRequest` reads of a run's options: everything that decides the bytes of its first call. */
export type FirstRequestOptions<C> = Pick<
  AgentRunOptions<C>,
  | "systemPrompt"
  | "history"
  | "rebase"
  | "instructions"
  | "state"
  | "input"
  | "transformContext"
  | "toldPages"
  | "fit"
  | "room"
  | "thinking"
  | "tool"
  | "callKind"
>;

/** Thrown from the capturing stream function to end the Agent's first step once its request is read. */
class RequestRead extends Error {}

/**
 * The request a fresh run's first model call makes, exactly as its `Agent` passes it to the stream function: the run's own opening, tools and view, read from a stand-in
 * `Agent` that is given the same options and stops at the call. It calls no hook of the run (no `onTaken`, `durable.save`, `late`, `detached`, writer or command), takes nothing
 * from a queue and writes nothing. Undefined where the first call is not a plain one (a follow-up turn's opens differently) or its tools are not valid.
 */
export async function firstRequest<C>(options: FirstRequestOptions<C>): Promise<FirstRequest | undefined> {
  const sylo = options.tool === undefined ? undefined : syloAgentTool(options.tool, new ManualsRead([]));
  const tools = toolsOf(sylo, options.tool);
  if (toolSchemaProblem(tools) !== undefined) {
    return undefined;
  }
  let call: FirstRequest | undefined;
  let rebase = options.rebase as CallRebase | undefined;
  const agent = new Agent({
    streamFn: (model, context, streamOptions) => {
      const placed = rebase === undefined ? (streamOptions ?? {}) : withCallSeries(streamOptions, { rebase });
      // A fresh run's first call has spent nothing, so it asks for a cut reply to be finished wherever the run does (`#roomToGoOn`).
      const asked = asRunCall(placed, { finishesCut: true, kind: options.callKind });
      // as the run's own first call names them (`#made`): a fresh run's record is its history
      call = { model, context, options: withHiddenCallIds(asked, options.history, context.messages) };
      throw new RequestRead();
    },
    initialState: {
      systemPrompt: options.systemPrompt,
      messages: [...options.history],
      tools,
      ...(options.thinking === undefined ? {} : { thinkingLevel: options.thinking }),
    },
    steeringMode: "all",
    transformContext: async (messages) => {
      const fitted = await (options.transformContext ?? (async (each: AgentMessage[]) => fitContext(each, options.fit)))(messages);
      // As the run's first call is kept within a small room (`#inRoom`), so the call made ahead is the one it makes.
      const shown = roomFitOf(options.room, options.tool)?.fit(messages, fitted) ?? fitted;
      // The run's own view at its first call: a cut of an older result is declared as a rebuild (`#declareRebase`).
      if (shown.length === messages.length && shown.some((message, at) => message !== messages[at])) {
        rebase = "cut";
      }
      const read = cutsWindows(options.tool?.commandLine)(shown);
      return options.toldPages === true ? toldPages(read) : read;
    },
  });
  try {
    await agent.prompt(openingMessages(options, inputMessages));
  } catch (error) {
    if (!(error instanceof RequestRead)) {
      return undefined;
    }
  }
  return call;
}

/** The tools a run's model is given: `sylo`. */
function toolsOf<C>(sylo: AgentTool | undefined, tool: SyloTool<C> | undefined): AgentTool[] {
  if (tool === undefined || sylo === undefined) {
    return [];
  }
  return [sylo];
}

/** The offer-end call of one reply (`#offerEndStart`): the answer to wait for, and `stop`, which cancels the call and its timer. */
interface OfferEndCall {
  readonly head: string;
  readonly text: string;
  readonly answer: Promise<boolean>;
  readonly stop: () => void;
}

function textOf(message: AssistantMessage): string {
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/**
 * The command line of a call's arguments, as far as they have arrived: `raw` is the JSON text so far. For a `sylo` call the `command` string, read up to its end
 * or up to the last whole character that came. For a typed call the line its whole members so far write (`lineOfCall`): undefined until its `action` has come.
 * Undefined until the member has begun.
 */
export function streamedCommand(raw: string): string | undefined {
  const at = raw.match(/^\s*\{\s*"command"\s*:\s*"/);
  if (at === null) {
    return /^\s*\{\s*"action"/.test(raw) ? streamedTypedLine(raw) : undefined;
  }
  return streamedString(raw, at[0].length);
}

/** The JSON string that begins at `from` in `raw`, as far as it has arrived. */
function streamedString(raw: string, from: number): string {
  let out = "";
  for (let i = from; i < raw.length; i++) {
    const char = raw[i];
    if (char === '"') {
      return out;
    }
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) {
      return out;
    }
    if (next === "u") {
      const hex = raw.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        return out;
      }
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 5;
      continue;
    }
    const plain: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };
    out += plain[next] ?? next;
    i += 1;
  }
  return out;
}

/** The line a typed call's whole members so far write: the text as far as it is whole: all of it, closed, or cut back to a comma outside a string and closed. */
function streamedTypedLine(raw: string): string | undefined {
  for (const text of [
    raw,
    `${raw}}`,
    ...commasOf(raw)
      .reverse()
      .map((at) => `${raw.slice(0, at)}}`),
  ]) {
    try {
      const args: unknown = JSON.parse(text);
      if (typeof args === "object" && args !== null && typeof Reflect.get(args, "action") === "string") {
        return commandOfCall(args);
      }
    } catch {
      // not whole yet: the next, shorter text
    }
  }
  return undefined;
}

/** Where the commas that sit directly in the object are, outside every string. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the text: inside a string, an escape, a bracket, a comma
function commasOf(raw: string): number[] {
  const cuts: number[] = [];
  let inString = false;
  let depth = 0;
  for (let at = 0; at < raw.length; at++) {
    const char = raw.charAt(at);
    if (inString) {
      if (char === "\\") {
        at++;
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
    } else if (char === "{" || char === "[") {
      depth++;
    } else if (char === "}" || char === "]") {
      depth--;
    } else if (char === "," && depth === 1) {
      cuts.push(at);
    }
  }
  return cuts;
}

/** The joins beside a saved partial reply (`RunState.partialRunsOn`), one for each message; a message of its own for each when none were saved. */
function joinsOf(state: RunState): (string | null)[] {
  return state.partialRunsOn?.length === state.partial.length ? [...state.partialRunsOn] : state.partial.map(() => null);
}
