// A chat's turn: your Sylo's reply to the person's latest messages in that chat, one turn at a time in each chat (`chats.ts` holds the chats). Messages that arrive close together are batched into
// one turn. A message that arrives while the turn is still working (thinking or running commands) steers it: the model reads it at its next
// step. One that arrives once the turn is answering waits for the next turn, which starts as soon as this one ends. The thread never waits on
// any of this: the host stores and acknowledges each message on its own, then hands it here.
//
// Turns are durable. Routing a message only steers the turn running here or asks the host to drive later; the host's alarm calls `drive()`,
// which starts, runs and ends turns in slices. A turn saves a checkpoint after every step, command and committed message, and its end before
// saying it, so a turn a restart cut off is carried on from its checkpoint by the next drive.
//
// The person's reaction may start a turn too, a reaction turn (the client protocol, rules 125 to 130): a few seconds after the latest one,
// never while another turn runs, and only so many in an hour and a day. It may write, react once, or do neither, and it shows nothing until
// its first word. When a reaction says yes to something your Sylo offered, it hands on to one ordinary turn, which does the work.
//
// Your Sylo reacts as a person would, now and then (rule 129): once a turn at most, and not again while its reaction stands on one of the
// person's few messages before. And it may answer a message that isn't the person's latest as they can, quoting it (rule 261): the turn's
// next message then opens with that message's words in quote lines, as the person's replies do. A reply of theirs reads with whose message
// it answers.
//
// Once for each person, your Sylo may write first: a greeting turn (the client protocol, rules 213 to 221), which a device asks for when the
// person has just set their Sylo up, and which the host lets start. It runs once nothing else waits, runs no command, gives way to a message
// of the person's that comes before its first word, and says nothing when it fails.

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { CommandError } from "@sylo/cli/command";
import type { Chat, SideChats } from "@sylo/cli/context";
import { datedOnClock } from "@sylo/cli/note-dates";
import { ManualsRead } from "@sylo/cli/run";
import { type ComputerWord, type DeltaFrame, isProgressMessage, MAX_TEXT, type MessageFrame, type StepFrame } from "@sylo/protocol/client/frames";
import { CHATGPT_NOT_ELIGIBLE_TEXT, MODEL_PROBLEM_WORDS } from "@sylo/protocol/client/model";
import { estimateTokens } from "@sylo/protocol/tokens";
import type { OpRow } from "@sylo/protocol/work-ledger";
import type { SameAct } from "./act.ts";
import { ActsMade, MOST_KEPT } from "./acts-made.ts";
import {
  type AgentRun,
  type AgentRunOptions,
  type AgentRunResult,
  actedIn,
  type CallKind,
  FRONT_CALL_HOLD_MS,
  FRONT_TURN_LIMITS,
  firstRequest,
  type RunFailure,
  type RunInput,
  type RunLimits,
  type RunState,
  type StallReport,
  type StandableReply,
  type StreamFn,
  startAgentRun,
  type ThinkingLevel,
  type TypedCommandReport,
  type WrapClaimReport,
} from "./agent-run.ts";
import { AskLedger } from "./ask-ledger.ts";
import { attachmentPlan, type MessageExtra, messageExtra, withExtra } from "./attachment-turn.ts";
import { type CardNote, CardNotes, type CardState, cardNote, cardNotesAfter, type SettledCard, waitingLine } from "./card-notes.ts";
import { decodeCheckpoint, encodeCheckpoint, type Notice, type TurnCheckpoint, type TurnEnd } from "./checkpoint.ts";
import { type Chip, chipsAsked, chipsOutcome, chipsText, isChipsText } from "./chips.ts";
import type { ClaimedBatch, RoutineRecord } from "./claimed.ts";
import { offlineFirstLine } from "./code-job.ts";
import {
  cardTurnLine,
  cardTurnOf,
  codeAuthored,
  type HeldNote,
  handedToModel,
  INSTRUCTION_NOTED_LINE,
  type InstructionReceipt,
  instructionText,
  isCodeAuthored,
  offeredBy,
  offerLine,
  type ReadKind,
  receiptText,
  type StateRead,
  tellsCardLine,
  withoutCardClaim,
  withWalletLine,
} from "./code-reply.ts";
import { appToolsLines, connectedAppsLine } from "./connected-apps.ts";
import { OUTCOME_ID, seriesFit } from "./context-fit.ts";
import type { Domain } from "./domains.ts";
import { type EndedTask, endedLately, endedSince, endedSinceLine, endedTasksLine } from "./ended-tasks.ts";
import { isRecord } from "./extract.ts";
import { FirstCall, type SpeculateReport } from "./first-call.ts";
import { forgottenValues, withoutForgotten } from "./forgotten.ts";
import { type Delivered, deliver, type GeneralMemory, type MemoryMarker } from "./general-memory.ts";
import { GREETING_TURN_LIMITS, type GreetingEnd } from "./greeting.ts";
import {
  DEFAULT_HISTORY,
  type HistoryLimits,
  inView,
  isWatchNote,
  messageIdOf,
  noteRuns,
  PROGRESS_HEAD_ROOM,
  pastedFor,
  personWords,
  unsaidIn,
  withReactions,
} from "./history.ts";
import { type HubAppState, hubAppsState } from "./hub-apps-state.ts";
import { type HubCatalogueEntry, hubItemFacts, hubItemIds, hubItemLine } from "./hub-item.ts";
import { batchClosesAt, DEFAULT_INBOX, type InboxTiming } from "./inbox.ts";
import { parseWriterAct, proposalOf, WRITER_TURNS, type WriterAct, type WriterInput, type WriterTurn } from "./instruction-writer.ts";
import {
  type ActDrop,
  type ActKind,
  type ActsOn,
  ackStands,
  actAskOf,
  actionOf,
  actReceipt,
  answeredByBoard,
  answersFromWhatItKnows,
  type BoardAnswerWhy,
  type BoardIndex,
  boardOf,
  CHAT_RECEIPT,
  type CompiledItem,
  type CompileOptions,
  callIntake,
  cardRefused,
  chatOnly,
  claimsOf,
  compile,
  executeIntake,
  foldedText,
  foldPlan,
  handedOnWhole,
  handedSeqs,
  hasLiveLane,
  INTAKE_ACK_MS,
  INTAKE_ACTIONS,
  INTAKE_FIRST_MS,
  INTAKE_INSTRUCTION,
  INTAKE_MS,
  INTAKE_RETRY_MS,
  INTAKE_RUN_MS,
  INTAKE_STALL_MS,
  INTAKE_TASKS_LINE,
  INTAKE_WORK_ACK_INSTRUCTION,
  type IntakeAnswer,
  type IntakeApp,
  type IntakeInput,
  type IntakeItem,
  type IntakePlan,
  type IntakeRoute,
  type IntakeSaid,
  type IntakeWants,
  type ItemReceipt,
  intakeInput,
  intakeTastesInstruction,
  isCodeJob,
  keepsBy,
  keptNoteCommand,
  looksUp,
  maybeLine,
  namedLine,
  namedStated,
  namesWork,
  noteFold,
  type OwnAct,
  type OwnActReceipt,
  ownAskOf,
  planStartsTask,
  questionTurnOf,
  readAckLine,
  readPlan,
  receiptLine,
  repeatsKept,
  routeOf,
  ruleMarked,
  type Stated,
  sentencesOf,
  seqsOfItem,
  sessionAskOf,
  statedClaims,
  steeredByPlan,
  unplannedLine,
  withFolderMatches,
  withoutOfflineSessionWork,
  withSteeredAbout,
} from "./intake.ts";
import { isCardOrBankNumber, type KeepSource } from "./keep.ts";
import { isLateId, LateResults } from "./late-results.ts";
import { readingMasked, withoutPaymentNumbersIn } from "./masked-reads.ts";
import { limitNotice, noticeEnd, WRITTEN_UP_TEXT } from "./notice-end.ts";
import { noticeWordsFor } from "./notice-words.ts";
import type { OfferEndAsk } from "./offer-end.ts";
import type { OnboardingHost, OnboardingSkip } from "./onboarding.ts";
import { chatWords, ownWords, recordedWords, recordOf, tapOnOutside, viaOf, viewWords } from "./person-record.ts";
import { claimsDoingNow, claimsStarted, promisesAction, promisesFollowUp } from "./promises.ts";
import {
  computerOf,
  type GreetingFacts,
  greetingNote,
  handOnNote,
  type PersonSettings,
  type PromptAutonomy,
  type PromptChrome,
  type PromptInput,
  type PromptKeeping,
  type PromptMacs,
  type PromptSlots,
  type PromptTask,
  reactionNote,
  reactionNudgeNote,
  reactionSaid,
  systemPrompt,
  tailText,
  vaultNoteLine,
  withAutonomy,
  withChrome,
  withKeeping,
  withMacs,
  withOnboarding,
  withSettings,
  withSlots,
  withSyloName,
} from "./prompt.ts";
import { CHILD_READER_LINE, QUESTION_NO_LOOKUP, QUESTION_TURN_ANSWER_FIRST, readerIsChild, UNSORTED_ASK_ROUTE } from "./question-lines.ts";
import { bodyOf, holdsWords, quoteOf, splitQuoted, withQuote } from "./quote.ts";
import {
  mayStart,
  offersWork,
  plainYes,
  REACTION_RULES,
  REACTION_TURN_LIMITS,
  type ReactedMessage,
  type ReactionInbox,
  type ReactionRules,
  reactedMessages,
  type WaitingReaction,
} from "./reaction-turns.ts";
import type { Said } from "./renote.ts";
import { committedText, PROGRESS_LABEL_MAX, placing, type ReplyTarget, type SendHow, type Streaming, type UiBlockReport } from "./reply.ts";
import { withoutSourcesInHistory } from "./reply-sources.ts";
import type { RunCompaction } from "./run-compaction.ts";
import { seesSideChats } from "./side-chats.ts";
import { guideDomains } from "./skill-pack.ts";
import type { SlackTurn } from "./slack-tier.ts";
import { hasStandingCue } from "./standing-cue.ts";
import type { InstructionKept, InstructionProposal, InstructionRow } from "./standing-instruction.ts";
import { type StateEntry, StateLedger, type StateQuote, statesAfter } from "./state-ledger.ts";
import { type StepWords, stepFor } from "./steps.ts";
import { isStopRequest } from "./stop-request.ts";
import {
  type CheckpointStore,
  type Committed,
  type Heard,
  type NoteTrait,
  originOf,
  type PersonMessage,
  type QueueStore,
  type ReactionStore,
  type SyloMessage,
  type TranscriptStore,
} from "./store.ts";
import { InFlightCommands, type LateCommand, type StopWatch, type SyloTool, stillRunningText, syloAgentTool } from "./sylo-tool.ts";
import {
  type Alongside,
  asksBeside,
  asksOf,
  COMPACT_AT_TOKENS,
  compactionCut,
  type HistorySummary,
  judgedRecord,
  keptSummary,
  leftOutOfReaders,
  markSteps,
  notebookFor,
  opLedgerMessage,
  recordLines,
  recordTouches,
  replayOf,
  type SummaryLine,
  type SummaryRequest,
  stepsMarked,
  summaryLeavesOut,
  summaryMessage,
  summaryRequests,
  summaryStands,
  summaryTokens,
  type ThreadWork,
  taskResultRun,
  unsaidUpTo,
  WORK_HISTORY,
  WorkKeeper,
  type WorkRecord,
  withinMark,
  recordOf as workRecordOf,
} from "./work-history.ts";

export type { Notice } from "./checkpoint.ts";
export type { GreetingEnd } from "./greeting.ts";
export type { GreetingFacts, PersonSettings, PromptAutonomy, PromptChrome, PromptKeeping, PromptMacs, PromptSlots } from "./prompt.ts";
export type { ReactionInbox, ReactionRules, WaitingReaction } from "./reaction-turns.ts";
export type { StateQuote } from "./state-ledger.ts";

/**
 * What a turn answers: the person's messages and what else reaches the turns (`message`), the person's reactions alone (`reaction`), or
 * nothing yet, for a greeting your Sylo writes first (`greeting`).
 */
export type TurnKind = "message" | "reaction" | "greeting";

/** The setting-up steps of a turn, in order, as `TurnsHost.phase` hears them begin. */
export type TurnPhase =
  | "launch"
  | "view"
  | "read_first"
  | "tool"
  | "slots"
  | "intake_read"
  | "intake_run"
  | "handed_on"
  | "prompt"
  | "recalled"
  | "kept_state"
  | "agent_run"
  | "running";

/** What `TurnsHost.phase` hears: content-free. */
export interface TurnPhaseReport {
  readonly phase: TurnPhase;
  readonly turnId: string;
  readonly kind: TurnKind;
  readonly resumed: boolean;
  readonly stalls: number;
}

/**
 * Where the host keeps a person's greeting (the client protocol, rules 213 to 221): asked for by a device, started here once nothing else
 * waits, and told how it ended. The host decides who may be greeted and when it was asked; the turns decide when it runs.
 */
export interface GreetingHost {
  /** Whether a greeting was asked for and its turn hasn't started. */
  asked(): boolean;
  /** What is true of the person now, for the greeting's instruction: counts alone. Rejects when they can't be read. */
  facts(): Promise<GreetingFacts>;
  /** The greeting turn starts now. */
  begin(): void;
  /** It was asked for, and can't start: the conversation holds a message by now (rule 214). */
  dropped(): void;
  /** The greeting turn ended. */
  ended(end: GreetingEnd): void;
}

/**
 * Your Sylo's reaction standing on any of the person's this many messages before the one it would react to, in that thread, refuses another
 * (rule 129): one in four of their messages at most, so a reaction keeps meaning something.
 */
export const REACTION_SPACING = 3;

/** What became of a reaction your Sylo asked its host to set or take back. */
export type ReactAnswer = "kept" | "no_keys" | "invalid" | "no_message";

/** What a turn asks of the work ledger and tells it. */
export interface WorkLedgerHost {
  /**
   * The board of what they asked, what waits on them and what is held; undefined when the ledger can't be read now. It holds no word that came from outside
   * (a row written after outside content was read is named by its id, and read with `sylo ledger show`, which marks the reader), so it marks no turn.
   * It holds the rows of `thread` alone (absent for the main chat): other chats show as a count.
   */
  digest(thread: string | undefined): Promise<{ readonly text: string } | undefined>;
  /** Lab: the `<tasks>` block of this chat's going and waiting tasks, with their titles and briefs (`WorkLedgerDesk.tasks`); undefined when none. */
  tasks?(thread: string | undefined): Promise<string | undefined>;
  /** A message turn ended: the messages it took, the person's words in them, and the thread it answered in. */
  settled(turn: {
    readonly turnId: string;
    readonly seqs: readonly number[];
    readonly said: string;
    readonly thread?: string | undefined;
    /** The tasks whose question the turn took and answered over: the ledger marks their question rows as put to the person. */
    readonly asked?: readonly string[];
    /** See `WorkLedgerDesk.settled`. */
    readonly loneSession?: true;
    /** Lab: the question asks the plan filed open, closed answered now that the reply was spoken. */
    readonly answeredAsks?: readonly string[];
    /** Its reply was spoken. */
    readonly spoken?: boolean;
  }): Promise<void>;
}

/** The view's member for what the turn sends of the general memory: none when it sends none. */
function viewGeneral(delivered: Delivered | undefined): Pick<TurnView, "general"> {
  return delivered === undefined ? {} : { general: delivered };
}

/** What is left of a state entry whose quoted notes no longer stand: only the general memory it carried, which quotes none (`#statesRead`). */
function memoryOnly(entry: StateEntry): StateEntry[] {
  return entry.memory === undefined
    ? []
    : [{ turn: entry.turn, after: entry.after, memory: entry.memory, ...(entry.epoch === undefined ? {} : { epoch: entry.epoch }) }];
}

/** What a message turn showed of the general memory: whether in full, how many lines and tokens the document has, and the domains pre-loaded with their tokens. */
export interface MemoryShown {
  readonly full: boolean;
  readonly lines: number;
  readonly tokens: number;
  readonly preload?: string;
}

/** The pre-loads of one message turn share this many tokens (a task's, `TASK_PRELOAD_TOKENS`). */
export const TURN_PRELOAD_TOKENS = 1600;

export interface TurnsHost<C> {
  readonly transcript: TranscriptStore;
  readonly queue: QueueStore;
  /** Where the running turn's checkpoint lives, under `FRONT_TURN_KEY`. */
  readonly checkpoints: CheckpointStore;
  /** The model for a turn, or undefined when none is configured: the person's messages then wait in the queue. */
  /** `thread` is the side chat the turn answers in and `input` the numbers of the messages that start it, for a host that gives a chat its own model (Uncensored). */
  model(thread?: string, input?: readonly number[]): StreamFn | undefined;
  /** Whether a side chat is fixed to Uncensored, whose turns carry the Uncensored swap of the prompt (`PromptInput.uncensored`). Absent where no chat is. */
  uncensoredChat?(thread: string): boolean;
  /** Whether the day's paid work is used up, which is why a turn that ended without answering says so, rather than that it lost its thread. */
  dayLimited?(): boolean;
  /** Whether the person's Sparks for the week are used up: said apart from the day's limit, as it lasts until the week renews. */
  weekLimited?(): boolean;
  /**
   * The `sylo` tool for the turn `turnId`, its context built for that turn; undefined runs the turn without it. A reaction turn's runs
   * `sylo chat` and nothing else, and reaches nothing else (the client protocol, rule 127).
   */
  tool(turnId: string, kind: TurnKind, resumed?: RunState, store?: boolean): SyloTool<C> | undefined;
  /**
   * Whether a turn that starts with these inputs (the seqs of its messages, outcomes and reactions) is a store build's (the commands spec, "Store builds"):
   * the device of the message that started it, as the host noted it when the message arrived. Asked once, as the turn begins, and kept in its checkpoint
   * and given to `tool` as `store`, so a message another device sends later changes nothing of a turn already queued or running. None are store
   * builds' when absent.
   */
  fromStore?(input: readonly number[]): boolean;
  /** The reactions set on the transcript, which every turn reads with the messages in view (rule 125); none are read when absent. */
  readonly reactions?: Pick<ReactionStore, "between">;
  /**
   * Told which check refused a command of the turn `turnId` that writes a note, as it does, for the log of that command (`why`: content-free, nothing of the words). It
   * changes nothing that is refused: `question` (the plan said the question needs no command), `owner` (not the person's own turn), `not_asked` (nothing of theirs asked
   * for it), `limit` (as many as a turn changes).
   */
  readonly refused?: (turnId: string, why: "question" | "owner" | "not_asked" | "limit") => void;
  /** The person's reactions waiting for a turn, and when the turns they started began; no reaction starts a turn when absent. */
  readonly reactionInbox?: ReactionInbox;
  /** Where the server saw the person's message `seq` come from, in a few words ("phone", "desktop app on Bison"): it opens the message's text as the model reads it; none when unknown. */
  readonly sentFrom?: (seq: number) => string | undefined;
  /**
   * An opaque mark that changes whenever something a state block or a recall may have quoted is taken back: a note forgotten, deleted, edited or newly
   * sensitive. The blocks a turn kept (`state-ledger.ts`) are replayed only while it is the one they were written under. None when absent: they always are.
   */
  readonly stateEpoch?: () => string;
  /**
   * What the turn `turnId` put in front of the model from the person's notes (its recall and Lately): the notes by number and the stamp of their words, and whether
   * any came from outside the person. Asked once, as the turn's block is kept (`state-ledger.ts`); content-free. None when the host does not say.
   */
  readonly stateQuote?: (turnId: string) => StateQuote | undefined;
  /**
   * Whether what each quote names still stands, asked as a history is read: every note it names is kept now, with the words it had, and may still be shown
   * (not forgotten, edited, archived, sensitive or left out). Read from the notes at that moment, so it needs no signal to have been heard: a forget,
   * a message deleted or a restart in between change nothing. A quote that cannot be judged (the keys are not held) does not stand.
   */
  readonly stateStands?: (quotes: readonly StateQuote[]) => Promise<readonly boolean[]>;
  /** The words a file the person attached was read as, by its id; a file reads as a line when absent or when its words are gone (attachment-turn.ts). */
  readonly attachmentWords?: (id: string) => Promise<string | undefined>;
  /**
   * Whether the answer to the choice card `cardId` is the person's own words: only text they typed or dictated is, and a tap picks a label the model wrote, which a page
   * may have steered. A card whose options a turn clear of outside content wrote is the exception, and none is where this is absent (commands spec, rule 169).
   */
  readonly cardWords?: (cardId: string) => boolean;
  /**
   * Whether the turn `turnId` is limited work as it stands: it read outside content, or is not the person's own words alone (the commands spec, rule 37). Read when
   * the turn's last message is written, and failing closed: a host without it takes every turn as limited.
   */
  readonly limited?: (turnId: string) => boolean;
  /**
   * A message of your Sylo's the turn `turnId` wrote (its reply, or the quick replies left under it), as it was committed, and whether the turn was limited when it
   * wrote it: the host remembers which labels it offered, so a message of the person's that equals one is known as a tap on it and not as words they typed (the
   * commands spec, rule 169). Not called for a host without it.
   */
  readonly offered?: (
    turnId: string,
    message: { readonly messageId: string; readonly text: string; readonly seq?: number; readonly thread?: string | undefined },
    outside: boolean,
  ) => void;
  /**
   * The turn `turnId` read the words of a file the person attached, which are outside content however it came to hold them: what a file says is
   * what its author wrote, not the person (commands spec, rule 195). The host marks the turn as one that read outside content, before any command of
   * it runs; the turn is never then the person's own word for a reminder, a to-do, a vault change or an approval. The one more turn a check earns on a turn that had
   * outside words in view is marked so too, as it is created: the followed turn's own mark ends with it.
   */
  readonly readOutside?: (turnId: string) => void;
  /**
   * The turn `turnId` answers a tap on a quick reply that work which had read outside content offered (`PersonMessage.tapped` is `outside`): the label is words
   * that work wrote, so the turn is limited work however else the person wrote, typed words beside it included (commands spec, rule 37). Called as the turn begins or
   * resumes and again for a tap that steers it; the host marks the turn as one with outside words in view. None when absent.
   */
  readonly tappedOutside?: (turnId: string) => void;
  /**
   * The turn `turnId` reads a task's result (`TurnOutcome.report`), before it answers: the words are from outside, and the host marks the turn so, and
   * remembers which tasks this turn tells, to hang the documents they wrote under its reply and to note what was done. Called again for a result a
   * running turn takes later; may be called twice for one. None when absent.
   */
  readonly reportRead?: (turnId: string, report: TaskReportMark) => void;
  /**
   * The turn `turnId` reads how a command the turn `releasedBy` went on without ended, so what that command made hangs under this turn's reply. May be
   * called twice for one. None when absent.
   */
  readonly lateRead?: (turnId: string, releasedBy: string) => void;
  /** The turn `turnId` reads a note the work `work` wrote, or the outcome of a card it asked for (`TurnOutcome.wroteBy`), as it starts or midway. May be called twice for one. None when absent. */
  readonly wordsRead?: (turnId: string, work: string) => void;
  /**
   * Your Sylo's message `seq`, written by the turn `turnId` in side thread `thread` (the main chat when absent), is committed: the host notes it when that
   * turn had read outside content, since the reply can quote what the turn read. No message of a turn is noted when absent.
   */
  readonly replied?: (turnId: string, seq: number, thread?: string) => void;
  /**
   * The turn `turnId` replays outside words in its view of the conversation, before any command of it runs: `notes` is true when an email heads-up is in
   * view, `runs` names the tasks whose notes are in view (the host knows which of them read outside content), and `seqs` names your Sylo's messages in
   * view, among which the host looks for replies it noted. Nothing is marked when absent.
   */
  readonly replaysOutside?: (
    turnId: string,
    view: {
      readonly notes: boolean;
      readonly runs: readonly string[];
      readonly seqs: readonly number[];
      readonly work?: boolean;
      /** Whether a message to a contact counts that work's words as outside, where that is not what `work` says (`WorkRecord.asks`). */
      readonly asks?: boolean;
      readonly belowFloor?: boolean;
    },
  ) => void;
  /**
   * For a mode that keeps its work (`TurnsOptions.keepsWork`): what the turn `turnId` read, as it ends. `outside`: it read outside content itself (its
   * results hold words someone else wrote); `sensitive`: it read or wrote a sensitive fact (its results are not kept). Both true when absent.
   * `shownOnly`: it was only shown a sensitive message and read nothing private itself (`sensitive` is true as well): its record is kept blank first, and
   * `judgeWork` may then keep its results for this thread's own replay. `asks`: what the record keeps as `WorkRecord.asks`; `outside` when absent.
   */
  readonly workOf?: (turnId: string) => { readonly outside: boolean; readonly asks?: boolean; readonly sensitive: boolean; readonly shownOnly?: boolean };
  /**
   * The record judge, for the record of a turn marked `shownOnly`, asked in the background after the turn has settled: the record as the turn returned it, with
   * its results. Answers whether the record holds or implies any of the person's sensitive kinds (`true`), or not (`false`), or no answer. Only a literal `false`
   * keeps the results (`keptAfterJudge`); never asked for work that read private data.
   */
  readonly judgeWork?: (turnId: string, record: WorkRecord) => Promise<boolean | undefined>;
  /** Whether the turn or task `id` read or wrote a sensitive fact: its replies go into no summary. True (left out) when absent. */
  readonly sensitiveWork?: (id: string) => boolean;
  /** Whether the message `seq` was written by work that read or wrote a sensitive fact (the mark the message itself carries, set when it was committed): left out of a summary whatever the work's own mark has become. False when absent. */
  readonly sensitiveNote?: (seq: number) => boolean;
  /** The seq at or below which every message may hold a fact that turned sensitive after it was written; 0 when absent. */
  readonly sensitiveFloor?: () => number;
  /** The seq at or below which a summary reads nothing, when it is higher than `sensitiveFloor` (what a mode left out without marking the turns that see it). */
  readonly summaryFloor?: () => number;
  /**
   * The seqs of the messages in `thread` that a note the person removed was said in, and of the replies to them (the edge's record of removed notes): a turn reads
   * each as one fixed line in its place (`unsaidIn`). None when absent.
   */
  readonly unsaid?: (thread: string | undefined) => Promise<readonly number[]>;
  /** Whether these messages hold outside words, read as `replaysOutside` reads a view; true when absent. */
  readonly outsideIn?: (view: { readonly notes: boolean; readonly runs: readonly string[]; readonly seqs: readonly number[] }) => boolean;
  /** Whether a message to a contact counts them as outside words, read the same way; what `outsideIn` says when absent. */
  readonly asksIn?: (view: { readonly notes: boolean; readonly runs: readonly string[]; readonly seqs: readonly number[] }) => boolean;
  /** One call of the background model for a summary (`work-history.ts`); none when absent, and the history is then cut at its window. */
  readonly summarise?: () => ((request: SummaryRequest, signal: AbortSignal) => Promise<string | undefined>) | undefined;
  /**
   * The estimated tokens of history since the summary past which the thread is summarised (`compactMark`), from the room of the model that reads it: at most
   * `COMPACT_AT_TOKENS`. `COMPACT_AT_TOKENS` when absent.
   */
  readonly compactAt?: () => number | undefined;
  /**
   * The tokens the model that reads the thread holds, request and reply, when that is small enough to bound (a model on the person's computer, the room the person
   * chose): lab then counts what the history replays beside its words toward the mark, keeps the summaries within it, and cuts a call's results to fit. None for
   * Sylo's models and an own cloud key.
   */
  readonly room?: () => number | undefined;
  /**
   * Where the turn `turnId` came from when it came from Slack: `dm` or `channel` (`slack-tier.ts`), undefined for any other turn and when absent. A Slack turn's commands are
   * held to its tier's classes (`ToolExtras.slack`), and a `channel` turn's prompt holds none of the person's memory or stored data (`ChatTurns.#channel`). For a Slack turn the host cannot place it says `unplaced`: every command is refused and the prompt is a channel's. A hook that throws reads as `unplaced`.
   */
  readonly slackTier?: (turnId: string) => SlackTurn | undefined;
  /** Decides whether an act a follow-up is about to make repeats one the turn it follows made, when their canonical forms leave it open (`SameAct`); without it such an act is refused. */
  readonly sameAct?: SameAct;
  /**
   * The questions your Sylo asked on cards (buttons to tap) in chat `thread` (the main chat when absent) that are still waiting on a tap, as they stand now.
   * A turn that begins is told of them at its tail, after the newest message, since the turn that asked never saw its card (`card-notes.ts`). None when absent.
   */
  readonly cards?: (thread: string | undefined) => readonly CardState[];
  /** The person's greeting, asked for and told how it ended; no greeting starts when absent. */
  readonly greeting?: GreetingHost;
  /** The guided start in the conversation (rules 284 to 296): what a turn's prompt says of it, and a skip the person asked for in words; none when absent. */
  readonly onboarding?: OnboardingHost;
  /** Sets your Sylo's reaction on the person's message `seq`, or without `emoji` takes it back; your Sylo reacts to nothing when absent. */
  react?(seq: number, emoji: string | undefined): Promise<ReactAnswer>;
  /** What reaches the turns besides the person's messages: the outcomes of approval cards a turn opened; none when absent. */
  readonly outcomes?: OutcomeInbox;
  /** The background tasks that haven't ended, which a turn's prompt lists; none when absent. */
  tasks?(): readonly PromptTask[];
  /**
   * The tasks that ended lately, for the line after the person's message in a message turn (`endedTasksLine`): the prompt lists only the tasks going, so
   * without it a task the person stopped, or that finished, reads as one that never ran. None when absent. A failure is reported through `failed`.
   */
  endedTasks?(): readonly EndedTask[];
  /** A message turn is told of these ended tasks by title and first words (`EndedTask.id`), each once as the turn opens and once if it ended since. None when absent. */
  tasksTold?(ids: readonly string[]): void;
  /**
   * The work ledger (the commands spec, rules 230 to 233), in a mode that keeps one: its digest goes after the person's message in a message turn,
   * with the tasks that ended lately, and a message turn that has ended tells it what it carried out (`settled`) so no task goes without an ask. None
   * when absent, as in the default mode. A failure is reported through `failed`.
   */
  readonly workLedger?: WorkLedgerHost;
  /**
   * The main chat's way to the side chats (`sylo chat threads` and `read`), in a mode that coordinates them. A turn answering in a side
   * chat is refused it. Absent in every other mode.
   */
  readonly sideChats?: SideChats;
  /**
   * The titles of the person's routines, the one thing besides their words, the board and the clock the intake call reads (`IntakeInput.routines`): so a routine
   * ask is told from work to start and left to the turn, which can run it. A failure is reported through `failed`, and the call goes on with none. Absent in the default mode.
   */
  routineTitles?(): Promise<readonly string[]>;
  /**
   * The last path part of the folder of each coding session the host saw lately (`IntakeInput.sessions`), newest first, from what the object already holds: the intake call
   * tells work on a session's folder from work to start. Host facts only. A failure is reported through `failed` and the call goes on with none. Absent in the default mode.
   */
  sessionFolders?(): Promise<readonly string[]>;
  /**
   * The apps the person built and installed, by id and title (`IntakeInput.apps`), read with their connected apps (`connectedApps`) for the intake call, so an ask of one
   * of their apps or of an account not connected is told from work to start. A failure is reported through `failed` and the call goes on without the block.
   */
  podApps?(): readonly IntakeApp[];
  /**
   * Lists their coding sessions again when the last listing is old, so a turn that answers a session ask reads sessions as they are. Called once, as the plan holding such an ask
   * is taken up, before the turn's model call. A failure is reported through `failed` and the turn goes on. Absent in the default mode.
   */
  freshSessions?(): Promise<void>;
  /**
   * Whether `reply`, which a message turn ended on, promises to keep watching, check back or tell the person later: a call of the turn's own
   * model, so it reads any language (`standingRequest`). Asked only after the turn is over, so it adds nothing to the person's wait, and only of a
   * reply the turn backed with no routine. A yes starts one more turn with a note (`standingNote`), unless the person wrote in the meantime. The
   * call is to give up within `STANDING_ASK_MS`, and when `cancel`'s `abort` runs (the person wrote, or stopped). Absent: no reply is asked
   * about, and one that throws counts as no.
   */
  standing?(reply: string, cancel: (abort: () => void) => void, asked?: string): Promise<boolean>;
  /**
   * Whether `reply`, which a message turn ended on having run no command, says work is under way or about to start: a call of the turn's own model,
   * so it reads any language (`doingRequest`). Asked only where the turn's way sets `doingCheck`, after the turn is over, with `standing`'s deadline
   * and cancelling. `running` are the titles of the tasks already going in this chat, which a reply may only be telling of: that is no work for a turn to start, so the
   * one reply a message got has no second turn beside it. Absent: no reply is asked about, and one that throws counts as no.
   */
  doing?(reply: string, cancel: (abort: () => void) => void, running?: readonly string[]): Promise<boolean>;
  /**
   * Whether `reply`, which a message turn ended on, tells the person of a change (something added, removed, set, sent, saved) that none of the turn's
   * commands shows as done: a call of the turn's own model, so it reads any language (`claimedRequest`). `ledger` has a line for each command of the turn that
   * changed something or was refused, or only looked something up (a "read" line), and is empty when no command ran. Asked of every message turn's last reply, a nudged one's too, whatever the turn's mode checks
   * of a reply's words, once the turn is over and with `standing`'s deadline and cancelling. A yes starts one more turn with a note (`claimedNote`). `batch`: the
   * turn took several of the person's messages at once, so the call reads the messages (`asked`) and the first lines the person was told (`told`) beside the reply,
   * and a reply that leaves one of them without a line is a yes too. Absent: no reply is asked about, and one that throws counts as no.
   */
  claimed?(reply: string, ledger: readonly string[], cancel: (abort: () => void) => void, batch?: ClaimedBatch): Promise<boolean>;
  /**
   * With `claimed`, lab's only: what the host's records hold of each of the person's routines at this moment, for the turn `turnId` (when the last run of each ended, whether one
   * is running, whether this turn started one). The claim check reads the line of a routine a reply names beside a run word (`AgentRunOptions.routineRecords`). Absent: none.
   */
  routineRecords?(turnId: string): readonly RoutineRecord[];
  /**
   * Lab's only: carries out one act the intake plan named, for the person's own messages `seqs` (`OwnAct`), before the turn's model runs: the host checks the act against their own
   * record and does it once, whichever run carries the turn. It answers with a receipt the turn reads; it never throws a refusal. Absent, or `ownActsOn` not true: no act is kept and
   * each is left to the turn's model.
   */
  readonly ownAct?: (seqs: readonly number[], act: OwnAct) => Promise<OwnActReceipt>;
  /**
   * Lab's only: for reminders code has just set or moved, the line each goes against of what the person has told their Sylo, in their words, once, for the reply to say; undefined for one that goes
   * against none. The reminders stand whatever it answers. Absent: none is read for.
   */
  readonly remindersAgainst?: (
    reminders: readonly { readonly text: string; readonly at: number; readonly zone: string }[],
    signal: AbortSignal,
  ) => Promise<readonly (string | undefined)[]>;
  /**
   * Lab's only: the person's newest message of `seqs` answers the thread's open offer, a record the host kept of what a reply offered. A plain no closes it and answers with a
   * receipt the turn reads as it reads an act's; anything else resolves the offer without one, for the turn's model to read. Absent, or `ownActsOn` not true: no offer is resolved here.
   */
  readonly offerYes?: (seqs: readonly number[], reading?: boolean) => Promise<OwnActReceipt | undefined>;
  /**
   * Lab's only: the line code shows under a closing reply when turn `turnId` made an offer, a record the person's yes resolves. None when the turn made none. Absent: no line.
   */
  offerLine?(turnId: string): string | undefined;
  /**
   * Lab's only: what the person's stores hold of `kind`, every row and none left out, for a question about state that code answers alone; undefined when the store cannot be
   * read now. Absent: no question about state is answered here.
   */
  readonly stateRead?: (kind: ReadKind, which?: number) => Promise<StateRead | undefined>;
  /**
   * Lab's only: the live note that says the claim of `text` (one deterministic key, `claimKey`), or undefined when none does or the store cannot be read now; it also cites the message `seq` on that note.
   * Code asks it of a lone message of statements before any plan is used, so a repeat is answered whatever the call planned. Absent: never asked.
   */
  /** `cite: false` only looks: the message is cited on the note by a second call, once every sentence is held. */
  readonly noteHeld?: (text: string, seq: number, cite?: boolean) => Promise<HeldNote | undefined>;
  /** Lab: whether the one writer refused a card number in the turn `turnId`, whichever path asked it; the turn's reply then names the Wallet in code's own line (`withWalletLine`). */
  readonly cardRefused?: (turnId: string) => boolean;
  /** Lab's only: the person's own standing instructions, one line each, for the intake call to read in `<standing>`. Absent: none are read. */
  readonly standingLines?: () => Promise<readonly string[]>;
  /**
   * Lab's only: checks and writes one standing instruction (add, replace or drop) from the person's own words (`keepInstruction`, then the brief's `spoken()` way), in the settle step of
   * their own turn. The answer is the receipt code tells; nothing of the person's words is logged. Absent: no instruction is kept.
   */
  readonly keepInstruction?: (proposal: InstructionProposal, sources: readonly KeepSource[], before: readonly InstructionRow[]) => Promise<InstructionKept>;
  /**
   * Lab's only: the instruction writer, one short call to the background model (`instruction-writer.ts`): its raw answer to what it is asked, or undefined when it gave none (no model, a spent
   * cap, a timeout). It is the only source of a standing instruction's line. Absent: no instruction is kept.
   */
  readonly instructionWriter?: ((input: WriterInput, signal: AbortSignal) => Promise<string | undefined>) | undefined;
  /** Lab's only: the standing instruction lines held now, with their ids; read once before a message's instructions are kept, so a line this message writes is never one it changes. */
  readonly standingRows?: () => Promise<readonly InstructionRow[] | undefined>;
  /** Lab's only: the words of the live note `id` as the notes read now (the person's name in place of the token), or undefined when it is not there. Absent: the turn is told the call's own words. */
  readonly noteWords?: (id: number) => Promise<string | undefined>;
  /**
   * Lab's only: the words of the note the person's previous message in this thread kept, changed or repeated (valid for the next message only, within 30 minutes), or undefined. `before` is
   * the seq of the message being read, so a note this message touched is never its own subject. Code reads it to settle a correction that names no thing ("actually it's Dr Leigh").
   */
  readonly touchedNote?: (before: number) => Promise<string | undefined>;
  /** Lab's only: what code settled for the person's earlier messages and the model has not been told (`[Removed note: "..."]`), given once; the model never sees a settled outcome as its own act otherwise. */
  readonly settledLines?: (turnId: string) => readonly string[] | Promise<readonly string[]>;
  /** Lab's only: tells the host why a memory message settled as it did, as a fixed code (`no_touched`, `no_value`, `refused:<why>`, `conflict`, `changed`, `repeat`), for the content-free log. */
  readonly settled?: (reason: string) => void;
  /** Lab's only: the name the person gave as their own, with the words of their typed messages it came from. The host sets the profile's name from it only when none is held and those words hold it as given: whether it is their name is the intake call's read. */
  readonly nameFromChat?: (name: string, said: readonly string[]) => Promise<boolean>;
  /**
   * Lab's only: the words of the reminder code refused for want of a time and keeps open in this thread, for the intake call to plan the time the next message gives (and for
   * `compile` to keep that act). Undefined: none is open. Absent: the host keeps none.
   */
  readonly pendingRemind?: () => string | undefined;
  /** Lab's only: a message that skips the intake lets the open pending reminder record lapse, as any message that does not complete it. Absent: none is kept. */
  readonly lapsePending?: (seqs: readonly number[]) => Promise<void>;
  /** Lab's only: code committed its own message for the turn: what it carried, content-free (`turn.code`): the kinds of act it did, the questions about state it read, and the reminders it offered. */
  readonly codeTurn?: (report: CodeTurnReport) => void;
  /** Whether this build does acts at all (lab). Absent or false: `compile` keeps none. */
  readonly ownActsOn?: () => boolean;
  /** An act of the intake plan was dropped by code's checks, or done, refused or already running: kind and outcome only, never a word of the person's. Absent: nothing. */
  intakeAct?(report: IntakeActReport): void;
  /**
   * The conversation's op ledger (`OpRow`), newest last, as the edge's host-call seam wrote it: the desk's chat-control stop, earlier turns' commands, the plan's
   * commands and tasks. Every turn reads a compact digest of it in its context (`work-history.opLedgerMessage`), and a lab turn's claim check reads the rows beside
   * the turn's commands, so a reply that claims a Mac or session act or limit must cite a matching row. Absent: no digest, and no row is checked.
   */
  opLedger?(thread: string | undefined): readonly OpRow[] | Promise<readonly OpRow[]>;
  /**
   * Whether every question `ask.end` (the end of a turn's closing reply) holds is an optional offer, after a turn that did what the person asked: a call of the turn's own
   * model, so it reads any language (`offerEndRequest`). Asked only where `claimed` is present, as the claim check reads that
   * reply, with `standing`'s deadline (`OFFER_END_ASK_MS`) and cancelling. A yes deletes those questions from the reply before it is written (`AgentRunOptions.offerEnd`).
   * Absent: no reply is cut, and one that throws counts as no.
   */
  offerEnds?(ask: OfferEndAsk, cancel: (abort: () => void) => void): Promise<boolean>;
  /**
   * The quick replies that fit `reply`, a message turn's last, after what the person `asked`, the names of the `apps` they connected and the `cards` (Connect cards) the turn put on screen (`chipsRequest`): a call
   * of the turn's own model, so it reads any language, asked only after the reply is out, so it adds nothing to the person's wait. None is a usual answer. The call is to give up
   * within `CHIPS_ASK_MS`, and when `cancel`'s `abort` runs (the person wrote, or stopped). Absent: no reply gets any.
   */
  chips?(
    reply: string,
    cancel: (abort: () => void) => void,
    asked: string | undefined,
    apps: readonly string[],
    cards: readonly string[],
    /** Whether the thread is about a Hub item the person can make their own copy of: the one place a button for a copy is offered. */
    copyable?: boolean,
  ): Promise<readonly Chip[]>;
  /** The name the person gave your Sylo, if they gave one: the prompt has it go by that name. */
  syloName?(): string | undefined;
  /** The creature the person chose, in words ("a fox"); none for a bot or before a choice. */
  syloLook?(): string | undefined;
  /** When it is for the person at `startedAt`, the time the turn's prompt says (its day and clock): a host may set it apart from the real time (a local dev clock). `startedAt` when absent. */
  promptNow?(startedAt: number): number;
  /** The person's settings the prompt carries, such as what they'd like to be called; none when they set none. */
  settings?(): PersonSettings | undefined;
  /**
   * The person's setting for what your Sylo keeps, for the prompt of the work that starts now; nothing when there is nothing to say. The
   * prompt only tells the model: the store its commands reach is what refuses.
   */
  keeping?(): PromptKeeping | undefined;
  /**
   * What fills the home files' slots for the turn that starts now: the person's brief and the index of their notes' subjects, made again
   * only when those change. Nothing when absent; a turn whose slots can't be made starts all the same, with the slots' seeds. `turnId` names
   * the turn the slots are for, so a host can mark it when they hold words from outside.
   */
  home?(turnId: string): Promise<PromptSlots | undefined>;
  /**
   * What the notes call to mind for the person's words in the turn `turnId`, to be put after their message: no model call. Asked once, when a
   * message turn starts; a message that arrives while it runs is not asked for. Undefined when nothing does or when absent; a failure is
   * reported through `failed` and the turn starts without it.
   */
  recall?(turnId: string, words: string): Promise<string | undefined>;
  /**
   * Lab (`MessageTurnWay.standingTastes`): the person's taste sheet for a turn whose ask the intake plan marked "fits" (`tastes.ts`), from the same words its recall was asked
   * for and the domains the plan named: no model call, the meaning scores are the recall's own. Asked once, after the plan, before the turn's first call; undefined when no note
   * bears on it. A failure is reported through `failed` and the turn starts without it.
   */
  tastes?(turnId: string, words: string, domains: readonly Domain[]): Promise<string | undefined>;
  /**
   * Lab (`MessageTurnWay.standingTastes`): the trait the intake plan gave a fact about to be kept from the person's words (`IntakeKeep.trait`), handed to the one writer with
   * exactly the words of the note command that follows: the writer reads it for those words once, and keeps it only on a fact their words ground. Never throws.
   */
  keepTrait?(words: string, trait: NoteTrait): void;
  /** Lab: the note command for these words ended; a trait still waiting for them (the writer never read it) is let go of. Never throws. */
  dropTrait?(words: string): void;
  /**
   * Lab: the sensitive notes code found for the turn's recall (a message about food), to be attached to this request only: never kept with the turn, never replayed, so a note the
   * person forgets, edits or unmarks is not read again from the history. Given once.
   */
  sensitiveLines?(turnId: string): string | undefined;
  /**
   * What Personal Info holds right now (`keptLine`), to be put after the person's message in a message turn, read from the store as the turn starts: the
   * kinds kept and the people they book for, never a value. Undefined when it can't be read or when absent; a failure is reported
   * through `failed` and the turn starts without it.
   */
  kept?(): Promise<string | undefined>;
  /**
   * The person's words are waiting for their batch to close and a turn will start on them: the host may begin what that turn's recall waits on
   * (an embedding of the words) so it is under way while the batch stays open. Called as messages join the batch, with the batch's words so far;
   * it returns at once, never throws, and its work is used only by a recall of exactly these words.
   */
  prepare?(words: string): void;
  /**
   * The names of the apps the person connected, for the line put after their message in a message turn (`connectedAppsLine`), after what
   * the notes call to mind; none when absent. A failure is reported through `failed` and the turn starts without the line.
   */
  connectedApps?(): readonly string[];
  /**
   * The Hub's tool apps the person has added or removed, and where each stands as their record is as the turn begins (`hubAppsState`): an app they
   * removed is "removed" at once, and a turn's state of them is replayed in a later history only while it is still this. `input` is the numbers of the
   * turn's inputs, to tell whose device it answers (a store build has no Hub). A failure is reported through `failed` and the turn starts without the line.
   */
  hubApps?(input: readonly number[]): Promise<readonly HubAppState[]>;
  /**
   * A line to put after the person's message in a message turn when the message is the one their Hub's Try put in the composer, or is about a skill the
   * Hub holds (the commands spec, rule 200): it tells the model which skill to read. `input` is the numbers of the turn's inputs, to tell whose device
   * it answers (a store build has no skills). Nothing in the prompt prefix, and nothing forced: the model reads the skill by running the command. A
   * failure is reported through `failed` and the turn starts without the line.
   */
  skillHint?(words: string, input: readonly number[]): Promise<string | undefined>;
  /** Lab (`MessageTurnWay.generalMemory`): the general memory as the person's notes render it now, never throws; undefined when it cannot be made. */
  generalMemory?(): Promise<GeneralMemory | undefined>;
  /** Lab: the profiles of `domains` as one block within `maxTokens` (`renderPreload`), for the guide the skill line names; undefined when none has anything. */
  preload?(
    domains: readonly Domain[],
    maxTokens: number,
  ): Promise<{ readonly text: string; readonly tokens: number; readonly shown: readonly Domain[] } | undefined>;
  /** Lab: what a message turn showed of the general memory, content-free, for the host's log. */
  memoryShown?(report: MemoryShown): void;
  /**
   * The Hub's catalogue entry for `id`, or undefined where the Hub has none by that id or this build has no Hub (a store build; `input` is the numbers of the turn's inputs, to tell whose device it answers). A message sent over a Hub
   * item's page names the item in the line a reference chip puts over it; the id there is only looked up, here, and what the turn is told about the item
   * (`hubItemLine`) is the loop's own text written from the entry, after the message, never anything the message says. A failure is reported through
   * `failed` and the turn starts without the line.
   */
  hubItem?(id: string, input: readonly number[]): Promise<HubCatalogueEntry | undefined>;
  /** What the prompt says of the person's autonomy level (commands spec, rule 76): the level read, or nothing when none was read. */
  autonomy?(): PromptAutonomy | undefined;
  /** The Macs the person has linked, which the prompt says are online or not; undefined, or absent, when they have linked none. */
  macs?(): PromptMacs | undefined;
  /** The host id of the one Mac a `sylo mac` command of this turn reaches now (the only one online); undefined when it is not one. */
  macHost?(): string | undefined;
  /**
   * The word for the computer a `sylo mac` call of the turn `turnId` is on or goes to: the one it went to or chose, else the person's computers (and with
   * no turn named, those). Never reads storage where every computer linked is a Mac; a Mac's when absent.
   */
  computerFor?(turnId: string | undefined): ComputerWord;
  /** The Chromes the person has paired with the extension, which the prompt says are online or not; undefined, or absent, when they have paired none. */
  chrome?(): PromptChrome | undefined;
  /**
   * Sends a frame to every open connection. A delta marked `gated` (`how`) is of a reply that may yet be taken back: it goes only to a connection that can take it back
   * (`takesBack`, capability `delta_replace`), and the mark never reaches the wire.
   */
  send(frame: DeltaFrame | MessageFrame | StepFrame, how?: SendHow): void;
  /**
   * The host takes back what a lab turn streamed of a reply the claim check refuses, by a delta that replaces (capability `delta_replace`), and sends none of a gated reply to a
   * connection that cannot. Absent: lab holds a reply whole until the check has ruled, as before.
   */
  readonly takesBack?: true;
  /**
   * Runs `task` in the order the host handles frames in, so a reply is never committed between a connection's replay and its opening. With
   * `aheadAfterMs`, it starts out of turn once the task ahead of it has held that long, as a connection's hello does: a reply's message is not
   * left waiting for the seconds some background work takes.
   */
  serialize(task: () => Promise<void>, options?: { readonly aheadAfterMs?: number }): Promise<void>;
  /**
   * A turn started or ended; presence follows, except while the turn is `quiet`: a reaction turn that hasn't begun to write, which shows
   * nothing of itself (rule 128). Called again, no longer quiet, at its first word.
   */
  turning(running: boolean, quiet?: boolean): void;
  now(): number;
  /** A fresh id: for a turn, or one of your Sylo's messages. */
  newId(): string;
  /** Calls `drive()` at `at` (the host's time) or soon after, durably, so it happens after a restart too: an alarm. Keeps an earlier request. */
  driveAt(at: number): void;
  /** Calls `drive()` again once this slice is over, durably, for a turn that yielded it; `driveAt(now)` when absent. */
  driveNext?(): void;
  /** A drive stopped with a person's message waiting and nothing armed to start it, or the host did not start turns at all: the loop re-armed or said so. Content-free. */
  starved?(report: StarvedReport): void;
  /**
   * Calls `route()` at `at` or soon after, replacing an earlier request that hasn't come due. Asked only while a turn runs here, which keeps the
   * object awake, so a timer in memory serves.
   */
  routeAt(at: number): void;
  /**
   * Runs `run` after `ms`, in memory (a turn that runs here keeps the object awake): the silence guard's timer (`TURN_SILENCE_MS`), which a test fakes.
   * Absent: `setTimeout`.
   */
  setTimer?(run: () => void, ms: number): unknown;
  /** Cancels what `setTimer` returned. Absent: `clearTimeout`. */
  clearTimer?(handle: unknown): void;
  /**
   * The person stops the turn running here, by the stop button or by asking in words (`isStopRequest`): what it opened that waits on them,
   * such as an approval card, is the host's to withdraw (client protocol, rule 95). Called before the turn is stopped.
   */
  stopping?(turnId: string): void;
  /** A turn ended: `turnId` is the id its tool was built for. */
  ended?(report: TurnReport, turnId: string): void;
  /**
   * Just before `ended`: pi's messages of the turn, as its model was given and wrote them. Content, for a host that keeps a debug trace sealed
   * to the team's key for an account the deployment traces (rule 649); never for a log.
   */
  traced?(turnId: string, messages: readonly Message[]): void;
  /** A turn's model failed before it wrote a word, and the turn is tried once more with the same messages: for the host's counts, no content. */
  retried?(report: RetryReport): void;
  /** A turn a restart cut off is carried on. */
  resumed?(report: ResumeReport): void;
  /**
   * Settles once every write so far is on disk. Asked after a stall is counted and before the turn goes on, so a reset in what follows can't lose the count:
   * without it, work that resets its object every time it starts would start again for good.
   */
  durable?(): Promise<void>;
  /**
   * A turn's setting up reached `phase`, said as it begins: the last one a restart leaves names the step it was in (lab only, content-free). No words, no
   * ids that name a person: the phase's name, the turn's kind, whether it was resumed, and its stalls so far.
   */
  phase?(report: TurnPhaseReport): void;
  /** Reactions started no turn, for the host's counts: too many turns lately (`limit`), or none on a message still recent (`stale`). */
  reactionSkipped?(reason: "limit" | "stale"): void;
  /** A model reply wrote `sylo` commands as text, which ran nothing and which the person never got. */
  typedCommand?(report: TypedCommandReport): void;
  /** Passed by the edge, read by nothing in the loop: the labels of what a held reply missed. */
  mustSaySent?(labels: readonly string[]): void;
  /** The person's words were read by the intake call (`MessageTurnWay.intake`): content-free counts and times. */
  intaken?(report: IntakeReport): void;
  /** Lab (`steerFirst`): how many of a plan's task starts were refused for a task already on the job and passed on to it instead; counts only. Called once a plan has run, only when one was. */
  steeredInstead?(count: number): void;
  /** Passed by the edge, read by nothing in the loop: the shape of a plan and where the time went (`PlanShapeReport`). */
  planShaped?(report: PlanShapeReport): void;
  /** Lab: a turn's first call made ahead of its intake plan was adopted or let go (`MessageTurnWay.speculateFirst`): the outcome, times and tokens, never content. */
  speculated?(report: SpeculateReport): void;
  /** Lab: what the person was first shown for a turn's messages (the frame, the plan's line or the reply) and how long after they arrived. Counts and timings only. */
  firstLine?(report: FirstLineReport): void;
  /** Passed by the edge, read by nothing in the loop: counts of a status packet. */
  statusPacket?(report: {
    readonly kind: string;
    readonly lanes: number;
    readonly reads: number;
    readonly failed: number;
    readonly asks: number;
    readonly tokens: number;
  }): void;
  /** The `sylo` command line a turn's reply is writing, as it streams (`AgentRunOptions.writing`): it must not wait. */
  writing?(command: string): boolean;
  /** A block a turn wrote was committed rewritten or as plain text: enums and counts only. */
  uiBlock?(report: UiBlockReport): void;
  /** Lab's map blocks: a committed message's text with the pins of its `Map` written in (`ReplyWriterOptions.placeBlock`), booked as the person's own turn. Absent in every other mode. */
  placeBlock?(text: string, turnId: string): Promise<string>;
  /** Lab's sources of a reply (`AgentRunOptions.sources`): code names the pages the work's own results hold under the reply. Absent in every other mode. */
  sources?: true;
  /** A turn's wrap-up said your Sylo is doing something now, which nothing does. */
  wrapClaim?(report: WrapClaimReport): void;
  /** A run was told it is going round in circles, or ended for it: counts only. */
  stall?(report: StallReport): void;
  /** A message of your Sylo's about a person's message was held back because another actor owns that message, or it already has a first line (`ask-ledger.ts`): its kind and why, never its words. */
  askDropped?(report: { readonly kind: "first" | "answer"; readonly why: "owner" | "second_first" | "first_unplanned" }): void;
  /** Something failed that the person can't see, for the host's error tracker. */
  failed?(error: unknown): void;
}

/**
 * An approval card's outcome for a turn that asked (the commands spec, rule 41): the turn has ended by then, so the outcome starts the next
 * one, as the person's messages do. Content: `text`, which the model reads as it is, as a command's result and never as the person's words.
 */
export interface TurnOutcome {
  /** From 1, never reused. */
  readonly id: number;
  readonly text: string;
  readonly at: number;
  /** The side thread of the turn that asked; absent for the main thread. */
  readonly thread?: string;
  /** The action of a command that did something and whose end this tells (`RunInput.action`); absent for a card's outcome. */
  readonly action?: string;
  /** The command line the model sees this as the result of, `sylo card outcome` when absent (`outcomeMessages`). */
  readonly command?: string;
  /**
   * Set when this is a task's result (the commands spec, rule 82), not a card's outcome: the task whose words it carries, whether it finished, and the
   * seq of the person's message it started from. The words are the task's, from outside: a turn that reads one has read outside content.
   */
  readonly report?: TaskReportMark;
  /** The turn that went on without the command whose end this tells (`LateResults`). */
  readonly releasedBy?: string;
  /** The turn or task whose own words this is (a note sent from another chat or a task), or that asked for the card whose outcome it is. */
  readonly wroteBy?: string;
  /**
   * A read the turn that released it had answered without: kept as context for the chat's next turn, which reads it beside the
   * person's message, and never the reason a turn starts (`#waiting` leaves it out; `#quietFor` hands it on).
   */
  readonly quiet?: true;
}

/** Which task's result an outcome is (see `TurnOutcome.report`). */
export interface TaskReportMark {
  readonly runId: string;
  readonly done: boolean;
  readonly by?: number;
  /** It is the task's question, not its result (the commands spec, rule 221): outside words all the same, but nothing it did is told yet. */
  readonly asks?: true;
  /** Only a message to a contact counts its words as outside (the commands spec, rule 280): the host marks the turn for that and for nothing else. */
  readonly contacts?: true;
}

export interface OutcomeInbox {
  /** The outcomes no turn has taken, oldest first. */
  pending(): Promise<readonly TurnOutcome[]>;
  /** Takes outcomes away once a turn has them. Consuming one twice, or one never posted, does nothing. */
  consume(ids: readonly number[]): Promise<void>;
  /**
   * Puts outcomes a turn took back as pending, when that turn failed before it told anything, and returns the ids it put back. Only an outcome the
   * person could not send again needs it (a task's result); an inbox without it keeps what it took taken.
   */
  restore?(ids: readonly number[]): Promise<readonly number[]>;
}

/** How many of a thread's latest messages are looked through for the Hub item it is about. */
const HUB_THREAD_LOOKBACK = 40;

/** What a turn answers: the person's messages under their transcript `seq`, and outcomes under `OUTCOME_SEQ` plus their id. */
type TurnInput = RunInput & { readonly thread?: string; readonly report?: TaskReportMark; readonly releasedBy?: string; readonly wroteBy?: string };

/** Above any transcript's seq, so a turn's checkpoint names messages and outcomes in one list of seqs. */
export const OUTCOME_SEQ = 2 ** 40;
/** Above any outcome: a reaction turn's input, the seq of the message reacted to added. */
export const REACTION_SEQ = 2 ** 41;
/** Above those: the first input of the turn a reaction turn handed on to, the seq of the message reacted to added. */
export const HAND_ON_SEQ = 2 ** 42;
/** Above every other input: a greeting turn's one input, its instruction, which names no message. */
export const GREETING_SEQ = 2 ** 43;
/**
 * Above every other input: the first input of the turn that follows a reply promising something standing, its note, the seq of the person's message
 * that reply answered added (none: nothing added), so the follow-up answers in that message's thread after a restart as well.
 */
export const STANDING_SEQ = 2 ** 44;
/** How long a follow-up's checkpoint may wait to begin: a restart that finds an older one gives it up, since answering that late is worse than not at all. */
const STANDING_FRESH_MS = 2 * 60_000;

/**
 * How long a task may hold the frames' queue before a reply's message is committed past it. The commit is one synchronous write and the sync a
 * connection opens with is read again when a frame went out while it was read (and sent with the messages that went out during its last read,
 * `SYNC_READS` in the edge), so this is as safe as a hello going ahead; waiting longer than this only holds the person's reply behind notes,
 * the feed and the like.
 *
 * What this weakens: "no message is committed while a task holds the queue" now holds for 250 ms of a hold, not the 10 s the queue's own limit
 * gives. A task that looks at the transcript and then writes across an await, under `serialize` or the queue, can see a reply's message
 * committed between the look and the write once it has held the queue that long; it must read again inside the write, or not depend on it.
 * Those that exist today do not: background desks (the memory index, the sweep, the outcomes) read inside short `serialize` steps, and the
 * quick replies (`#buttonsAfter`) look and write within one short step, after a reply that is over. A person's message frame queued behind
 * such a task can get a seq after paragraphs that were written later, which is the order they happened in.
 */
const REPLY_AHEAD_MS = 250;

/** Whether a checkpoint is the turn a reply promising something standing earned. */
function isFollowUp(checkpoint: TurnCheckpoint): boolean {
  return checkpoint.input.some((seq) => seq >= STANDING_SEQ);
}

/** The one steered line among the plans' (`IntakeRecord.steered`): the latest, as a member of the taking; none when no plan steered. */
function steeredOf(lines: readonly (string | undefined)[]): { readonly steered?: string } {
  const line = lines.findLast((each) => each !== undefined);
  return line === undefined ? {} : { steered: line };
}

/** Whether the checkpoint is a turn a reaction handed on to: their yes to the one thing your Sylo's message offered (`MessageTurnWay.reactionYes`). */
function yesHandedOn(checkpoint: TurnCheckpoint): boolean {
  return checkpoint.handedOn !== undefined && !isFollowUp(checkpoint) && checkpoint.input.some((seq) => seq >= HAND_ON_SEQ && seq < GREETING_SEQ);
}

/** Whether the checkpoint is a follow-up (a claim's, a promise's or a work said to be under way) of a turn that was the person's own, not one their reaction started. */
function followsOwn(checkpoint: TurnCheckpoint): boolean {
  // A follow-up of a turn that read Slack words is never the person's own, whatever else it carries (the Slack gateway spec 3.2).
  return isFollowUp(checkpoint) && checkpoint.via !== true && checkpoint.reaction === undefined && (checkpoint.claimedFrom ?? []).length > 0;
}

/** The turn mark for inputs that include a message that came over Slack (`PersonRecord.via`): none when no input does. Read off the messages themselves, which carry their record. */
function viaMark(inputs: readonly RunInput[]): { readonly via?: true } {
  return inputs.some((input) => isMessage(input.seq) && viaOf(input as RunInput & PersonMessage) !== undefined) ? { via: true } : {};
}

/** The seq of the person's message a follow-up's first input is about; undefined for any other input. */
function followedSeq(seq: number): number | undefined {
  return seq >= STANDING_SEQ ? seq - STANDING_SEQ : undefined;
}

function isOutcome(seq: number): boolean {
  return seq >= OUTCOME_SEQ && seq < REACTION_SEQ;
}

/** Whether an input is how a `sylo mac` command ended after its turn went on without it (`LateResults`). */
function isLate(seq: number): boolean {
  return isOutcome(seq) && isLateId(seq - OUTCOME_SEQ);
}

/** How many seqs before a turn's first message the person's earlier messages are read from, for `said`. */
const EARLIER_LOOKED_AT = 80;
/** How far back, in messages of every chat, a turn looks for its own chat's history: the heads read are clear metadata, no message is opened. */
export const THREAD_HEADS_LOOKED_AT = 2000;

function readHeld(stored: Uint8Array): ReadonlySet<number> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(stored));
    const seqs = typeof value === "object" && value !== null && "seqs" in value ? value.seqs : undefined;
    if (!Array.isArray(seqs) || !seqs.every((seq): seq is number => typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0)) {
      return new Set();
    }
    return new Set(seqs);
  } catch {
    return new Set();
  }
}

/** How long a summary call may take. */
const SUMMARY_CALL_MS = 120_000;

/** What stands for a reply the summary is not given. */
const LEFT_OUT_REPLY = "(a reply left out of the summary: it may hold sensitive information)";
/** What stands for a message of the person's whose turn handled sensitive information. */
const LEFT_OUT_ASK = "(a message left out of the summary: it may hold sensitive information)";

/**
 * The lines a summary is made of: the person's messages, your Sylo's replies whose work is known and read no sensitive fact, the notes of tasks that
 * read none, and the commands of turns that read none. Nothing at or below `floor`, where a fact may have turned sensitive since. A reply whose work
 * is unknown is left out (fail closed).
 */
export function summaryLinesOf(
  messages: readonly Committed[],
  records: readonly WorkRecord[],
  floor: number,
  sensitiveWork: (id: string) => boolean,
  sensitiveNote: (seq: number) => boolean = () => false,
): SummaryLine[] {
  const writer = new Map<number, WorkRecord>();
  // The person's messages a turn of sensitive work answered: what they said there may be the sensitive fact.
  const privateAsk = new Set<number>();
  for (const record of records) {
    for (const seq of record.seqs) {
      writer.set(seq, record);
    }
    // One at or below the floor answered only messages at or below it, which have no line of their own.
    if (leftOutOfReaders(record)) {
      for (const seq of record.answered ?? []) {
        privateAsk.add(seq);
      }
    }
  }
  const lines: SummaryLine[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const message of messages) {
    lines.push(...recordLinesBetween(records, previous, message.seq, floor));
    previous = message.seq;
    const line = message.seq <= floor ? undefined : messageLine(message, writer, sensitiveWork, privateAsk, sensitiveNote);
    if (line !== undefined) {
      lines.push(line);
    }
  }
  lines.push(...recordLinesBetween(records, previous, Number.POSITIVE_INFINITY, floor));
  return lines;
}

/** The lines of the records kept after `previous` and up to `seq` that a summary may read: none of sensitive work, below the floor, or with no steps. */
function recordLinesBetween(records: readonly WorkRecord[], previous: number, seq: number, floor: number): SummaryLine[] {
  return records
    .filter((record) => record.at > previous && record.at <= seq && !leftOutOfReaders(record) && record.at > floor && record.steps.length > 0)
    .map((record) => ({ who: "work", seq: Math.floor(record.at), text: recordLines(record) }));
}

/** One message's line in a summary: an import has none, and a reply of work that is sensitive, or not known, is left out by name. */
function messageLine(
  message: Committed,
  writer: ReadonlyMap<number, WorkRecord>,
  sensitiveWork: (id: string) => boolean,
  privateAsk: ReadonlySet<number>,
  sensitiveNote: (seq: number) => boolean,
): SummaryLine | undefined {
  if (message.from === "person") {
    // Their words as a person-only view carries them: a tap or a card's answer as what it is, never its label, and a paste not at all.
    const words = viewWords(message, false);
    if (words === undefined) {
      return undefined;
    }
    // Their quote of an earlier reply is left out: that reply is in the summary on its own terms, or is left out by name.
    return { who: "person", seq: message.seq, text: privateAsk.has(message.seq) ? LEFT_OUT_ASK : splitQuoted(words).body };
  }
  if (message.runId !== undefined) {
    return { who: "note", seq: message.seq, text: sensitiveNote(message.seq) || sensitiveWork(message.runId) ? LEFT_OUT_REPLY : message.text };
  }
  const known = writer.get(message.seq);
  return { who: "sylo", seq: message.seq, text: known !== undefined && !leftOutOfReaders(known) ? message.text : LEFT_OUT_REPLY };
}

/**
 * What a view adds of the thread's work: its summary first, each record before the message it came before, and whether any of it holds outside words
 * (`replaysOutside`'s `work`). Nothing for a mode that keeps no work.
 */
function workView(
  work: ThreadWork | undefined,
  kept: readonly Committed[],
  floor: number,
): {
  readonly head: readonly Message[];
  readonly before: ReadonlyMap<number, Message[]>;
  readonly end: readonly Message[];
  readonly mark: { readonly work?: boolean; readonly asks?: boolean; readonly belowFloor?: boolean };
} {
  if (work === undefined) {
    return { head: [], before: new Map(), end: [], mark: {} };
  }
  const replay = replayOf(kept, work.records, floor);
  const head = work.summary === undefined ? [] : [summaryMessage(work.summary)];
  const outside = replay.outside || work.summary?.outside === true;
  // A message at or below the floor may hold a fact that turned sensitive after it was written, and a turn that reads one may restate it.
  return {
    head,
    before: replay.before,
    end: replay.end,
    mark: {
      work: outside,
      ...asksBeside(outside, replay.asks || (work.summary !== undefined && asksOf(work.summary))),
      belowFloor: floor > 0 && kept.some((message) => message.seq <= floor),
    },
  };
}

function readTold(stored: Uint8Array): Map<string, number> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(stored));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return new Map();
    }
    return new Map(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isSafeInteger(entry[1])));
  } catch {
    return new Map();
  }
}

/** The languages code writes its own status and first lines in (`lineVoice`); "zh" is Simplified Chinese and "zh-Hant" Traditional. */
type LineVoice = "en" | "ko" | "es" | "fr" | "de" | "pt" | "it" | "ja" | "zh" | "zh-Hant";
const LINE_VOICES: readonly LineVoice[] = ["en", "ko", "es", "fr", "de", "pt", "it", "ja"];
/**
 * The voice of code's own lines for the settings' language tag, never a message: its primary subtag, as `voiceOf` reads it ("pt-BR" and "pt-PT" are "pt"), and Chinese by
 * script, Traditional for "Hant" or, with no script, a TW, HK or MO region. English where none is held; undefined in a language code has no line for.
 */
const lineVoice = (language: string | undefined): LineVoice | undefined => {
  const [primary = "", ...subtags] = language?.trim().toLowerCase().split(/[-_]/u) ?? [];
  if (primary === "") {
    return "en";
  }
  if (primary === "zh") {
    const script = subtags.find((subtag) => subtag.length === 4);
    const traditional = script === undefined ? subtags.some((subtag) => subtag === "tw" || subtag === "hk" || subtag === "mo") : script === "hant";
    return traditional ? "zh-Hant" : "zh";
  }
  return LINE_VOICES.find((voice) => voice === primary);
};
/** A line of code's own in the person's language; "" in a language code has no line for, so no English goes to someone who writes in another (the presence state says the Sylo is on it). */
const inVoice = (lines: Readonly<Record<LineVoice, string>>, language: string | undefined): string => {
  const voice = lineVoice(language);
  return voice === undefined ? "" : lines[voice];
};

/** The live step shown while a plan is made and a task runs: it claims nothing and names nothing. Code's own, in the person's language (`frameLabel`); never stored, never in the thread. */
export const FRAME_LABEL = "One moment";
const FRAME_LABELS: Readonly<Record<LineVoice, string>> = {
  en: FRAME_LABEL,
  ko: "잠시만요",
  es: "Un momento",
  fr: "Un instant",
  de: "Einen Moment",
  pt: "Só um momento",
  it: "Un attimo",
  ja: "ちょっと待ってくださいね",
  zh: "稍等一下",
  "zh-Hant": "稍等一下",
};
/** `FRAME_LABEL` in the person's language (`inVoice`). */
export const frameLabel = (language: string | undefined): string => inVoice(FRAME_LABELS, language);

/** `fn`, which runs on its first call only. */
function once<A>(fn: (value: A) => void): (value: A) => void {
  let called = false;
  return (value) => {
    if (!called) {
      called = true;
      fn(value);
    }
  };
}

/** The call of an intake and where its first line goes. */
interface IntakeCall {
  readonly turnId: string;
  readonly streamFn: StreamFn;
  /** Where the seq of the committed first line goes when no turn is running yet; none: the running turn's. */
  readonly wrote: number[] | undefined;
  /** The person's stop: it ends the call and the commands of the plan (`Turns.stop`, `EarlyRun.stop`). */
  readonly stop: AbortController;
  /** The seq of the batch's last input, the message the lines go after; one with no words of its own (a tap, an import) counts. */
  readonly last: number;
  /** Shows the first line as the turn's live step, once; it is never stored (`ChatTurns.#intakeAsk`). */
  readonly show: (label: string) => void;
  /** Lab: shows `frameLabel` as a live step, once, while the plan is made (`ChatTurns.#intakeRead`). Never stored. */
  readonly frame: () => void;
  /** Ends that step where the plan's line is stored, so it does not outlast it. */
  readonly endFrame: () => void;
  /** Whether a plan that answers from the board may stand (`boardAnswerOf`): the turn's first read of its messages only, never a message that joins a turn running. */
  readonly boardAnswers: boolean;
  /** The board the plan is made against, already being read: the turn's first call made ahead reads the same value (`IntakeStart.board`). */
  readonly digest?: Promise<{ readonly text: string } | undefined>;
}

/** A reminder code has just set or moved, as its receipt says it. */
interface ToldReminder {
  readonly text: string;
  readonly at: number;
  readonly zone: string;
}

/** Whether a receipt is of one reminder written now, whose words and first time it holds. */
const setNow = (own: OwnActReceipt): own is OwnActReceipt & ToldReminder =>
  own.kind === "remind" && own.outcome === "ran" && own.text !== undefined && own.at !== undefined && own.zone !== undefined;

/** The reminder a receipt says code moved, as it is now; none for another change. */
function movedNow(own: OwnActReceipt): ToldReminder | undefined {
  const [row] = own.edited?.state === "done" && own.edited.what === "remind" && own.outcome === "ran" ? own.edited.rows : [];
  return row?.at === undefined || row.zone === undefined ? undefined : { text: row.text, at: row.at, zone: row.zone };
}

/** The reminders a receipt says code set or moved, in the order its reply says them. */
function remindersOf(own: OwnActReceipt): readonly ToldReminder[] {
  if (own.parts !== undefined) {
    return own.parts.flatMap(remindersOf);
  }
  const moved = movedNow(own);
  if (moved !== undefined) {
    return [moved];
  }
  return setNow(own) ? [{ text: own.text, at: own.at, zone: own.zone }] : [];
}

/** `own` with the line of each of its reminders (`remindersOf`), taken in that order from `next`. */
function againstTold(own: OwnActReceipt, next: () => string | undefined): OwnActReceipt {
  if (own.parts !== undefined) {
    return { ...own, parts: own.parts.map((part) => againstTold(part, next)) };
  }
  if (movedNow(own) !== undefined && own.edited !== undefined) {
    const against = next();
    return against === undefined ? own : { ...own, edited: { ...own.edited, rows: own.edited.rows.map((row, at) => (at === 0 ? { ...row, against } : row)) } };
  }
  const against = setNow(own) ? next() : undefined;
  return against === undefined ? own : { ...own, against };
}

/** An act the host did for the person's words, at the plan's item `at` (-1: the plain yes to an offer), with the host's own receipt of it: its data is what code answers in (`code-reply.ts`). */
interface CarriedAct {
  readonly at: number;
  readonly receipt: ItemReceipt;
  readonly own: OwnActReceipt;
}

/**
 * Whether the person's message is a memory message, which code settles before anyone speaks: a fact stated to keep (a correction code settled is one: `stated`), a note act or a removal (a
 * which-one answer included), a card or bank number, or a question about their own notes that needs no outside place. One predicate for the intake's first line and the turn model's progress lines.
 */
function memoryMessage(read: IntakeRead, plan: IntakePlan, acts: readonly CarriedAct[], stated: boolean): boolean {
  return (
    stated ||
    plan.items.some((item) => (item.keep?.length ?? 0) > 0) ||
    memoryAsked((read.said ?? []).map((each) => each.words)) ||
    acts.some((each) => each.own.kind === "remove" || each.own.kind === "edit" || each.own.kind === "note")
  );
}

/**
 * What code reads of the person's own words alone, before any model speaks: a correction cue, a card or bank number, or a question about their own notes that needs no outside place.
 * The intake's first line is gated on it as well as the later ones, since that line sees no notes and would guess at the value.
 */
function memoryAsked(said: readonly string[]): boolean {
  return said.some((words) => isCardOrBankNumber(words));
}

/** What `#keepStated` settled: the notes and instructions kept, code's own lines for the instructions, and the sentences of the person's words they settled. */
interface KeptStated {
  readonly stated: readonly Stated[];
  readonly told: readonly string[];
  readonly sentences: ReadonlySet<string>;
}

/** The plan without the items that only say a sentence code settled as a standing instruction: nothing is left of them for the turn's model to answer. */
const withoutInstructed = (plan: IntakePlan, settled: ReadonlySet<string>): IntakePlan => {
  if (settled.size === 0) {
    return plan;
  }
  const covered = (item: IntakeItem): boolean => {
    const own = sentencesOf(item.words).map((one) => foldedText(one));
    return (
      item.route === "answer" &&
      item.act === undefined &&
      item.own === undefined &&
      item.to === undefined &&
      item.sessions === undefined &&
      item.picture === undefined &&
      item.wants !== "know" &&
      own.length > 0 &&
      own.every((one) => [...settled].some((each) => each.includes(one) || one.includes(each)))
    );
  };
  return { ...plan, items: plan.items.filter((item) => !covered(item)) };
};

/** The item without the sentence it says to keep (`IntakeItem.keep`). */
const withoutStates = (item: IntakeItem): IntakeItem => {
  const { keep: _kept, ...rest } = item;
  return rest;
};

/** What a turn reads of the conversation before its first call (`ChatTurns.#view`). */
interface TurnView {
  readonly history: ReturnType<typeof withReactions>;
  readonly seqs: ReadonlySet<number>;
  /** The person's messages among them. */
  readonly shown: readonly number[];
  /** What the attachments of the messages in view, and of those the turn answers, add to them. */
  readonly extras: ReadonlyMap<number, MessageExtra>;
  /** The conversation's op ledger as the turn read it (`TurnsHost.opLedger`), newest last: the digest in its context and the rows its claim check reads. */
  readonly ops: readonly OpRow[];
  /** Lab: what this turn sends of the general memory (`#generalMemory`), made with the view because a copy after a forget changes the history it is sent beside. */
  readonly general?: Delivered;
  /** Set when the history no longer replays what the turn before it read: a block or words withdrawn, or the thread's summary moved. The turn's first call says so. */
  readonly rebase?: "history";
  /** Where the history is read whole since the thread's summary (lab with a summariser): the summary's end, 0 before the first. A state block after it is in view. */
  readonly since?: number;
}

/** Lab with a summariser reads the history whole since the summary: the summary's end (0 before the first), after which every state block is in view and kept. */
function summaryEndOf(work: ThreadWork | undefined, limits: HistoryLimits): number | undefined {
  return limits === WORK_HISTORY ? (work?.summary?.upTo ?? 0) : undefined;
}

function sinceOf(summaryEnd: number | undefined): Pick<TurnView, "since"> {
  return summaryEnd === undefined ? {} : { since: summaryEnd };
}

/**
 * What a view's history is rebuilt from besides the messages: the blocks withdrawn, the summary's end, and in lab the oldest block and record kept after it, which only
 * change when a ceiling let one go or the summary moved.
 */
function rebuiltOf(withdrawn: number, work: ThreadWork | undefined, oldest: string | undefined): string {
  return `${withdrawn}:${work?.summary?.upTo ?? 0}:${oldest ?? ""}:${work?.records[0]?.turn ?? ""}`;
}

/** The thread's work without the records of turns that answered or wrote a message in `unsaid`: their commands may say what it said. */
function unsaidWork(work: ThreadWork | undefined, unsaid: ReadonlySet<number>): ThreadWork | undefined {
  return work === undefined || unsaid.size === 0 ? work : { ...work, records: saidRecords(work.records, unsaid) };
}

/** `records` without those of turns that answered or wrote a message in `unsaid`. */
function saidRecords(records: readonly WorkRecord[], unsaid: ReadonlySet<number>): readonly WorkRecord[] {
  return records.filter((record) => !recordTouches(record, unsaid));
}

/** The summary while it stands: made under `floor`, and without the very messages `unsaid` holds up to its end. */
function standingSummary(summary: HistorySummary | undefined, floor: number, unsaid: ReadonlySet<number>): HistorySummary | undefined {
  return summaryStands(summary, floor) && summaryLeavesOut(summary, unsaid) ? summary : undefined;
}

/** What a summary to `cut` records of the messages it was made without (`HistorySummary.unsaid`). */
function madeWithout(unsaid: ReadonlySet<number>, cut: number): Pick<HistorySummary, "unsaid"> {
  const seqs = unsaidUpTo(unsaid, cut);
  return seqs.length === 0 ? {} : { unsaid: seqs };
}

/** The most messages one act names: the host refuses more. */
const MAX_ACT_SEQS = 20;
/** How long the host may take to do one act: past it the act is told as not confirmed, and the host's once-only record covers a retry. */
export const ACT_MS = 45_000;

/** The error code a failed step carries: one lowercase word, so a code that is anything else is left off. */
const STEP_CODE = /^[a-z][a-z0-9_]{0,31}$/u;

/** What the note command answers for words that are a standing instruction, not a fact about the person (`NOT_KEPT_WHY.standing`). */
const STANDING_REFUSED = /^Not kept: that is a standing instruction/u;
const RAIL_REFUSED = /^Not kept: it would let a payment or a card go/u;

/** The first text line a command answered. */
function resultText(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))[0] ?? "";
}

/** The note command's own words when the store marked the note it kept sensitive. */
const KEPT_SENSITIVE = /\bIt is kept as sensitive\b/u;

/** The statement, told sensitive when the note command said the store marked the note it kept so. */
function markedSensitive(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }, statement: Stated): Stated {
  const marked = result.content.some((part) => part.type === "text" && part.text !== undefined && KEPT_SENSITIVE.test(part.text));
  return marked ? { ...statement, sensitive: true } : statement;
}

/** The receipt for standing words kept as a note and not as an instruction (`rail` when they named one). */
const notedReceipt = (rail: boolean): InstructionReceipt => ({ state: "noted", ...(rail ? { rail: true as const } : {}) });

/**
 * The notes code kept this message from a sentence of the person's that holds a standing cue: their standing ask, kept as a fact of theirs. Read by the sentence its quote came from (the
 * same cue `keepInstruction` asks of an added line), never by what the note says.
 */
function cuedNotes(notes: readonly Stated[], said: readonly IntakeSaid[]): readonly Stated[] {
  const cued = said
    .flatMap((each) => sentencesOf(each.words))
    .filter(hasStandingCue)
    .map((each) => foldedText(each));
  return notes.filter((note) => {
    const quote = note.quote === undefined ? "" : foldedText(note.quote);
    return (
      note.refused === undefined && note.instruction === undefined && note.named !== true && quote !== "" && cued.some((sentence) => sentence.includes(quote))
    );
  });
}

/** The turn's line for the name code set from their words, none when it set none. */
function profileNamedLine(name: string | undefined): readonly Stated[] {
  return name === undefined ? [] : [namedStated(name)];
}

/** The turn's line for what the one writer answered when it wrote nothing new: the note that already says it, the note it changed in place, or why it kept nothing. */
function outcomeLine(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }, statement: Stated): readonly Stated[] {
  const first = result.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))[0] ?? "";
  const already = first.match(/^Already kept: (.+?)(?: It is kept as sensitive\.)?$/su);
  if (already !== null) {
    return [{ ...statement, text: already[1] ?? statement.text, outcome: "already" }];
  }
  const changed = first.match(/^Changed: (.+?)(?: \(it said (.+?)\))?(?: It is kept as sensitive\.)?$/su);
  if (changed !== null) {
    // A sensitive note's old words never reach the turn.
    const old = changed[2] === undefined || KEPT_SENSITIVE.test(first) ? {} : { was: changed[2] };
    return [{ ...statement, text: changed[1] ?? statement.text, outcome: "changed", ...old }];
  }
  // Any other result (an error, a hold for a replace, a line it does not know) is no keep: the statement has this one outcome, so the reply never says it saved a fact the notes do not hold.
  return [cardRefused(/^Not kept:/u.test(first) ? first : "Not kept: the note was not saved.")];
}

/** The start of what the turn is told when "use X instead" gave no whole value of the touched note's kind: it asks once and writes and starts nothing. */
const _ASK_WHICH = "Not changed for this message: that is not a whole value";

/** What the turn is told when a correction found no note to change (`keptLine` says it as it is). */
const _NOT_CHANGED = "Not changed for this message: no note was matched. Ask which note they mean, or keep the fact whole.";

/** The fixed code of why a keep was refused, read from the line the one writer answered: never a word of the person's. */
function refusedWhy(line: string): string {
  const needles: readonly (readonly [string, string])[] = [
    ["same_thing", "another value"],
    ["not_fact", "not a fact of theirs"],
    ["conflict", "moved while"],
    ["card", "card number"],
    ["voice", "third person"],
    ["ungrounded_name", "a name the person"],
    ["number", "a number or date"],
    ["name", "profile"],
    ["chat_only", "made in the chat"],
  ];
  return needles.find(([, needle]) => line.includes(needle))?.[0] ?? "other";
}

/** The fixed reason code of one outcome line of a keep (`TurnsHost.settled`). */
function settledReason(line: Stated): string {
  if (line.refused !== undefined) {
    return `refused:${refusedWhy(line.refused)}`;
  }
  return line.outcome === "changed" ? "changed" : "repeat";
}

/** Kept means the output says a note holds it: "Nothing saved yet: this looks like it replaces ..." or a refusal leaves it to the turn's model. */
function isKeptNote(result: {
  readonly details?: unknown;
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text?: string }[];
}): boolean {
  const details: { readonly error?: string | undefined } | undefined = isRecord(result.details) ? result.details : undefined;
  return (
    details?.error === undefined &&
    result.isError !== true &&
    SAVED_NOTE.test(result.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n"))
  );
}

/**
 * What the plain yes or no to an offer leaves of the messages for `#keepStated`: the answering message states nothing to keep, so it is taken out; a statement sent in the same burst before it
 * is kept as it was. The messages as they were when no act answered an offer (`at: -1`).
 */
function unansweredRead(read: IntakeRead, acts: readonly { readonly at: number }[]): IntakeRead {
  if (read.said === undefined || !acts.some((each) => each.at === -1)) {
    return read;
  }
  const answering = Math.max(0, ...read.said.map((each) => each.seq));
  return { ...read, said: read.said.filter((each) => each.seq !== answering) };
}

/** The plan's items that only restate the words of a note act code carried: the same fact, so the same note (`noteFold`). */
function restatedNotes(plan: IntakePlan, items: readonly CompiledItem[], done: ReadonlySet<number>): readonly number[] {
  const carried = new Set(items.flatMap((item, at) => (item.act?.kind === "note" && done.has(at) ? [noteFold(item.act.text)] : [])));
  return carried.size === 0
    ? []
    : plan.items.flatMap((item, at) => (!done.has(at) && item.act === undefined && item.route === "answer" && carried.has(noteFold(item.words)) ? [at] : []));
}

/** Whether an act code carried ended on a question to the person: which note a removal or a change means, or whether to remove them all. */
function askedWhich(carried: CarriedAct): boolean {
  const { removal, edited } = carried.own;
  return removal?.state === "which" || removal?.state === "all" || edited?.state === "which";
}

/** The act a receipt of a plain yes stands for in the turn's ledger: a removal's own, else a to-do or a reminder. */
function yesAct(got: OwnActReceipt): NonNullable<CompiledItem["act"]> {
  if (got.kind === "remove") {
    return { kind: "remove", what: got.removal?.what ?? "remind", words: "" };
  }
  return got.kind === "todo" ? { kind: "todo", text: "" } : { kind: "remind", text: "" };
}

/** How an act ended for the host's counts: a run is `started` or already `running`, any other act `done`; a refusal is `refused`. */
function actOutcome(done: OwnActReceipt): IntakeActReport["outcome"] {
  if (done.outcome === "refused") {
    return "refused";
  }
  if (done.kind === "run") {
    return done.outcome === "ran" ? "started" : "running";
  }
  return "done";
}

/** What the call made of a batch of messages: what plans kept earlier say of some, and the plan for the rest. */
interface IntakeRead {
  readonly kept?: IntakeTaken;
  /** The messages no kept plan covered, which this call read. */
  readonly fresh: readonly number[];
  /** What the person wrote in each of them. */
  readonly said?: readonly { readonly seq: number; readonly words: string }[];
  readonly plan?: IntakePlan;
  /** The call gave no plan, twice or by timing out (`ChatTurns.#intakeAsk`): the turn's run is told how to route (`UNSORTED_ASK_ROUTE`), as the sorting would have. */
  readonly unsorted?: true;
  /** The board the plan was made against. */
  readonly board: string;
  /** The first line the plan wrote; empty when it wrote none. It is stored only when the plan leaves nothing to the turn's model (`ackStands`), else it is a live step. */
  readonly ack: string;
  /** The call that made it: where a stored first line goes and how a live step is shown. */
  readonly call?: IntakeCall;
}

/** What the instruction writer was asked and answered: the lines held before the message, the chat it read, the person's words, and its act (undefined: a writer failure). */
interface WriterRun {
  readonly rows: readonly InstructionRow[];
  readonly turns: readonly WriterTurn[];
  readonly message: string;
  readonly act: WriterAct | undefined;
}

/** The intake of the messages a turn begins on, under way while the turn is set up. */
interface IntakeStart {
  readonly seqs: readonly number[];
  readonly read: Promise<IntakeRead | undefined>;
  /** The board the plan was made against, as the plan reads it (`IntakeRead.board`); undefined where the ledger can't be read. */
  readonly board: Promise<string | undefined>;
  /** The seqs of the first line's message, once committed: they join the turn's. */
  readonly wrote: number[];
  /** The live step the first line is shown as while the turn goes on to answer; ended by the turn's own words, or with the launch if it fails. */
  readonly step: { end?: (() => void) | undefined };
  /** The person's stop for this intake, from its call to the last command of its plan. */
  readonly stop: AbortController;
  /** The batch is no longer being read. */
  release(): void;
}

/** Stands in for a turn's run while the intake plan's commands run, before the run exists: it takes no message, and notes a stop for the run that follows. */
class EarlyRun implements AgentRun {
  stopped = false;
  readonly intakeStop: AbortController;
  constructor(intakeStop: AbortController) {
    this.intakeStop = intakeStop;
  }
  readonly done = new Promise<AgentRunResult>(() => {});
  steer(): boolean {
    return false;
  }
  personWrote(): void {}
  workMoved(): void {}
  stop(): void {
    this.stopped = true;
    this.intakeStop.abort();
  }
  streaming(): Streaming | undefined {
    return undefined;
  }
  async save(): Promise<boolean> {
    return false;
  }
}

/**
 * Stands in for the run of a turn whose messages the intake plan handed on whole: there is no model call, so it has no command to run and no message to take. It has
 * answered and committed nothing, and ends at once, so the turn closes by the ordinary path.
 */
class HandedRun implements AgentRun {
  readonly done: Promise<AgentRunResult> = Promise.resolve({
    outcome: "done",
    steps: 0,
    toolCalls: 0,
    messages: 0,
    answered: true,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
  });
  steer(): boolean {
    return false;
  }
  personWrote(): void {}
  workMoved(): void {}
  stop(): void {}
  streaming(): Streaming | undefined {
    return undefined;
  }
  async save(): Promise<boolean> {
    return false;
  }
}

/** How many items of a plan took each route. */
function routeCounts(plan: IntakePlan | undefined): IntakeReport["routes"] {
  const counts: Partial<Record<IntakeRoute, number>> = {};
  for (const item of plan?.items ?? []) {
    counts[item.route] = (counts[item.route] ?? 0) + 1;
  }
  return counts;
}

/** How many items of a plan are `own`, and how many code routes `new`: the evidence of which path started a task (content-free counts). */
function ownCounts(plan: IntakePlan | undefined): Pick<IntakeReport, "own" | "newRouted"> {
  if (plan === undefined) {
    return {};
  }
  return { own: plan.items.filter((item) => item.own === true).length, newRouted: plan.items.filter((item) => routeOf(item) === "new").length };
}

/** How many items of a plan said what you know answers them (`looks: false`): nothing when none did. */
function memoryCount(plan: IntakePlan | undefined): Pick<IntakeReport, "fromMemory"> {
  const count = (plan?.items ?? []).filter((item) => item.looks === false).length;
  return count === 0 ? {} : { fromMemory: count };
}

/** How many items of a plan named each `wants`: nothing when none did. */
function wantsCounts(plan: IntakePlan | undefined): Pick<IntakeReport, "wants"> {
  const counts: Partial<Record<IntakeWants, number>> = {};
  for (const item of plan?.items ?? []) {
    if (item.wants !== undefined) {
      counts[item.wants] = (counts[item.wants] ?? 0) + 1;
    }
  }
  return Object.keys(counts).length === 0 ? {} : { wants: counts };
}

/** Every string an act carries, nested ones too: the words code has already taken from the person's message. */
function _wordsOf(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(_wordsOf) : [];
}

/** The plans kept under `INTAKE_KEY`; what does not read as one is dropped. */
function readIntakeRecords(stored: Uint8Array): IntakeRecord[] {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(stored));
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .filter(
        (each): each is IntakeRecord =>
          typeof each === "object" &&
          each !== null &&
          Array.isArray(each.seqs) &&
          each.seqs.every((seq: unknown) => typeof seq === "number" && Number.isSafeInteger(seq)) &&
          (each.state === "pending" || each.state === "done") &&
          typeof each.line === "string",
      )
      .map((each) => {
        // A list of acts that is not a list of words is dropped, never the record: its plan must not run twice.
        const { acted, ...rest } = each as IntakeRecord & { readonly acted?: unknown };
        const acts = Array.isArray(acted) ? acted.filter((one): one is string => typeof one === "string").slice(-MOST_KEPT) : [];
        return acts.length === 0 ? rest : { ...rest, acted: acts };
      });
  } catch {
    return [];
  }
}

/**
 * The person's messages a turn answers, which its messages are held to the owner of (`ask-ledger.ts`): those it was given or has read, and for a follow-up the ones
 * the turn it follows answered. A reaction's or a greeting's input names no message of the person's, so theirs are about no ask.
 */
function askedOf(checkpoint: TurnCheckpoint, read: Iterable<number>): readonly number[] {
  const seqs = new Set<number>([...read, ...checkpoint.input].filter(isMessage));
  for (const seq of checkpoint.input) {
    const followed = followedSeq(seq);
    if (followed !== undefined && followed > 0) {
      seqs.add(followed);
    }
  }
  for (const seq of checkpoint.claimedFrom ?? []) {
    seqs.add(seq);
  }
  return [...seqs];
}

function isMessage(seq: number): boolean {
  return seq < OUTCOME_SEQ;
}

/** The seq of the message a reaction turn's input, or the one it handed on, is about; undefined for any other input. */
function reactedSeq(seq: number): number | undefined {
  if (seq < REACTION_SEQ || seq >= GREETING_SEQ) {
    return undefined;
  }
  return seq >= HAND_ON_SEQ ? seq - HAND_ON_SEQ : seq - REACTION_SEQ;
}

/** Lab: what a message turn says when its reply came to no words once its internal links and control token were read (`ChatTurns.#emptiedLine`). */
export const NO_ANSWER_LINE = "I don't have an answer to that one. Say it another way and I'll try again.";

/** Your Sylo's own words: never an error code, a limit or how it works inside. */
export const NOTICES: Readonly<Record<Notice, string>> = Object.freeze({
  lost_thread: "Sorry, I lost my train of thought there. Could you send that again?",
  unanswered: "Sorry, I couldn't answer that just now. Send me anything and I'll pick it up.",
  partway: "Sorry, I got part of the way through that and then lost my footing. Some of it may already be done, so tell me what you still need.",
  out_of_room: "That needs more digging than I can do in one go, so I stopped there. Want me to keep going?",
  day_limit: "I've reached my limit for today, so I can't take that on right now. Please send it again tomorrow and I'll pick it up.",
  sparks_out:
    "I've used up this week's Sparks, so I'm resting until they refill. Send that again then and I'll pick it up. Plan & Sparks in Settings says when.",
  // A cap met after the turn acted: what was done stands, so the line never says nothing was taken (`ChatTurns.#unanswered`).
  day_limit_partway: "I reached my limit for today partway through that. What I'd done by then went through; the rest has to wait until tomorrow.",
  sparks_out_partway:
    "I used up this week's Sparks partway through that. What I'd done by then went through; the rest waits until they refill. Plan & Sparks in Settings says when.",
  stuck: "I got stuck on a check I couldn't get past, so I stopped there. Want me to try again?",
  stalled: "I got stuck and didn't hear back, so I stopped there. Want me to try again?",
  not_started: "I couldn't start that: my other tasks kept every place for too long. Want me to try again?",
  // A task's own endings (`RUN_NOTICES` says them in its chat): a turn never ends this way, so these are only here to name the kinds.
  no_answer: "I stopped: it was waiting on you and I didn't hear back. Ask me again when you're ready.",
  // The model could not be reached: said plainly, with the kind of trouble in brackets (the client protocol, rule 926). A person's own key, its kinds
  // and what they can do about it are theirs to hear; Sylo's own account trouble always reads as unreachable.
  model_down: `Having trouble reaching the model (${MODEL_PROBLEM_WORDS.down}). Try again in a moment.`,
  model_overloaded: `Having trouble reaching the model (${MODEL_PROBLEM_WORDS.overloaded}). Try again in a moment.`,
  model_rate_limited: `Having trouble reaching the model (${MODEL_PROBLEM_WORDS.rate_limited}). Try again in a moment.`,
  model_refused: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.refused}). Check the key in Settings, or switch back to Sylo.`,
  model_no_money: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.no_money}). Top up the account, or switch back to Sylo in Settings.`,
  model_bad_model: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.bad_model}). Pick another model in Settings.`,
  // A ChatGPT plan's own trouble (rule 944): signed out, a plan that doesn't include this, or its limit used up for now.
  model_signed_out: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.signed_out}). ChatGPT signed me out, so sign in again in Settings, or switch back to Sylo.`,
  model_not_eligible: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.not_eligible}). ${CHATGPT_NOT_ELIGIBLE_TEXT}`,
  model_plan_limit: `Having trouble reaching your model (${MODEL_PROBLEM_WORDS.plan_limit}). Your ChatGPT plan's limit is used up for now. Manage usage at chatgpt.com, or switch back to Sylo in Settings.`,
});

/**
 * The longest a chat the person wrote in may show nothing of its turn: past it, the turn says `STILL_LINE` itself (`ChatTurns.#watchSilence`). The model's first
 * words are the model's to write, and a model that is slow or refusing writes none.
 */
export const TURN_SILENCE_MS = 10_000;
/** How long a message waited before its turn started for the turn to be told so (`waitedLine`). */
export const WAITED_NOTE_MS = 60_000;
/** The least time between two re-arms of a drive that stopped with work waiting and nothing to start it, when no turn started in between. */
export const STARVED_BACKOFF_MS = 30_000;

/** Shown once, as a step and never as a message, by a turn the person's words started that has shown nothing of itself for `TURN_SILENCE_MS`, by the turn itself and not by the model, which may be what the wait is for. */
export const STILL_LINE = "Still on it, one moment.";
const STILL_LINES: Readonly<Record<LineVoice, string>> = {
  en: STILL_LINE,
  ko: "아직 하고 있어요, 잠시만요.",
  es: "Sigo en eso, un momento.",
  fr: "Je suis encore dessus, un instant.",
  de: "Bin noch dran, einen Moment.",
  pt: "Ainda estou nisso, só um momento.",
  it: "Ci sto ancora lavorando, un attimo.",
  ja: "まだやっています、ちょっと待ってくださいね。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  zh: "还在处理，稍等一下。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  "zh-Hant": "還在處理，稍等一下。",
};
/** `STILL_LINE` in the person's language (`inVoice`). */
export const stillLine = (language: string | undefined): string => inVoice(STILL_LINES, language);

/** The first line, stored as a message, of a memory message whose plan only starts a task (`ChatTurns.#ackOf`): code's own, since the plan's line may speak of a note that was not kept. English; `workAckLine` gives it in the person's language. */
export const TASK_STARTED_LINE = "On it. This runs in the background and I'll report back here.";

/** The first line for work whose plan and re-ask wrote none, and for a look-up: code's own, in the person's language where code has it (`workAckLine`). */
export const WORK_ACK_LINE = "Okay, let me get that for you.";
const WORK_ACK_LINES: Readonly<Record<LineVoice, string>> = {
  en: WORK_ACK_LINE,
  ko: "알겠어요, 찾아볼게요.",
  es: "Claro, lo busco ahora mismo.",
  fr: "D'accord, je cherche ça tout de suite.",
  de: "Alles klar, ich schaue gleich nach.",
  pt: "Claro, vou ver isso agora mesmo.",
  it: "Certo, ci guardo subito.",
  ja: "わかりました、調べてみますね。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  zh: "好的，我帮你查一下。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  "zh-Hant": "好的，我幫你查一下。",
};
/** The first line for a plan that starts or steers a task, which runs in the background (`planStartsTask`). */
const TASK_ACK_LINES: Readonly<Record<LineVoice, string>> = {
  en: TASK_STARTED_LINE,
  // biome-ignore lint/security/noSecrets: a Korean sentence, not a secret.
  ko: "알겠어요. 백그라운드에서 진행하고 여기로 알려드릴게요.",
  es: "Me pongo con eso. Se hace en segundo plano y te aviso por aquí.",
  fr: "Je m'en occupe. Ça se fait en arrière-plan et je te fais signe ici.",
  de: "Mach ich. Das läuft im Hintergrund, und ich melde mich hier wieder.",
  pt: "Deixa comigo. Isso segue em segundo plano e eu aviso por aqui.",
  it: "Ci penso io. Va avanti in background e ti aggiorno qui.",
  // biome-ignore lint/security/noSecrets: a Japanese sentence, not a secret.
  ja: "わかりました。バックグラウンドで進めて、ここでお知らせしますね。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  zh: "好的，这就开始。在后台进行，有结果我会在这里告诉你。",
  // biome-ignore lint/security/noSecrets: a Chinese sentence, not a secret.
  "zh-Hant": "好的，這就開始。在背景進行，有結果我會在這裡告訴你。",
};
/** Code's first line for work (`task`: a task that runs in the background) in the person's language (`inVoice`). */
const workAckLine = (language: string | undefined, task: boolean): string => inVoice(task ? TASK_ACK_LINES : WORK_ACK_LINES, language);

/** Said in the chat of a message that waits because your Sylo cannot start turns at all right now, by why. */
export const WAITING_LINES: Readonly<Record<"away" | "move", string>> = Object.freeze({
  away: "Open Sylo on one of your devices and I'll pick this up.",
  move: "I'm in the middle of a move. I'll pick this up as soon as it's done.",
});

/** The line a turn reads when the message it answers waited a minute or more before anything started on it (`WAITED_NOTE_MS`). */
export function waitedLine(waitedMs: number): string {
  const minutes = Math.max(1, Math.round(waitedMs / 60_000));
  return `This message waited ${minutes} ${minutes === 1 ? "minute" : "minutes"} before you saw it: nothing had started on it until now.`;
}

/** Where the chats told that a message waits are kept: JSON, chat to the newest waiting seq the line covered (`ChatTurns.#sayWaiting`). */
export const WAIT_TOLD_KEY = "wait-told";
/** The newest message `STILL_LINE` was said for, as a number: a turn resumed or tried again on the same messages does not say it a second time. */
export const STILL_TOLD_KEY = "still-told";

/**
 * A drive that stopped with a person's message waiting, no turn running and nothing armed to start one (`Turns.drive`), content-free. `drive`: an
 * exit that left work unarmed, whichever it was (so a path nobody thought of names itself in the logs); `no_model`: no model is set, so nothing
 * can start; `away` and `move`: the host did not start turns at all (a task's key alone is held, or a move is under way).
 */
export interface StarvedReport {
  readonly cause: "drive" | "no_model" | "away" | "move";
  /** How long the oldest waiting message of the person's had waited. */
  readonly waitedMs: number;
  /** The person's messages waiting, in every chat, and the number of chats they are in. */
  readonly pending: number;
  readonly chats: number;
  /** What the drive did about it: armed at once, armed after `STARVED_BACKOFF_MS` (it starved before with no turn between), or nothing. */
  readonly rearmed: "now" | "backoff" | "none";
}

/**
 * A turn that failed with these is tried once more: the model's trouble may pass. A refused key, no money or an unknown model won't, and a
 * rate limit is left to its own notice ("Try again in a moment") instead of being asked again at once, which a limited provider would refuse.
 */
const PASSING: readonly Notice[] = Object.freeze(["lost_thread", "model_down", "model_overloaded"]);

/**
 * Where the messages a failed turn put back on the queue are held: JSON with their seqs, kept with the checkpoints so a restart keeps the
 * hold. Per chat, only a message of that chat newer than the held ones starts a turn on them, so a broken model is asked again when the person
 * writes, not on every alarm; the other chats' messages are not held by it.
 */
export const HELD_KEY = "held-messages";
/** A note of a command a turn went on without, as it is stored (`ChatTurns.#detached`): read back untrusted. */
interface StoredNote {
  readonly action?: unknown;
  readonly at?: unknown;
  readonly reads?: unknown;
}

/** Where the actions of `sylo mac` commands a turn went on without are kept until their results are read (`ChatTurns.#detached`). */
export const MAC_NOTES_KEY = "mac-calls-detached";

/** The type of the person's turns, which `chats.ts` builds: a name here so a host that only holds one keeps its import. */
export type { ChatView, Turns } from "./chats.ts";

/** The checkpoint key of a chat's turn: one runs at a time in each chat (`chats.ts` files a side chat's under its own thread). */
export const FRONT_TURN_KEY = "front-turn";

/**
 * Where the plans the intake call made are kept, each with the seqs of the messages it read (JSON, `IntakeRecord`): written before the plan's first command runs, so a
 * message's plan never runs twice, and cleared with the turn that took those messages.
 */
export const INTAKE_KEY = "intake";

/** The first thing a turn showed for the person's messages (the log line `turn.first_line`). */
export interface FirstLineReport {
  readonly source: "frame" | "ack" | "reply" | "still";
  readonly sinceDeliveredMs: number;
}

/** What a turn's plan looked like to the board answer, content-free: counts, a code and durations (the log line `turn.plan_shape`). */
export interface PlanShapeReport {
  readonly items: number;
  /** Items by the route the call named: questions, steers, and the rest (a task started, stopped or held). */
  readonly answer: number;
  readonly steer: number;
  readonly work: number;
  /** Know items whose `about` the call gave, and those code filled in (`withSteeredAbout`, `boardAnswerOf`). */
  readonly aboutGiven: number;
  readonly aboutFilled: number;
  /** The clause of `boardAnswerOf` that failed, or `answered`. */
  readonly why: BoardAnswerWhy | "answered";
  /** Whether the turn's model ran at all after the plan. */
  readonly loopRan: boolean;
  readonly intakeMs: number;
  /** ms since the messages arrived to the first thing shown for them (`FirstLineReport`); absent when nothing was. */
  readonly firstMs?: number;
  /** ms since the messages arrived to the turn's end. */
  readonly answerMs: number;
}

/** What the intake call made of a batch of the person's messages, content-free: counts, the routes' names and durations (the log line `turn.intake`). */
export interface IntakeReport {
  /** `planned`: its plan ran; `unplanned`: the call gave none (a first line may still have gone out); `kept`: a plan saved earlier was used and no call was made. */
  readonly outcome: "planned" | "unplanned" | "kept";
  readonly items: number;
  /** How many routine titles the call was given (a count only). */
  readonly routines: number;
  /** How many items took each route. */
  readonly routes: Readonly<Partial<Record<"new" | "steer" | "stop" | "answer" | "hold", number>>>;
  /** How many items named each `wants` (`INTAKE_WANTS`); absent when none named one. */
  readonly wants?: Readonly<Partial<Record<"know" | "made" | "done", number>>>;
  /** Lab: how many items are changes to their Vault or autonomy (`own: true`), and how many routed `new` as code reads them (`routeOf`), not as the model wrote the route. Absent without a plan. */
  readonly own?: number;
  readonly newRouted?: number;
  /** How many items said the answer needs no look-up (`looks: false`): a turn of those alone answers from what the model knows, with no thinking. Absent when none did. */
  readonly fromMemory?: number;
  /** ms from the call's start to the first character of the first line. */
  readonly firstMs?: number;
  /** ms from the call's start to its end. */
  readonly planMs?: number;
  /** Lab: what every intake call of the batch cost, and how many were made. */
  readonly costUsd?: number;
  readonly calls?: number;
  /** No longer set: the plan is not read again for a word floor (kept so the host's counts still read). */
  readonly missed?: number;
  /** Lab: the know items, those with an `about`, and whether the first line answered from the board (`boardAnswerOf`). */
  readonly know?: number;
  readonly about?: number;
  readonly boardAnswer?: boolean;
  /** Lab: how many facts the plan proposes to keep (`keep` entries), a count only. Absent without a plan. */
  readonly keeps?: number;
  /** No longer set: there is no second look at the sentences the plan left unkept. */
  readonly floor?: number;
  readonly floorKept?: number;
}

/** What became of an act the plan named (`IntakeAct`): counts and codes, never a word of the person's. */
export interface IntakeActReport {
  readonly kind: ActKind;
  /** `dropped`: a check of code's failed (`why`); the others are the host's receipt: a run `started` or already `running`, or the act `refused`/`done`. */
  readonly outcome: "dropped" | "started" | "running" | "done" | "refused";
  readonly why?: ActDrop;
}

/** A plan the intake call made, as it is kept (`INTAKE_KEY`). */
interface IntakeRecord {
  /** The person's messages the plan read. */
  readonly seqs: readonly number[];
  readonly thread?: string;
  /** `pending`: written before the first command ran; `done`: the commands ended (or none was to run). */
  readonly state: "pending" | "done";
  /** The first line the plan wrote; it went out only when `ackCommitted` is not false (a record from before this field was written had committed it at once). */
  readonly ack?: string;
  /** False while the first line is not stored: a plan with something left for the turn's model never stores it, and a restart must not tell the model "you said" it. */
  readonly ackCommitted?: boolean;
  /** What the turn reads of it (`receiptLine`); while `pending`, the words that say some of it may not have run. */
  readonly line: string;
  readonly plan?: IntakePlan;
  /** The commands that changed something or were refused, as lines of the turn's claim ledger. */
  readonly claims?: readonly string[];
  /** A command of the plan ran and ended well. */
  readonly ran?: boolean;
  /** The plan handed every message it read on whole and its first line went out (`handedOnWhole`): the turn that takes them makes no model call of its own. */
  readonly handedOn?: true;
  /** The messages of it the plan did whole, each by itself (`handedSeqs`), its first line out: a turn that takes only these makes no model call of its own. */
  readonly handed?: readonly number[];
  /** The acts (`encodeAct`) its commands made, or may have made (a task start): the follow-up of the turn that takes these messages is barred from them (`ActsMade`). */
  readonly acted?: readonly string[];
  /** The plan steered a task that was going and the steer went through (`steersTask`): the one line the person reads in place of the run's "isn't done" (`steeredLineOf`). */
  readonly steered?: string;
}

/** What code's own message for a turn carried (`TurnsHost.codeTurn`), content-free: counts and kinds only. */
export interface CodeTurnReport {
  /** The kinds of act code did or refused, one entry each. */
  readonly kinds: readonly string[];
  /** The questions about state it read (a reminders list, the Tasks list, notes, pages). */
  readonly reads: number;
  /** Whether the message ends on an offer or a proposal code made (a line the next plain yes sets). */
  readonly offered: boolean;
  /** How many alternatives that offer or proposal holds. */
  readonly alternatives: number;
}

/** What a turn takes from a batch's intake. */
interface IntakeTaken {
  readonly line: string;
  readonly claims: readonly string[];
  readonly ran: boolean;
  /** A first line went out for these messages. */
  readonly acked: boolean;
  /** True: every item of the plan is a question (`questionTurnOf`): the turn answers once, in one reply (`MessageTurnWay.questionTurns`). */
  readonly question?: true;
  /** Every item of the plan is an `answer` that carries no act: nothing was asked to be done (`answersOnly`), though some may look things up. */
  readonly answersOnly?: true;
  /** With `question`: no item needs a look-up (`answersFromWhatItKnows`): the turn's commands are refused and it answers from what it knows (`ChatTurns.#noLookupTool`). */
  readonly fromMemory?: true;
  /** An item of the plan is asked of their Claude Code sessions (`sessionAskOf`): this turn is never moved on, since only a turn may type into a session. */
  readonly sessions?: true;
  /** Every item of the plan changes their Vault or their Sylo's own autonomy (`ownAskOf`): the turn's first `task start` is refused once (`ChatTurns.#refusingOwnStart`). */
  readonly own?: true;
  /** The first lines that went out for them, as the person was told them: the words the turn's own reply never says again (`ReplyWriter`'s `said`). */
  readonly acks: readonly string[];
  /** Every plan behind them handed its messages on whole (`IntakeRecord.handedOn`). */
  readonly handedOn: boolean;
  /** The messages of the plans that did: a turn skips its model only when all of its own are among them. */
  readonly handed: readonly number[];
  /** The acts the plans' commands made, or may have made (`IntakeRecord.acted`): the turn hands them on to its follow-up. */
  readonly acted: readonly string[];
  /** A plan steered a task that was going and it went through (`IntakeRecord.steered`). */
  readonly steered?: string;
  /** The plan was a chat (`chatOnly`) and its line is `CHAT_RECEIPT`: the turn's request holds none of the plan's words. */
  readonly chat?: true;
}

/** The most messages a turn reads by id for the replies it answers: a reply to something far back is rare, and each is one read. */
const MAX_TARGET_READS = 4;

/** Content-free: counts, codes and durations. */
export interface TurnReport extends AgentRunResult {
  /** What started it: the person's messages or an outcome, their reaction, a reaction turn that handed on to it, or a greeting. */
  readonly started: TurnKind | "handed_on";
  /** The person's messages the turn took, steering included. */
  readonly taken: number;
  readonly durationMs: number;
  /**
   * How long the earliest of the person's messages it took waited for it to start: undefined for a turn no message started, and for one a
   * restart cut off, whose start this object did not see.
   */
  readonly waitedMs?: number;
  readonly notice: Notice | undefined;
}

/** Content-free: why the model failed (as the notice would say it, and as its code: `AgentRunResult.failure`), and how far the turn had got. */
export interface RetryReport {
  readonly notice: Notice;
  readonly steps: number;
  readonly toolCalls: number;
  readonly failure?: RunFailure;
}

/** Content-free. */
export interface ResumeReport {
  readonly steps: number;
  readonly stalls: number;
  /** The alarm's retries, as the host counts them. */
  readonly retryCount: number;
}

/** One call of `drive()`: the host's alarm. */
export interface DriveSlice {
  /** When the alarm must have returned, in the host's time; work that would run past it waits for the next alarm. */
  readonly endsAt: number;
  /** How many times the host's runtime has retried this alarm after it failed. */
  readonly retryCount: number;
}

export interface TurnsOptions {
  readonly limits?: RunLimits;
  readonly inbox?: InboxTiming;
  /** How long the intake call (`MessageTurnWay.intake`) may take before the turn goes on without a plan: `INTAKE_MS` when absent. */
  readonly intakeMs?: number;
  /** Lab: how long the intake calls may say nothing in all before the turn goes on without a plan: `INTAKE_STALL_MS` when absent. */
  readonly intakeStallMs?: number;
  /** After a step, the next starts only if a slice has this much time left. Five minutes covers a model call with its retries, and commands. */
  readonly stepReserveMs?: number;
  /** A turn resumed this many times without completing a step is given up, with a message saying so: a turn can't crash its object forever. */
  readonly maxStalls?: number;
  /**
   * A turn whose own work failed this many alarms in a row (`TurnCheckpoint.failures`) is given up the same way. An alarm retried because something else failed it (a task's
   * launch) gives up no turn: the slice's retry count is not the turn's.
   */
  readonly maxRetries?: number;
  /** When a reaction starts a turn, and how many may. */
  readonly reactions?: ReactionRules;
  /** How a turn the person's messages started works, where a loop mode changes it: the loop's own way for each member left out. */
  readonly message?: MessageTurnWay;
  /**
   * The conversation keeps its own work (`work-history.ts`): a message turn's commands and results are replayed in later turns, a long history is
   * summarised instead of cut, and a long turn summarises its own older steps. Only for a loop mode that sets it.
   */
  readonly keepsWork?: true;
  /**
   * The person's words in a message turn are read first by one call of the turn's own model, which names every ask in a first line and types each as new,
   * steer, stop, answer or hold; its plan runs as the turn's own commands before the turn reads the words (`intake.ts`). Only for a loop mode that sets it, and
   * needs `TurnsHost.workLedger`.
   */
  readonly intake?: true;
}

/** What a loop mode may change of how a turn the person's messages started works (`TurnsOptions.message`). */
export interface MessageTurnWay {
  /** How much it thinks before each reply, in place of the loop's `MESSAGE_THINKING`. */
  readonly thinking?: ThinkingLevel;
  /** Lab: a plan's first line is shown by code this long after the message arrived when the turn has shown nothing (`ChatTurns.#holdFloor`). */
  readonly firstLineMs?: number;
  /** Lab: the silence guard's time, in place of `TURN_SILENCE_MS`. */
  readonly silenceMs?: number;
  /** True: a plan's task start refused for a task already on the job is passed on to that task as a steer (`executeIntake`). */
  readonly steerFirst?: true;
  /** A turn whose plan holds only questions (`TurnCheckpoint.questionTurn`) answers once, in one reply, within these bounds. */
  readonly questionTurns?: {
    readonly readHoldMs: number;
    readonly turnMs: number;
    readonly answerByMs?: number;
    readonly thinking?: Exclude<ThinkingLevel, "off">;
    readonly memoryThinking?: ThinkingLevel;
    readonly startsTasks?: true;
    /** What a refused look-up is told in place of `QUESTION_NO_LOOKUP`. */
    readonly noLookupLine?: string;
    /** A read of the person's own memory passes the no-look-up refusal. */
    readonly readsOwnMemory?: true;
    /** A refused look-up lets a web search or read through. */
    readonly looksUp?: true;
  };
  /** What a command it goes on without should lead it to do next, in place of the loop's "answer the person now: say it's still going". */
  readonly heldCallHint?: string;
  /** True: the prompt lists the tasks going as a ledger (`PromptInput.ledger`). */
  readonly ledger?: true;
  /** True: a chat turn's first call starts while the intake call is out and is adopted only on a byte-equal request (`FirstCall`). */
  readonly speculateFirst?: true;
}

/** What `#messageRun` sets of a run's options. */
type MessageRunOptions =
  | "offerEnd"
  | "claimsActsOnly"
  | "memoryMessage"
  | "settled"
  | "sessionReads"
  | "limits"
  | "nudge"
  | "watch"
  | "dropsNonReplies"
  | "said"
  | "instructed"
  | "warnLastStep"
  | "handOff"
  | "startedNote"
  | "waitNote"
  | "stillRunning"
  | "computer"
  | "backToJobNote"
  | "thinking"
  | "askOnly"
  | "steeredLine"
  | "restartsOnSteer";

const STEP_RESERVE_MS = 5 * 60_000;
const MAX_STALLS = 3;
const MAX_RETRIES = 3;

/** A turn's state while it runs here, which its run reads from its first moment. */
interface Turn {
  /** The newest checkpoint, without its run: what every save writes with the run's state. */
  checkpoint: TurnCheckpoint;
  taken: number;
  /** The inputs the model has read, by seq: the person's messages among them are ones the turn may react to. */
  readonly read: Set<number>;
  /** The person's messages in the turn's history window: all it was shown, which a row it writes may paraphrase (`reading`). */
  readonly shown: readonly number[];
  /** The person's messages the turn started on, as they wrote them: the nudge reads their shape (`holdsDetailShape`). */
  readonly said: string;
  /** A reaction turn that hasn't begun to write: presence stays as it is. */
  quiet: boolean;
  /** Something of the turn's reply has gone out: a delta or a message. */
  sent: boolean;
  /** A greeting turn that gave way to the person's message before its first word: nothing of it goes out, ever (rule 217). */
  gaveWay: boolean;
  /** The message the turn's reply is streaming, by id: a delta naming another starts a new message. */
  lastSent?: string | undefined;
  /**
   * The message that carries the quote `sylo chat reply` asked for and the lead `sylo about show --tell` asked for, once its first delta went out, until it
   * is committed (rules 261 and 78).
   */
  quoting?: Opening | undefined;
  /** The run's messages as it last saved them, for the record a mode that keeps work writes as the turn ends. */
  saved?: readonly Message[] | undefined;
  /** Your Sylo's messages the turn committed, by seq. */
  readonly wrote: number[];
  /** By command id: how many of `wrote` were out when its step was saved, so the record replays each step in its place among them (`markSteps`). */
  readonly placed: Map<string, number>;
  /** A first line for the person's messages went out before the turn's model was called (`intake`). */
  acked: boolean;
  /** Ends the progress line the turn shows now (one step, `ChatTurns.#progress`): its commands are done, or the turn has something else to show. */
  progressEnd?: (() => void) | undefined;
  /** Lab: the plan's held first line is the step the turn shows (`ChatTurns.#holdFloor`), so the silence guard says nothing over it. Memory only. */
  floorShown?: true;
  /** The first lines the intake committed for the person's messages the turn took, as they were committed: its reply cuts a repeat of one from its start. */
  readonly acks: string[];
  /** Code confirms standing behaviour for this message (a receipt told, or a standing cue in the person's words): the model's acknowledgements and promises of it are cut (`ReplyWriterOptions.instructed`). */
  instructed: boolean;
  /** The person's message asked the instruction writer and code kept nothing: only a model's claim of a kept or dropped instruction is cut from its reply (`withoutInstructionEcho`). */
  claims: boolean;
  /** What a reply the cut left empty says in its place: the not-kept or nothing-to-forget line of a message that asked the writer and had no receipt. */
  standingFloor?: string | undefined;
  /**
   * The person asked to stop while this was the turn running here (`Turns.stop`), also once its run had ended and before the turn closed: a stop its ended run could not take.
   * The turn is then never tried again (`#retry`), handed on as a task (`#movedOn`) nor carried on in the next slice (`#close`). Memory only.
   */
  stopAsked?: true;
  /** The commands the intake plan ran that changed something or were refused: lines of the claim ledger the turn's last reply is checked against. */
  readonly intakeClaims: string[];
  /** The acts the intake plan's commands made, or may have made: the follow-up of the turn is barred from them as from the acts of the turn's own commands. */
  readonly intakeActs: string[];
  /** The intake plan steered a task that was going, and the steer went through: the line the person reads if the run's reply is lost or its command refused Memory only: a restart reads it from the plan's record. */
  intakeSteered: string | undefined;
  /** The plan only answers (`questionTurnOf`): nothing was asked to be done, so the run's lost call says no "That isn't done". Memory only. */
  askOnly: boolean;
  /** An intake command ran and ended well: the turn's reply is not asked whether it promises work that nothing does. */
  intakeRan: boolean;
  /** The plan said every item of this question turn is answered from what the model knows: no command (`ChatTurns.#noLookupTool`). */
  fromMemory: boolean;
  /** The plan holds a session ask (`sessionAskOf`): the turn is never moved to the background. Memory only, like `fromMemory`. */
  sessionAsk: boolean;
  /** Every item of the plan is a change to their Vault or autonomy (`ownAskOf`): the turn's first `task start` is refused once. Memory only. */
  ownAsk: boolean;
  /** Lab: the person's own data put into the turn's context outside their messages (brief, notes index, Lately, recalled notes, general memory): sources for a date's month (`replyFacts`). */
  memory: string;
  /** The intake call gave no plan (`IntakeRead.unsorted`): the run reads the code-chosen route line. */
  unsorted: boolean;
  /** The conversation's op ledger as this turn read it (`TurnView.ops`): the claim check reads the rows, and a lab reply must cite one for a Mac or session act. */
  readonly ops: readonly OpRow[];
}

interface Running extends Turn {
  readonly run: AgentRun;
}

/**
 * Whether a turn that has ended put the questions it took to the person: it did not fail, ended on no notice, put nothing back on the queue (a failed turn's are
 * restored), and answered, so it spoke or put a card. A turn that said nothing has put nothing to them, and the question stays open for the next turn to raise.
 */
export function putQuestions(result: Pick<AgentRunResult, "outcome" | "answered">, notice: unknown, requeued: boolean): boolean {
  return result.outcome !== "failed" && result.answered && notice === undefined && !requeued;
}

/** The outcomes after which a reaction turn that asked to hand on does: it ended by itself, not stopped and not failed. */
const HANDS_ON_AFTER: readonly AgentRunResult["outcome"][] = ["done", "step_cap", "cost_ceiling"];

/**
 * How much a turn the person's messages started thinks before each reply. Low, not off: with none it settles on a reply before it has looked
 * (asking which page or list they meant, or saying it can't), where a little planning works out what they most likely meant and looks for it.
 * Reaction and greeting turns stay off, as their answer is a few words.
 */
const MESSAGE_THINKING = "low";

/** How much a turn the person's messages started thinks in a mode that sets its turns' way (or none): the mode's own, else the loop's `MESSAGE_THINKING`. */
export function messageThinking(way: Pick<MessageTurnWay, "thinking"> | undefined): ThinkingLevel {
  return way?.thinking ?? MESSAGE_THINKING;
}

/** What a digest of the op ledger adds to a turn's `replaysOutside` mark: its done rows hold lines the Mac answered, outside words in view (`opLedgerMessage`). */
function outsideMark(ledger: { readonly outside: boolean } | undefined): { readonly work?: true; readonly asks?: true } {
  return ledger?.outside === true ? { work: true, asks: true } : {};
}

/** What `sylo note add` answers when a note holds the words: saved just now, or already there. Any other answer (a hold for a replacement, a refusal) is not a keep. */
const SAVED_NOTE = /^(?:Saved note #\d+|Saved\.|That's already in your notes as)/u;

/** What kind of work the plan's items were, marked on the taken plan: a session's ask, a question, one answered from what it knows. */
function withKinds(taken: IntakeTaken, items: readonly CompiledItem[]): IntakeTaken {
  const owned = ownAskOf(items) ? { ...taken, own: true as const } : taken;
  const asked =
    items.length > 0 &&
    items.every(
      (item) =>
        item.route === "answer" &&
        item.act === undefined &&
        item.watch === undefined &&
        item.own === undefined &&
        item.sessions === undefined &&
        item.know === true,
    );
  const sorted = sessionAskOf(items) ? { ...owned, sessions: true as const } : owned;
  const marked = asked ? { ...sorted, answersOnly: true as const } : sorted;
  return questionTurnOf(items) ? { ...marked, question: true, ...(answersFromWhatItKnows(items) ? { fromMemory: true as const } : {}) } : marked;
}

/**
 * Whether the person only asked: every message of the turn ends in a question mark, and the plan did nothing (no act, no task) or never came (`unsorted`). A plan whose items the compile
 * could not mark as answers (a paraphrased question, a failed call) still asked for nothing to be done, so a lost call in that turn is never "That isn't done".
 */
function askedOnly(read: IntakeRead, first: IntakeTaken | undefined): boolean {
  return onlyAnswers(first, read.kept);
}

/** Whether a taken plan only answers questions (`answersOnly`): the turn asked for nothing to be done. */
function onlyAnswers(...taken: readonly (IntakeTaken | undefined)[]): boolean {
  return taken.some((each) => each?.answersOnly === true);
}

type QuestionBounds = NonNullable<MessageTurnWay["questionTurns"]>;

/** The person's own memory: reading it is never the look-up a question that needs none is spared (notes, details, the journal, pages). */
function readsOwnMemory(namespace: string): boolean {
  return namespace === "note" || namespace === "details" || namespace === "journal" || namespace === "page";
}

/** The inputs of a message turn with what its notes call to mind and the lines told beside the person's words (`ChatTurns.#recalled`), and what is kept of them. */
interface RecalledInputs {
  readonly inputs: readonly TurnInput[];
  readonly added: string;
  /** What the notes' recall alone put into the input: the person's own data, unlike the rest of `added` (the model's ack, hints, packet, static lines). */
  readonly recall?: string;
  readonly hub?: string;
  readonly memory?: { readonly text: string; readonly marker: MemoryMarker };
}

/**
 * Whether the turn a message starts is guessed to be a question turn (`ChatTurns.#speculate`): measured on the local rig, a plan that only files the ask is a question turn for
 * a question and for a statement of a fact alike (it wants to know, and answers), and not for a word or two with no question mark ("shorter", "thanks"), which is a correction
 * or an acknowledgement. A wrong guess costs one aborted call.
 */
const guessesQuestion = (said: string): boolean => [...said.trim()].length > 15;

export type { SpeculateReport };

/** The hook that places a turn's map, told which turn it is (its held places are the turn's own): none where the host has none (every mode but lab's). */
function placeForTurn<C>(host: Pick<TurnsHost<C>, "placeBlock">, turnId: string): ((text: string) => Promise<string>) | undefined {
  const place = host.placeBlock;
  return place === undefined ? undefined : (text) => place.call(host, text, turnId);
}

/** The sources of a turn's reply: named from its own results; none where the host has none (every mode but lab's). */
function sourcesOfTurn<C>(host: Pick<TurnsHost<C>, "sources">, links: () => boolean): Pick<AgentRunOptions<C>, "sources" | "keepsLinks"> {
  return host.sources === undefined ? {} : { sources: {}, keepsLinks: links };
}

/** Lab: the sources paragraph code wrote under a reply is cut from what the model reads, so it never learns to write one itself. */
function sourcesCut(messages: readonly Committed[], hostHasSources: boolean): Committed[] {
  return hostHasSources ? withoutSourcesInHistory(messages) : [...messages];
}

/**
 * What one person's chats share, built once by the router (`chats.ts`) and handed to every `ChatTurns`: a ledger or a cache kept twice over the same key would
 * each hold what the other has not read.
 */
export class TurnsShared {
  /** The commands this conversation's turns released and that still run (`InFlightCommands`). */
  readonly inflight = new InFlightCommands();
  /** How the `sylo mac` commands those turns released ended, until a turn tells the conversation (`LateResults`). */
  readonly late = new LateResults();
  readonly notes = new Map<string, { readonly action: string; readonly at: number; readonly reads?: true }>();
  saving: Promise<void> = Promise.resolve();
  lostLoaded: Promise<void> | undefined;
  noteSeq = 0;
  /** The summary being made, one at a time. */
  compacting: Promise<void> = Promise.resolve();
  /** What each thread keeps of its own work, for a mode that keeps it (`TurnsOptions.keepsWork`); none otherwise. */
  readonly works: WorkKeeper | undefined;
  /** The state block each message turn was sent, to replay it where it stood (`state-ledger.ts`). */
  readonly states: StateLedger;
  /** What became of the buttons turns showed, kept once each as it settled (`card-notes.ts`). */
  readonly cardNotes: CardNotes;
  /** Who owns each message of the person's: the one gate every message of ours about them passes (`ask-ledger.ts`). */
  readonly asks: AskLedger;

  constructor(host: Pick<TurnsHost<never>, "checkpoints" | "askDropped" | "failed">, options: TurnsOptions = {}) {
    this.asks = new AskLedger(host.checkpoints, {
      dropped: (report) => host.askDropped?.(report),
      failed: (error) => host.failed?.(error),
    });
    this.works = options.keepsWork === true ? new WorkKeeper(host.checkpoints) : undefined;
    this.states = new StateLedger(host.checkpoints);
    this.cardNotes = new CardNotes(host.checkpoints);
  }
}

/** One chat's turns: the machine of one turn at a time in one chat, whose later messages steer it. The person's chats are the router's (`chats.ts`, `Turns`). */
export class ChatTurns<C> {
  readonly #host: TurnsHost<C>;
  readonly #limits: RunLimits;
  /** The commands this conversation's turns released and that still run (`InFlightCommands`). */
  readonly #inflight: InFlightCommands;
  /** The earliest time this drive asked the host to drive again, if it did (`#arm`): the post-condition of `drive` reads it. */
  #armedAt: number | undefined;
  /** Lab: the held first line's timer (`#holdFloor`), until it fires or the turn ends. */
  #floor: unknown;
  /** The running turn's silence guard (`#watchSilence`), until it fires or the turn ends. */
  #silence: unknown;
  /** When each chat was last told a message of it waits (`#tellWaiting`), by thread: that line is words in the chat, so silence counts from it. */
  readonly #waitLineAt = new Map<string, number>();
  /** The last drive starved and no turn has started since: another that starves waits `STARVED_BACKOFF_MS`, so a drive that cannot start anything cannot spin. */
  #starvedBefore: boolean = false;
  /** Told that no model is set while a message waits: once per wait, until a turn starts. */
  #noModelTold: boolean = false;
  /** The chats told that a message of theirs waits, with the newest waiting seq the line covered (`WAIT_TOLD_KEY`); `unread` until first asked. */
  #waitTold: Map<string, number> | "unread" = "unread";
  /** The reply the turn running here is writing: the newest of the person's messages it covers, and the first message it committed since (`openerOf`). */
  #opener: { readonly turnId: string; readonly upTo: number; messageId: string | undefined } | undefined;
  /** The turns that ended answered in a mode that keeps a late read quiet (`quietLateReads`): ids only, in memory, the newest `MOVED_KEPT`. */
  #answered = new Set<string>();
  /** The turns that are question turns in a mode that has them (`questionTurns`): ids only, in memory, the newest `MOVED_KEPT`. A late read of one rides the next turn. */
  #questioned = new Set<string>();
  /** How the `sylo mac` commands those turns released ended, until a turn tells the conversation (`LateResults`). */
  readonly #late: LateResults;
  readonly #notes: TurnsShared["notes"];
  readonly #shared: TurnsShared;
  readonly #inbox: InboxTiming;
  readonly #stepReserveMs: number;
  readonly #maxStalls: number;
  readonly #maxRetries: number;
  readonly #reactions: ReactionRules;
  readonly #message: MessageTurnWay;
  /** What each thread keeps of its own work, for a mode that keeps it (`TurnsOptions.keepsWork`); none otherwise. */
  readonly #works: WorkKeeper | undefined;
  #running: Running | undefined;
  readonly #states: StateLedger;
  /** What the last view's history was rebuilt from beyond its messages (`#view`), to tell the first view after it moves. Memory only: a restart declares nothing. */
  #rebuilt: string | undefined;
  readonly #cardNotes: CardNotes;
  /** How long the messages a turn began with waited for it, by its id, until it ends (`TurnReport.waitedMs`). */
  readonly #waited = new Map<string, number>();
  /**
   * Messages a failed turn held that a newer message let go (`#unheld`), until a turn takes them: they waited for the person's next message,
   * not for that turn, so its wait is counted from the messages it is the first to take.
   */
  readonly #released = new Set<number>();
  /** The seqs of the messages put back on the queue and held (`#unheld`); `unread` until first asked. */
  #held: ReadonlySet<number> | "unread" = "unread";
  /** What code settled, as the turn `turn` read it (`#settledLine`). */
  #settled: { readonly turn: string; readonly text: Promise<string | undefined> } | undefined;
  /** The messages as they were stored, by the reading of them a turn was given (`#withReplies`). */
  readonly #asked = new WeakMap<object, Committed<PersonMessage> & { readonly text: string }>();
  /** The message whose words the person selected to reply to, by the same reading: what is given of it is its writer's, not theirs (`#replays`). */
  readonly #selectedIn = new WeakMap<object, Committed>();
  /** The front turn's state as it last saved it, for its trace: a checkpoint read back after a restart holds the same. */
  #traceState: { readonly turnId: string; readonly state: RunState } | undefined;
  /** The queued messages handed to the running turn: they're its to take, and not a new batch. */
  readonly #handed = new Set<number>();
  /** The seqs of the messages seen in the queue or the transcript that came over Slack (`PersonRecord.via`): a turn that took one is not the owner's (`ownersTurn`). */
  readonly #viaSeen = new Set<number>();
  /** The turns this chat started, newest `MOVED_KEPT`: ids only, in memory, so a call that names a turn of the past still finds its chat (`holds`). */
  #ran = new Set<string>();
  /** The side thread this chat is, or undefined for the main chat: a turn takes one thread's messages (the client protocol, rule 55). */
  readonly #thread: string | undefined;
  #typingAt: number | undefined;
  /** The words the host was last told a batch waits with (`prepare`), so a batch that did not change is not offered again. */
  #prepared: string | undefined;
  // Routing, starting, resuming and ending are handled one at a time, so a message is either steered into the running turn or starts the next
  // one, never both.
  #exclusive: Promise<unknown> = Promise.resolve();
  #driving: Promise<void> | undefined;
  /** Ends the call for the quick replies under the last reply, when one is out (`#buttonsAfter`). */
  #cancelChips: (() => void) | undefined;
  /** The plans the intake call made, as `INTAKE_KEY` keeps them; `unread` until first asked. */
  #intakeKept: IntakeRecord[] | "unread" = "unread";
  /** Lab: when the turn's messages arrived and whether something has been shown for them yet (`TurnsHost.firstLine`). Memory only. */
  #lineClock: { readonly turnId: string; readonly arrived: number; told: boolean; firstMs?: number } | undefined;
  /** The intake of each message's batch while it is under way, by seq: a message is read once however many routes reach it. */
  readonly #intaking = new Map<number, Promise<void>>();
  /** The stop of each intake under way (its call and its plan's commands): the person's stop ends them all, even before the turn has begun to run. */
  readonly #intakeStops = new Set<AbortController>();
  /** What the intake plan of a turn is doing (`intake`): the turn it is for, how many of its executions run now, and whether the plan left a thing for the model. */
  #planMark: { readonly turnId: string; executing: number; left: boolean; done?: string | undefined; words?: string | undefined } | undefined;
  /** The tool of the turn running here, which the intake plan's commands of a message that joins it go through. */
  #turnTool: { readonly turnId: string; readonly tool: SyloTool<C> } | undefined;
  /** Edits of `INTAKE_KEY`'s records, one after the other. */
  #intakeQueue: Promise<unknown> = Promise.resolve();
  /** The end of the last plan's commands: the next plan's wait for it. */
  #planLock: Promise<void> = Promise.resolve();
  /** While code writes the facts the plan proposes (`#keepStated`), a refused write shows no failed step. */
  #quietKeep: boolean = false;
  /** The turns whose message is a memory message (`memoryMessage`): no free text shows before code has settled what it asks. Ids only, in memory, the newest `MOVED_KEPT`. */
  #memoryTurns = new Set<string>();
  /** The turn whose `keepFact` kept facts, and their folded words: a model's own `note add` of one of them that the check refuses after that shows no failed step, as it is already kept. */
  #keptFacts: { readonly turnId: string | undefined; readonly folds: readonly string[] } | undefined;
  readonly #intakeMs: number;
  readonly #intakeStallMs: number;
  readonly #intakeOn: boolean;
  /** Who owns each message of the person's: the one gate every message of ours about them passes (`ask-ledger.ts`). */
  readonly #asks: AskLedger;
  constructor(host: TurnsHost<C>, options: TurnsOptions, thread: string | undefined, shared: TurnsShared) {
    this.#host = readingMasked(host, ["transcript"]);
    this.#thread = thread;
    this.#shared = shared;
    this.#inflight = shared.inflight;
    this.#late = shared.late;
    this.#notes = shared.notes;
    this.#asks = shared.asks;
    this.#works = shared.works;
    this.#states = shared.states;
    this.#cardNotes = shared.cardNotes;
    // A turn the person waits on never waits on one command for longer than its hold, whatever limits a mode gives it.
    this.#limits = options.limits ?? FRONT_TURN_LIMITS;
    this.#inbox = options.inbox ?? DEFAULT_INBOX;
    this.#stepReserveMs = options.stepReserveMs ?? STEP_RESERVE_MS;
    this.#maxStalls = options.maxStalls ?? MAX_STALLS;
    this.#maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.#intakeMs = options.intakeMs ?? INTAKE_MS;
    this.#intakeStallMs = options.intakeStallMs ?? INTAKE_STALL_MS;
    this.#intakeOn = options.intake === true;
    this.#reactions = options.reactions ?? REACTION_RULES;
    this.#message = options.message ?? {};
  }

  /** The host stored and acknowledged one of the person's messages: it joins a batch, steers the running turn, or waits. Returns at once. */
  admit(message: Committed<PersonMessage>): void {
    // Asking to stop stops the reply in progress now, like the stop button; the message itself then gets a short answer of its own.
    if (message.runId === undefined && isStopRequest(recordedWords(message))) {
      this.stop();
    }
    // A greeting that has sent nothing gives way, here and now, before any more of it can go out: the message starts the next turn (rule 217).
    // One still starting gives way as the route below reaches it, once it runs.
    const running = this.#running;
    if (running !== undefined) {
      giveWay(running);
    }
    this.#cancelChips?.();
    this.route();
  }

  /**
   * The host let a greeting start (rule 215): it runs once no turn runs and nothing else waits, at the next drive, which this asks for when
   * none is running. Returns at once.
   */
  greet(): void {
    this.#exclusively(async () => {
      if (this.#running === undefined) {
        this.#arm(this.#host.now());
      }
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** The person is typing, so an open batch waits for the rest of what they're writing. */
  typing(): void {
    this.#typingAt = this.#host.now();
    this.route();
  }

  /**
   * The person set a new emoji on message `seq` at `at`: one that differs from theirs before, which the host knows as it keeps it (rule
   * 126.1). If the message is one of your Sylo's and near the transcript's end, the reaction waits for a turn. Returns at once.
   */
  reacted(reaction: WaitingReaction): void {
    this.#exclusively(() => this.#reacted(reaction)).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * The conversation as the commands of the turn `turnId` reach it: one reaction, on the person's latest message in the thread the turn
   * answers in, and for a reaction turn, handing on to a turn that does the work (rules 127 and 129).
   */
  chat(turnId: string): Chat {
    return {
      react: (emoji) => this.#exclusively(() => this.#react(turnId, emoji)),
      handOn: () => this.#exclusively(() => this.#handOn(turnId)),
      reply: (words) => this.#exclusively(() => this.#replyTo(turnId, words)),
      lead: (words) => this.#exclusively(() => this.#lead(turnId, words)),
      skipOnboarding: (step) => this.#skipOnboarding(turnId, step),
      ...(this.#host.sideChats === undefined ? {} : { sideChats: this.#mainOnly(this.#host.sideChats) }),
    };
  }

  /** `chats` for a turn answering in the main chat; a turn in a side chat is refused (`seesSideChats`, the one predicate every cross-chat read asks). */
  #mainOnly(chats: SideChats): SideChats {
    const refuse = (): Promise<never> =>
      Promise.reject(
        new CommandError({ code: "not_allowed", message: "Only your main chat reads other chats.", hint: "In a side chat, work only on what is said in it." }),
      );
    return {
      threads: (signal) => (seesSideChats(true, this.#thread) ? chats.threads(signal) : refuse()),
      read: (chat, last, signal) => (seesSideChats(true, this.#thread) ? chats.read(chat, last, signal) : refuse()),
    };
  }

  /**
   * Whether the turn `turnId` is the person's own, live (the commands spec, rule 65): running here, not one their reaction started, and one
   * that has read a message of theirs. What your Sylo writes of a page there is theirs, as their own edit is, and pins what it changes. A
   * turn only a card's outcome started, or one their reaction handed on to, is not, until a message of theirs joins it: a reaction says yes
   * to your Sylo's words, which never become the person's own by it.
   */
  ownersTurn(turnId: string): boolean {
    const running = this.#running;
    if (running?.checkpoint.turnId !== turnId || running.checkpoint.reaction !== undefined) {
      return false;
    }
    // THE ONE BOUNDARY of the Slack gateway (spec 3.2): a turn that read, or was given, any message that came over Slack is never the owner's turn, with or without a device's
    // message beside it. Asked of the checkpoint (kept through a restart, carried to every follow-up) and of what this slice has seen of the queue (a steer, before it is saved).
    if (this.#overSlack(running)) {
      return false;
    }
    return [...running.read].some(isMessage) || yesHandedOn(running.checkpoint);
  }

  /** Whether the turn `turnId`, running here, read or was given words that came over Slack, or follows one that did: no mode frees it of the gates a turn that is not the owner's has. */
  overSlack(turnId: string): boolean {
    const running = this.#running;
    return running?.checkpoint.turnId === turnId && this.#overSlack(running);
  }

  /** Whether the turn read or was given a message that came over Slack: its checkpoint says so, or a message it took or began with was seen in the queue as one. */
  #overSlack(running: Pick<Turn, "checkpoint" | "read">): boolean {
    return running.checkpoint.via === true || [...running.checkpoint.input, ...running.read].some((seq) => this.#viaSeen.has(seq));
  }

  /**
   * The checkpoint with `via` when any message the turn began with or took (`resume.taken`) came over Slack, read from the transcript itself: a turn resumed after a restart or an
   * eviction knows from the sealed record, whatever its saved checkpoint held.
   */
  async #viaChecked(checkpoint: TurnCheckpoint, resume: RunState | undefined): Promise<TurnCheckpoint> {
    if (checkpoint.via === true) {
      return checkpoint;
    }
    const seqs = [...new Set([...checkpoint.input, ...(resume?.taken ?? []), ...(checkpoint.claimedFrom ?? [])].filter(isMessage))];
    const found = seqs.length === 0 ? [] : await this.#host.transcript.bySeqs(seqs);
    let over = false;
    for (const message of found) {
      if (message.from === "person" && viaOf(message) !== undefined) {
        this.#viaSeen.add(message.seq);
        over = true;
      }
    }
    return over ? { ...checkpoint, via: true } : checkpoint;
  }

  /** Marks the running turn as one that took words from Slack, in its checkpoint, from the messages `inputs` (the ones it was just handed). */
  #markVia(running: Turn, inputs: readonly RunInput[]): void {
    if (running.checkpoint.via !== true && viaMark(inputs).via === true) {
      running.checkpoint = { ...running.checkpoint, via: true };
    }
  }

  /**
   * Whether the turn `turnId` is the one more turn a reply's claim earned (`claimed.ts`) and no message of the person's has joined it: the person's own words
   * it carries are what a to-do or a reminder change in it is checked against (`followed`). It is not their live turn (`ownersTurn`), so it changes nothing
   * else of theirs.
   */
  claimedFollowUp(turnId: string): boolean {
    const running = this.#running;
    return running?.checkpoint.turnId === turnId && running.checkpoint.claimed === true && ![...running.read].some(isMessage);
  }

  /** The seq of the person's message a claimed follow-up (`claimedFollowUp`) is about; undefined for any other turn. */
  followedAt(turnId: string): number | undefined {
    const running = this.#running;
    if (!this.claimedFollowUp(turnId) || running === undefined) {
      return undefined;
    }
    const seq = running.checkpoint.input.map(followedSeq).find((each): each is number => each !== undefined);
    return seq === undefined || seq <= 0 ? undefined : seq;
  }

  /**
   * What the person said in the message a claimed follow-up (`claimedFollowUp`) is about, as `said` gives it for a turn answering that message: their words,
   * the context they answer and their earlier messages. Undefined for any other turn.
   */
  async followed(turnId: string): Promise<Said | undefined> {
    const seq = this.followedAt(turnId);
    if (seq === undefined) {
      return undefined;
    }
    // All the messages the turn it follows answered, as its note quotes them, not only the newest.
    return this.#saidOf(new Set([seq, ...(this.#running?.checkpoint.claimedFrom ?? [])]));
  }

  /**
   * The seqs of the person's own messages the follow-up `turnId` follows answered, when the turn it follows was the person's own (`ownersTurn`); none for any
   * other turn, and for a follow-up of a turn their reaction started. A follow-up is not their live turn itself (`ownersTurn` is unchanged): this is only
   * where the words of an act they asked for are read from, for a step a check sent back.
   */
  followedOwn(turnId: string): readonly number[] {
    const running = this.#running;
    return running?.checkpoint.turnId === turnId && running.checkpoint.follows !== undefined && !this.#overSlack(running)
      ? (running.checkpoint.claimedFrom ?? [])
      : [];
  }

  /**
   * Whether the turn `turnId` is a follow-up (a claim's, a promise's or a work said to be under way) of a turn that was the person's own (`ownersTurn`), not one their
   * reaction started: the same model continuing what they asked, so it reads what they hold. It is not their live turn itself, and it may change no more than a follow-up does.
   */
  followsOwnersTurn(turnId: string): boolean {
    const running = this.#running;
    return running?.checkpoint.turnId === turnId && followsOwn(running.checkpoint) && !this.#overSlack(running);
  }

  /** What the person said in the messages `followedOwn` names, as `said` gives it for a turn answering them; undefined when there are none. */
  async followedSaid(turnId: string): Promise<Said | undefined> {
    return this.#saidOf(new Set(this.followedOwn(turnId)));
  }

  /** The turn a claimed follow-up (`claimedFollowUp`) follows; undefined for any other turn. */
  followedTurn(turnId: string): string | undefined {
    return this.claimedFollowUp(turnId) ? this.#running?.checkpoint.follows : undefined;
  }

  /** Something may be waiting in the queue: it steers the turn running here, or asks the host to drive when its batch closes. Returns at once. */
  route(): void {
    this.#exclusively(() => this.#route()).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** Whether the call for the quick replies under the last reply of a turn that has ended is out: its answer may start a turn. */
  get checking(): boolean {
    return this.#cancelChips !== undefined;
  }

  /** Stops the turn, which ends with what it had written. Messages it hadn't taken start the next turn. */
  stop(): void {
    for (const each of this.#intakeStops) {
      each.abort();
    }
    this.#cancelChips?.();
    // Commands that earlier turns went on without are told to stop too, which withdraws what they asked a device for (a Vault or approval request).
    this.#inflight.withdraw(new Error("The person stopped."), { thread: this.#thread });
    if (this.#running !== undefined) {
      this.#stopRunning(this.#running);
      return;
    }
    // A turn starting now is stopped once it has started; one a restart cut off is stopped where it was saved, and ends at the next drive.
    this.#exclusively(async () => (this.#running === undefined ? this.#stopSaved() : this.#stopRunning(this.#running))).catch((error: unknown) =>
      this.#host.failed?.(error),
    );
  }

  /** Stops the turn running here, whichever way the person asked: the host withdraws what it opened first. A run that has already ended is past stopping, so the turn notes it too. */
  #stopRunning(running: Running): void {
    running.stopAsked = true;
    this.#host.stopping?.(running.checkpoint.turnId);
    running.run.stop();
  }

  /**
   * A thread was erased: what its turns kept of it goes with its messages, from the sealed store it rests in (rule 468): the state blocks and the
   * recalled words (`state-ledger.ts`), and the records of its work with the commands, results and summary in them (`work-history.ts`). Whatever a
   * turn later writes for the thread starts a new record.
   */
  async forgetKept(thread: string | undefined): Promise<void> {
    await Promise.all([
      this.#states.forget(thread),
      this.#cardNotes.forget(thread),
      this.#works?.forget(thread),
      this.#forgetIntake((record) => record.thread === thread),
    ]);
  }

  /** One message was deleted: the records of the work that answered or wrote it, and a summary over it, go with it (`WorkKeeper.forgetMessage`). */
  async forgetMessage(thread: string | undefined, seq: number): Promise<void> {
    await Promise.all([this.#works?.forgetMessage(thread, seq), this.#forgetIntake((record) => record.thread === thread && record.seqs.includes(seq))]);
  }

  /**
   * A card a turn asked has settled: tapped, answered in words, or ended. Its note is written now, once, with the turn that asked (`card-notes.ts`), and every
   * later history reads it as written. Never fails a turn or a tap; a card with no message to follow has none.
   */
  keepCard(card: SettledCard): void {
    if (card.after === undefined) {
      return;
    }
    const note: CardNote = { card: card.cardId, turn: card.turn, after: card.after, text: cardNote(card) };
    this.#cardNotes.keep(card.thread, note).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * The seq the buttons a turn shows are noted after: the newest message the turn running here has answered or taken, else the newest it was given to
   * read (a turn an outcome or a heads-up started has answered none). None while no turn runs.
   */
  placing(): number | undefined {
    const running = this.#running;
    const answered = this.answering();
    return answered ?? (running !== undefined && running.checkpoint.historyTo > 0 ? running.checkpoint.historyTo : undefined);
  }

  /**
   * What the intake plan of a turn is doing, for the tasks that turn starts to read (`Runs.conversation`'s `intake`): whether its commands run now, which is when a
   * start is the plan's and not the model's, and whether the plan left a thing for the model. None for a turn whose plan did not run.
   */
  intake(turnId: string): { readonly executing: boolean; readonly left: boolean; readonly done?: string; readonly words?: string } | undefined {
    const mark = this.#planMark;
    if (mark === undefined || mark.turnId !== turnId) {
      return undefined;
    }
    const executing = mark.executing > 0;
    return {
      executing,
      left: mark.left,
      ...(executing && mark.done !== undefined ? { done: mark.done } : {}),
      ...(executing && mark.words !== undefined ? { words: mark.words } : {}),
    };
  }

  /** What finished looks like for the plan item whose commands run now (`executeIntake`'s `doing`): what `sylo ledger` files with the ask; none outside a plan's own commands. */
  planDone(turnId: string): string | undefined {
    const mark = this.#planMark;
    return mark !== undefined && mark.turnId === turnId && mark.executing > 0 ? mark.done : undefined;
  }

  /**
   * The acts the turn is barred from, for the tasks it starts (`Runs.conversation`'s `barred`): a task is a new run and does not inherit the bar of the run that
   * started it by itself. The acts of the turn it follows, for a follow-up; none for any other turn.
   */
  barOf(turnId: string): readonly string[] {
    const running = this.#running;
    return running === undefined || running.checkpoint.turnId !== turnId ? [] : (running.checkpoint.acted ?? []);
  }

  /** The side thread this chat is, if it's one: a task a turn here starts stays there. */
  thread(): string | undefined {
    return this.#thread;
  }

  /** Whether the turn `turnId` is, or was lately, one of this chat's (the router finds the chat of a call that names only a turn). */
  holds(turnId: string): boolean {
    return this.#running?.checkpoint.turnId === turnId || this.#planMark?.turnId === turnId || this.#ran.has(turnId);
  }

  /** The chat a saved turn belongs to, read from its messages: the router files a turn saved before every chat had a key of its own. */
  async savedThread(stored: Uint8Array): Promise<string | undefined> {
    const checkpoint = decodeCheckpoint(stored);
    return this.#threadOf(checkpoint?.run?.taken ?? checkpoint?.input ?? []);
  }

  /** The id of the turn running here, if one is. */
  current(): string | undefined {
    return this.#running?.checkpoint.turnId;
  }

  /** A task ended: the turn running here, if one is, reads where its chat's tasks stand now (`AgentRun.workMoved`). */
  tasksMoved(): void {
    this.#running?.run.workMoved();
  }

  /** Whether the turn running here was given, or has taken, an outcome (a task's result, or an approval card's). */
  tellingResult(): boolean {
    const running = this.#running;
    return running !== undefined && [...running.checkpoint.input, ...running.read].some(isOutcome);
  }

  /**
   * The seq of the newest of the person's messages the turn running here was given or has taken since: what a note it keeps is said to
   * follow. None for a turn that answers an outcome or a reaction, and none while no turn runs.
   */
  answering(): number | undefined {
    const running = this.#running;
    if (running === undefined) {
      return undefined;
    }
    const newest = Math.max(0, ...running.checkpoint.input.filter(isMessage), ...[...running.read].filter(isMessage));
    return newest > 0 ? newest : undefined;
  }

  /**
   * Every message of the person's the turn running here was given or has taken, oldest first: what a row it writes to the work ledger is written from.
   * Empty for a turn that answers an outcome or a reaction, and while no turn runs.
   */
  reading(): readonly number[] {
    const running = this.#running;
    if (running === undefined) {
      return [];
    }
    return [...new Set([...running.checkpoint.input, ...running.read].filter(isMessage))].sort((a, b) => a - b);
  }

  /**
   * The stretch of the chat the turn running here had in its history window, from its first message of the person's to its last: words it writes may
   * paraphrase any message it was shown, though no row names it, so a row records the stretch (`Seen`). None while no turn runs or the window holds none.
   */
  windowed(): { readonly from: number; readonly to: number } | undefined {
    const shown = this.#running?.shown ?? [];
    return shown.length === 0 ? undefined : { from: Math.min(...shown), to: Math.max(...shown) };
  }

  /**
   * What a note the turn keeps can rest on (`alreadyNoted`): the person's messages the turn `turnId` answers; the context they answer, which
   * is Sylo's message just before them and what a reply quotes or points back at; and the person's messages before those in the same
   * conversation. Undefined when it is not the turn running here, or answers none of their messages.
   */
  async said(turnId: string): Promise<Said | undefined> {
    const running = this.#running;
    if (running?.checkpoint.turnId !== turnId || running.checkpoint.reaction !== undefined) {
      return undefined;
    }
    return this.#saidOf(new Set([...running.checkpoint.input, ...running.read].filter(isMessage)));
  }

  /**
   * The messages of this conversation from a little before the earliest of `seqs`, and among them the person's that count as theirs. Only what the person typed or dictated is their
   * own word; a card's answer or a tapped quick reply is a label someone else wrote, unless the work that wrote the options was clear of outside content. The server decided which
   * as the message arrived (`PersonMessage.tapped`), and a card it asked here is known by its id.
   */
  async #mineOf(seqs: ReadonlySet<number>): Promise<{ readonly first: number; readonly here: Committed[]; readonly mine: Committed<PersonMessage>[] }> {
    const first = Math.min(...seqs);
    const after = Math.max(0, first - 1 - EARLIER_LOOKED_AT);
    const messages = await this.#host.transcript.latest(after, (await this.#host.transcript.latestSeq()) - after);
    const here = messages.filter((message) => message.thread === this.#thread);
    const mine = here.filter(
      (message): message is Committed<PersonMessage> =>
        message.from === "person" &&
        (recordOf(message).cardId === undefined || this.#host.cardWords?.(recordOf(message).cardId ?? "") === true) &&
        recordOf(message).tapped !== "outside",
    );
    return { first, here, mine };
  }

  /**
   * What `said` gives as `heard` for the messages `seqs`, each with its `seq` (the delivery ledger of `sylo remote` is kept by it). Apart from `Said` on purpose: its `heard` is
   * handed to checks that know no seqs.
   */
  async #heardOf(seqs: ReadonlySet<number>): Promise<readonly (Heard & { readonly seq: number })[]> {
    if (seqs.size === 0) {
      return [];
    }
    const { mine } = await this.#mineOf(seqs);
    return mine
      .filter((message) => seqs.has(message.seq))
      .map((message) => ({ text: splitQuoted(recordedWords(message)).body, origin: originOf(message), seq: message.seq }));
  }

  /**
   * The person's own messages the turn `turnId` answers, as `said(turnId).heard` has them, or, for the follow-up of a turn that was theirs, the messages that turn answered
   * (`followedOwn`), each with its seq. None for any other turn. What `sylo remote` keeps a ledger of what reached a session by.
   */
  async heardWithSeqs(turnId: string): Promise<readonly (Heard & { readonly seq: number })[]> {
    const running = this.#running;
    if (running?.checkpoint.turnId !== turnId) {
      return [];
    }
    return this.#heardOf(
      this.ownersTurn(turnId) ? new Set([...running.checkpoint.input, ...running.read].filter(isMessage)) : new Set(this.followedOwn(turnId)),
    );
  }

  /**
   * Lab: whether the reply of the turn `turnId` carries code's Wallet line, and for which number (`cardTurnOf`): the one writer refused a card number this turn, or the person's
   * own typed or dictated words hold one, whichever tool the model then took (a note, the vault command, none). Only a host that has the line (`cardRefused`) answers, and only a
   * mode that keeps its work (lab) reads the person's words for it: any other mode keeps its reply unless the writer refused. Only the words of their own turn are read: a
   * follow-up answers none of theirs, and the turn it follows already said the line.
   */
  async #cardTurn(turnId: string): Promise<"card" | "account" | undefined> {
    if (this.#host.cardRefused === undefined) {
      return undefined;
    }
    const refused = this.#host.cardRefused(turnId);
    const reads = this.#works !== undefined && this.ownersTurn(turnId);
    if (!refused && !reads) {
      return undefined;
    }
    // A refusal is enough for the line: a read that fails then leaves it a card's.
    const heard = await (refused ? this.heardWithSeqs(turnId).catch(() => []) : this.heardWithSeqs(turnId));
    return cardTurnOf(reads ? heard.flatMap((each) => (ownWords(each.origin) ? [each.text] : [])) : [], refused);
  }

  /** `said` for the messages `seqs` of the person's, undefined when there are none. */
  async #saidOf(seqs: ReadonlySet<number>): Promise<Said | undefined> {
    if (seqs.size === 0) {
      return undefined;
    }
    const { first, here, mine } = await this.#mineOf(seqs);
    const answered = mine.filter((message) => seqs.has(message.seq));
    const before = here.filter((message) => message.from === "sylo" && message.seq < first).at(-1);
    // What they quoted or replied to, one each: the check of a value they were shown reads it apart from Sylo's question in `context` (`Said.quoted`).
    const quoted = [
      ...new Set(
        answered.flatMap((message) =>
          [message.replyTo?.quote, splitQuoted(recordedWords(message)).quote].filter((quote): quote is string => quote !== undefined),
        ),
      ),
    ];
    return {
      answered: answered.map((message) => splitQuoted(recordedWords(message)).body),
      heard: answered.flatMap((message) => (message.from === "person" ? [{ text: splitQuoted(recordedWords(message)).body, origin: originOf(message) }] : [])),
      context: [
        // Sylo's message just before counts when it asks something: a short answer ("Tuesdays, after work") rests on its question, while a statement
        // of Sylo's own (a reply that repeats the facts it was just told) is no new word of the person's.
        ...(before === undefined ? [] : [recordedWords(before)]),
        ...quoted,
      ],
      earlier: mine.filter((message) => message.seq < first).map((message) => splitQuoted(recordedWords(message)).body),
      heardEarlier: mine
        .filter((message) => message.seq < first)
        .map((message) => ({ text: splitQuoted(recordedWords(message)).body, origin: originOf(message) })),
      ...(quoted.length === 0 ? {} : { quoted }),
      ...(answered.some((message) => originOf(message) === "dictated") ? { dictated: true as const } : {}),
      ...(answered.some((message) => (message.attachments ?? []).some((each) => each.kind === "image")) ? { pictured: true as const } : {}),
      replying: answered.some((message) => message.replyTo !== undefined || splitQuoted(recordedWords(message)).quote !== undefined),
    };
  }

  /** The message the running turn is streaming, for a connection's sync, with the turn's name as its deltas carry it (rule 172). */
  streaming(): (Streaming & { readonly thread?: string; readonly turn: string }) | undefined {
    const running = this.#running;
    const streaming = running?.gaveWay === true ? undefined : running?.run.streaming();
    if (running === undefined || streaming === undefined) {
      return undefined;
    }
    // The quote and the lead went out with the message's first delta, so a connection that opens mid-message gets them too (rules 261 and 78).
    const { quoting } = running;
    const text = quoting?.messageId === streaming.messageId ? `${openingText(quoting)}${withoutLead(quoting.lead, streaming.text)}` : streaming.text;
    return this.#threaded({ ...streaming, text, turn: running.checkpoint.turnId });
  }

  /**
   * Whether a restart left work to carry on: a turn's checkpoint, with the turn's id when it reads and whether it's a reaction turn that has
   * written nothing (`quiet`), or the person's messages, outcomes or reactions waiting for a turn, or a greeting asked for.
   */
  async unfinished(): Promise<{ readonly turn: boolean; readonly turnId?: string; readonly quiet?: true; readonly queued: boolean }> {
    const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
    const checkpoint = stored === undefined ? undefined : decodeCheckpoint(stored);
    const turnId = checkpoint?.turnId;
    const queued =
      (await this.#waiting()).length > 0 || (await this.#reactionsHere()).length > 0 || (this.#thread === undefined && this.#host.greeting?.asked() === true);
    const quiet = checkpoint !== undefined && isQuiet(checkpoint);
    return { turn: stored !== undefined, ...(turnId === undefined ? {} : { turnId }), ...(quiet ? { quiet } : {}), queued };
  }

  /** The person's messages waiting for a turn and the outcomes, in the order they came. */
  async #waiting(): Promise<readonly TurnInput[]> {
    await this.#loadLost();
    // (masked on the answer, not through a view of the queue: the routing and the drive that follow each other read the queue in the same step the store answers it)
    const queued = withoutPaymentNumbersIn(await this.#host.queue.pending()).filter((message) => message.thread === this.#thread);
    // Read from the store once; nothing held, the usual case, costs nothing after that.
    const messages = await this.#withReplies(this.#held !== "unread" && this.#held.size === 0 ? queued : await this.#unheld(queued));
    // A quiet late read (`quietLateReads`) is no reason for a turn: it rides along with the next turn of its chat (`#quietFor`), so it is left out here.
    const outcomes = [
      ...((await this.#host.outcomes?.pending()) ?? []),
      ...this.#late.pending(this.#host.now()).filter((outcome) => outcome.quiet !== true),
    ].filter((outcome) => outcome.thread === this.#thread);
    const told = outcomes.map((outcome): TurnInput => ({ ...outcome, seq: OUTCOME_SEQ + outcome.id, kind: "outcome" }));
    for (const message of messages) {
      if (viaOf(message) !== undefined) {
        this.#viaSeen.add(message.seq);
      }
    }
    return [...messages, ...told].sort((a, b) => a.at - b.at);
  }

  /** The reads of this chat that were let go of and ended after their turn had answered, oldest first: handed to the chat's next turn as context, never a turn of their own. */
  #quietFor(thread: string | undefined): readonly TurnInput[] {
    return this.#late
      .pending(this.#host.now())
      .filter((outcome) => outcome.quiet === true && outcome.thread === thread)
      .map((outcome): TurnInput => ({ ...outcome, seq: OUTCOME_SEQ + outcome.id, kind: "outcome" }));
  }

  /**
   * The queued messages a turn may take. Those a failed turn put back (`#unanswered`) are held, each until the person sends a message of the
   * same chat newer than all of that chat's held ones, which lets them go with it: a broken model is not asked again on every alarm, and a
   * message of another chat, which no turn has tried, is not hidden by them nor released by theirs. The hold is kept with the checkpoints, and
   * a held message that is no longer queued (taken, or erased) is dropped from it here.
   */
  async #unheld(queued: readonly Committed<PersonMessage>[]): Promise<readonly Committed<PersonMessage>[]> {
    const held = await this.#heldSeqs();
    if (held.size === 0) {
      return queued;
    }
    // The newest held message of each chat.
    const newest = new Map<string | undefined, number>();
    for (const message of queued) {
      if (held.has(message.seq)) {
        newest.set(message.thread, Math.max(message.seq, newest.get(message.thread) ?? 0));
      }
    }
    const freed = new Set<string | undefined>();
    for (const message of queued) {
      const top = newest.get(message.thread);
      if (!held.has(message.seq) && top !== undefined && message.seq > top) {
        freed.add(message.thread);
      }
    }
    const kept = new Set(queued.filter((message) => held.has(message.seq) && !freed.has(message.thread)).map((message) => message.seq));
    this.#release(queued.filter((message) => held.has(message.seq) && !kept.has(message.seq)));
    // Between a failed turn's hold and its putting the messages back they are held but still taken by it: not yet queued, and not stale.
    for (const seq of this.#running?.read ?? []) {
      if (held.has(seq)) {
        kept.add(seq);
      }
    }
    if (kept.size !== held.size) {
      await this.#holdOnly(kept);
    }
    return queued.filter((message) => !kept.has(message.seq));
  }

  /** Notes held messages a newer one let go (`#released`). */
  #release(freed: readonly Committed<PersonMessage>[]): void {
    for (const message of freed) {
      this.#released.add(message.seq);
    }
  }

  /** The held seqs now, without a store read when none are known to be held (the usual case). */
  async #heldNow(): Promise<ReadonlySet<number>> {
    return this.#held !== "unread" && this.#held.size === 0 ? this.#held : await this.#heldSeqs();
  }

  async #heldSeqs(): Promise<ReadonlySet<number>> {
    if (this.#held === "unread") {
      const stored = await this.#host.checkpoints.get(HELD_KEY);
      this.#held = stored === undefined ? new Set() : readHeld(stored);
    }
    return this.#held;
  }

  /** Holds `seqs` too. */
  async #hold(seqs: readonly number[]): Promise<void> {
    await this.#holdOnly(new Set([...(await this.#heldSeqs()), ...seqs]));
  }

  /** Holds exactly `seqs`: none lets the record go. */
  async #holdOnly(seqs: ReadonlySet<number>): Promise<void> {
    if (seqs.size === 0) {
      this.#held = new Set();
      await this.#host.checkpoints.delete(HELD_KEY);
      return;
    }
    await this.#host.checkpoints.put(HELD_KEY, new TextEncoder().encode(JSON.stringify({ seqs: [...seqs].sort((a, b) => a - b) })));
    this.#held = seqs;
  }

  /**
   * The person's messages as the turn reads them: a reply of theirs says whose message it answers (rule 261), found among the latest messages
   * before it, by the id it names (rule 640) or else by its quote's words, in a line of its own with the time it was written. Only a message that
   * quotes one costs a read. What a turn that starts on them adds (`#inlined`) is not done here: this runs for every look at what waits.
   */
  async #withReplies(messages: readonly Committed<PersonMessage>[]): Promise<readonly (Committed<PersonMessage> & { readonly text: string })[]> {
    // The turn reads the record's words of each: which of them are the person's own it is told apart (`heard`), never by the words.
    const worded = messages.map((message) => ({ ...message, text: recordedWords(message) }));
    const replies = worded.filter((message) => message.replyTo !== undefined || splitQuoted(message.text).quote !== undefined);
    const first = replies.at(0);
    if (first === undefined) {
      return worded;
    }
    const earlier = await this.#earlierThan(first, await this.#unsaidInView());
    return worded.map((message) => {
      if (!replies.includes(message)) {
        return message;
      }
      const shown = { ...message, text: personWords(message, earlier) };
      this.#asked.set(shown, message);
      if (message.replyTo?.selected !== undefined) {
        const [answered] = pastedFor([message], earlier, { inView: new Set(), targets: new Map() });
        if (answered !== undefined) {
          this.#selectedIn.set(shown, answered);
        }
      }
      return shown;
    });
  }

  /** From `reach` before `first` to the transcript's end, what a removed note was said in left out (`unsaidIn`): the store lists the latest of what's after `after`, so asking for all of it keeps the oldest in. */
  async #earlierThan(first: Committed, unsaid: ReadonlySet<number>): Promise<readonly Committed[]> {
    const after = Math.max(0, first.seq - 1 - this.#reactions.reach);
    return unsaidIn(await this.#host.transcript.latest(after, (await this.#host.transcript.latestSeq()) - after), unsaid);
  }

  /**
   * The messages a turn starts on, where a reply names a message the model's history leaves out (`seen` holds the seqs it reads): that message is
   * read by id, when it isn't among the latest, and given in full up to a cap as conversation content, once for all the replies to it. A message
   * in view stays the line it was. Decided from what the turn reads, so it is the same on every look, and only for a turn that starts.
   */
  async #inlined(input: readonly TurnInput[], seen: ReadonlySet<number>, turnId: string): Promise<readonly TurnInput[]> {
    const replies = input.flatMap((each) => {
      const original = this.#asked.get(each);
      return original?.replyTo === undefined ? [] : [original];
    });
    const first = replies.at(0);
    if (first === undefined) {
      return input;
    }
    const unsaid = await this.#unsaidInView();
    const earlier = await this.#earlierThan(first, unsaid);
    const targets = await this.#namedOutside(replies, earlier, unsaid);
    const sight = new Set([...seen, ...input.map((each) => each.seq)]);
    // What a reply pastes into the person's text reaches the model as theirs: look it over for outside words like the window (`#view`).
    this.#replays(turnId, pastedFor(replies, earlier, { inView: sight, targets }));
    return input.map((each) => {
      const original = this.#asked.get(each);
      if (original?.replyTo === undefined) {
        return each;
      }
      const text = personWords(original, earlier, { inView: sight, targets });
      const id = original.replyTo.messageId;
      const given = targets.get(id) ?? earlier.find((message) => messageIdOf(message) === id);
      if (given !== undefined) {
        sight.add(given.seq);
      }
      return { ...each, text };
    });
  }

  /** Tells the host that the words of `messages` reach the turn in the person's own text, for it to look them over for outside words. */
  #replays(turnId: string, messages: readonly Committed[]): void {
    if (messages.length > 0) {
      this.#host.replaysOutside?.(turnId, {
        notes: messages.some(isWatchNote),
        runs: noteRuns(messages),
        seqs: messages.filter((message) => message.from === "sylo").map((message) => message.seq),
      });
    }
  }

  /** The messages the replies name by id that `earlier` doesn't hold, read from the transcript: the newest replies' only, a few at most. */
  async #namedOutside(
    replies: readonly Committed<PersonMessage>[],
    earlier: readonly Committed[],
    unsaid: ReadonlySet<number>,
  ): Promise<ReadonlyMap<string, Committed>> {
    const held = new Set(earlier.map((each) => (each.from === "person" ? each.clientMessageId : each.messageId)));
    const wanted = [
      ...new Set(replies.flatMap((reply) => (reply.replyTo === undefined || held.has(reply.replyTo.messageId) ? [] : [reply.replyTo.messageId]))),
    ];
    const targets = new Map<string, Committed>();
    for (const id of wanted.slice(-MAX_TARGET_READS)) {
      const found = await this.#host.transcript.byId(id);
      for (const target of found === undefined ? [] : unsaidIn([found], unsaid)) {
        targets.set(id, target);
      }
    }
    return targets;
  }

  /**
   * A job on the person's computer ended after the turn that started it went on (the commands spec, rule 226): the chat it was started in is told
   * as for a `sylo mac` command, its words outside content, `read` called once a turn has taken them.
   */
  jobEnded(late: LateCommand, thread: string | undefined, read: () => void): void {
    this.#told(late, thread, read);
  }

  /** A job whose end was not seen: told as a result a restart lost is, so the model looks before it runs anything again. */
  jobLost(action: string, thread: string | undefined, read: () => void): void {
    this.#late.lost(action, this.#host.now(), read, thread);
    this.route();
  }

  /** A `sylo mac` command a turn went on without ended: the conversation is told, in the chat the turn answered, by a turn or by the one running. */
  #told(late: LateCommand, thread: string | undefined, read: () => void, turn?: string): void {
    this.#toChat(late, thread, read, turn);
  }

  #toChat(late: LateCommand, thread: string | undefined, read: () => void, turn?: string): void {
    // A read the turn let go of, ended after that turn had answered: the chat's next turn reads it, and it starts none. An act, a failed
    // command and anything on the Mac, a device or a computer is never one: the person hears how those ended.
    if (late.reads === true && late.on === "background" && turn !== undefined && (this.#answered.has(turn) || this.#questioned.has(turn))) {
      this.#late.add(late, this.#host.now(), thread, read, turn, true);
      return;
    }
    this.#late.add(late, this.#host.now(), thread, read, turn);
    this.route();
  }

  /**
   * A `sylo mac` command a turn went on without: a note of its action (never its arguments) is kept across a restart, until the conversation has
   * read how it ended. What a restart finds left tells the model the result was lost (`#loadLost`), so it looks before it writes again.
   */
  #detached(action: string, reads?: true): () => void {
    this.#shared.noteSeq += 1;
    const id = `${this.#host.now()}-${this.#shared.noteSeq}`;
    this.#notes.set(id, { action, at: this.#host.now(), ...(reads === true ? { reads: true as const } : {}) });
    void this.#saveNotes();
    return () => {
      if (this.#notes.delete(id)) {
        void this.#saveNotes();
      }
    };
  }

  #saveNotes(): Promise<void> {
    this.#shared.saving = this.#shared.saving.then(async () => {
      await this.#loadLost();
      try {
        if (this.#notes.size === 0) {
          await this.#host.checkpoints.delete(MAC_NOTES_KEY);
        } else {
          await this.#host.checkpoints.put(MAC_NOTES_KEY, new TextEncoder().encode(JSON.stringify({ calls: Object.fromEntries(this.#notes) })));
        }
      } catch (error) {
        this.#host.failed?.(error);
      }
    });
    return this.#shared.saving;
  }

  /** Once per start: the notes a previous run of this conversation left are commands whose results died with it. */
  #loadLost(): Promise<void> {
    this.#shared.lostLoaded ??= (async () => {
      try {
        const stored = await this.#host.checkpoints.get(MAC_NOTES_KEY);
        if (stored === undefined) {
          return;
        }
        const calls = (JSON.parse(new TextDecoder().decode(stored)) as { calls?: Record<string, StoredNote> }).calls ?? {};
        let dropped = false;
        for (const [id, note] of Object.entries(calls)) {
          dropped = this.#restoreNote(id, note) === "dropped" || dropped;
        }
        if (dropped) {
          void this.#saveNotes();
        }
      } catch (error) {
        this.#host.failed?.(error);
      }
    })();
    return this.#shared.lostLoaded;
  }

  /**
   * One note a previous run left: told as lost, unless it is a read under `quietLateReads` (the turn that let it go answered without it, or was cut off and
   * reads again), which has nothing to tell and is dropped silently.
   */
  #restoreNote(id: string, note: StoredNote): "kept" | "dropped" | "skipped" {
    if (this.#notes.has(id) || typeof note.action !== "string") {
      return "skipped";
    }
    const reads = note.reads === true;
    if (reads) {
      return "dropped";
    }
    const at = typeof note.at === "number" ? note.at : this.#host.now();
    this.#notes.set(id, { action: note.action, at, ...(reads ? { reads: true as const } : {}) });
    this.#late.lost(note.action, at, () => {
      if (this.#notes.delete(id)) {
        void this.#saveNotes();
      }
    });
    return "kept";
  }

  /** The results the host was told a turn read, by turn and task: never by a result's id alone, since a turn after a failed one reads it again. */
  #reportsRead = new Set<string>();

  /**
   * The tasks whose question each turn has taken (`TaskReportMark.asks`), until the turn settles. A turn that ends without settling here (moved on, given up) leaves its entry, so
   * only the newest `MOVED_KEPT` are kept.
   */
  #questionsTaken = new Map<string, readonly string[]>();
  /** The failures of its own (`TurnCheckpoint.failures`) the turn this drive carries on came with: one more is counted on it if the drive fails too (`#failed`). */
  #failing: { readonly turnId: string; readonly failures: number } | undefined;
  /** Lab: the question asks the plan filed that wait for their reply to be spoken (`OPEN_KNOWS_KEPT`). Memory only. */
  readonly #openKnows: string[] = [];

  /**
   * What a turn takes up as it starts. Only a turn one of the person's messages starts takes the reactions waiting: after any other, their own turn
   * still follows (rule 126). A task's result is outside words: marked before the first call, so before any command of the turn runs.
   */
  async #readFirst(turnId: string, seqs: ReadonlySet<number>, inputs: readonly RunInput[] | undefined): Promise<void> {
    if (inputs === undefined) {
      return;
    }
    if (inputs.some((input) => isMessage(input.seq))) {
      await this.#readInView(seqs);
    }
    this.#readReports(turnId, inputs);
  }

  /** Tells the host which task results the turn `turnId` reads among `inputs` (`TurnsHost.reportRead`). */
  #readReports(turnId: string, inputs: readonly RunInput[]): void {
    for (const input of inputs) {
      const { report } = input as TurnInput;
      // What a `sylo mac` command came to is what the Mac found: outside content, however late it is told, so the turn that reads it is marked as
      // one that read outside content, before any command of it runs, and nothing in it passes for the person's word.
      if (input.kind === "outcome" && isLate(input.seq) && !this.#reportsRead.has(`${turnId}\nlate`)) {
        this.#reportsRead.add(`${turnId}\nlate`);
        this.#host.readOutside?.(turnId);
      }
      this.#readWordsOf(turnId, input);
      // Once per turn and task: the turn marks it as it starts, and the model taking it up reaches here again.
      const key = `${turnId}\n${report?.runId}`;
      if (input.kind === "outcome" && report !== undefined && !this.#reportsRead.has(key)) {
        this.#reportsRead.add(key);
        this.#host.reportRead?.(turnId, report);
      }
      // A task's question the turn takes: when the turn's reply is spoken the ledger marks it as put to the person (`#ledgerSettled`).
      if (input.kind === "outcome" && report?.asks === true) {
        this.#questionTaken(turnId, report.runId);
      }
    }
    if (this.#reportsRead.size > 64) {
      this.#reportsRead = new Set([...this.#reportsRead].slice(-32));
    }
  }

  /** Tells the host whose words an outcome the turn `turnId` reads carries: a command another turn went on without (`lateRead`), or a note (`wordsRead`). */
  #readWordsOf(turnId: string, input: RunInput): void {
    if (input.kind !== "outcome") {
      return;
    }
    const { releasedBy, wroteBy } = input as TurnInput;
    if (releasedBy !== undefined && releasedBy !== turnId) {
      this.#host.lateRead?.(turnId, releasedBy);
    }
    if (wroteBy !== undefined) {
      this.#host.wordsRead?.(turnId, wroteBy);
    }
  }

  /** Notes that the turn `turnId` took the question of the task `runId`, keeping the newest `MOVED_KEPT` turns' notes. */
  #questionTaken(turnId: string, runId: string): void {
    this.#questionsTaken.set(turnId, [...new Set([...(this.#questionsTaken.get(turnId) ?? []), runId])]);
    if (this.#questionsTaken.size > MOVED_KEPT) {
      this.#questionsTaken = new Map([...this.#questionsTaken].slice(-MOVED_KEPT / 2));
    }
  }

  /** Takes inputs away once a turn has them: messages off the queue, outcomes out of their inbox. A reaction turn's were taken as it began. */
  async #consume(seqs: readonly number[]): Promise<void> {
    await this.#host.queue.consume(seqs.filter(isMessage));
    const outcomes = seqs.filter(isOutcome).map((seq) => seq - OUTCOME_SEQ);
    this.#late.consume(outcomes.filter(isLateId));
    const cards = outcomes.filter((id) => !isLateId(id));
    if (cards.length > 0) {
      await this.#host.outcomes?.consume(cards);
    }
  }

  /**
   * The host's alarm: carries on a turn a restart cut off, then starts and runs turns while batches are ready, until `slice` ends. A turn still
   * running then is saved and carried on by the next drive, which it asks the host for. Safe to call again at any time, retries included: a
   * call while another drives here waits for that one.
   */
  drive(slice: DriveSlice): Promise<void> {
    if (this.#driving !== undefined) {
      return this.#driving;
    }
    const driving = this.#drive(slice).finally(() => {
      this.#driving = undefined;
    });
    this.#driving = driving;
    return driving;
  }

  async #drive(slice: DriveSlice): Promise<void> {
    try {
      await this.#driveTurns(slice);
      this.#failing = undefined;
    } catch (error) {
      // The turns' own work failed this alarm: the turn here counts it (`#failed`), so one that keeps failing is given up and one an alarm failed for something else is not.
      await this.#exclusively(() => this.#failed()).catch((failed: unknown) => this.#host.failed?.(failed));
      throw error;
    }
  }

  /**
   * One more failure of the turn `FRONT_TURN_KEY` holds (`TurnCheckpoint.failures`), on top of those it was carried on with: the drive threw while it was the turn here. A turn
   * that has ended counts nothing.
   */
  async #failed(): Promise<void> {
    const failing = this.#failing;
    this.#failing = undefined;
    const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
    const checkpoint = stored === undefined ? undefined : decodeCheckpoint(stored);
    if (checkpoint === undefined || checkpoint.end !== undefined) {
      return;
    }
    const before = Math.max(checkpoint.failures ?? 0, failing?.turnId === checkpoint.turnId ? failing.failures : 0);
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...checkpoint, failures: before + 1 }));
  }

  async #driveTurns(slice: DriveSlice): Promise<void> {
    this.#armedAt = undefined;
    for (;;) {
      const running = await this.#exclusively(() => this.#open(slice));
      if (running === undefined) {
        break;
      }
      this.#noModelTold = false;
      // Whatever opened this turn (a batch, a saved turn resumed, a hand-on), a message of this chat queued before it began is steered in or timed now:
      // nothing else routes until the next message or timer, and the turn may run for minutes.
      this.route();
      // The reply a standing promise is read from is the turn's own to keep: it goes into neither the checkpoint nor the report.
      const { standable, acts, ...result } = await running.run.done;
      // Only a turn that took a message of the person's clears the spin guard: one that took none leaves the queue as it was, and a drive that then starves again waits.
      if (running.taken > 0) {
        this.#starvedBefore = false;
      }
      // Whether the turn was limited is read now, while it is still the turn running: the quick replies asked for after it are as steerable as its reply was.
      const outside = this.#host.limited?.(running.checkpoint.turnId) !== false;
      const more = await this.#exclusively(() => this.#close(running, result));
      this.#buttonsAfter(running, result, standable, outside);
      if (!more) {
        break;
      }
    }
    // However the drive ended, a message of the person's that waits has a turn running, an alarm armed, a hold, or is said to wait: none is left behind.
    await this.#exclusively(() => this.#ensureDriven());
  }

  /** Asks the host to drive at `at`, or once this slice is over (`next`), and notes it for the post-condition of `drive`. */
  #arm(at: number, next = false): void {
    const host = this.#host;
    this.#armedAt = Math.min(this.#armedAt ?? Number.POSITIVE_INFINITY, next ? host.now() : at);
    if (next && host.driveNext !== undefined) {
      host.driveNext();
    } else {
      host.driveAt(next ? host.now() : at);
    }
  }

  /**
   * The post-condition of a drive: when it returns and no turn runs here, a message of the person's that no hold covers has an alarm at or before the
   * time it can start. A drive that ended any other way (a path nobody armed: a drive another alarm joined as it ended, or one a later change adds)
   * arms it here and reports `starved`, so it is never left for a later message to rescue. The host's own gate (`declined`) is the other way a
   * message waits, and says so itself; a missing model is reported, not armed: the host drives when one is set.
   */
  async #ensureDriven(): Promise<void> {
    const host = this.#host;
    if (this.#running !== undefined || (await host.checkpoints.get(FRONT_TURN_KEY)) !== undefined) {
      return;
    }
    const batch = await this.#batch();
    const waiting = batch?.pending.filter((each) => isMessage(each.seq) && !this.#handed.has(each.seq)) ?? [];
    if (batch === undefined || waiting.length === 0) {
      this.#noModelTold = false;
      return;
    }
    const now = host.now();
    const report = (rearmed: StarvedReport["rearmed"], cause: StarvedReport["cause"]): void => this.#report(cause, waiting, rearmed);
    if (host.model() === undefined) {
      if (!this.#noModelTold) {
        this.#noModelTold = true;
        report("none", "no_model");
      }
      return;
    }
    const due = Math.max(batch.closesAt, now);
    if (this.#armedAt !== undefined && this.#armedAt <= due) {
      return;
    }
    const backoff = this.#starvedBefore;
    this.#starvedBefore = true;
    this.#arm(backoff ? now + STARVED_BACKOFF_MS : due);
    report(backoff ? "backoff" : "now", "drive");
  }

  /** Tells the host, content-free, that a person's messages wait (`StarvedReport`). */
  #report(cause: StarvedReport["cause"], waiting: readonly TurnInput[], rearmed: StarvedReport["rearmed"]): void {
    const starved = this.#host.starved;
    if (starved === undefined) {
      return;
    }
    try {
      starved.call(this.#host, {
        cause,
        waitedMs: Math.max(0, this.#host.now() - Math.min(...waiting.map((each) => each.at))),
        pending: waiting.length,
        chats: new Set(waiting.map((each) => each.thread)).size,
        rearmed,
      });
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  #exclusively<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#exclusive.then(task);
    this.#exclusive = result.catch(() => undefined);
    return result;
  }

  /** The queued messages and outcomes no turn holds yet, and when their batch closes; undefined when there are none. */
  async #batch(): Promise<{ readonly pending: readonly TurnInput[]; readonly fresh: readonly TurnInput[]; readonly closesAt: number } | undefined> {
    const pending = await this.#waiting();
    const fresh = pending.filter((message) => !this.#handed.has(message.seq));
    if (fresh.length === 0) {
      return undefined;
    }
    const closesAt = batchClosesAt(
      fresh.map((message) => message.at),
      this.#typingAt,
      this.#inbox,
    );
    return { pending, fresh, closesAt };
  }

  /** The words of a batch that has not closed, as the recall asks for them, offered to the host so what it waits on can begin now. */
  #prepare(batch: readonly TurnInput[]): void {
    const prepare = this.#host.prepare;
    if (prepare === undefined || !batch.some((each) => isMessage(each.seq))) {
      return;
    }
    const words = this.#wordsOf(batch);
    if (words === "" || words === this.#prepared) {
      return;
    }
    this.#prepared = words;
    try {
      prepare.call(this.#host, words);
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  async #route(): Promise<void> {
    const batch = await this.#batch();
    const now = this.#host.now();
    const running = this.#running;
    if (batch === undefined) {
      // A reaction never interrupts: while a turn runs it waits, and the drive looks for it once that turn has ended.
      const due = running === undefined ? await this.#reactionsDue() : undefined;
      if (due !== undefined) {
        this.#arm(Math.max(due.at, now));
      }
      return;
    }
    const { fresh, closesAt } = batch;
    if (running === undefined) {
      this.#prepare(fresh);
      this.#arm(Math.max(closesAt, now));
      return;
    }
    const own = this.#routeOwn(running, fresh, closesAt, now);
    if (own !== undefined) {
      this.#host.routeAt(own);
    }
  }

  /** What the running turn does with the messages that came: steered into it, or waiting. The time to look again, if there is one. */
  #routeOwn(running: Running, fresh: readonly TurnInput[], closesAt: number, now: number): number | undefined {
    // A message of the person's lets the turn go on from a command holding it, whether or not the turn takes the message: a turn that takes none
    // (a reaction, a greeting, a wrap-up, a picture waiting for the next turn) would otherwise leave it behind that command for the whole hold.
    if (fresh.some((input) => isMessage(input.seq))) {
      running.run.personWrote();
    }
    // A reaction turn or a greeting takes no steering: the message starts the next turn, which this drive looks for.
    if (takesNoSteering(running, fresh)) {
      return undefined;
    }
    // A picture or a file is read with the turn's own view of the conversation (its pictures held, its files' words fetched), which a steer doesn't
    // build: the messages wait, in order, for the next turn, which reads them as they are.
    if (fresh.some(carriesAttachments)) {
      return undefined;
    }
    // A steer naming a run that hasn't ended goes to that run's mail instead of the queue. One here named a run that had ended, and is routed
    // like any other message (the client protocol, rule 30), so it waits for its batch to close like one.
    const ready = closesAt <= now ? fresh : [];
    // Refused once the turn is answering or wrapping up: the messages wait in the queue, and the drive starts the next turn when this one ends.
    // A tap on an outside offer that steers the turn limits it from here on, before the model reads the label.
    this.#limitOnOutsideTap(ready, running.checkpoint.turnId);
    // Words selected in a message that came after the turn's view was read (an email's heads-up, a task's note) reach it with the reply alone.
    this.#replays(
      running.checkpoint.turnId,
      ready.flatMap((input) => this.#selectedIn.get(input) ?? []),
    );
    // Messages an intake call is reading are handed on when it ends, not steered in as they are; a message that joins is read first, in a mode with intake.
    // Marked before the model reads them (and before the turn is saved again): a turn a Slack message joins is no longer the owner's.
    this.#markVia(running, ready);
    const steerable = ready.filter((input) => !this.#intaking.has(input.seq));
    const joining = steerable.filter((input) => !running.read.has(input.seq) && !running.checkpoint.input.includes(input.seq));
    if (joining.length > 0 && this.#intakeSteer(running, joining)) {
      return closesAt > now ? closesAt : undefined;
    }
    if (steerable.length > 0 && running.run.steer(steerable.map((input) => this.#sentFrom(input)))) {
      for (const message of steerable) {
        this.#handed.add(message.seq);
      }
    }
    return closesAt > now ? closesAt : undefined;
  }

  /** Messages that tap a label an outside-sourced reply offered limit the turn they join, whoever else wrote in the batch. */
  #limitOnOutsideTap(inputs: readonly TurnInput[], turnId: string): void {
    if (inputs.some((input) => isMessage(input.seq) && tapOnOutside(input as TurnInput & PersonMessage, this.#host))) {
      this.#host.tappedOutside?.(turnId);
    }
  }

  /**
   * The next turn to run in this slice: the one a restart cut off or a reaction turn handed on to, a new one for a batch that has closed, or
   * with nothing else waiting, a greeting asked for (the main chat's), or one for the person's reactions.
   */
  async #open(slice: DriveSlice): Promise<Running | undefined> {
    const carried = await this.#carryOn(slice);
    if (carried !== "none") {
      return carried === "waiting" ? undefined : carried;
    }
    const batch = await this.#batch();
    if (batch !== undefined) {
      if (batch.closesAt > this.#host.now()) {
        this.#arm(batch.closesAt);
        return undefined;
      }
      return this.#start(
        [...batch.pending, ...this.#quietFor(this.#thread)].sort((a, b) => a.at - b.at),
        slice,
      );
    }
    if (this.#thread === undefined && this.#host.greeting?.asked() === true) {
      return this.#startGreeting(slice);
    }
    const due = await this.#reactionsDue();
    if (due === undefined) {
      return undefined;
    }
    if (due.at > this.#host.now()) {
      this.#arm(due.at);
      return undefined;
    }
    return this.#startReaction(due.waiting, slice);
  }

  /** What the stored checkpoint leaves to do: its turn carried on or begun here, `waiting` for a model to do it with, or `none`. */
  async #carryOn(slice: DriveSlice): Promise<Running | "waiting" | "none"> {
    for (;;) {
      const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
      if (stored === undefined) {
        return "none";
      }
      const checkpoint = decodeCheckpoint(stored);
      // Whatever ends or drops the checkpoint may leave another in its place, such as the turn handed on to: the next pass finds it.
      const carried = await this.#carryOnFrom(checkpoint, slice);
      if (carried !== "gone") {
        return carried;
      }
    }
  }

  /** One checkpoint's turn carried on or begun, or `gone` once the checkpoint was settled, given up or dropped instead. */
  async #carryOnFrom(checkpoint: TurnCheckpoint | undefined, slice: DriveSlice): Promise<Running | "waiting" | "gone"> {
    if (checkpoint?.end !== undefined) {
      await this.#settle(checkpoint, checkpoint.end);
      return "gone";
    }
    const spent = checkpoint === undefined || checkpoint.stalls >= this.#maxStalls || (checkpoint.failures ?? 0) >= this.#maxRetries;
    if (spent) {
      await this.#abandon(checkpoint);
      return "gone";
    }
    // The failures so far are this drive's to carry: one more is counted if it fails too (`#failed`); a drive that does not fail leaves none, as every save writes the checkpoint without them.
    const { failures, ...carried } = checkpoint;
    this.#failing = failures === undefined ? undefined : { turnId: checkpoint.turnId, failures };
    return await this.#carryOnFromChecked(carried, slice);
  }

  /** `#carryOnFrom` once the checkpoint is known to be one to carry on. */
  async #carryOnFromChecked(checkpoint: TurnCheckpoint, slice: DriveSlice): Promise<Running | "waiting" | "gone"> {
    if (checkpoint.run !== undefined) {
      return (await this.#resume(checkpoint, checkpoint.run, slice)) ?? "waiting";
    }
    if (checkpoint.handedOn !== undefined) {
      return this.#startHandedOn(checkpoint, checkpoint.handedOn, slice);
    }
    if (this.#countsStarts(checkpoint)) {
      return this.#startAgain(checkpoint, slice);
    }
    await this.#abandon(checkpoint);
    return "gone";
  }

  /**
   * Whether `checkpoint` is a message turn's that a reset cut off before its first step, kept by a host that counts every start (`TurnsHost.durable`, lab).
   * Such a turn begins again from the same messages with one more stall, and after `#maxStalls` is given up with them, so it can't start again for good.
   */
  #countsStarts(checkpoint: TurnCheckpoint | undefined): checkpoint is TurnCheckpoint {
    return (
      this.#host.durable !== undefined &&
      checkpoint !== undefined &&
      checkpoint.run === undefined &&
      checkpoint.handedOn === undefined &&
      kindOf(checkpoint) === "message" &&
      checkpoint.input.some(isMessage)
    );
  }

  /** A message turn cut off before its first step begun again from the messages it began with, those still queued; given up when none is. */
  async #startAgain(saved: TurnCheckpoint, slice: DriveSlice): Promise<Running | "waiting" | "gone"> {
    const input = (await this.#waiting()).filter((waiting) => saved.input.includes(waiting.seq));
    // Taken off the queue before the reset: the turn can't begin from them again, so it ends saying so, and the person can send them again.
    if (!input.some((each) => isMessage(each.seq))) {
      await this.#abandon(saved);
      return "gone";
    }
    return (await this.#start(input, slice, saved)) ?? "waiting";
  }

  /** A turn's mark as a store build's, from the device of the message that started it, asked as the turn begins (see `Host.fromStore`). */
  #storeMark(input: readonly number[]): { readonly store?: true } {
    return this.#host.fromStore?.(input) === true ? { store: true } : {};
  }

  async #start(input: readonly TurnInput[], slice: DriveSlice, again?: TurnCheckpoint): Promise<Running | undefined> {
    const streamFn = this.#host.model(
      input.at(-1)?.thread,
      input.map((message) => message.seq),
    );
    if (streamFn === undefined) {
      return undefined;
    }
    const checkpoint: TurnCheckpoint = {
      turnId: again?.turnId ?? this.#host.newId(),
      startedAt: again?.startedAt ?? this.#host.now(),
      historyTo: await this.#host.transcript.latestSeq(),
      input: input.map((message) => message.seq),
      // A turn begun again after a reset cut it off counts that start, as a resumed one does.
      stalls: again === undefined ? 0 : again.stalls + 1,
      ...this.#storeMark(input.map((message) => message.seq)),
      ...viaMark(input),
      ...threadPart(input.at(-1)?.thread),
    };
    // A host that counts every start keeps the checkpoint on disk before the turn sets up: a reset there is found, counted and, after `#maxStalls`, given up.
    if (this.#countsStarts(checkpoint)) {
      await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(checkpoint));
      await this.#host.durable?.();
    }
    if (input.some((message) => isMessage(message.seq))) {
      await this.#untell(this.#thread);
    }
    const arrived = input.filter((message) => isMessage(message.seq) && !this.#released.has(message.seq)).map((message) => message.at);
    for (const message of input) {
      this.#released.delete(message.seq);
    }
    if (arrived.length > 0) {
      this.#waited.set(checkpoint.turnId, Math.max(0, checkpoint.startedAt - Math.min(...arrived)));
    }
    return this.#launchHanded(checkpoint, streamFn, slice, input);
  }

  /**
   * Starts the greeting asked for (rule 216), in the main thread, with an empty view: only while the conversation still holds no message,
   * and otherwise it is dropped. Its checkpoint is kept before the host hears it began, so a restart from here on ends it as a turn that
   * wrote nothing and never leaves it begun with no turn. Facts that can't be read end it the same way, and it starts again only when asked.
   */
  async #startGreeting(slice: DriveSlice): Promise<Running | undefined> {
    const greeting = this.#host.greeting;
    const streamFn = this.#host.model();
    if (greeting === undefined || streamFn === undefined) {
      return undefined;
    }
    const historyTo = await this.#host.transcript.latestSeq();
    if (historyTo > 0) {
      greeting.dropped();
      return undefined;
    }
    let facts: GreetingFacts;
    try {
      facts = await greeting.facts();
    } catch (error) {
      this.#host.failed?.(error);
      greeting.begin();
      greeting.ended("silent");
      return undefined;
    }
    const now = this.#host.now();
    const checkpoint: TurnCheckpoint = {
      turnId: this.#host.newId(),
      startedAt: now,
      historyTo,
      input: [GREETING_SEQ],
      stalls: 0,
      greeting: true,
      ...this.#storeMark([GREETING_SEQ]),
    };
    // What is held is left out of its history from the write that begins it, so a restart before the run's first save still leaves it out.
    const begun = await this.#hiding(checkpoint);
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(begun));
    greeting.begin();
    return this.#launch(begun, streamFn, slice, { input: [{ seq: GREETING_SEQ, text: greetingNote(facts), at: now }] });
  }

  /** When the reactions waiting may start a turn: a while after the latest of them, and not while the person is typing; undefined with none. */
  async #reactionsDue(): Promise<{ readonly waiting: readonly WaitingReaction[]; readonly at: number } | undefined> {
    const waiting = await this.#reactionsHere();
    if (waiting.length === 0) {
      return undefined;
    }
    const latest = Math.max(...waiting.map((reaction) => reaction.at));
    const typedUntil = this.#typingAt === undefined ? 0 : this.#typingAt + this.#inbox.typingMs;
    return { waiting, at: Math.max(latest + this.#reactions.quietMs, typedUntil) };
  }

  /** The waiting reactions on this chat's messages; those on a message no longer kept belong to the main chat, whose turn takes them as stale. */
  async #reactionsHere(): Promise<readonly WaitingReaction[]> {
    const waiting = (await this.#host.reactionInbox?.waiting()) ?? [];
    if (waiting.length === 0) {
      return waiting;
    }
    const found = new Map((await this.#host.transcript.bySeqs(waiting.map((reaction) => reaction.seq))).map((message) => [message.seq, message.thread]));
    return waiting.filter((reaction) => (found.has(reaction.seq) ? found.get(reaction.seq) === this.#thread : this.#thread === undefined));
  }

  /** Keeps a reaction waiting when it is on one of your Sylo's messages near the transcript's end: an old one costs one small read, and wakes nothing. */
  async #reacted(reaction: WaitingReaction): Promise<void> {
    const inbox = this.#host.reactionInbox;
    if (inbox === undefined || (await this.#messageAt(reaction.seq))?.from !== "sylo") {
      return;
    }
    await inbox.post(reaction);
    await this.#route();
  }

  /** The seq of this chat's newest message: what "nothing came since" is read from, since another chat's words are no reason to drop what this chat was asked. */
  async #threadSeq(): Promise<number> {
    const { messages } = await this.#host.transcript.newest(this.#thread, 1);
    return messages.at(-1)?.seq ?? 0;
  }

  /** The message at `seq` if it is within reach of the transcript's end: a read no longer than that reach. */
  async #messageAt(seq: number): Promise<Committed | undefined> {
    const latestSeq = await this.#host.transcript.latestSeq();
    if (seq < 1 || seq > latestSeq || latestSeq - seq >= this.#reactions.reach) {
      return undefined;
    }
    const [message] = await this.#host.transcript.latest(seq - 1, latestSeq - seq + 1);
    return message?.seq === seq ? message : undefined;
  }

  /** The waiting reactions a turn may start for now, in the order they came. */
  async #reactedNow(waiting: readonly WaitingReaction[]): Promise<ReactedMessage[]> {
    const latestSeq = await this.#host.transcript.latestSeq();
    const after = Math.max(0, latestSeq - this.#reactions.reach);
    const near = waiting.filter((reaction) => reaction.seq > after);
    const reader = this.#host.reactions;
    if (near.length === 0 || reader === undefined) {
      return [];
    }
    const latest = await this.#host.transcript.latest(after, this.#reactions.reach);
    const set = await reader.between(Math.min(...near.map((reaction) => reaction.seq)), Math.max(...near.map((reaction) => reaction.seq)));
    return reactedMessages(near, latest, set, this.#host.now(), this.#reactions);
  }

  /**
   * Starts a reaction turn for the reactions waiting, all of them at once, each as it stands now. Whether or not one starts, they are
   * taken: past the limits, or with none left on a recent message, they start nothing later either (rule 127). The start is counted before
   * the model is called.
   */
  async #startReaction(waiting: readonly WaitingReaction[], slice: DriveSlice): Promise<Running | undefined> {
    const inbox = this.#host.reactionInbox;
    if (inbox === undefined || this.#host.model() === undefined) {
      return undefined;
    }
    const now = this.#host.now();
    const reacted = await this.#reactedNow(waiting);
    const last = reacted.at(-1);
    if (last === undefined || !mayStart(await inbox.starts(), now, this.#reactions)) {
      await inbox.take(waiting);
      this.#host.reactionSkipped?.(last === undefined ? "stale" : "limit");
      return undefined;
    }
    await inbox.take(waiting, now);
    // The chat the reaction is in picks the model, as a message's turn does: a chat fixed to Uncensored answers on that model or not at all (the reaction is let go).
    const streamFn = this.#host.model(last.message.thread, [last.message.seq]);
    if (streamFn === undefined) {
      return undefined;
    }
    const said = reactionSaid(reacted.map(({ emoji, message }) => ({ emoji, text: bodyOf(recordedWords(message)) })));
    const historyTo = await this.#host.transcript.latestSeq();
    const offered = await this.#offered(last.message.seq, historyTo);
    if (offered !== undefined && plainYes(offered.emoji) && offersWork(bodyOf(recordedWords(offered.message)))) {
      return this.#startYes(offered, historyTo, slice);
    }
    const checkpoint: TurnCheckpoint = {
      turnId: this.#host.newId(),
      startedAt: now,
      historyTo,
      input: reacted.map(({ message }) => REACTION_SEQ + message.seq),
      stalls: 0,
      ...this.#storeMark(reacted.map(({ message }) => REACTION_SEQ + message.seq)),
      reaction: said,
      ...(offered === undefined ? {} : { offer: saidOf(offered) }),
      ...threadPart(last.message.thread),
    };
    const handsOn = offered !== undefined;
    const input: TurnInput = { seq: REACTION_SEQ + last.message.seq, text: reactionNote(said, handsOn), at: now, ...threadPart(last.message.thread) };
    // The reactions it took are on disk before it sets up: one whose turn resets the object is not taken again after the reset.
    await this.#host.durable?.();
    return this.#launch(checkpoint, streamFn, slice, { input: [input] });
  }

  /**
   * A plain yes on an offer (`MessageTurnWay.reactionYes`): the turn a reaction turn would hand on to, begun now with no reaction turn before it. Its
   * checkpoint is kept first, so a restart begins it as any handed-on turn (`#startHandedOn`), which also gives way to a message of the person's that waits.
   */
  async #startYes(offered: Pick<ReactedMessage, "message" | "emoji">, historyTo: number, slice: DriveSlice): Promise<Running | undefined> {
    const note = handOnNote(saidOf(offered));
    const input = [HAND_ON_SEQ + offered.message.seq];
    const saved: TurnCheckpoint = {
      turnId: this.#host.newId(),
      startedAt: this.#host.now(),
      historyTo,
      input,
      stalls: 0,
      handedOn: note,
      ...this.#storeMark(input),
      ...threadPart(offered.message.thread),
    };
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(saved));
    await this.#host.durable?.();
    const begun = await this.#startHandedOn(saved, note, slice);
    return typeof begun === "string" ? undefined : begun;
  }

  /**
   * What a reaction on message `seq` may be a yes to (rule 127): that message, when a turn of your Sylo's wrote it, nothing came after it in
   * its thread up to `upTo`, and the person's reaction still stands on it. A reaction on an earlier message, or on what a task sent, is no
   * yes to an offer, so no work follows it.
   */
  async #offered(seq: number, upTo: number): Promise<Pick<ReactedMessage, "message" | "emoji"> | undefined> {
    const latestSeq = await this.#host.transcript.latestSeq();
    if (seq < 1 || seq > latestSeq || latestSeq - seq >= this.#reactions.reach) {
      return undefined;
    }
    const [message, ...later] = await this.#host.transcript.latest(seq - 1, latestSeq - seq + 1);
    if (message?.seq !== seq || message.from !== "sylo" || message.runId !== undefined) {
      return undefined;
    }
    if (later.some((each) => each.seq <= upTo && each.thread === message.thread)) {
      return undefined;
    }
    const theirs = (await this.#host.reactions?.between(seq, seq))?.find((reaction) => reaction.from === "person");
    return theirs === undefined ? undefined : { message, emoji: theirs.emoji };
  }

  /**
   * Begins the turn a reaction turn handed on to: an ordinary turn whose first message says what the reaction said yes to, in the thread the
   * reaction turn answered in. `gone`, with nothing done, when one of the person's messages waits for a turn, which then leads instead and
   * reads the reaction as any turn does (rule 127), or when the reaction no longer stands on its message: taken back since, such as across a
   * restart, or gone with an erased thread.
   */
  async #startHandedOn(saved: TurnCheckpoint, note: string, slice: DriveSlice): Promise<Running | "waiting" | "gone"> {
    if (isFollowUp(saved)) {
      return this.#startFollowUp(saved, note, slice);
    }
    const seq = saved.input.map(reactedSeq).find((reacted) => reacted !== undefined);
    const message = seq === undefined ? undefined : (await this.#offered(seq, saved.historyTo))?.message;
    const fresh = (await this.#waiting()).filter((waiting) => !this.#handed.has(waiting.seq));
    if (seq === undefined || message === undefined || fresh.some((waiting) => isMessage(waiting.seq))) {
      await this.#host.checkpoints.delete(FRONT_TURN_KEY);
      return "gone";
    }
    const streamFn = this.#host.model(message.thread, [seq]);
    if (streamFn === undefined) {
      return "waiting";
    }
    // An outcome that waits is read with it, after the note, and answered where the reaction turn answered.
    const input: TurnInput[] = [{ seq: HAND_ON_SEQ + seq, text: note, at: saved.startedAt, ...threadPart(message.thread) }, ...fresh];
    const checkpoint: TurnCheckpoint = {
      turnId: saved.turnId,
      startedAt: this.#host.now(),
      historyTo: await this.#host.transcript.latestSeq(),
      input: input.map((each) => each.seq),
      // Counted before it runs, so one that can't get through its first step is given up like any other.
      stalls: saved.stalls + 1,
      handedOn: note,
      ...(saved.store === true ? { store: saved.store } : {}),
      ...(saved.via === true ? { via: saved.via } : {}),
      ...viaMark(input),
      ...threadPart(message.thread),
    };
    const begun = await this.#hiding(checkpoint);
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(begun));
    // The stall just counted is on disk before the turn goes on: a reset in its setting up then counts, and one that resets every time is given up (`#maxStalls`).
    await this.#host.durable?.();
    return this.#launchHanded(begun, streamFn, slice, input);
  }

  /**
   * After a message turn is over: asks the host which quick replies fit the reply (`chips`), and leaves them as one message under it. Runs beside the
   * drive and holds nothing: the reply is long out, so a person never waits on it, and a message of theirs, a stop, a turn that begins or the deadline
   * ends it. The buttons run nothing: a tap sends their words as the person's own message, which a turn answers like any other.
   */
  #buttonsAfter(running: Running, result: Omit<AgentRunResult, "standable" | "acts">, standable: StandableReply | undefined, outside: boolean): void {
    const checkpoint = running.checkpoint;
    const ask = this.#host.chips?.bind(this.#host);
    if (
      ask === undefined ||
      // Code's own answer (`#afterwards`) has no buttons under it either.
      running.run instanceof HandedRun ||
      standable === undefined ||
      !chipsOutcome(result.outcome, true) ||
      !result.answered ||
      kindOf(checkpoint) !== "message" ||
      isFollowUp(checkpoint) ||
      // A question turn is one reply: buttons would be a second Sylo message under the answer.
      checkpoint.questionTurn === true ||
      noticeFor(result, checkpoint, this.#host.dayLimited?.() === true, this.#host.weekLimited?.() === true) !== undefined ||
      !chipsAsked({ reply: standable.text, acted: standable.acted, helpers: standable.helpers, afterWork: true })
    ) {
      return;
    }
    this.#cancelChips?.();
    let cut = false;
    let abort: (() => void) | undefined;
    const cancel = (): void => {
      cut = true;
      abort?.();
      if (this.#cancelChips === cancel) {
        this.#cancelChips = undefined;
      }
    };
    this.#cancelChips = cancel;
    const host = this.#host;
    // Where this chat's transcript reaches as the call starts: buttons go under the reply only if nothing of this chat landed meanwhile (another chat's words don't count).
    const startedAt = this.#threadSeq();
    // The reply's own thread: the next turn may begin in another before the buttons are ready.
    const thread = this.#thread;
    (async () => {
      // The next turn is already queued: it would cut the call the moment it opened, so the call is not made.
      if ((await this.#waiting().catch(() => [])).length > 0) {
        return;
      }
      const asked = (await this.#asking(running).catch(() => undefined))?.split("\n").at(-1);
      const copyable = await this.#copyable(running, thread).catch(() => false);
      if (cut) {
        return;
      }
      const chips = await ask(
        standable.text,
        (stop) => {
          abort = stop;
          if (cut) {
            stop();
          }
        },
        asked,
        host.connectedApps?.() ?? [],
        standable.cards ?? [],
        copyable,
      ).catch(() => []);
      if (chips.length === 0) {
        return;
      }
      await this.#exclusively(async () => {
        // Anything that began meanwhile has the next turn, and the buttons would sit under a reply that is no longer the last word.
        const waiting = await this.#waiting();
        if (cut || this.#running !== undefined || waiting.some((each) => isMessage(each.seq)) || (await host.checkpoints.get(FRONT_TURN_KEY)) !== undefined) {
          return;
        }
        // The message alone, with no stream of deltas before it: it is whole, and the turn it names has ended.
        await host.serialize(async () => {
          // Read again inside the host's lock, where a commit cannot slip in between the look and the write: for as long as this step holds the
          // lock under `REPLY_AHEAD_MS`, which two reads and a write do.
          if (cut || (await this.#threadSeq()) !== (await startedAt)) {
            return;
          }
          const message = { from: "sylo" as const, messageId: host.newId(), text: chipsText(chips), ...(thread === undefined ? {} : { thread }) };
          const stored = await this.#asks.commit(
            { answers: askedOf(checkpoint, running.read), by: { turn: checkpoint.turnId }, kind: "answer", messageId: message.messageId },
            () => host.transcript.commit(message, host.now()),
          );
          if (stored === undefined) {
            return;
          }
          // A tap on one of these sends its label as the person's message: whether the turn was limited is remembered with the labels (the commands spec, rule 169).
          host.offered?.(checkpoint.turnId, stored.message, outside);
          host.send({ type: "message", ...stored.message, turn: checkpoint.turnId });
        });
      });
    })()
      .catch((error: unknown) => host.failed?.(error))
      .finally(() => {
        if (this.#cancelChips === cancel) {
          this.#cancelChips = undefined;
        }
      });
  }

  /**
   * What the person sent that the turn answered, newest last, as it stands on the record, for the question about a reply that started a task; undefined when it read none. A tap's label, a card's
   * answer and a paste's line are among it, which is not the person's words and is no claim that they are: the question only asks whether the reply started a task, and nothing is kept or learned from this.
   */
  async #asking(running: Running): Promise<string | undefined> {
    const seqs = [...running.read]
      .filter(isMessage)
      .sort((a, b) => a - b)
      .slice(-2);
    if (seqs.length === 0) {
      return undefined;
    }
    const kept = await this.#host.transcript.bySeqs(seqs);
    const words = kept.flatMap((each) => (each.from === "person" && recordedWords(each).trim() !== "" ? [recordedWords(each)] : []));
    return words.length === 0 ? undefined : words.join("\n");
  }

  /**
   * The one more turn a reply promising something standing earned: it reads the note after the conversation as it now stands, with any card
   * outcome that waits, and answers in the thread of the message the reply answered. Given up (its checkpoint gone) when a message of theirs
   * waits or when it has waited too long to begin: the question was only a backstop, and answering it late is worse than not at all.
   */
  async #startFollowUp(saved: TurnCheckpoint, note: string, slice: DriveSlice): Promise<Running | "waiting" | "gone"> {
    const fresh = (await this.#waiting()).filter((waiting) => !this.#handed.has(waiting.seq));
    if (this.#host.now() - saved.startedAt > STANDING_FRESH_MS || fresh.some((waiting) => isMessage(waiting.seq))) {
      await this.#host.checkpoints.delete(FRONT_TURN_KEY);
      return "gone";
    }
    const streamFn = this.#host.model(saved.thread ?? this.#thread, saved.input);
    if (streamFn === undefined) {
      return "waiting";
    }
    const first = saved.input.find((seq) => seq >= STANDING_SEQ) ?? STANDING_SEQ;
    const input: TurnInput[] = [{ seq: first, text: note, at: saved.startedAt, ...threadPart(this.#thread) }, ...fresh];
    const checkpoint: TurnCheckpoint = {
      turnId: saved.turnId,
      startedAt: this.#host.now(),
      historyTo: await this.#host.transcript.latestSeq(),
      input: input.map((each) => each.seq),
      // Counted before it runs, so one that can't get through its first step is given up like any other.
      stalls: saved.stalls + 1,
      handedOn: note,
      ...threadPart(saved.thread ?? this.#thread),
      ...(saved.store === true ? { store: saved.store } : {}),
      ...(saved.via === true ? { via: saved.via } : {}),
      ...viaMark(input),
      ...(saved.follows === undefined ? {} : { follows: saved.follows }),
      ...(saved.claimed === true ? { claimed: saved.claimed } : {}),
      ...(saved.claimedFrom === undefined ? {} : { claimedFrom: saved.claimedFrom }),
      ...(saved.ran === undefined ? {} : { ran: saved.ran }),
      ...(saved.acted === undefined ? {} : { acted: saved.acted }),
      ...(saved.named === undefined ? {} : { named: saved.named }),
    };
    const begun = await this.#hiding(checkpoint);
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(begun));
    // The stall just counted is on disk before the turn goes on: a reset in its setting up then counts, and one that resets every time is given up (`#maxStalls`).
    await this.#host.durable?.();
    return this.#launchHanded(begun, streamFn, slice, input);
  }

  /**
   * Launches a turn on inputs that are its to take from here on. A launch that throws (a read while the turn is set up) leaves them no turn's,
   * so the alarm's retry starts one for them: held as handed, they would wait for a turn that never runs.
   */
  async #launchHanded(checkpoint: TurnCheckpoint, streamFn: StreamFn, slice: DriveSlice, input: readonly TurnInput[]): Promise<Running> {
    for (const each of input) {
      this.#handed.add(each.seq);
    }
    try {
      return await this.#launch(checkpoint, streamFn, slice, { input });
    } catch (error) {
      for (const each of input) {
        this.#handed.delete(each.seq);
      }
      throw error;
    }
  }

  /** The turn `turnId`, while it runs here: only that turn's own commands reach it. */
  #turnOf(turnId: string): Running {
    const running = this.#running;
    if (running === undefined || running.checkpoint.turnId !== turnId) {
      throw new CommandError(NOT_RUNNING);
    }
    return running;
  }

  /** Your Sylo's one reaction of the turn, on the person's latest message in the thread it answers in: the model names no message. */
  async #react(turnId: string, emoji: string | undefined): Promise<void> {
    const running = this.#turnOf(turnId);
    const react = this.#host.react;
    if (react === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Reacting isn't available here." });
    }
    const latestSeq = await this.#host.transcript.latestSeq();
    const latest = await this.#host.transcript.latest(Math.max(0, latestSeq - this.#reactions.reach), this.#reactions.reach);
    // Only a message the turn has read: one that came while the model was deciding is the next turn's, and a reaction on it would answer
    // words your Sylo hasn't seen.
    const { historyTo } = running.checkpoint;
    const read = (message: Committed): boolean => message.seq <= historyTo || running.read.has(message.seq);
    const theirs = latest.findLast((message) => message.from === "person" && message.thread === this.#thread && read(message));
    const answer = theirs === undefined ? "no_message" : await react(theirs.seq, emoji);
    if (answer === "kept") {
      // Saved with the run's next save, which follows the command: a restart in between leaves at most the same reaction set again.
      running.checkpoint = { ...running.checkpoint, reacted: true };
      return;
    }
    throw new CommandError(REACT_REFUSALS[answer]);
  }

  /**
   * Makes the turn's next message a reply to the latest message of its thread, the person's or your Sylo's, that the turn has read and whose
   * own words hold `words` (rule 261). The quote is that message's words as a reply quotes them, kept in the checkpoint until a message
   * carries it. Asked again before that, the newer one stands.
   */
  async #replyTo(turnId: string, words: string): Promise<"theirs" | "yours"> {
    const running = this.#turnOf(turnId);
    const latestSeq = await this.#host.transcript.latestSeq();
    const latest = await this.#host.transcript.latest(Math.max(0, latestSeq - this.#reactions.reach), this.#reactions.reach);
    const { historyTo } = running.checkpoint;
    const read = (message: Committed): boolean => message.seq <= historyTo || running.read.has(message.seq);
    const answered = latest.findLast((message) => message.thread === this.#thread && read(message) && holdsWords(recordedWords(message), words));
    if (answered === undefined) {
      throw new CommandError(NO_QUOTE);
    }
    running.checkpoint = { ...running.checkpoint, replyTo: quoteOf(recordedWords(answered)) };
    return answered.from === "person" ? "theirs" : "yours";
  }

  /**
   * Makes the turn's next message start with `words`, as they are (rule 78): the overview `sylo about show --tell` has code write from the person's own
   * command line. Kept in the checkpoint until a message carries it, so a restart keeps it. A turn has one lead: asked for other words while one is
   * still owed (or on its way out with a message), the first stands and the second is refused, so a model that runs two `--tell` values for a mixed ask
   * cannot swap the words the person reads for the later ones. The same words asked again are no change. Placement only:
   * nothing here reads the words, and they are never logged.
   */
  async #lead(turnId: string, words: string): Promise<void> {
    const running = this.#turnOf(turnId);
    if (words.trim() === "" || words.length > LEAD_MAX) {
      throw new CommandError(NO_LEAD);
    }
    const standing = running.checkpoint.lead ?? running.quoting?.lead;
    if (standing !== undefined && standing !== words) {
      throw new CommandError(LEAD_KEPT);
    }
    running.checkpoint = { ...running.checkpoint, lead: words };
  }

  /**
   * A reaction turn asks for one ordinary turn after it, counted as a turn a reaction started: once, only within the limits, and only when
   * the reaction is on your Sylo's own latest message of the thread and stands there unchanged, whatever the model made of it.
   */
  /** The person declined a step in words (rule 289): only in a turn that has read a message of theirs, as only they can say it. */
  async #skipOnboarding(turnId: string, step: "email" | "import"): Promise<OnboardingSkip> {
    const onboarding = this.#host.onboarding;
    if (onboarding === undefined || !this.ownersTurn(turnId)) {
      throw new CommandError({ code: "not_allowed", message: "Only a turn answering the person's own message skips a step of getting started." });
    }
    return onboarding.skip(step);
  }

  async #handOn(turnId: string): Promise<void> {
    const running = this.#turnOf(turnId);
    const inbox = this.#host.reactionInbox;
    if (running.checkpoint.reaction === undefined || inbox === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Only a turn their reaction started hands on.", hint: "Do the work in this turn." });
    }
    if (running.checkpoint.handOff === true) {
      return;
    }
    const { offer, historyTo } = running.checkpoint;
    const seq = running.checkpoint.input.map(reactedSeq).findLast((reacted) => reacted !== undefined);
    const standing = offer === undefined || seq === undefined ? undefined : await this.#offered(seq, historyTo);
    // Taken back or changed since the turn began, it is no longer the yes the turn read.
    if (standing === undefined || saidOf(standing) !== offer) {
      throw new CommandError(NOT_AN_OFFER);
    }
    const now = this.#host.now();
    await inbox.take([], now);
    running.checkpoint = { ...running.checkpoint, handOff: true };
  }

  /** Carries on a turn from its checkpoint. Without a model to call, it waits in its checkpoint for one. */
  async #resume(saved: TurnCheckpoint, state: RunState, slice: DriveSlice): Promise<Running | undefined> {
    // The chat the turn began in picks its model again, so a chat fixed to Uncensored resumes on that model or waits, never on the turn model.
    // A stopped turn needs no model to end: it must not wait for one it will never call.
    const streamFn = this.#host.model(saved.thread, saved.input) ?? (state.stopped ? () => Promise.reject(new Error("stopped")) : undefined);
    if (streamFn === undefined) {
      return undefined;
    }
    const checkpoint: TurnCheckpoint = { ...saved, stalls: saved.stalls + 1 };
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...checkpoint, run: state }));
    // The stall just counted is on disk before the turn goes on: a reset in its setting up then counts, and one that resets every time is given up (`#maxStalls`).
    await this.#host.durable?.();
    // A restart between saving a message and taking it off the queue leaves it in both.
    await this.#consume(state.taken);
    this.#host.resumed?.({ steps: state.steps, stalls: checkpoint.stalls, retryCount: slice.retryCount });
    return this.#launch(checkpoint, streamFn, slice, { resume: state });
  }

  /**
   * The turn's checkpoint with the messages held for the person's next one (they are left out of its history) kept on it for as long as the turn
   * lasts, so a turn carried on in a later slice or after a restart still leaves them out once they are let go and queued.
   */
  async #hiding(begun: TurnCheckpoint): Promise<TurnCheckpoint> {
    if (begun.hidden !== undefined) {
      return begun;
    }
    const held = [...(await this.#heldNow())].filter((seq) => !begun.input.includes(seq));
    return held.length === 0 ? begun : { ...begun, hidden: held };
  }

  /** The turn's reply is told to the host as it writes a command line, when the host asks to hear it. */
  #writingOption(): { readonly writing?: (command: string) => boolean } {
    const host = this.#host;
    return host.writing === undefined ? {} : { writing: (command: string) => host.writing?.(command) === true };
  }

  async #launch(
    begun: TurnCheckpoint,
    streamFn: StreamFn,
    slice: DriveSlice,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
  ): Promise<Running> {
    // The person's words are read first by the intake call (`intake.ts`), which begins now and overlaps the rest of the setting up.
    const intake = this.#intakeFirst(begun, streamFn, from);
    const ahead: { first?: FirstCall | undefined } = {};
    try {
      return await this.#launching(begun, streamFn, slice, from, intake, ahead);
    } catch (error) {
      ahead.first?.discard("failed");
      intake?.step.end?.();
      // A launch that failed after its intake plan ran leaves no turn standing in for the one that never began.
      if (this.#running?.run instanceof EarlyRun) {
        this.#running = undefined;
      }
      throw error;
    } finally {
      intake?.release();
    }
  }

  async #launching(
    begun: TurnCheckpoint,
    streamFn: StreamFn,
    slice: DriveSlice,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
    intake: IntakeStart | undefined,
    ahead: { first?: FirstCall | undefined },
  ): Promise<Running> {
    // From here a call that names this turn (the host's tool callback is the first) is found by the chat that holds it (`holds`).
    this.#ran.add(begun.turnId);
    if (this.#ran.size > MOVED_KEPT) {
      this.#ran = new Set([...this.#ran].slice(-MOVED_KEPT / 2));
    }
    // Read before anything the block is made from, so a retraction that lands while it is made is under a later one and the block is never replayed past it.
    const epoch = this.#host.stateEpoch?.();
    const phase = this.#phaseOf(begun, "resume" in from);
    phase("launch");
    const checkpoint = await this.#viaChecked(await this.#hiding(begun), "resume" in from ? from.resume : undefined);
    const resume = "resume" in from ? from.resume : undefined;
    const input = "input" in from ? from.input : undefined;
    const kind = kindOf(checkpoint);
    // What the turn waits on before its first call is asked together, not one after the other: the home slots and the recall (which may wait on an
    // embedding of the message) need nothing the view reads, so they are under way while the view is read.
    this.#prepared = undefined;
    // Whatever begins now is later than the reply a pending question is about, which is no longer the last word.
    this.#cancelChips?.();
    const slotting = this.#channel(checkpoint.turnId) ? Promise.resolve(undefined) : homeSlots(this.#host, checkpoint.turnId);
    const recalling = this.#recalling(checkpoint, kind, from);
    phase("view");
    const view = await this.#view(checkpoint, resume === undefined && kind === "message" && !this.#channel(checkpoint.turnId));
    phase("read_first");
    await this.#readFirst(checkpoint.turnId, view.seqs, input);
    phase("tool");
    const tool = await this.#toolAndOwner(checkpoint, kind, resume, input);
    this.#turnTool = tool === undefined ? undefined : { turnId: checkpoint.turnId, tool };
    phase("slots");
    const slots = await slotting;
    // A chat turn's first call is asked now, while the intake call is out: the run adopts it only if its own request turns out the same (`FirstCall`).
    ahead.first = this.#speculate({ checkpoint, kind, streamFn, from, view, tool, slots, recalling, intake });
    // The plan the intake call made, with its first line out: its commands run below, once the turn is the one running here, as the model's own would.
    phase("intake_read");
    const planned = await intake?.read;
    const turn = this.#startTurn(checkpoint, resume, { shown: view.shown, said: this.#saidIn(from), wrote: intake?.wrote ?? [], ops: view.ops });
    phase("intake_run");
    const intaken = await this.#intakeRun(turn, intake, planned, tool);
    this.#liveFirst(turn, intake?.step.end);
    this.#holdFloor(turn, planned, intaken);
    // Only a plan that was a chat, with nothing more to read, asked the call the turn would make: for any other the call made ahead is let go.
    const chat = intaken?.chat === true && planned !== undefined;
    if (!chat) {
      ahead.first?.discard("not_chat");
    }
    phase("handed_on");
    const handedOn = await this.#handedOnRun(turn, intaken, from);
    if (handedOn !== undefined) {
      ahead.first?.discard("handed");
      return handedOn;
    }
    const first = chat ? ahead.first : undefined;
    const run = await this.#startRun({
      checkpoint,
      kind,
      streamFn,
      slice,
      from,
      view,
      tool,
      slots,
      turn,
      epoch,
      intaken,
      recalling,
      phase,
      ...(first === undefined ? {} : { first }),
      ...(chat && planned !== undefined ? { board: planned.board } : {}),
      ...this.#fitsOf(planned?.plan),
    });
    phase("running");
    return this.#beginRunning(turn, run, from);
  }

  /** Tells the host each setting-up step of `checkpoint`'s turn as it begins (`TurnsHost.phase`); a host that fails to hear it changes nothing. */
  #phaseOf(checkpoint: TurnCheckpoint, resumed: boolean): (phase: TurnPhase) => void {
    const hear = this.#host.phase;
    if (hear === undefined) {
      return () => undefined;
    }
    const kind = kindOf(checkpoint);
    return (phase) => {
      try {
        hear.call(this.#host, { phase, turnId: checkpoint.turnId, kind, resumed, stalls: checkpoint.stalls });
      } catch (error) {
        this.#host.failed?.(error);
      }
    };
  }

  /** What a run saves as it completes a step: the turn's checkpoint with the run's state in it. */
  #runSaver(turn: Turn, checkpoint: TurnCheckpoint, from: number): (state: RunState) => Promise<void> {
    let steps = from;
    return (state) => {
      // A resumed turn that completes a step is making progress again, so its stalls start over.
      if (state.steps > steps && turn.checkpoint.stalls > 0) {
        turn.checkpoint = { ...turn.checkpoint, stalls: 0 };
      }
      steps = state.steps;
      // What the turn's record is made of as it ends, for a mode that keeps its work (`#keepWork`).
      turn.saved = state.messages;
      markSteps(turn.placed, state.messages, turn.wrote.length);
      this.#tracing(checkpoint.turnId, state);
      return this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...turn.checkpoint, run: state }));
    };
  }

  /** What a run does as it takes a message: counts it, gives it to the turn's asks and lets it go from the queue. */
  #runTaker(turn: Turn, checkpoint: TurnCheckpoint): (message: RunInput) => Promise<void> {
    return async (message) => {
      turn.taken += 1;
      turn.read.add(message.seq);
      this.#markVia(turn, [message]);
      if (isMessage(message.seq)) {
        await this.#asks.take([message.seq], checkpoint.turnId);
      }
      this.#readReports(checkpoint.turnId, [message]);
      await this.#consume([message.seq]);
    };
  }

  /**
   * What a message turn's first request is made of before its model is asked: the prompt, the state tail and the inputs with what is recalled and told beside the person's
   * words. One function for the turn's run and for the call made ahead of its plan (`#speculate`), which differ only in the lines they are given, so they cannot drift.
   */
  async #opening(args: {
    readonly checkpoint: TurnCheckpoint;
    readonly kind: TurnKind;
    readonly from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState };
    readonly view: TurnView;
    readonly tool: SyloTool<C> | undefined;
    readonly slots: Awaited<ReturnType<typeof homeSlots>>;
    readonly recalling: Promise<string | undefined> | undefined;
    readonly line: string | undefined;
    readonly answerFirst: string | undefined;
    readonly board: string | undefined;
    readonly general: Delivered | undefined;
    /** Lab: a fits turn's taste sheet (`#tastes`), put beside the recall. Never the call made ahead's: it is asked after the plan. */
    readonly tastes?: string;
    /** True for the call made ahead: what it reads is the turn's own again, so what the turn reports of it is left to the turn (`#recalled`'s `report`). */
    readonly ahead?: true;
    readonly phase?: (phase: TurnPhase) => void;
  }): Promise<{
    readonly prompt: PromptInput;
    readonly stateBlock: string | undefined;
    readonly tail: string | undefined;
    readonly recalled: RecalledInputs;
  }> {
    const { checkpoint, kind, from, view, tool, slots, recalling, phase } = args;
    phase?.("prompt");
    const prompt = this.#promptFor(checkpoint, kind, tool, slots);
    const stateBlock = tailText(prompt);
    const tail = this.#tailWith(stateBlock);
    phase?.("recalled");
    const recalled = await this.#recalled(
      checkpoint,
      kind,
      from,
      "input" in from ? (await this.#inlined(from.input, view.seqs, checkpoint.turnId)).map((each) => this.#shown(each, view.extras.get(each.seq))) : [],
      recalling,
      args.line,
      args.answerFirst,
      args.board,
      args.general,
      args.ahead !== true,
      args.tastes,
    );
    return { prompt, stateBlock, tail, recalled };
  }

  /** The options of a run that decide the bytes of its first request, from what `#opening` made (the rest of a run's options never reach the model). */
  #requestOf(
    checkpoint: TurnCheckpoint,
    view: TurnView,
    resume: RunState | undefined,
    prompt: PromptInput,
    tail: string | undefined,
    recalled: { readonly inputs: readonly TurnInput[] },
    input: readonly TurnInput[] | undefined,
  ): Pick<AgentRunOptions<C>, "systemPrompt" | "state" | "history" | "rebase" | "input" | "slackTier" | "fit" | "room"> {
    return {
      systemPrompt: systemPrompt(prompt),
      ...(tail === undefined ? {} : { state: tail }),
      history: view.history,
      ...(view.rebase === undefined || resume !== undefined ? {} : { rebase: view.rebase }),
      input: this.#withOwn(recalled.inputs, input ?? []),
      ...(this.#host.slackTier === undefined ? {} : { slackTier: () => this.#slackTier(checkpoint.turnId) }),
      ...(this.#works === undefined ? {} : { fit: seriesFit(this.#markTokens()), ...this.#room() }),
    };
  }

  /** The room of the model that reads the turn, where it is small (a model on the person's computer): each call and the reply are kept within it. */
  #room(): Pick<AgentRunOptions<C>, "room"> {
    const room = this.#host.room?.();
    return room === undefined || !Number.isFinite(room) || room <= 0 ? {} : { room };
  }

  /**
   * Lab: asks the turn's first model call now, while the intake call is out, as the turn would after a plan that was a chat (`chatOnly`): one constant line for what the plan did
   * (`CHAT_RECEIPT`) and the board the plan reads. Nothing waits on it and nothing reads it but the run that takes it, if its request turns out the same (`FirstCall`). Which
   * variant to ask is a guess (`guessesQuestion`: a question turn is told to answer now); a wrong one costs one aborted call. Undefined where the turn is not a plain
   * message turn of one message: it makes no call.
   */
  #speculate(args: {
    readonly checkpoint: TurnCheckpoint;
    readonly kind: TurnKind;
    readonly streamFn: StreamFn;
    readonly from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState };
    readonly view: TurnView;
    readonly tool: SyloTool<C> | undefined;
    readonly slots: Awaited<ReturnType<typeof homeSlots>>;
    readonly recalling: Promise<string | undefined> | undefined;
    readonly intake: IntakeStart | undefined;
  }): FirstCall | undefined {
    const { checkpoint, kind, streamFn, from, view, tool, slots, recalling, intake } = args;
    if (
      this.#message.speculateFirst !== true ||
      intake === undefined ||
      tool === undefined ||
      kind !== "message" ||
      !("input" in from) ||
      from.input.length !== 1
    ) {
      return undefined;
    }
    const [only] = from.input;
    // A reply to an earlier message reads it by id (`#inlined`), which is told to the host once: that turn is never asked ahead.
    if (only === undefined || !isMessage(only.seq) || this.#asked.get(only)?.replyTo !== undefined) {
      return undefined;
    }
    const bounds = guessesQuestion(this.#saidIn(from)) ? this.#message.questionTurns : undefined;
    const call = new FirstCall(
      streamFn,
      (report) => {
        try {
          this.#host.speculated?.(report);
        } catch (error) {
          this.#host.failed?.(error);
        }
      },
      intake.stop.signal,
    );
    void (async () => {
      const board = await intake.board;
      if (board === undefined) {
        call.discard("not_chat");
        return;
      }
      const { prompt, tail, recalled } = await this.#opening({
        checkpoint,
        kind,
        from,
        view,
        tool,
        slots,
        recalling,
        line: CHAT_RECEIPT,
        answerFirst: bounds === undefined ? undefined : questionLine(this.#saidIn(from)),
        board,
        general: view.general,
        ahead: true,
      });
      if (call.closed) {
        return;
      }
      const request = await firstRequest({
        ...this.#requestOf(checkpoint, view, undefined, prompt, tail, recalled, from.input),
        thinking: this.#thinkingFor(bounds, false),
        // the kind the run's own first call names (`#startRun`), for the guess the thinking is asked at
        callKind: turnCallKind("message", bounds !== undefined),
        tool,
      });
      if (request === undefined) {
        call.discard("failed");
      } else {
        call.start(request);
      }
    })().catch((error: unknown) => {
      this.#host.failed?.(error);
      call.discard("failed");
    });
    return call;
  }

  /**
   * Makes the turn's run: its prompt, what it recalls, and the call, with the state kept for the turn first.
   */
  async #startRun(args: {
    readonly checkpoint: TurnCheckpoint;
    readonly kind: TurnKind;
    readonly streamFn: StreamFn;
    readonly slice: DriveSlice;
    readonly from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState };
    readonly view: TurnView;
    readonly tool: SyloTool<C> | undefined;
    readonly slots: Awaited<ReturnType<typeof homeSlots>>;
    readonly turn: Turn;
    readonly epoch: string | undefined;
    readonly intaken: IntakeTaken | undefined;
    readonly recalling: Promise<string | undefined> | undefined;
    readonly phase: (phase: TurnPhase) => void;
    /** The call made ahead for this turn's first step, and the board its plan was read against: both only for a chat plan (`chatOnly`). */
    readonly first?: FirstCall;
    readonly board?: string;
    /** Lab (`standingTastes`): the plan marked the ask "fits", with the domains its items named (`#fitsOf`). */
    readonly fits?: { readonly domains: readonly Domain[] };
  }): Promise<AgentRun> {
    const { checkpoint, kind, streamFn, slice, from, view, tool, slots, turn, epoch, intaken, recalling, phase, first, board, fits } = args;
    const resume = "resume" in from ? from.resume : undefined;
    const input = "input" in from ? from.input : undefined;
    const thread = this.#thread;
    const questioning = this.#questionTurn(turn);
    // Lab: a fits turn's taste sheet, asked after the plan and before the first call, so it reaches the call that writes the reply. A resumed turn replays what it kept.
    // It is asked once the recall has settled, whose meaning scores pick its traits and related notes: the opening waits for the recall next, so this adds no wait.
    if (fits !== undefined) {
      await recalling?.catch(() => undefined);
    }
    const tastes = fits === undefined || input === undefined ? undefined : await this.#tastes(checkpoint.turnId, input, fits.domains);
    // Where the chat's tasks stand is read into the opening from here: a task that ends after it is told to the run as it works (`#workNowFor`).
    const since = this.#host.now();
    const { prompt, stateBlock, tail, recalled } = await this.#opening({
      checkpoint,
      kind,
      from,
      view,
      tool,
      slots,
      recalling,
      line: intaken?.line,
      answerFirst: this.#readsLine(turn, questioning),
      board,
      general: view.general,
      ...(tastes === undefined ? {} : { tastes }),
      phase,
    });
    turn.memory = [...Object.values(slots ?? {}), recalled.recall, tastes, recalled.memory?.text]
      .filter((part) => part !== undefined && part !== "")
      .join("\n");
    phase("kept_state");
    if (resume === undefined) {
      await this.#keepState(checkpoint, stateBlock, recalled.added, recalled.hub, epoch, recalled.memory, view.since);
    }
    phase("agent_run");
    const run = startAgentRun({
      streamFn,
      // Named on each call for the model layer's log, read from the turn's kind and the plan's compile (`#questionTurn`): so the log counts chat turns alone.
      callKind: turnCallKind(kind, questioning !== undefined),
      ...this.#requestOf(checkpoint, view, resume, prompt, tail, recalled, input),
      ...this.#barOptions(checkpoint),
      ...(tool === undefined ? {} : { tool: this.#noLookupTool(turn, questioning, resume, tool) }),
      ...this.#questionHold(turn, questioning, withCallHold(this.#runFor(kind, turn))),
      ...this.#compactionFor(kind, checkpoint.turnId),
      ...this.#workNowFor(kind, checkpoint.turnId, since),
      ...(first === undefined ? {} : { first }),
      inflight: this.#inflight.scoped(checkpoint.turnId, { thread: this.#thread }),
      late: (late, read) => this.#told(late, thread, read, checkpoint.turnId),
      detached: (action, reads) => this.#detached(action, reads),
      reply: this.#replyTarget(turn),
      durable: {
        id: checkpoint.turnId,
        save: this.#runSaver(turn, checkpoint, resume?.steps ?? 0),
        ...(resume === undefined ? {} : { resume }),
      },
      slice: { endsAt: slice.endsAt, reserveMs: this.#stepReserveMs, now: () => this.#host.now() },
      onTaken: this.#runTaker(turn, checkpoint),
      onError: (error) => this.#host.failed?.(error),
      onTypedCommand: (report) => this.#host.typedCommand?.(report),
      onMustSay: (labels) => this.#host.mustSaySent?.(labels),
      ...this.#writingOption(),
      onUiBlock: (report) => this.#host.uiBlock?.(report),
      ...placing(placeForTurn(this.#host, checkpoint.turnId)),
      ...sourcesOfTurn(this.#host, () => turn.checkpoint.links === true),
      onWrapClaim: (report) => this.#host.wrapClaim?.(report),
      onStall: (report) => this.#host.stall?.(report),
    });
    return run;
  }

  /**
   * What a message turn is told of the tasks of its chat that end while it works (`AgentRunOptions.workNow`): its opening read where they stood at `since`, and listed
   * them as going. A channel turn is told nothing the person's data makes, as its opening isn't; any other kind of turn is told no tasks.
   */
  #workNowFor(kind: TurnKind, turnId: string, since: number): Pick<AgentRunOptions<C>, "workNow"> {
    const host = this.#host;
    if (kind !== "message" || host.endedTasks === undefined || this.#channel(turnId)) {
      return {};
    }
    const told = new Set<string>();
    return {
      workNow: () => {
        try {
          const ended = host.endedTasks?.() ?? [];
          // Asked at each step of the run, so the host hears of a task the first time only.
          const fresh = endedSince(ended, since).flatMap(({ id }) => (id === undefined || told.has(id) ? [] : [id]));
          if (fresh.length > 0) {
            host.tasksTold?.(fresh);
            for (const id of fresh) {
              told.add(id);
            }
          }
          return endedSinceLine(ended, since);
        } catch (error) {
          host.failed?.(error);
          return undefined;
        }
      },
    };
  }

  /**
   * The turn's tool, and the turn takes the messages it starts on. The turn a claim earned corrects in words and makes no command: it holds no ask (its owner is the turn
   * it follows), so a command it could not make is no verdict on the person's ask, and what it would make is what the claim check already said the followed turn did not.
   * The turn owns its messages unless a task or an earlier turn of its chain already does, before any line of ours is committed for them.
   */
  async #toolAndOwner(
    checkpoint: TurnCheckpoint,
    kind: TurnKind,
    resume: RunState | undefined,
    input: readonly TurnInput[] | undefined,
  ): Promise<SyloTool<C> | undefined> {
    const tooled = this.#host.tool(checkpoint.turnId, kind, resume, checkpoint.store === true);
    // An Uncensored chat starts no background task: a task runs on the turn model, and the words of the chat never go there. Every other namespace stays.
    const built =
      tooled !== undefined && checkpoint.thread !== undefined && this.#host.uncensoredChat?.(checkpoint.thread) === true
        ? {
            ...tooled,
            commandLine: tooled.commandLine.heldTo(tooled.commandLine.catalog.namespaces.map((each) => each.name).filter((name) => name !== "task")),
          }
        : tooled;
    await this.#asks.take(input === undefined ? [] : input.map((each) => each.seq).filter(isMessage), checkpoint.turnId);
    return checkpoint.claimed === true ? undefined : built;
  }

  /** What bars a follow-up from the acts its followed turn made: the acts, and the judge of an act that may be one of them. */
  #barOptions(checkpoint: TurnCheckpoint): Pick<AgentRunOptions<C>, "barred" | "sameAct"> {
    return {
      ...(checkpoint.acted === undefined ? {} : { barred: checkpoint.acted }),
      ...(this.#host.sameAct === undefined ? {} : { sameAct: this.#host.sameAct }),
    };
  }

  /** The run as it stands, kept for the host's trace of the turn, when it keeps one. */
  #tracing(turnId: string, state: RunState): void {
    if (this.#host.traced !== undefined) {
      this.#traceState = { turnId, state };
    }
  }

  /**
   * A plan that handed every one of the turn's messages on whole has said the first line, and its tasks do the rest: the turn makes no call of its own, so no second
   * actor answers the one ask. The check is on the plan's own record (`handedSeqs`) or the ask ledger's owner, and only for a fresh turn whose input is the person's messages alone. The turn
   * takes its messages as a run would (`onTaken`): they leave the queue, and the plans kept for them go with the turn. Undefined when the turn runs its model.
   */
  async #handedOnRun(
    turn: Turn,
    intaken: IntakeTaken | undefined,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
  ): Promise<Running | undefined> {
    if (!("input" in from) || from.input.length === 0) {
      return undefined;
    }
    // A message is handed on when its plan's record says so, or when the ledger says a task owns it: the owner outlives the record, a turn restarted by the edge
    // finds it, and a message a task owns is never answered by a second actor.
    const handed = new Set(intaken?.handed ?? []);
    if (!from.input.every((each) => isMessage(each.seq) && (handed.has(each.seq) || this.#asks.runOf(each.seq) !== undefined))) {
      return undefined;
    }
    for (const message of from.input) {
      turn.taken += 1;
      turn.read.add(message.seq);
    }
    this.#markVia(turn, from.input);
    await this.#consume(from.input.map((each) => each.seq));
    return this.#beginRunning(turn, new HandedRun(), from);
  }

  /** The state a turn starts with, a resumed one's included. */
  #startTurn(
    checkpoint: TurnCheckpoint,
    resume: RunState | undefined,
    parts: { readonly shown: Turn["shown"]; readonly said: string; readonly wrote: number[]; readonly ops: readonly OpRow[] },
  ): Turn {
    return {
      checkpoint,
      taken: resume?.taken.length ?? 0,
      read: new Set(resume?.taken ?? []),
      shown: parts.shown,
      said: parts.said,
      quiet: isQuiet({ ...checkpoint, ...(resume === undefined ? {} : { run: resume }) }),
      sent: (resume?.committed ?? 0) > 0 || (resume?.partial.length ?? 0) > 0,
      gaveWay: false,
      wrote: parts.wrote,
      // A resumed turn lost what it wrote before, so the steps it already ran go where the record starts, as they did.
      placed: stepsMarked(resume?.messages, 0),
      acked: false,
      acks: [],
      instructed: false,
      claims: false,
      intakeClaims: [],
      intakeActs: [],
      intakeSteered: undefined,
      askOnly: false,
      intakeRan: false,
      fromMemory: false,
      sessionAsk: false,
      ownAsk: false,
      memory: "",
      unsorted: false,
      ops: parts.ops,
    };
  }

  /** Makes the turn with its run the one running here, in place of the stand-in the intake plan's commands ran under. */
  #beginRunning(turn: Turn, run: AgentRun, from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState }): Running {
    const running: Running = Object.assign(turn, { run });
    const early = this.#running;
    this.#running = running;

    // A stop asked while the intake plan ran reaches the run now that there is one.
    if (early?.run instanceof EarlyRun && early.run.stopped) {
      run.stop();
    }
    this.#host.turning(true, turn.quiet);
    this.#watchSilence(running, from);
    return running;
  }

  /**
   * What the model is told that moves from one turn to the next (the clock, the tasks going, Lately, the devices online) goes after the history, with
   * the new message (`PromptInput.tail`), so the prompt and the history before it read the same bytes from one turn to the next and a provider's cache
   * of them holds.
   */
  #promptFor(checkpoint: TurnCheckpoint, kind: TurnKind, tool: ReturnType<TurnsHost<C>["tool"]>, slots: PromptSlots | undefined): PromptInput {
    return {
      tail: true,
      index: tool?.commandLine.index(),
      ...(checkpoint.thread !== undefined && this.#host.uncensoredChat?.(checkpoint.thread) === true ? { uncensored: true } : {}),
      now: this.#host.promptNow?.(checkpoint.startedAt) ?? checkpoint.startedAt,
      ...(kind === "reaction" ? { reaction: true } : {}),
      tasks: this.#host.tasks?.() ?? [],
      ...(this.#message.ledger === true ? { ledger: true } : {}),
      ...withSyloName(this.#host.syloName?.(), this.#host.syloLook?.()),
      ...withSettings(this.#host.settings?.()),
      ...withMacs(this.#host.macs?.()),
      ...withChrome(this.#host.chrome?.()),
      ...withKeeping(this.#host.keeping?.()),
      ...withOnboarding(this.#host.onboarding?.prompt()),
      ...withSlots(slots),
      ...withAutonomy(this.#host.autonomy?.()),
    };
  }

  /**
   * The state block this turn is sent follows the person's messages it answers; kept with the last of them, so the turns after read it there
   * (`state-ledger.ts`). Never fails the turn.
   */
  async #keepState(
    checkpoint: TurnCheckpoint,
    block: string | undefined,
    added: string,
    hub: string | undefined,
    epoch: string | undefined,
    memory?: { readonly text: string; readonly marker: MemoryMarker },
    since?: number,
  ): Promise<void> {
    const answered = checkpoint.input.filter(isMessage);
    // Taken even when nothing is kept, so a host's record of what this turn quoted does not outlive it.
    const quote = this.#host.stateQuote?.(checkpoint.turnId);
    if ((block === undefined && added === "" && hub === undefined && memory === undefined) || answered.length === 0) {
      return;
    }
    try {
      await this.#states.keep(
        this.#thread,
        {
          turn: checkpoint.turnId,
          after: Math.max(...answered),
          ...(block === undefined ? {} : { text: block }),
          ...(added === "" ? {} : { extra: added }),
          ...(hub === undefined ? {} : { hub }),
          ...(memory === undefined ? {} : { memory }),
          ...(quote === undefined || (quote.notes === undefined && quote.outside !== true) ? {} : { quote }),
          ...(epoch === undefined ? {} : { epoch }),
        },
        since,
      );
    } catch (error: unknown) {
      this.#host.failed?.(error);
    }
  }

  /** How a turn of `kind` runs. */
  #runFor(kind: TurnKind, turn: Turn): Pick<AgentRunOptions<C>, MessageRunOptions | "settled" | "wrapsUp"> {
    switch (kind) {
      case "message":
        return this.#messageRun(turn);
      case "reaction":
        return this.#reactionRun(turn);
      case "greeting":
        return GREETING_RUN;
    }
  }

  /**
   * The person's own words in the messages a turn starts on: the message as they wrote it, without the quote of what it replies to. A resumed turn
   * has none (its inputs were taken already), so it is never nudged on a detail's shape: it errs toward not asking.
   */
  #saidIn(from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState }): string {
    if (!("input" in from)) {
      return "";
    }
    return from.input
      .filter((input) => isMessage(input.seq))
      .map((input) => splitQuoted(recordedWords(this.#asked.get(input)) ?? input.text).body)
      .join("\n");
  }

  /** How much a turn thinks before each reply: a question turn as its bounds say, and with `memoryThinking` when its plan needs no look-up (its commands are refused, so thinking only delays the first word). */
  #thinkingOf(turn: Turn): ThinkingLevel {
    return this.#thinkingFor(this.#questionTurn(turn), turn.fromMemory);
  }

  /** `#thinkingOf` for a question turn's bounds (none for another turn) and whether its plan answers from memory: no turn needed, so a call made ahead asks the same. */
  #thinkingFor(asked: MessageTurnWay["questionTurns"] | undefined, fromMemory: boolean): ThinkingLevel {
    return (fromMemory ? asked?.memoryThinking : undefined) ?? asked?.thinking ?? messageThinking(this.#message);
  }

  /**
   * The bounds of a question turn, or none: the turn's plan held only questions (`TurnCheckpoint.questionTurn`, set by the plan's compile alone and read here, never
   * worked out again) in a mode that has question turns. The turn is also noted as one, so a read it lets go of rides the chat's next turn (`#toChat`).
   */
  #questionTurn(turn: Turn): NonNullable<MessageTurnWay["questionTurns"]> | undefined {
    const bounds = this.#message.questionTurns;
    if (bounds === undefined || turn.checkpoint.questionTurn !== true) {
      return undefined;
    }
    const { turnId } = turn.checkpoint;
    if (!this.#questioned.has(turnId)) {
      this.#questioned.add(turnId);
      if (this.#questioned.size > MOVED_KEPT) {
        this.#questioned = new Set([...this.#questioned].slice(-MOVED_KEPT / 2));
      }
    }
    return bounds;
  }

  /**
   * A question turn's reply waits on a read for `readHoldMs`, and no call holds it past `turnMs` from the turn's start: a read still running then is let go of (its
   * result rides the next turn) and the reply says what it has. The held-call words tell it to answer now, in this one reply. With `answerByMs`, a turn that has
   * written no word by then and ran commands is asked for its answer from what it has (`AgentRunOptions.answerBy`), so the first word has a bound that no run of reads can move.
   */
  #questionHold<T extends Pick<AgentRunOptions<C>, "limits" | "stillRunning" | "holdCap" | "answerBy">>(
    turn: Turn,
    bounds: { readonly readHoldMs: number; readonly turnMs: number; readonly answerByMs?: number } | undefined,
    run: T,
  ): T {
    if (bounds === undefined) {
      return run;
    }
    const deadline = turn.checkpoint.startedAt + bounds.turnMs;
    return {
      ...run,
      limits: { ...run.limits, callHoldMs: bounds.readHoldMs },
      stillRunning: stillRunningText(QUESTION_HELD_CALL_HINT),
      holdCap: () => deadline - this.#host.now(),
      ...(bounds.answerByMs === undefined ? {} : { answerBy: turn.checkpoint.startedAt + bounds.answerByMs }),
    };
  }

  /** The one line a turn reads after the person's words: a question turn writes the answer now; a turn whose ask was never sorted reads how to route it. */
  #readsLine(turn: Turn, questioning: object | undefined): string | undefined {
    if (questioning !== undefined) {
      return questionLine(turn.said);
    }
    return turn.unsorted ? UNSORTED_ASK_ROUTE : undefined;
  }

  /**
   * A question the plan says needs no look-up is answered with no command round: the gate refuses a command and tells the model to answer. A resumed turn, or a plan that
   * did not say, keeps the turn's tools. The first call is not asked with tool choice none: measured, a model that wants the calculator then writes the command as
   * markup, which is cut out and asked again, so a sum came back as "lost my train of thought" in 6 of 12 turns and an explanation took longer, not less.
   */
  #noLookupTool(turn: Turn, questioning: QuestionBounds | undefined, resume: RunState | undefined, tool: SyloTool<C>): SyloTool<C> {
    // Whatever else the mode lets a question turn do (lab: `startsTasks`, a permission), a command is refused once the plan said the question needs none.
    const questions =
      questioning !== undefined && turn.fromMemory && resume === undefined
        ? this.#refusingCommands(tool, questioning, turn.checkpoint.turnId)
        : this.#refusingStarts(tool, questioning);
    return questions;
  }

  /**
   * The turn's tool with every look-up refused once the plan has said the question needs none (`answersFromWhatItKnows`); the model is told to answer. Only a command of gate
   * class `read` is what the plan said is not needed, and `skill` and `help` are how a turn learns to do its own work, so they pass, as do `calc` and `ui`, which look nothing
   * up: a sum of figures the turn has, and how a table is shown (two totals for one conversion, and no calc run, in the staging head-to-head of 2026-11-26). A write or a consequential command goes to the
   * tool's own gate: the call mislabelled a note, a to-do or a reminder as a question (measured: its `note add` was refused `not_allowed` and the reply said "Noted"), and a
   * question that needs no look-up never writes, so nothing is lost by letting the message be done.
   */
  #refusingCommands(tool: SyloTool<C>, bounds: QuestionBounds | undefined, turnId: string): SyloTool<C> {
    const inner = this.#refusingStarts(tool, bounds);
    const rest = inner.gate;
    const ownMemory = bounds?.readsOwnMemory === true;
    return {
      ...inner,
      gate: async (call, signal, asking) =>
        call.gate === "read" &&
        call.namespace !== "skill" &&
        call.namespace !== "help" &&
        call.namespace !== "calc" &&
        call.namespace !== "ui" &&
        call.action !== "help" &&
        !(ownMemory && readsOwnMemory(call.namespace)) &&
        !(bounds?.looksUp === true && call.namespace === "web")
          ? this.#noLookup(turnId, bounds?.noLookupLine ?? QUESTION_NO_LOOKUP)
          : rest?.(call, signal, asking),
    };
  }

  /** The refusal of a look-up in a turn the plan said needs none; the host is told the check, for the log (`TurnsHost.refused`). */
  #noLookup(turnId: string, line: string): { readonly code: string; readonly message: string; readonly hint: string } {
    this.#host.refused?.(turnId, "question");
    return { code: "not_allowed", message: line, hint: line };
  }

  /**
   * The turn's tool with its first `task start` refused: a question is answered in this reply, not by a task, so the model is told so once and answers from what it has.
   * A browser opened for the person to use (`--open`) is not a task's job and passes. Every other command goes to the tool's own gate.
   */
  #refusingStarts(tool: SyloTool<C>, bounds: QuestionBounds | undefined): SyloTool<C> {
    if (bounds === undefined || bounds.startsTasks === true) {
      return tool;
    }
    let refused = false;
    const inner = tool.gate;
    return {
      ...tool,
      gate: async (call, signal, asking) => {
        if (!refused && call.namespace === "task" && call.action === "start" && call.flags.open !== true) {
          refused = true;
          return { code: "not_allowed", message: QUESTION_NO_TASK, hint: QUESTION_NO_TASK_HINT };
        }
        return inner?.(call, signal, asking);
      },
    };
  }

  /** The lead is the whole reply: the run ends done at the results of the step that set it; the lead is then committed alone (`#close`). */
  #leadEndsRun(turn: Turn): Pick<AgentRunOptions<C>, "settled"> {
    return { settled: () => turn.checkpoint.lead !== undefined };
  }

  /** How a turn the person's messages started runs: within the turns' limits, nudged when it promises without acting, its commands shown as steps. */
  #messageRun(turn: Turn): Pick<AgentRunOptions<C>, MessageRunOptions> {
    const way = this.#message;
    return {
      ...this.#uncheckedReplyRun(turn),
      memoryMessage: () => this.#memoryTurns.has(turn.checkpoint.turnId),
      ...this.#leadEndsRun(turn),
      limits: this.#limits,
      // A question turn thinks as its bounds say (low; none when its plan says what the model knows answers it); every other turn as its way does.
      thinking: this.#thinkingOf(turn),
      steeredLine: () => turn.intakeSteered,
      restartsOnSteer: true as const,
      // A turn where code confirmed standing behaviour has no action to lose: a reply the suppression emptied is not "That isn't done".
      askOnly: () => turn.askOnly || turn.instructed || turn.claims,
      ...(way.heldCallHint === undefined ? {} : { stillRunning: stillRunningText(way.heldCallHint) }),
      computer: () => this.#host.computerFor?.(turn.checkpoint.turnId) ?? "Mac",
      watch: (command, _generic, app) => this.#step(turn.checkpoint.turnId, command, app),
      // Once it has reacted, its reaction may be its whole answer: a "." or a second thumbs-up written after it is no message (rule 129).
      // A follow-up may stand on a routine or task they already have by saying nothing, which is no message.
      dropsNonReplies: () => turn.acked || turn.checkpoint.reacted === true || isFollowUp(turn.checkpoint) || this.#host.ownActsOn?.() === true,
    };
  }

  /** A reply stands as written, with the lines code adds after it: no claim check reads it. */
  #uncheckedReplyRun(turn: Turn): Pick<AgentRunOptions<C>, "claimsActsOnly" | "offerLine" | "noteReceipt" | "noPersonLine"> {
    const host = this.#host;
    return {
      claimsActsOnly: true as const,
      ...(host.offerLine === undefined ? {} : { offerLine: () => host.offerLine?.(turn.checkpoint.turnId) }),
      noteReceipt: () => true,
      // A turn that reports a task's result for nobody waiting never ends on "That isn't done" when its model call is lost.
      noPersonLine: () => !waitsOnPerson(turn.checkpoint),
    };
  }

  /**
   * How a reaction turn runs (rule 127): two calls at most and no call after them, no step shown, and it ends once it has reacted or handed
   * on, since that was all it had to do. A reply that promises work is told the one way this turn can get it done.
   */
  #reactionRun(turn: Turn): Pick<AgentRunOptions<C>, "limits" | "nudge" | "settled" | "wrapsUp" | "dropsNonReplies"> {
    return {
      limits: REACTION_TURN_LIMITS,
      nudge: (text, commandsRun) => {
        const handsOn = turn.checkpoint.offer !== undefined;
        return commandsRun === 0 && (promisesAction(text) || claimsStarted(text) || claimsDoingNow(text) || promisesFollowUp(text))
          ? reactionNudgeNote(text, handsOn)
          : undefined;
      },
      settled: () => turn.checkpoint.reacted === true || turn.checkpoint.handOff === true,
      wrapsUp: false,
      // Silence is this turn's usual answer: a reply with no text is silence (rule 128).
      dropsNonReplies: () => true,
    };
  }

  /**
   * What the turn reads of the conversation: the transcript up to where the turn began, without the messages it answers, and the reactions set
   * on those messages now (rule 125). The same messages on every resume. `seqs` names the messages in view.
   */
  async #view(checkpoint: TurnCheckpoint, general: boolean): Promise<TurnView> {
    const since = Math.max(0, (await this.#host.transcript.latestSeq()) - checkpoint.historyTo);
    // What a removed note was said in stays out of the words, the records and a summary the turn reads; a host that cannot say now leaves the history as it is.
    const unsaid = await this.#unsaidInView();
    // A mode that keeps its work reads everything since its summary, records replayed: the summary keeps it within bounds, and the window is the floor.
    const work = await this.#workInView(unsaid);
    // Without a summariser the window is the loop's, records replayed in it: nothing would keep a longer one within bounds.
    const limits = this.#limitsFor(work);
    // A block past the newest, and past the messages it answers, which it leaves out, for the window to start where its block does.
    const reach = limits.messages + (limits.step?.every ?? 0) + checkpoint.input.length;
    const answering = new Set(checkpoint.input);
    const summaryEnd = summaryEndOf(work, limits);
    const { states, withdrawn, oldest } = await this.#statesRead(summaryEnd);
    // A message held for the person's next one (`#unheld`) is no history of a turn that does not take it: it is handed over as input when it goes.
    const held = checkpoint.hidden !== undefined ? new Set(checkpoint.hidden) : await this.#heldNow();
    // Only the chat the turn answers in (rule 56): a short yes binds to what was just said there, never to another chat's offer or task.
    const { near, opened } = await this.#chatNear(checkpoint, reach + PROGRESS_HEAD_ROOM, since, work !== undefined);
    // A task's progress line is no model's history and takes no place of the window: it is left out before the window is counted, from heads read past its reach to make up for them.
    const here = new Set(
      opened
        .filter((message) => near.has(message.seq) && !(message.from === "sylo" && isProgressMessage(message.messageId)))
        .slice(-reach)
        .map((message) => message.seq),
    );
    const earlier = opened.filter((message) => here.has(message.seq) || checkpoint.input.includes(message.seq));
    // Quick replies are for the screen: the model reads none of them, so their labels never pass as its own words and a bare "yes" binds to its reply.
    const after = work?.summary?.upTo ?? 0;
    const kept = unsaidIn(
      inView(
        sourcesCut(
          earlier.filter(
            (message) =>
              message.seq <= checkpoint.historyTo &&
              message.seq > after &&
              !(message.from === "sylo" && isChipsText(message.text)) &&
              (message.from === "sylo" || !(answering.has(message.seq) || held.has(message.seq))),
          ),
          this.#host.sources !== undefined,
        ),
        limits,
      ),
      unsaid,
    );
    // The blocks, added words and card notes that followed an unsaid message are its turn's: they go with its words.
    const voiced = kept.filter((message) => !unsaid.has(message.seq));
    const replay = workView(unsaidWork(work, unsaid), kept, this.#host.sensitiveFloor?.() ?? 0);
    if (earlier.some((message) => message.from === "person" && answering.has(message.seq) && tapOnOutside(message, this.#host))) {
      this.#host.tappedOutside?.(checkpoint.turnId);
    }
    const extras = this.#withSender(
      await this.#extras([...kept, ...earlier.filter((message) => answering.has(message.seq) && message.from === "person")], checkpoint.turnId),
      [...kept, ...earlier.filter((message) => answering.has(message.seq))],
    );
    // A task's note and an email's heads-up carry words from outside, and a reply of a turn that read some can quote them: all reach this turn as text.
    // The commands an earlier turn ran after reading outside content, and a summary made from any, are outside words in view: the turn is marked so.
    // A state block or added words replayed from an earlier turn carry what that turn showed, the notes learned from outside among it: the same mark.
    // The state of the person's Hub apps a turn was told is replayed only while it is the state now: read only when some turn kept one.
    const hubNow = states.some((entry) => entry.hub !== undefined) ? await this.#hubAppsLine(checkpoint.input) : undefined;
    const { delivered, replayed } = await this.#replayedStates(states, voiced, hubNow, general);
    // What became of the buttons a turn showed, as it was written when they settled: after the message that turn answered, the same bytes every turn.
    const cards = cardNotesAfter(await this.#cardNotesRead(), voiced);
    // The conversation's op ledger comes after the words, before the message this turn answers (`opLedgerMessage`): in a lab mode every turn reads what the chat's Mac
    // did, not only its own commands, and a reply says nothing of a Mac or session act or limit that no row backs. No other mode reads it (`#opRows`). A done row holds
    // the first line the Mac answered, someone else's words, so a digest that shows one is outside words in view, as a replayed command after outside content is.
    const ops = await this.#opRows();
    const ledger = opLedgerMessage(ops, this.#host.now());
    this.#host.replaysOutside?.(checkpoint.turnId, {
      notes: kept.some(isWatchNote) || replayed.outside,
      runs: noteRuns(kept),
      seqs: kept.filter((message) => message.from === "sylo").map((message) => message.seq),
      ...replay.mark,
      ...outsideMark(ledger),
    });
    const [first, last] = [kept.at(0), kept.at(-1)];
    const set = first === undefined || last === undefined ? [] : ((await this.#host.reactions?.between(first.seq, last.seq)) ?? []);
    // A reaction turn's first message tells of the reactions that started it, so its history doesn't say them again.
    const told = new Set(checkpoint.reaction === undefined ? [] : checkpoint.input.map(reactedSeq));
    const shown = set.filter((reaction) => reaction.from !== "person" || !told.has(reaction.seq));
    // A number or code they asked to forget or take out is blanked wherever the history holds it (`forgotten.ts`): what is out of their notes is out of the chat the model reads.
    const history = withoutForgotten(
      [
        ...replay.head,
        ...withReactions(kept, shown, extras, { ...replayed, cards }, replay.before),
        ...replay.end,
        ...(ledger === undefined ? [] : [ledger.message]),
      ],
      forgottenValues(earlier),
    );
    // What the history is rebuilt from, besides the messages: the first view after it moves reads a request the turn before it did not (the cache watch names it).
    const rebuilt = rebuiltOf(withdrawn + (kept.length - voiced.length), work, oldest);
    const moved = this.#rebuilt !== undefined && this.#rebuilt !== rebuilt;
    this.#rebuilt = rebuilt;
    return {
      history,
      ...(moved ? { rebase: "history" as const } : {}),
      ...sinceOf(summaryEnd),
      ...viewGeneral(delivered),
      seqs: new Set(kept.map((message) => message.seq)),
      shown: kept.filter((message) => message.from === "person").map((message) => message.seq),
      extras,
      ops,
    };
  }

  /**
   * The state blocks and added words to replay, and, in lab, what this turn sends of the general memory: made together, before the history, because a copy that
   * follows a forget leaves every older copy out of this very request.
   */
  async #replayedStates(
    states: readonly StateEntry[],
    kept: readonly Committed[],
    hubNow: string | undefined,
    general: boolean,
  ): Promise<{ readonly delivered: Delivered | undefined; readonly replayed: ReturnType<typeof statesAfter> }> {
    const delivered = general ? await this.#generalMemory(this.#memoryInView(states, kept)) : undefined;
    return { delivered, replayed: statesAfter(states, kept, hubNow, delivered?.marker.strips === true) };
  }

  /**
   * The marker of the last general memory the replay carries, when everything from its last full copy on is replayed (every such turn's message is in view): the next
   * turn then sends only its change. A last full copy outside the replay (trimmed, compacted, a new chat, a task), or a gap after it, leaves none, and the next copy is full.
   */
  #memoryInView(
    states: readonly StateEntry[],
    kept: readonly Committed[],
  ): { readonly items: Readonly<Record<string, string>>; readonly lines: readonly string[] } | undefined {
    const carrying = states.filter((entry) => entry.memory !== undefined);
    const lastFull = carrying.findLastIndex((entry) => entry.memory?.marker.full === true);
    const last = carrying.at(-1);
    if (lastFull < 0 || last?.memory === undefined) {
      return undefined;
    }
    const present = new Set(kept.map((message) => message.seq));
    const since = carrying.slice(lastFull);
    // The words of the copies in view are what a commitment that ended is named from: the marker keeps hashes only.
    return since.every((entry) => present.has(entry.after))
      ? { items: last.memory.marker.items, lines: since.flatMap((entry) => entry.memory?.text.split("\n") ?? []) }
      : undefined;
  }

  /**
   * The conversation's op ledger as the host has it now (`TurnsHost.opLedger`), newest last; none for any mode but lab's (`MessageTurnWay.claimsActsOnly`). A host that
   * throws or fails reads as no rows: a turn is never failed for its ledger, and a chat with no host op reads as it always did.
   */
  async #opRows(): Promise<readonly OpRow[]> {
    try {
      return (await this.#host.opLedger?.(this.#thread)) ?? [];
    } catch (error: unknown) {
      this.#host.failed?.(error);
      return [];
    }
  }

  /** The window of a view: a mode that keeps its work and can summarise reads far back, the rest the loop's own window. */
  #limitsFor(work: ThreadWork | undefined): HistoryLimits {
    return work === undefined || this.#host.summarise?.() === undefined ? DEFAULT_HISTORY : WORK_HISTORY;
  }

  /**
   * What the thread keeps of its work, for a mode that keeps it: undefined otherwise, and the history is the words as it always was. A summary made
   * under an older sensitivity floor is dropped as it is read: it may hold a fact that has since turned sensitive.
   */
  async #workInView(unsaid: ReadonlySet<number>): Promise<ThreadWork | undefined> {
    const works = this.#works;
    if (works === undefined) {
      return undefined;
    }
    try {
      // Counted before it is read: a record the judge would upgrade is held to the views read so far.
      works.noteViewed(this.#thread);
      const work = await works.read(this.#thread);
      // A summary made before a note was removed (or put back) may say what its messages said: it goes, and the next is made from the messages as they read now.
      if (work.summary !== undefined && standingSummary(work.summary, this.#summaryFloor(), unsaid) === undefined) {
        await works.dropSummary(this.#thread);
        return { records: work.records };
      }
      return work;
    } catch (error: unknown) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** A mode that keeps its work summarises a long message turn's older steps, unless the turn read or wrote a sensitive fact. */
  #compactionFor(kind: string, turnId: string): { readonly compaction?: RunCompaction } {
    // A message turn alone: a greeting, a reaction or a follow-up is short.
    const summarise = this.#works === undefined || kind !== "message" ? undefined : this.#host.summarise?.();
    if (summarise === undefined) {
      return {};
    }
    const mark = this.#markTokens();
    const { compactAtChars, keepChars } = seriesFit(mark);
    // In a small room the run's note keeps to a quarter of the mark: its summary an eighth (every heading kept, `summaryWithin`), its notebook an eighth.
    const noteTokens = this.#room().room === undefined ? {} : { noteTokens: Math.floor(mark / 4) };
    return {
      compaction: {
        summarise,
        allowed: () => this.#host.sensitiveWork?.(turnId) === false,
        now: () => this.#host.now(),
        atChars: compactAtChars,
        keepChars,
        ...noteTokens,
      },
    };
  }

  /** The mark the conversation is summarised at (`compactMark`), which a turn's own cuts wait for as well: at most `COMPACT_AT_TOKENS`. */
  #markTokens(): number {
    const asked = this.#host.compactAt?.();
    return asked !== undefined && Number.isFinite(asked) && asked > 0 ? Math.min(asked, COMPACT_AT_TOKENS) : COMPACT_AT_TOKENS;
  }

  /**
   * A message turn ended: in a mode that keeps its work, its commands and results are kept for later turns, with what it read (`TurnsHost.workOf`),
   * and the thread is summarised once it has grown long. Never fails the turn.
   */
  async #keepWork(
    running: Running,
    asked: { readonly outside: boolean; readonly asks?: boolean; readonly sensitive: boolean; readonly shownOnly?: boolean } | undefined,
    forgotten: number | undefined,
  ): Promise<void> {
    const works = this.#works;
    if (works === undefined || kindOf(running.checkpoint) !== "message") {
      return;
    }
    const { turnId, input } = running.checkpoint;
    const read = asked ?? { outside: true, sensitive: true };
    const answered = input.filter(isMessage);
    const first = running.wrote.at(0);
    const made = (sensitive: boolean): WorkRecord | undefined =>
      workRecordOf(running.saved ?? [], {
        turn: turnId,
        at: first ?? (answered.length === 0 ? 0 : Math.max(...answered)) + 0.5,
        seqs: [...running.wrote],
        placed: running.placed,
        answered,
        time: this.#host.now(),
        outside: read.outside,
        asks: read.asks,
        sensitive,
        // A call made in the model's place is no work, but a task's result is kept, and only for a run clear of sensitive data: its words may quote what it read.
        skip: (id, args) => id.startsWith(OUTCOME_ID) && !this.#taskClear(args),
      });
    const record = made(read.sensitive);
    try {
      if (record !== undefined) {
        const viewed = await works.add(this.#thread, record, forgotten);
        // Work that was only shown a sensitive message: the record is stored blank as it is; its results, in memory from the turn, go to the judge in the background.
        if (viewed !== undefined && read.sensitive && read.shownOnly === true && forgotten !== undefined) {
          const whole = made(false);
          if (whole !== undefined && whole.steps.length > 0) {
            this.#judgeKept(works, record, whole, forgotten, viewed);
          }
        }
      }
    } catch (error: unknown) {
      this.#host.failed?.(error);
    }
    this.#compactSoon();
  }

  /** Records being judged: the turns end without waiting on one. */
  readonly #judging = new Set<Promise<void>>();

  /**
   * The record judge reads a shown-only turn's record after it has settled. Only the literal `false` writes its results (`judgedRecord`, then `WorkKeeper.upgrade`,
   * which refuses once the thread's work has been read for a later view or was forgotten). Every other end, no judge, no answer, a failure, leaves the record blank.
   */
  #judgeKept(works: WorkKeeper, record: WorkRecord, whole: WorkRecord, forgotten: number, viewed: number): void {
    const judge = this.#host.judgeWork;
    if (judge === undefined) {
      return;
    }
    const thread = this.#thread;
    const job: Promise<void> = (async () => {
      const kept = await judgedRecord(record, whole.steps, () => judge(record.turn, whole));
      if (kept !== record) {
        await works.upgrade(thread, kept, forgotten, viewed);
      }
    })()
      .catch((error: unknown) => this.#host.failed?.(error))
      .finally(() => this.#judging.delete(job));
    this.#judging.add(job);
  }

  /** Settles once the records being judged are decided: for tests and a host that waits on them. */
  async judged(): Promise<void> {
    while (this.#judging.size > 0) {
      await Promise.all([...this.#judging]);
    }
  }

  /** Summarises the thread once its history has grown past its mark, after the turn, one summary at a time. */
  #compactSoon(): void {
    const summarise = this.#host.summarise?.();
    if (this.#works === undefined || summarise === undefined) {
      return;
    }
    const thread = this.#thread;
    this.#shared.compacting = this.#shared.compacting
      .then(() => this.#compact(thread, summarise))
      .catch((error: unknown) => {
        this.#host.failed?.(error);
      });
  }

  /** `#unsaidNow` for a view: one that could not be read is none, and the history reads as it is. */
  async #unsaidInView(): Promise<ReadonlySet<number>> {
    return (await this.#unsaidNow()) ?? new Set();
  }

  /** The messages of `thread` a note the person removed was said in (`TurnsHost.unsaid`); none for a host without the record, undefined when it could not be read. */
  async #unsaidNow(thread: string | undefined = this.#thread): Promise<ReadonlySet<number> | undefined> {
    try {
      return new Set((await this.#host.unsaid?.(thread)) ?? []);
    } catch (error: unknown) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The floor a summary is made and kept under: the one a view reads, or the higher one a mode left out without marking views. */
  #summaryFloor(): number {
    return Math.max(this.#host.sensitiveFloor?.() ?? 0, this.#host.summaryFloor?.() ?? 0);
  }

  /** Whether `args` is the result of a task whose run the host says read and wrote nothing sensitive (fail closed: an unknown run is not clear). */
  #taskClear(args: Readonly<Record<string, unknown>>): boolean {
    const run = taskResultRun(args);
    return run !== undefined && this.#host.sensitiveWork?.(run) === false;
  }

  /**
   * The newest `count` messages of this chat up to where the turn began, and the messages the turn answers, opened. A mode that keeps its work reads them by chat:
   * its history since the summary is everything that chat said since, which a heavy side chat must not push out of the newest heads of every chat, unsummarised. Every
   * other mode reads them from those heads, as it always has.
   */
  async #chatNear(
    checkpoint: TurnCheckpoint,
    count: number,
    since: number,
    byChat: boolean,
  ): Promise<{ readonly near: ReadonlySet<number>; readonly opened: readonly Committed[] }> {
    const { transcript } = this.#host;
    const inputs = checkpoint.input.filter(isMessage);
    if (!byChat) {
      const heads = await transcript.heads(0, THREAD_HEADS_LOOKED_AT + since);
      const near = new Set(
        heads
          .filter((head) => head.thread === this.#thread && head.seq <= checkpoint.historyTo)
          .slice(-count)
          .map((head) => head.seq),
      );
      return { near, opened: await transcript.bySeqs([...new Set([...near, ...inputs])]) };
    }
    const read = await this.#newestUpTo(checkpoint.historyTo, count);
    const near = new Set(
      read
        .filter((message) => message.seq <= checkpoint.historyTo)
        .slice(-count)
        .map((message) => message.seq),
    );
    const held = new Set(read.map((message) => message.seq));
    const rest = await transcript.bySeqs(inputs.filter((seq) => !held.has(seq)));
    const opened = [...read.filter((message) => near.has(message.seq) || inputs.includes(message.seq)), ...rest].toSorted((a, b) => a.seq - b.seq);
    return { near, opened };
  }

  /**
   * This chat's newest messages, enough that `count` of them are at or before `upTo`, oldest first: the newest `count`, and then older ones a page at a time for each
   * of those that came after `upTo`. What it opens is bounded by this chat, whatever seqs other chats took meanwhile.
   */
  async #newestUpTo(upTo: number, count: number): Promise<readonly Committed[]> {
    const { transcript } = this.#host;
    const newest = await transcript.newest(this.#thread, count);
    let read = newest.messages;
    let more = newest.moreBefore;
    let before = read.filter((message) => message.seq <= upTo).length;
    while (before < count && more && read[0] !== undefined) {
      const first = read[0].seq;
      const page = await transcript.around(first, this.#thread, count - before, 0);
      const older = page.messages.filter((message) => message.seq < first);
      if (older.length === 0) {
        break;
      }
      read = [...older, ...read];
      before += older.filter((message) => message.seq <= upTo).length;
      more = page.moreBefore;
    }
    return read;
  }

  /**
   * This chat's messages after `after` (its summary's end), oldest first, read by chat: from the summary's last message on, at most `THREAD_HEADS_LOOKED_AT` (a
   * summary comes long before so many), or, with no summary to read on from (none yet, or its last message gone), the newest the lab window reads.
   */
  async #chatSince(thread: string | undefined, after: number): Promise<readonly Committed[]> {
    const { transcript } = this.#host;
    const anchored = after > 0 ? await transcript.around(after, thread, 0, THREAD_HEADS_LOOKED_AT) : undefined;
    const read = anchored?.held === true ? anchored.messages : (await transcript.newest(thread, WORK_HISTORY.messages)).messages;
    return read.filter((message) => message.seq > after);
  }

  /** Settles once the summary under way, if any, is written: for tests and a host that waits on it. */
  compacted(): Promise<void> {
    return this.#shared.compacting;
  }

  /** The chat's messages after `after` a summary is made of: no chips and no progress lines, and what a removed note was said in as one fixed line (`unsaidIn`). */
  async #toSummarise(thread: string | undefined, after: number, unsaid: ReadonlySet<number>): Promise<Committed[]> {
    const said = (await this.#chatSince(thread, after)).filter(
      (message) => !(message.from === "sylo" && (isChipsText(message.text) || isProgressMessage(message.messageId))),
    );
    return unsaidIn(said, unsaid);
  }

  /** Whether what a summary is made of holds outside words, as every check counts them and as a message to a contact does: the summary before it, records and messages. */
  #summarisedWords(
    previous: HistorySummary | undefined,
    inside: readonly WorkRecord[],
    covered: readonly Committed[],
  ): Pick<HistorySummary, "outside" | "asks"> {
    const seen = {
      notes: covered.some(isWatchNote),
      runs: noteRuns(covered),
      seqs: covered.filter((message) => message.from === "sylo").map((message) => message.seq),
    };
    const made = previous === undefined ? inside : [previous, ...inside];
    const said = this.#host.outsideIn?.(seen) ?? true;
    const outside = made.some((each) => each.outside === true) || said;
    const asks = made.some(asksOf) || (this.#host.asksIn?.(seen) ?? said);
    return { ...(outside ? { outside: true as const } : {}), ...asksBeside(outside, asks) };
  }

  async #compact(thread: string | undefined, summarise: (request: SummaryRequest, signal: AbortSignal) => Promise<string | undefined>): Promise<void> {
    const works = this.#works;
    if (works === undefined) {
      return;
    }
    // Taken before anything is read: an erase that settles while the summary is being made leaves no sealed summary of the messages it took.
    const forgotten = works.forgotten(thread);
    const floor = this.#summaryFloor();
    // No summary while it cannot be told what a removed note was said in: it would be made of those words.
    const unsaid = await this.#unsaidNow(thread);
    if (unsaid === undefined) {
      return;
    }
    const held = await works.read(thread);
    const previous = standingSummary(held.summary, floor, unsaid);
    const after = previous?.upTo ?? 0;
    const messages = await this.#toSummarise(thread, after, unsaid);
    const records = saidRecords(held.records, unsaid).filter((record) => record.at > after);
    // A small room (a model on the person's computer) holds what the history replays beside its words too: the mark counts it.
    const { room } = this.#room();
    const mark = this.#markTokens();
    const cut = compactionCut(messages, records, mark, room === undefined ? undefined : await this.#alongside(thread, previous, after));
    if (cut === undefined) {
      return;
    }
    const covered = messages.filter((message) => message.seq <= cut);
    const inside = records.filter((record) => record.at <= cut);
    const lines = summaryLinesOf(
      covered,
      inside,
      floor,
      (id) => this.#host.sensitiveWork?.(id) ?? true,
      (seq) => this.#host.sensitiveNote?.(seq) ?? false,
    );
    const words = this.#summarisedWords(previous, inside, covered);
    // The cut is read whole, in parts in order, each given the summary so far; a part that fails or comes back empty means no summary this time.
    let text: string | undefined;
    let soFar = previous?.text;
    for (const part of summaryRequests(lines)) {
      const call = new AbortController();
      const timer = setTimeout(() => call.abort(), SUMMARY_CALL_MS);
      try {
        text = await summarise(part.request(soFar), call.signal);
      } finally {
        clearTimeout(timer);
      }
      if (text === undefined || text.trim() === "") {
        return;
      }
      soFar = keptSummary(text);
    }
    if (text === undefined) {
      return;
    }
    const made: HistorySummary = {
      text: keptSummary(text),
      upTo: cut,
      ...words,
      // The order: the cut of `trimmedRecords` is already made, then the notebook (no model), then the summary.
      ...notebookFor(previous, inside, floor),
      floor,
      ...madeWithout(unsaid, cut),
      time: this.#host.now(),
    };
    await works.summarised(thread, room === undefined ? made : withinMark(made, mark), forgotten);
  }

  /** What the history replays beside its words since `after`, for a small room's mark: the summary before it, and each kept block with the words added after it. */
  async #alongside(thread: string | undefined, previous: HistorySummary | undefined, after: number): Promise<Alongside> {
    const counted = new Map<number, number>();
    try {
      for (const entry of await this.#states.read(thread)) {
        if (entry.after > after) {
          const parts = [entry.text, entry.extra, entry.hub, entry.memory?.text].filter((part) => part !== undefined);
          counted.set(
            entry.after,
            parts.reduce((sum, part) => sum + estimateTokens(part), 0),
          );
        }
      }
    } catch (error: unknown) {
      this.#host.failed?.(error);
    }
    return { base: previous === undefined ? 0 : summaryTokens(previous), after: counted };
  }

  /** Buttons still waiting on a tap are told after the newest message, for this turn alone: it is true only now, so it is never kept with the turn. */
  #tailWith(stateBlock: string | undefined): string | undefined {
    const waiting = waitingLine(this.#host.cards?.(this.#thread) ?? []);
    return waiting === undefined ? stateBlock : [stateBlock, waiting].filter((part) => part !== undefined).join("\n\n");
  }

  /** The notes of the buttons the thread's turns showed; none when they cannot be read (the turn then starts without them). */
  async #cardNotesRead(): Promise<readonly CardNote[]> {
    try {
      return await this.#cardNotes.read(this.#thread);
    } catch (error: unknown) {
      this.#host.failed?.(error);
      return [];
    }
  }

  /**
   * The state blocks the thread's turns were sent, for the history to replay; none when they cannot be read. A block is replayed only while what it
   * quoted still stands, judged now from what is kept (`stateStands`) and not from a signal that something was taken back: a note forgotten, deleted,
   * edited, archived, marked sensitive or left out takes its turns' blocks and added words out of every later history, the first turn after it too and
   * after a restart too. What `stateStands` cannot see (the person's details and the people they book for) moves `stateEpoch` where it is written.
   */
  async #statesRead(since?: number): Promise<{ readonly states: readonly StateEntry[]; readonly withdrawn: number; readonly oldest?: string }> {
    try {
      const epoch = this.#host.stateEpoch?.();
      // Nothing at or below the history floor, where a fact may have turned sensitive since: records replay there without their results, and so do blocks
      // (the stricter rule wins where the two meet).
      const floor = this.#host.sensitiveFloor?.() ?? 0;
      const all = await this.#states.read(this.#thread);
      const read = all.filter((entry) => entry.epoch === epoch && entry.after > floor);
      // The turn of the oldest entry kept after the summary's end (lab): it goes only when the ledger's ceiling lets it go, which the view declares.
      const oldest = since === undefined ? undefined : all.find((entry) => entry.after > since)?.turn;
      const stands = this.#host.stateStands;
      const quoting = read.filter((entry) => entry.quote !== undefined);
      if (quoting.length === 0) {
        return { states: read, withdrawn: all.length - read.length, ...(oldest === undefined ? {} : { oldest }) };
      }
      // A host that cannot say replays nothing it quoted from: never a block it cannot vouch for.
      const answers =
        stands === undefined
          ? []
          : await stands.call(
              this.#host,
              quoting.map((entry) => entry.quote as StateQuote),
            );
      const dropped = new Set(quoting.filter((_entry, at) => answers[at] !== true));
      // What a dropped entry quoted is withdrawn, but the general memory it carried is not quoted notes: it stays, so the marker and the replay agree on what the model was told.
      const kept = read.flatMap((entry) => (dropped.has(entry) ? memoryOnly(entry) : [entry]));
      return { states: kept, withdrawn: all.length - read.length + dropped.size, ...(oldest === undefined ? {} : { oldest }) };
    } catch (error: unknown) {
      this.#host.failed?.(error);
      return { states: [], withdrawn: 0 };
    }
  }

  /** A message steering a running turn, opened with where it came from as the turn's first messages are. */
  #sentFrom(input: TurnInput): TurnInput {
    const from = isMessage(input.seq) ? this.#host.sentFrom?.(input.seq) : undefined;
    const own = this.#ownWords(input);
    const sent = from === undefined ? input : { ...input, text: withExtra(input.text, { lines: [], pictures: [], from }) };
    return own === undefined ? sent : { ...sent, own };
  }

  /** The person's own words in an input that is one of their messages: what they typed, without the quote it opens with. Undefined for any other input. */
  #ownWords(input: TurnInput): string | undefined {
    if (!isMessage(input.seq) || input.kind === "outcome") {
      return undefined;
    }
    const message = input as TurnInput & PersonMessage;
    const origin = originOf(message);
    // Slack words are not the person's own words, and no view of them stands in their place: the turn reads them as its input, nothing marks them theirs.
    if (origin === "imported" || origin === "slack") {
      return undefined;
    }
    if (ownWords(origin)) {
      return splitQuoted(this.#asked.get(input)?.text ?? input.text).body;
    }
    // A tap on an offer that work which had read outside content wrote is nothing the person said, and no one's message of theirs for the view; a tap on a clean offer is a
    // choice of it (`viewWords`), never their typed words.
    return tapOnOutside(message, this.#host) ? undefined : viewWords(message, true);
  }

  /** `inputs`, each of the person's messages marked with their own words, which `shown` (the inputs before a reply was inlined) still knows. */
  #withOwn(inputs: readonly TurnInput[], shown: readonly TurnInput[]): readonly TurnInput[] {
    const own = new Map(
      shown.flatMap((each) => {
        const words = this.#ownWords(each);
        return words === undefined ? [] : [[each.seq, words] as const];
      }),
    );
    return inputs.map((each) => (own.has(each.seq) ? { ...each, own: own.get(each.seq) as string } : each));
  }

  /** `extras` with, on each of the person's `messages` the server knows the sending connection of, where it came from. */
  #withSender(extras: ReadonlyMap<number, MessageExtra>, messages: readonly Committed[]): ReadonlyMap<number, MessageExtra> {
    const sentFrom = this.#host.sentFrom;
    if (sentFrom === undefined) {
      return extras;
    }
    const stamped = new Map(extras);
    for (const message of messages) {
      const from = message.from === "person" && originOf(message) !== "imported" ? sentFrom(message.seq) : undefined;
      if (from !== undefined) {
        stamped.set(message.seq, { lines: [], pictures: [], ...extras.get(message.seq), from });
      }
    }
    return stamped;
  }

  /**
   * What the attachments of `messages` add to them for a turn (attachment-turn.ts): the newest pictures shown, the first words of the newest files,
   * a line for the rest. The same on every resume, since it reads only what is kept.
   */
  async #extras(messages: readonly Committed[], turnId: string): Promise<ReadonlyMap<number, MessageExtra>> {
    const attached = messages.filter((message) => message.from === "person" && message.attachments !== undefined && message.attachments.length > 0);
    const extras = new Map<number, MessageExtra>();
    if (attached.length === 0) {
      return extras;
    }
    const plan = attachmentPlan([...attached].sort((a, b) => a.seq - b.seq));
    const base = this.#host.attachmentWords ?? (async () => undefined);
    // Words of a file that reach the turn, in its view of the conversation or in the message it answers, are marked before the turn's first call.
    const words = async (id: string): Promise<string | undefined> => {
      const read = await base(id);
      if (read !== undefined) {
        this.#host.readOutside?.(turnId);
      }
      return read;
    };
    for (const message of attached) {
      if (message.from === "person" && message.attachments !== undefined) {
        extras.set(message.seq, await messageExtra(message.attachments, plan, words));
      }
    }
    return extras;
  }

  /**
   * Lab (`MessageTurnWay.standingTastes`): whether the plan marked an item "fits" (`IntakeItem.fits`), with the domains the marked items named. Read from the plan's own items,
   * which only a model wrote: no word of the message decides it. Nothing outside a mode with standing tastes, and nothing for a plan with no fits item.
   */
  #fitsOf(plan: IntakePlan | undefined): { readonly fits?: { readonly domains: readonly Domain[] } } {
    if (plan === undefined) {
      return {};
    }
    const marked = plan.items.filter((item) => item.fits === true && item.to !== "chat");
    if (marked.length === 0) {
      return {};
    }
    return { fits: { domains: [...new Set(marked.flatMap((item) => (item.domain === undefined ? [] : [item.domain])))] } };
  }

  /** Lab: the person's taste sheet for a fits turn, asked for the words its recall was asked for (`TurnsHost.tastes`); undefined when none, absent, or when the host fails. */
  async #tastes(turnId: string, input: readonly TurnInput[], domains: readonly Domain[]): Promise<string | undefined> {
    if (this.#channel(turnId)) {
      return undefined;
    }
    const tastes = this.#host.tastes;
    const words = this.#wordsOf(input);
    if (tastes === undefined || words === "") {
      return undefined;
    }
    try {
      const sheet = await tastes.call(this.#host, turnId, words, domains);
      return sheet === undefined || sheet === "" ? undefined : sheet;
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The tier bar the intake's own commands are held to (`ToolExtras.slack`), for the turn `turnId` when the host places Slack turns. */
  #slackOf(turnId: string): { readonly slack?: { tier(): SlackTurn | undefined } } {
    return this.#host.slackTier === undefined ? {} : { slack: { tier: () => this.#slackTier(turnId) } };
  }

  /** What the host says of the turn's origin; a hook that throws leaves the turn unplaced, which is closed. */
  #slackTier(turnId: string): SlackTurn | undefined {
    try {
      return this.#host.slackTier?.(turnId);
    } catch (error) {
      this.#host.failed?.(error);
      return "unplaced";
    }
  }

  /**
   * Whether the turn `turnId` came from a channel thread of Slack (`TurnsHost.slackTier`): what it reads of the person is only the thread's words, so none of their
   * memory (the home files' brief and notes index, the recall, the taste sheet, the general memory) and none of the lines their stored data makes goes into its prompt.
   */
  #channel(turnId: string): boolean {
    const tier = this.#slackTier(turnId);
    return tier === "channel" || tier === "unplaced";
  }

  /** Starts the recall a turn on the person's message makes, ahead of the rest of its setting up; undefined for a turn that makes none. */
  #recalling(
    checkpoint: TurnCheckpoint,
    kind: TurnKind,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
  ): Promise<string | undefined> | undefined {
    return kind === "message" && "input" in from && from.input.some((each) => isMessage(each.seq)) ? this.#recall(checkpoint.turnId, from.input) : undefined;
  }

  /**
   * The inputs of a message turn with what its notes call to mind (`TurnsHost.recall`), then the line naming the person's connected apps, put
   * after the last of the person's messages. Any other turn and a resumed one are sent as they are; a part that fails is left out.
   */
  async #recalled(
    checkpoint: TurnCheckpoint,
    kind: TurnKind,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
    shown: readonly TurnInput[],
    recalling: Promise<string | undefined> | undefined,
    intaken?: string,
    answerFirst?: string,
    board?: string,
    general?: Delivered,
    report = true,
    tastes?: string,
  ): Promise<RecalledInputs> {
    // A channel turn is told nothing the person's data makes (their kept notes, ended tasks, board, apps, sensitive lines, skills, Hub apps): only the fixed line that tells it to answer now.
    if (this.#channel(checkpoint.turnId) && kind === "message" && "input" in from) {
      void recalling?.catch(() => undefined);
      return this.#channelInputs(
        shown,
        shown.findLastIndex((each) => isMessage(each.seq)),
        answerFirst,
      );
    }
    return await this.#recalledFull(checkpoint, kind, from, shown, recalling, intaken, answerFirst, board, general, report, tastes);
  }

  async #recalledFull(
    checkpoint: TurnCheckpoint,
    kind: TurnKind,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
    shown: readonly TurnInput[],
    recalling: Promise<string | undefined> | undefined,
    intaken?: string,
    answerFirst?: string,
    board?: string,
    general?: Delivered,
    report = true,
    tastes?: string,
  ): Promise<RecalledInputs> {
    if (kind !== "message" || !("input" in from)) {
      return { inputs: shown, added: "" };
    }
    const last = shown.findLastIndex((each) => isMessage(each.seq));
    if (last < 0) {
      return { inputs: shown, added: "" };
    }
    const recall = await (recalling ?? this.#recall(checkpoint.turnId, from.input));
    const shown_ = { preload: undefined as string | undefined };
    const added = [
      recall,
      // Lab: a fits turn's taste sheet, beside what the recall found; kept with the turn like the recall.
      tastes,
      this.#appsLine(),
      this.#vaultLine(from.input),
      this.#endedLine(),
      await this.#ledgerLine(board),
      await this.#skillLine(from.input, shown_),
      await this.#hubLine(from.input),
      await this.#keptLine(),
      await this.#settledLine(checkpoint.turnId),
      this.#waitedLine(checkpoint.turnId),
      // Last, so the model reads what was already done for these messages after everything else it is told: kept with the turn like the rest.
      intaken === "" ? undefined : intaken,
      // After everything else: a question turn is told to write the answer now (`QUESTION_TURN_ANSWER_FIRST`), and the line is kept with the turn like the rest.
      answerFirst,
    ].filter((part) => part !== undefined);
    // The state of the person's Hub apps follows the rest, kept with the turn apart from it: it is the one part a replay puts back only while it is still true.
    const hub = await this.#hubAppsLine(from.input.map((each) => each.seq));
    // What is attached and what is kept are these same pieces, so the message a later turn replays is the bytes this one sent, never a part of them.
    const sensitive = this.#host.sensitiveLines?.(checkpoint.turnId);
    // The sensitive lines go to this request alone: not in `added` or `kept`, which a later turn replays.
    const attached = [
      ...(general === undefined ? [] : [general.text]),
      ...added,
      ...(sensitive === undefined ? [] : [sensitive]),
      ...(hub === undefined ? [] : [hub]),
    ].filter((part) => part !== "");
    const kept = {
      ...(general === undefined ? {} : { memory: { text: general.text, marker: general.marker } }),
      ...(recall === undefined ? {} : { recall }),
    };
    this.#reportMemory(report ? general : undefined, shown_.preload);
    if (attached.length === 0) {
      return { inputs: shown, added: "", ...kept };
    }
    // What is added is kept with the turn (`state-ledger.ts`) and put after the message again when a later turn replays it: the message is a prefix of the next request only if it reads the same.
    return {
      inputs: shown.map((each, at) => (at === last ? { ...each, text: [each.text, ...attached].filter((part) => part !== "").join("\n\n") } : each)),
      added: added.filter((part) => part !== "").join("\n\n"),
      ...(hub === undefined ? {} : { hub }),
      ...kept,
    };
  }

  /** The inputs of a channel turn: the message as it is, with the answer-now line when there is one (`#recalled`). */
  #channelInputs(shown: readonly TurnInput[], last: number, answerFirst: string | undefined): RecalledInputs {
    if (last < 0 || answerFirst === undefined || answerFirst === "") {
      return { inputs: shown, added: "" };
    }
    return {
      inputs: shown.map((each, at) => (at === last ? { ...each, text: [each.text, answerFirst].filter((part) => part !== "").join("\n\n") } : each)),
      added: answerFirst,
    };
  }

  /** Reports what the general memory put into a turn's request (`TurnsHost.memoryShown`): counts only, once per request that is the turn's own. */
  #reportMemory(general: Delivered | undefined, preload: string | undefined): void {
    if (general !== undefined) {
      this.#host.memoryShown?.({
        full: general.marker.full,
        lines: general.lines,
        tokens: estimateTokens(general.text),
        ...(preload === undefined ? {} : { preload }),
      });
    }
  }

  /**
   * Lab (`MessageTurnWay.generalMemory`): what the turn sends of the general memory, in full or as its change (`deliver`), from the notes as the host renders them now.
   * `previous` is the marker the replayed history still carries. A host that fails or has none says nothing, and the turn goes on without it.
   */
  async #generalMemory(
    previous: { readonly items: Readonly<Record<string, string>>; readonly lines: readonly string[] } | undefined,
  ): Promise<Delivered | undefined> {
    const host = this.#host;
    if (host.generalMemory === undefined) {
      return undefined;
    }
    try {
      const made = await host.generalMemory();
      return made === undefined ? undefined : deliver(made, previous);
    } catch (error) {
      host.failed?.(error);
      return undefined;
    }
  }

  /**
   * The line a turn reads when the messages it answers waited `WAITED_NOTE_MS` or more with nothing started on them: it says how long, so the turn does
   * not tell the person that nothing was running when it only had not started. Messages a newer one let go from a hold did not wait on a turn.
   */
  #waitedLine(turnId: string): string | undefined {
    const waited = this.#waited.get(turnId);
    return waited === undefined || waited < WAITED_NOTE_MS ? undefined : waitedLine(waited);
  }

  /**
   * What the turn is told of the Hub item the person's messages are about (`hubItemLine`), written here from the catalogue's entry for the id their reference
   * line gives. A quote that is no such line, or names an id the Hub does not hold, adds nothing, and is the quote of an ordinary reply.
   */
  async #hubLine(input: readonly TurnInput[]): Promise<string | undefined> {
    const lookup = this.#host.hubItem?.bind(this.#host);
    if (lookup === undefined) {
      return undefined;
    }
    const ids = hubItemIds(input.filter((each) => isMessage(each.seq)).map((each) => this.#quoteOf(each)));
    if (ids.length === 0) {
      return undefined;
    }
    try {
      const seqs = input.map((each) => each.seq);
      const lines = (await Promise.all(ids.map((id) => lookup(id, seqs)))).flatMap((entry) => (entry === undefined ? [] : [hubItemLine(hubItemFacts(entry))]));
      return lines.length === 0 ? undefined : lines.join("\n\n");
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The quote a message of the person's opens with or names, as the client sent it. */
  #quoteOf(input: TurnInput): string | undefined {
    const original = this.#asked.get(input);
    return original === undefined ? undefined : (splitQuoted(recordedWords(original)).quote ?? original.replyTo?.quote);
  }

  /**
   * Whether the thread the turn answered in is about a Hub item the person can make their own copy of: one of the latest messages of theirs there is sent over
   * its page (the reference line, found in the Hub's catalogue). Only then may a button offer the copy, so none anywhere else promises one.
   */
  async #copyable(running: Running, thread: string | undefined): Promise<boolean> {
    const lookup = this.#host.hubItem?.bind(this.#host);
    const last = Math.max(0, ...[...running.read].filter(isMessage));
    if (lookup === undefined || last === 0) {
      return false;
    }
    const { messages } = await this.#host.transcript.around(last, thread, HUB_THREAD_LOOKBACK, 0);
    const quotes = messages.flatMap((message) => (message.from === "person" ? [splitQuoted(recordedWords(message)).quote ?? message.replyTo?.quote] : []));
    for (const id of hubItemIds(quotes)) {
      const entry = await lookup(id, [...running.read]);
      if (entry !== undefined && hubItemFacts(entry).editable) {
        return true;
      }
    }
    return false;
  }

  /** What code settled for earlier messages (`TurnsHost.settledLines`): the next prompt reads it as code's own line, so the turn never takes its own search or brief for the word on it. */
  #settledLine(turnId: string): Promise<string | undefined> {
    // Read once for a turn, so the call made ahead (`speculateFirst`) and the turn's own call read the same lines: the host gives them once, and a call made
    // ahead that is not taken would otherwise take them with it. A host may read them as the prompt is built (a correction checked against the note now).
    if (this.#settled?.turn !== turnId) {
      const text = (async (): Promise<string | undefined> => {
        try {
          const lines = (await this.#host.settledLines?.(turnId)) ?? [];
          return lines.length === 0 ? undefined : lines.join("\n");
        } catch (error) {
          this.#host.failed?.(error);
          return undefined;
        }
      })();
      this.#settled = { turn: turnId, text };
    }
    return this.#settled.text;
  }

  /** What Personal Info holds as this message arrives, read from the store: what a turn says is kept, or writes, goes by this and not by the chat. */
  async #keptLine(): Promise<string | undefined> {
    const kept = this.#host.kept;
    if (kept === undefined) {
      return undefined;
    }
    try {
      return await kept.call(this.#host);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The person's words in `input` as the recall is asked for them, not the quote or the files that were added to them. */
  #wordsOf(input: readonly TurnInput[]): string {
    return (
      input
        .filter((each) => isMessage(each.seq) && each.text !== "")
        // A reply's quote and the line that says what it answers are not the person's words for this message.
        .map((each) => bodyOf(recordedWords(this.#asked.get(each)) ?? each.text))
        .join("\n")
    );
  }

  /** What the notes call to mind, asked for by the words the person wrote, not the quote or the files that were added to them. */
  async #recall(turnId: string, input: readonly TurnInput[]): Promise<string | undefined> {
    const recall = this.#host.recall;
    if (recall === undefined || this.#channel(turnId)) {
      return undefined;
    }
    const words = this.#wordsOf(input);
    if (words === "") {
      return undefined;
    }
    try {
      return await recall.call(this.#host, turnId, words);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The hint for a message that is a skill's example ask, as the Hub's Try puts it (`TurnsHost.skillHint`). */
  async #skillLine(input: readonly TurnInput[], shown?: { preload: string | undefined }): Promise<string | undefined> {
    const hint = this.#host.skillHint;
    const words = this.#wordsOf(input);
    // One message is the ask: several that together read as one are not what the Try puts in the composer (rule 200).
    if (hint === undefined || words === "" || input.filter((each) => isMessage(each.seq) && each.text !== "").length !== 1) {
      return undefined;
    }
    try {
      const line = await hint.call(
        this.#host,
        words,
        input.map((each) => each.seq),
      );
      return line === undefined ? line : await this.#withPreload(line, shown);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** Lab: the skill line with the profiles of the domains its guides declare, in the same output (`renderPreload`), so the work starts with what they saved and reads no more to get it. */
  async #withPreload(line: string, shown?: { preload: string | undefined }): Promise<string> {
    const domains = [...new Set([...line.matchAll(/sylo skill read --name ([a-z0-9-]+)/gu)].flatMap(([, id]) => guideDomains(id ?? "")))];
    if (domains.length === 0 || this.#host.preload === undefined) {
      return line;
    }
    const loaded = await this.#host.preload(domains, TURN_PRELOAD_TOKENS);
    if (loaded === undefined) {
      return line;
    }
    if (shown !== undefined) {
      shown.preload = `${loaded.shown.join("+").toLowerCase()}:${loaded.tokens}`;
    }
    return `${line}\n\n${loaded.text}`;
  }

  /** The tasks that ended lately, after a message: what the list of tasks going leaves out (`endedTasksLine`). */
  #endedLine(): string | undefined {
    try {
      const ended = this.#host.endedTasks?.() ?? [];
      const now = this.#host.now();
      this.#host.tasksTold?.(endedLately(ended, now).flatMap(({ id }) => (id === undefined ? [] : [id])));
      return endedTasksLine(ended, now);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** What is open in the work ledger, after a message (`WorkLedgerHost`): the record of what they asked, so a question of where things stand reads it. */
  async #ledgerLine(snapshot?: string): Promise<string | undefined> {
    const board = await this.#boardLine(snapshot);
    if (board === undefined) {
      return board;
    }
    // Lab: the going tasks with titles and briefs follow the board, so the turn that starts or steers reads which task a message is about.
    try {
      const tasks = await this.#host.workLedger?.tasks?.(this.#thread);
      return tasks === undefined ? board : `${board}\n${tasks}`;
    } catch (error) {
      this.#host.failed?.(error);
      return board;
    }
  }

  async #boardLine(snapshot?: string): Promise<string | undefined> {
    // A chat plan's turn reads the board its plan was made against: it is what the first call made ahead read, and the only change since is this message's own ask.
    if (snapshot !== undefined) {
      return snapshot;
    }
    try {
      return (await this.#host.workLedger?.digest(this.#thread))?.text;
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** A message turn ended: the ledger files an ask for the tasks it started with none. */
  async #ledgerSettled(running: Running, spoken: boolean): Promise<void> {
    const { turnId } = running.checkpoint;
    // Only a turn whose reply was spoken has put the question it took to the person; one that failed puts it back as pending (`restore`).
    const asked = spoken ? (this.#questionsTaken.get(turnId) ?? []) : [];
    this.#questionsTaken.delete(turnId);
    const ledger = this.#host.workLedger;
    const answered = spoken ? this.#openKnows.splice(0) : [];
    if (ledger === undefined || running.checkpoint.reaction !== undefined) {
      return;
    }
    const seqs = [...running.read].filter(isMessage);
    if (seqs.length === 0 && asked.length === 0 && answered.length === 0) {
      return;
    }
    try {
      await ledger.settled({
        turnId,
        seqs,
        said: running.said,
        thread: this.#thread,
        ...(asked.length > 0 ? { asked } : {}),
        ...(answered.length > 0 ? { answeredAsks: answered } : {}),
        spoken,
        loneSession: true as const,
      });
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Intake (`intake.ts`): the person's words are read once, before the turn, by one call of the turn's own model.

  /** The plans kept under `INTAKE_KEY`, read once. */
  async #intakeRecords(): Promise<readonly IntakeRecord[]> {
    if (this.#intakeKept === "unread") {
      const stored = await this.#host.checkpoints.get(INTAKE_KEY);
      this.#intakeKept = stored === undefined ? [] : readIntakeRecords(stored);
    }
    return this.#intakeKept;
  }

  /** Changes the kept plans, one edit at a time, and keeps the result; the key goes with the last plan. An edit that returns what it was given writes nothing. */
  #intakeEdit(edit: (records: readonly IntakeRecord[]) => readonly IntakeRecord[]): Promise<void> {
    const run = this.#intakeQueue.then(async () => {
      const before = await this.#intakeRecords();
      const next = edit(before);
      if (next === before) {
        return;
      }
      this.#intakeKept = [...next];
      if (next.length === 0) {
        await this.#host.checkpoints.delete(INTAKE_KEY);
      } else {
        await this.#host.checkpoints.put(INTAKE_KEY, new TextEncoder().encode(JSON.stringify(next)));
      }
    });
    this.#intakeQueue = run.catch(() => undefined);
    return run;
  }

  /** Keeps `record` in place of any plan that read one of its messages. */
  #keepIntake(record: IntakeRecord): Promise<void> {
    return this.#intakeEdit((records) => [...records.filter((each) => !each.seqs.some((seq) => record.seqs.includes(seq))), record]);
  }

  /** The plans of messages the turn that took them has ended are dropped. */
  #clearIntake(done: ReadonlySet<number>): Promise<void> {
    return this.#intakeEdit((records) => {
      const kept = records.filter((each) => !each.seqs.every((seq) => done.has(seq)));
      return kept.length === records.length ? records : kept;
    });
  }

  /** Drops the plans `drop` names, where a thread or a message was erased; never fails. */
  async #forgetIntake(drop: (record: IntakeRecord) => boolean): Promise<void> {
    await this.#intakeEdit((records) => {
      const kept = records.filter((each) => !drop(each));
      return kept.length === records.length ? records : kept;
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** The person's own words in each message among `inputs`: what the intake call reads. A tap on outside content and an imported message have none. */
  #intakeWords(inputs: readonly TurnInput[]): readonly { readonly seq: number; readonly words: string }[] {
    return inputs.flatMap((input) => {
      const words = isMessage(input.seq) ? (this.#ownWords(input)?.trim() ?? "") : "";
      return words === "" ? [] : [{ seq: input.seq, words }];
    });
  }

  /**
   * Whether the turn `checkpoint` reads the person's words first: its mode has intake and a ledger, and these are the words of a message turn that carry no attachment,
   * and none of them is sent over a Hub item's page. An Audit or an Edit of an item is the turn's own (`hubItemLine`: the depth card, the reading, the copy): the
   * plan sees only the plain words ("Audit Remote for me"), none of what the item is, so it would start a task for the audit, and the turn and the task would answer
   * the one ask twice, the task having to guess what an audit of it is.
   */
  #intakeWanted(checkpoint: TurnCheckpoint, inputs: readonly TurnInput[]): boolean {
    return (
      this.#intakeOn &&
      !this.#channel(checkpoint.turnId) &&
      this.#host.workLedger !== undefined &&
      kindOf(checkpoint) === "message" &&
      !isFollowUp(checkpoint) &&
      !inputs.some(carriesAttachments) &&
      hubItemIds(inputs.filter((each) => isMessage(each.seq)).map((each) => this.#quoteOf(each))).length === 0
    );
  }

  /** Lab: tells the host, once a turn, what the person was first shown for their messages and how long after they arrived (`TurnsHost.firstLine`). */
  #toldFirst(turnId: string, source: FirstLineReport["source"]): void {
    const clock = this.#lineClock;
    if (clock === undefined || clock.turnId !== turnId || clock.told) {
      return;
    }
    clock.told = true;
    clock.firstMs = Math.max(0, this.#host.now() - clock.arrived);
    try {
      this.#host.firstLine?.({ source, sinceDeliveredMs: Math.max(0, this.#host.now() - clock.arrived) });
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  /** Begins the intake of the messages a turn starts on: the call, the first line out, the plan saved. Undefined where none is wanted. */
  #intakeFirst(
    checkpoint: TurnCheckpoint,
    streamFn: StreamFn,
    from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState },
  ): IntakeStart | undefined {
    if (!("input" in from) || !this.#intakeWanted(checkpoint, from.input)) {
      if ("input" in from && kindOf(checkpoint) === "message" && this.#host.ownActsOn?.() === true) {
        const seqs = from.input.map((each) => each.seq).filter(isMessage);
        if (seqs.length > 0) {
          this.#host.lapsePending?.(seqs)?.catch((error: unknown) => this.#host.failed?.(error));
        }
      }
      return undefined;
    }
    const said = this.#intakeWords(from.input);
    if (said.length === 0) {
      return undefined;
    }
    const seqs = said.map((each) => each.seq);
    // A steer's intake of the same messages (one the turn that ended refused) is waited for, and its plan used.
    const earlier = [...new Set(seqs.flatMap((seq) => this.#intaking.get(seq) ?? []))];
    let release = (): void => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const seq of seqs) {
      this.#intaking.set(seq, mine);
    }
    const stop = new AbortController();
    this.#intakeStops.add(stop);
    this.#lineClock = { turnId: checkpoint.turnId, arrived: Math.min(...from.input.map((each) => each.at)), told: false };
    const wrote: number[] = [];
    const step: { end?: (() => void) | undefined } = {};
    // Read now, beside the call, unless an earlier plan of these messages is waited for first: the board is then read after it, as it was, and nothing is asked ahead.
    const digest =
      earlier.length > 0
        ? undefined
        : Promise.resolve(this.#host.workLedger?.digest(this.#thread)).catch((error: unknown) => {
            this.#host.failed?.(error);
            return undefined;
          });
    const read = (async () => {
      await Promise.all(earlier);
      const last = Math.max(...from.input.map((each) => each.seq).filter(isMessage));
      return await this.#intakeRead(said, {
        turnId: checkpoint.turnId,
        streamFn,
        wrote,
        stop,
        last,
        ...(digest === undefined ? {} : { digest }),
        show: once((label) => {
          step.end?.();
          step.end = this.#stepOf(label);
          this.#toldFirst(checkpoint.turnId, "ack");
        }),
        frame: () => {
          const label = frameLabel(this.#host.settings?.()?.language);
          if (label === "") {
            return;
          }
          step.end ??= this.#stepOf(label);
          this.#toldFirst(checkpoint.turnId, "frame");
        },
        endFrame: () => {
          step.end?.();
          step.end = undefined;
        },
        boardAnswers: true,
      });
    })().catch((error: unknown) => {
      this.#host.failed?.(error);
      return undefined;
    });
    return {
      seqs,
      read,
      board: digest === undefined ? Promise.resolve(undefined) : digest.then((each) => each?.text),
      wrote,
      step,
      stop,
      release: () => {
        this.#intakeStops.delete(stop);
        for (const seq of seqs) {
          if (this.#intaking.get(seq) === mine) {
            this.#intaking.delete(seq);
          }
        }
        release();
      },
    };
  }

  /**
   * The call: what plans already say of these messages is kept, and for the rest the board and their words go to the turn's own model, which answers with a first line
   * and a plan. The first line is committed whole once the plan is read, for a plan that names work (`#intakeAsk`), and the plan
   * is saved, `pending`, before any command of it runs. A call that fails or gives no plan leaves no plan, and the turn goes on as it would have.
   */
  async #intakeRead(said: readonly { readonly seq: number; readonly words: string }[], cx: IntakeCall): Promise<IntakeRead> {
    const records = await this.#intakeRecords();
    await this.#asks.load();
    // A message a task owns was read and handed on: it is not read again, whatever became of its plan's record.
    const covered = new Set([
      ...records.flatMap((each) => each.seqs),
      ...said.filter((each) => this.#asks.runOf(each.seq) !== undefined).map((each) => each.seq),
    ]);
    const fresh = said.filter((each) => !covered.has(each.seq));
    const kept = this.#intakeTaken(said, records, cx.last);
    const none: IntakeRead = { ...(kept === undefined ? {} : { kept }), fresh: [], board: "", ack: "" };
    if (fresh.length === 0) {
      if (kept !== undefined) {
        this.#host.intaken?.({ outcome: "kept", items: 0, routines: 0, routes: {} });
      }
      return none;
    }
    const seqs = fresh.map((each) => each.seq);
    const [digest, routines, folders] = await Promise.all([
      cx.digest ??
        Promise.resolve(this.#host.workLedger?.digest(this.#thread)).catch((error: unknown) => {
          this.#host.failed?.(error);
          return undefined;
        }),
      Promise.resolve()
        .then(() => this.#host.routineTitles?.() ?? [])
        .catch((error: unknown): readonly string[] => {
          this.#host.failed?.(error);
          return [];
        }),
      Promise.resolve()
        .then(() => (this.#computerOnline() ? (this.#host.sessionFolders?.() ?? []) : []))
        .catch((error: unknown): readonly string[] => {
          this.#host.failed?.(error);
          return [];
        }),
    ]);
    if (digest === undefined) {
      return none;
    }
    // Lab: the person sees something at once while a task runs, before the plan is read; it names nothing and claims nothing, and the plan's own line replaces it.
    if (cx.boardAnswers && hasLiveLane(boardOf(digest.text))) {
      cx.frame();
    }
    const asked = await this.#intakeAsk(fresh.map((each) => each.words).join("\n"), fresh, digest.text, routines, folders, seqs, cx);
    const { ack, unsorted } = asked;
    // Lab: an item that names one of their session folders is for their sessions, in code (`withFolderMatches`).
    const plan = asked.plan === undefined ? undefined : withFolderMatches(asked.plan, folders);
    return {
      ...(kept === undefined ? {} : { kept }),
      fresh: seqs,
      said: fresh,
      ...(plan === undefined ? {} : { plan }),
      ...(unsorted ? { unsorted: true as const } : {}),
      board: digest.text,
      ack,
      call: cx,
    };
  }

  /**
   * The intake call and its plan. A call that failed fast or whose words were no plan is asked once more at once; in the lab mode so is one that ran out of time (for a shorter wait,
   * `INTAKE_RETRY_MS`: it stalled, it was not slow), and in the default mode it is not; with still no plan the turn's model has the message and no word of it is read by code.
   */
  async #intakeCalls(input: string, cx: IntakeCall, withTasks = false): Promise<{ readonly answer: IntakeAnswer; readonly plan: IntakePlan | undefined }> {
    const ask = (ms: number, firstMs: number): Promise<IntakeAnswer> =>
      callIntake(cx.streamFn, input, {
        ms,
        firstMs,
        signal: cx.stop.signal,
        ...this.#intakeInstruction(withTasks),
      });
    // The plan has no count of items it is refused over.
    const maxItems = Number.POSITIVE_INFINITY;
    const planOf = (each: IntakeAnswer): IntakePlan | undefined => (each.outcome === "ok" ? readPlan(each.text, maxItems) : undefined);
    // A call that says nothing is let go at its first word's limit, and once the calls have said nothing for the stall limit in all, the turn goes on without a plan.
    const stall = this.#intakeStallMs;
    const first = await ask(this.#intakeMs, Math.min(INTAKE_FIRST_MS, stall));
    const plan = planOf(first);
    const left = stall - (first.outcome === "timeout" && first.text === "" ? first.planMs : 0);
    if (plan !== undefined || cx.stop.signal.aborted || left <= 0) {
      return { answer: first, plan };
    }
    const second = await ask(first.outcome === "timeout" ? Math.min(this.#intakeMs, INTAKE_RETRY_MS) : this.#intakeMs, Math.min(INTAKE_FIRST_MS, left));
    return {
      answer: { ...second, planMs: first.planMs + second.planMs, calls: first.calls + second.calls, costUsd: first.costUsd + second.costUsd },
      plan: planOf(second),
    };
  }

  /**
   * Lab: a plan that starts work or looks something up, with an empty first line, is asked once more for that line alone, a call of about a second. Once and only
   * once: a re-ask that gives no line, or fails, leaves the plan as it was, and the turn's model has it as before.
   */
  async #lineAsked(
    first: { readonly answer: IntakeAnswer; readonly plan: IntakePlan | undefined },
    input: string,
    cx: IntakeCall,
  ): Promise<{ readonly answer: IntakeAnswer; readonly plan: IntakePlan | undefined }> {
    const { plan } = first;
    if (plan === undefined || cx.stop.signal.aborted) {
      return first;
    }
    // A plan that starts work must meet the person with a line: when the call wrote none, it is asked for once (an act has code's own receipt, a look-up code's line).
    const lacksWorkLine = plan.ack.trim() === "" && !plan.items.some((item) => item.act !== undefined) && namesWork(plan, true, true);
    if (!lacksWorkLine) {
      return first;
    }
    const again = await callIntake(cx.streamFn, input, { ms: INTAKE_ACK_MS, signal: cx.stop.signal, instruction: INTAKE_WORK_ACK_INSTRUCTION });
    const line = again.outcome === "ok" ? readAckLine(again.text) : "";
    const spent = { planMs: first.answer.planMs + again.planMs, calls: first.answer.calls + again.calls, costUsd: first.answer.costUsd + again.costUsd };
    // A work ask that still has no line gets code's own, in the person's language; in one code has no line for, none, and the presence state says the Sylo is on it.
    const fallback = workAckLine(this.#host.settings?.()?.language, planStartsTask(plan, true, true));
    return { answer: { ...first.answer, ...spent }, plan: line === "" && fallback === "" ? plan : { ...plan, ack: line === "" ? fallback : line } };
  }

  /** Lab: a question about the one task a plan steers is about it (`withSteeredAbout`). The plan as it stands and the board's index (undefined where there is no plan). */
  #boardPlan(plan: IntakePlan | undefined, board: string): { readonly plan: IntakePlan | undefined; readonly index: BoardIndex | undefined } {
    if (plan === undefined) {
      return { plan, index: undefined };
    }
    const index = boardOf(board);
    return { plan: withSteeredAbout(plan, index), index };
  }

  /** Lab: what the intake calls of a batch cost and what they made of the plan: counts and prices only (`IntakeReport`). */
  #intakeCounts(plan: IntakePlan, answer: IntakeAnswer): Partial<IntakeReport> {
    const know = plan.items.filter((item) => item.wants === "know");
    return {
      costUsd: answer.costUsd,
      calls: answer.calls,
      know: know.length,
      about: know.filter((item) => item.about !== undefined).length,
      keeps: plan.items.reduce((total, item) => total + (item.keep?.length ?? 0), 0),
    };
  }

  /** Lab: the `<tasks>` block the intake call reads after the board; undefined where the mode has none or none is going. Never throws. */
  async #goingTasks(): Promise<string | undefined> {
    return Promise.resolve(this.#host.workLedger?.tasks?.(this.#thread)).catch((error: unknown) => {
      this.#host.failed?.(error);
      return undefined;
    });
  }

  /**
   * The call itself, its plan saved before any command of the plan runs. The line names work: there is one only for a plan with an item that starts, steers, stops
   * or holds something. It is stored as the person's reply only when nothing is left for the turn's model (`ackStands`, in `#commitAck`); with an `answer` item it is
   * shown at once as a live step instead (never stored), and the turn's own reply is the one message for the ask. A plan of questions alone, or no plan, has no line.
   */
  async #intakeAsk(
    own: string,
    said: readonly IntakeSaid[],
    board: string,
    routines: readonly string[],
    sessions: readonly string[],
    seqs: readonly number[],
    cx: IntakeCall,
  ): Promise<{ readonly plan: IntakePlan | undefined; readonly ack: string; readonly unsorted: boolean }> {
    // Lab: the person's own standing instructions ride in the call's user message, never in its instruction, so the instruction stays word for word.
    const standing = await this.#standing();
    const tasks = await this.#goingTasks();
    const input = intakeInput({
      own,
      board,
      tasks,
      routines,
      sessions,
      standing,
      now: this.#host.now(),
      zone: this.#host.settings?.()?.timeZone,
      pending: this.#host.pendingRemind?.(),
      ...this.#theirAppsForIntake(),
    });
    const hasTasks = tasks !== undefined;
    const { answer, plan: read } = await this.#lineAsked(await this.#intakeCalls(input, cx, hasTasks), input, cx);
    const boarded = this.#boardPlan(read, board);
    const { index } = boarded;
    // A connected computer that is not online is never where work goes: with none up, the work is Sylo's own, and its first line never promises a session (`withoutOfflineSessionWork`).
    const plan = boarded.plan === undefined || this.#computerOnline() ? boarded.plan : withoutOfflineSessionWork(boarded.plan);
    // A still missing plan is no verdict that nothing needs routing: the turn's run is told how to route (`UNSORTED_ASK_ROUTE`).
    const unsorted = plan === undefined && !cx.stop.signal.aborted;
    // Lab: no first line for a plan that holds an act, kept or not. Code's own receipt follows in the same turn, so "I'll save that note" can never stand before a write that does not happen.
    // The same for a plan that keeps something: the line is written before the keep's outcome (kept, already there, corrected, refused) is known, so it would say "saved" first; the turn's one reply says it after.
    const holdsAct = this.#host.ownActsOn?.() === true && plan?.items.some((item) => item.act !== undefined || item.keep !== undefined) === true;
    const ack = this.#planAck(plan, holdsAct);
    const thread = this.#thread === undefined ? {} : { thread: this.#thread };
    // Planned, not yet the person's: it is kept as theirs only once `#commitAck` stores it.
    const planned = ack === "" ? {} : { ack, ackCommitted: false };
    this.#host.intaken?.({
      outcome: plan === undefined ? "unplanned" : "planned",
      items: plan?.items.length ?? 0,
      routines: routines.length,
      routes: routeCounts(plan),
      ...wantsCounts(plan),
      ...memoryCount(plan),
      ...ownCounts(plan),
      ...(answer.firstMs === undefined ? {} : { firstMs: answer.firstMs }),
      planMs: answer.planMs,
      ...(index === undefined || plan === undefined ? {} : this.#intakeCounts(plan, answer)),
    });
    // The turn owns these messages before its first line is committed (or a task is), so that line and every later one has a single owner to be held against.
    await this.#asks.take(seqs, cx.turnId);
    // Saved before the first line is committed or a command runs: a restart finds the plan and does not read the messages again.
    await this.#keepIntake(
      plan === undefined ? { seqs, ...thread, state: "done", line: "" } : { seqs, ...thread, state: "pending", ...planned, line: maybeLine(undefined), plan },
    );
    // A plan that already leaves something to the turn's model can never have its line stored: it is shown now, as fast as it would have been.
    // A memory message shows none (`memoryAsked`): the line is written before code has settled the notes, so it would name a value the notes may not hold.
    if (ack !== "" && plan?.items.some((item) => routeOf(item, undefined, true) === "answer") === true && !memoryAsked(said.map((each) => each.words))) {
      cx.show(ack);
    }
    return { plan, ack, unsorted };
  }

  /** The apps the person built and the accounts they connected, for the intake call; a host that has none or fails leaves that block out. */
  #theirAppsForIntake(): Pick<IntakeInput, "apps" | "connected"> {
    const read = <T>(get: () => T | undefined): T | undefined => {
      try {
        return get();
      } catch (error) {
        this.#host.failed?.(error);
        return undefined;
      }
    };
    const apps = read(() => this.#host.podApps?.());
    const connected = read(() => this.#host.connectedApps?.());
    return { ...(apps === undefined ? {} : { apps }), ...(connected === undefined ? {} : { connected }) };
  }

  /**
   * The first line a plan gives, as the person may have it: none for a plan that holds an act or names no work, and code's own for a look-up. In lab the
   * plan's line passes the one reply boundary (`committedText`) before it is shown or stored: an internal link in it is its text, and a line left with no words is no line.
   */
  #planAck(plan: IntakePlan | undefined, holdsAct: boolean): string {
    // Lab: a code job with every linked computer offline says so at once, in code's words: the session cannot start, and the task waits for one.
    const macs = this.#host.macs?.();
    if (
      !holdsAct &&
      macs !== undefined &&
      macs.linked > 0 &&
      macs.online === 0 &&
      plan?.items.some((item) => routeOf(item, true, true) === "new" && isCodeJob(item)) === true
    ) {
      return offlineFirstLine(computerOf(macs));
    }
    if (plan === undefined || holdsAct) {
      return "";
    }
    // A look-up is the turn's to answer, with commands the plan's call never had: its line is code's, so that call never speaks for what the turn can see or do.
    if (!namesWork(plan, true, true)) {
      return looksUp(plan, true) ? this.#answerLine() : "";
    }
    return committedText(plan.ack.trim(), true);
  }

  /**
   * The first line of a message the turn's own reply answers (`#planAck`, `#holdFloor`): code's, claiming nothing, in the person's language. A language code has no line for
   * gets none, "" (the presence state says the Sylo is on it): never English to someone who writes in another language.
   */
  #answerLine(): string {
    return workAckLine(this.#host.settings?.()?.language, false);
  }

  /**
   * The one place a first line is stored (`kind: "first"`), after the plan is compiled and only when it stands (`ackStands`), before any task starts: a task its plan
   * starts names it as the opener (`openerOf`), also for messages that joined a turn already running. Whether it was stored; a line the ledger dropped never counts as
   * said, and the record keeps it as the person's only once it is out.
   */
  async #commitAck(call: IntakeCall, ack: string, seqs: readonly number[]): Promise<boolean> {
    this.#asks.planFirst(seqs);
    let stored = false;
    await this.#commit({ from: "sylo", messageId: this.#host.newId(), text: ack }, call.turnId, call.wrote, Math.max(...seqs), {
      answers: seqs,
      kind: "first",
      landed: () => {
        stored = true;
      },
    }).catch((error: unknown) => this.#host.failed?.(error));
    if (stored) {
      await this.#intakeEdit((records) =>
        records.map((each) => (each.seqs.some((seq) => seqs.includes(seq)) ? { ...each, ack, ackCommitted: true, line: maybeLine(ack) } : each)),
      ).catch((error: unknown) => this.#host.failed?.(error));
    }
    return stored;
  }

  /**
   * Runs the plan's commands through the turn's own tool (`executeIntake`), one at a time, and keeps what became of them. `begin` is called once, before the first
   * command, so the caller can make the turn the one running here: the commands see the turn as a command of the model would.
   */
  async #intakeExecute(
    read: IntakeRead,
    tool: SyloTool<C> | undefined,
    stop: AbortController,
    workTurn: string,
    begin?: () => void,
  ): Promise<IntakeTaken | undefined> {
    // One plan's commands at a time on a turn: the item's done-when line is the turn's mark while they run, so two plans never share or clear each other's.
    const run = this.#planLock.then(() => this.#intakeExecuteNow(read, tool, stop, workTurn, begin));
    this.#planLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Lab: where a refused start's words go instead, with the ask of the task they go to for the count on the board. None where the mode has no `steerFirst`. */
  #steerFirstOf(read: IntakeRead): { readonly askOf: (lane: string) => string | undefined } | undefined {
    if (this.#message.steerFirst !== true) {
      return undefined;
    }
    const { asks } = boardOf(read.board);
    return { askOf: (lane) => [...asks].find(([, lanes]) => lanes.includes(lane))?.[0] };
  }

  /** How many starts of the plan were passed on to a task already on the job (counts only). */
  #toldSteeredInstead(receipts: readonly ItemReceipt[]): void {
    const count = receipts.filter((each) => each.steered !== undefined).length;
    if (count > 0) {
      this.#host.steeredInstead?.(count);
    }
  }

  async #intakeExecuteNow(
    read: IntakeRead,
    tool: SyloTool<C> | undefined,
    stop: AbortController,
    workTurn: string,
    begin?: () => void,
  ): Promise<IntakeTaken | undefined> {
    const { plan, ack: planned, fresh: seqs } = read;
    // Whatever route the message took, or none: a name they gave as their own is the profile's before anything else reads or writes.
    const profileNamed = await this.#nameFromChat(plan, read, workTurn);
    const notHanded = { handedOn: false, handed: [], acted: [] };
    // The line the person has read: none until `#commitAck` stores it, and it is stored only for a plan that leaves nothing to the turn's model.
    let ack = "";
    const base = (): Pick<IntakeRecord, "seqs" | "thread" | "ack" | "ackCommitted"> => ({
      seqs,
      ...(this.#thread === undefined ? {} : { thread: this.#thread }),
      ...(ack === "" ? {} : { ack, ackCommitted: true }),
    });
    const out = (): { readonly acked: boolean; readonly acks: readonly string[] } => ({ acked: ack !== "", acks: ack === "" ? [] : [ack] });
    if (plan === undefined) {
      return await this.#unplannedYes(read, base(), stop, begin);
    }
    if (tool === undefined) {
      if (planned !== "") {
        read.call?.show(planned);
      }
      const line = unplannedLine("");
      await this.#keepIntake({ ...base(), state: "done", line });
      return { line, claims: [], ran: false, ...out(), ...notHanded };
    }
    begin?.();
    // The plan's commands are acts of the turn like the model's: noted at the same boundary, so the turn's follow-up is barred from a start the plan made.
    const acts = new ActsMade(undefined, this.#host.sameAct);
    try {
      const manuals = this.#intakeManuals();
      // The person's stop reaches the command in flight as it does a model's: it ends its wait, and the commands after it are not run.
      const stopWatch: StopWatch = {
        stopped: () => stop.signal.aborted,
        onStop: (listener) => {
          stop.signal.addEventListener("abort", listener, { once: true });
          return () => stop.signal.removeEventListener("abort", listener);
        },
      };
      const agent = syloAgentTool(tool, manuals, {
        watch: (command, _generic, app) => this.#step(read.call?.turnId, command, app),
        stop: stopWatch,
        acts,
        ...this.#slackOf(workTurn),
      });
      const offered = new Set(tool.commandLine.catalog.actions.map((each) => `${each.namespace} ${each.action}`));
      const board = boardOf(read.board);
      const has = (action: string): boolean => offered.has(action);
      const clock = { now: this.#host.now(), zone: this.#host.settings?.()?.timeZone };
      // Lab's acts are done first, from their message, and an act done is no item left (`#actsFirst`).
      // The instruction writer's answer comes first: an accepted change or drop of a line takes no note with it.
      const writing = await this.#writerOf(read, plan, stop.signal);
      const { actsOn, actReceipts, standing, noted } = await this.#actsFirst(read, plan, board, has, clock, stop.signal);
      await this.#fileActs(agent, plan, actReceipts, has, stop.signal, seqs[0] ?? 0);
      // Every memory act is settled by code here, before any line is shown and before the turn's model runs.
      const { stated, memory, told, sentences } = await this.#settleMemory(read, plan, agent, has, noted, actReceipts, profileNamed, stop.signal, writing);
      // One message is never split between a task and the turn: what a message says besides the work that starts a task is that task's too (`foldPlan`).
      const options = this.#compileOptions();
      const planOf = withoutInstructed(standing, sentences);
      const whole = read.said === undefined ? planOf : foldPlan(planOf, read.said, (each) => compile(each, board, has, clock, actsOn, options), true);
      let items = compile(whole, board, has, clock, actsOn, options);
      // What code carried whole it answers alone: no run of the turn's model starts for it, so no word of the model's can reach the person's message.
      const first = await this.#firstLine(read, actReceipts, items, memory, told);
      ack = first.ack;
      items = first.items;
      if (first.whole) {
        return await this.#codeTurnDone(base(), ack, acts.made(), actReceipts);
      }
      const timer = setTimeout(() => stop.abort(), INTAKE_RUN_MS);
      // The plan's own starts are told apart from the model's (`intake`), and a plan that leaves an item to the model lets the model start for the message.
      const turnId = this.#running?.checkpoint.turnId;
      const mark =
        turnId === undefined
          ? undefined
          : this.#markPlan(
              turnId,
              items.some((each) => each.route === "answer" && !answeredByBoard(each)),
            );
      // A plan of two or more jobs hands each task its own words: a task given the whole message does the others' parts too (two tasks, each answering both).
      const split = items.filter((each) => each.route === "new").length > 1;
      const steerFirst = this.#steerFirstOf(read);
      const receipts = await executeIntake(
        agent,
        items,
        stop.signal,
        `intake-${seqs[0] ?? 0}`,
        (done, words) => {
          if (mark !== undefined) {
            mark.done = done;
            mark.words = split ? words : undefined;
          }
        },
        steerFirst,
      ).finally(() => {
        clearTimeout(timer);
        if (mark !== undefined) {
          mark.executing -= 1;
        }
      });
      this.#toldSteeredInstead(receipts);
      // A question's ask stays open until its reply is spoken (`#ledgerSettled`).
      this.#openKnows.push(...receipts.flatMap((each) => (each.item.know === true && each.item.answered !== true && each.ask !== undefined ? [each.ask] : [])));
      this.#openKnows.splice(0, Math.max(0, this.#openKnows.length - OPEN_KNOWS_KEPT));
      const taken = await this.#intakeDone(
        base(),
        ack,
        read,
        receipts,
        acts.made(),
        actReceipts.map((each) => each.receipt),
        stated,
      );
      return withKinds(taken, items);
    } catch (error) {
      // Left `pending`: some of it may have run, and the turn is told so.
      this.#host.failed?.(error);
      const acted = acts.made();
      if (acted.length > 0) {
        // What it made before it failed is kept with the plan: a start that went out is one the follow-up must not make again.
        await this.#intakeEdit((records) => records.map((each) => (each.seqs.some((seq) => seqs.includes(seq)) ? { ...each, acted } : each))).catch(
          (failed: unknown) => this.#host.failed?.(failed),
        );
      }
      return { line: maybeLine(ack), claims: [], ran: false, ...out(), ...notHanded, acted };
    }
  }

  /**
   * Lab: the intake made no plan (a failed or late call), and a plain yes still sets the offer it answers; any other message still lets the open offer lapse. Undefined when no offer was set,
   * so the turn goes on as it does for a message with no plan.
   */
  async #unplannedYes(
    read: IntakeRead,
    base: Pick<IntakeRecord, "seqs" | "thread" | "ack" | "ackCommitted">,
    stop: AbortController,
    begin?: () => void,
  ): Promise<IntakeTaken | undefined> {
    const host = this.#host;
    if (host.ownActsOn?.() !== true || host.offerYes === undefined) {
      return undefined;
    }
    try {
      begin?.();
      const yes = await this.#offerYes(read, stop.signal);
      if (yes === undefined) {
        return undefined;
      }
      const spoken = await this.#codeSpeech(read, [yes], []);
      if (spoken !== undefined && !spoken.left && (await this.#commitCode(read, spoken))) {
        return await this.#codeTurnDone({ ...base, ack: spoken.text, ackCommitted: true }, spoken.text, [], [yes]);
      }
      return await this.#intakeDone(base, "", read, [], [], [yes.receipt]);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /**
   * Lab (`MessageTurnWay.generalMemory`): what the person's own words state to keep (`statedBy`) is written as a note by the turn's own tool before the plan's work starts, whatever route the
   * item took, so a task or a reply that never writes one still leaves the statement kept. A refused or failed write is left (the turn's model may still write it). Never throws.
   * The standing instruction is the writer's (`run`), checked by `keepInstruction`; a message whose accepted act changes or drops a line changes no note.
   */
  async #keepStated(
    agent: AgentTool,
    plan: IntakePlan,
    read: IntakeRead,
    has: (action: string) => boolean,
    signal: AbortSignal,
    run: WriterRun | undefined,
  ): Promise<KeptStated> {
    if (read.said === undefined) {
      return { stated: [], told: [], sentences: new Set() };
    }
    const asked = this.#writerAsked(run, read.said);
    const changes = run?.act?.act === "replace" || run?.act?.act === "drop";
    const kept = has("note add") && !changes ? await this.#keepNotes(agent, plan, read, signal, asked) : [];
    // The standing words kept as a note are this message's one outcome when no instruction is kept: code says so once, and the note's own line is not told again.
    const noted = cuedNotes(kept, read.said);
    const instructed = await this.#keepInstructions(asked, read.said, run, signal, noted.length > 0);
    const notes = instructed.noted === true ? kept.filter((each) => !noted.includes(each)) : kept;
    if (run !== undefined && instructed.told.length === 0) {
      return this.#unreceipted(run, kept, noted);
    }
    return { stated: [...instructed.stated, ...notes], told: instructed.told, sentences: instructed.sentences };
  }

  /**
   * The writer was asked and code kept nothing. No usable answer: code says so in its own line (the one a message that asked it always gets). Else the reply may not claim an instruction and
   * is never left empty (`standingFloor`).
   */
  #unreceipted(run: WriterRun, notes: readonly Stated[], noted: readonly Stated[] = []): KeptStated {
    const floor = this.#floorOf(run);
    if (run.act === undefined) {
      if (this.#running !== undefined) {
        this.#running.instructed = true;
      }
      // No line was written, but the words were kept as a note: that is what is said, never that nothing was kept.
      if (noted.length > 0) {
        const told = { text: INSTRUCTION_NOTED_LINE, scope: { kind: "durable" as const }, instruction: "refused" as const };
        return { stated: [...notes.filter((each) => !noted.includes(each)), told], told: [INSTRUCTION_NOTED_LINE], sentences: new Set() };
      }
      return { stated: notes, told: [floor], sentences: new Set() };
    }
    if (this.#running !== undefined) {
      this.#running.claims = true;
      this.#running.standingFloor = floor;
    }
    return { stated: notes, told: [], sentences: new Set() };
  }

  /** The writer's own act as a proposal over the person's words. */
  #writerAsked(run: WriterRun | undefined, said: readonly IntakeSaid[]): InstructionProposal[] {
    const asked: InstructionProposal[] = [];
    const quote = said[said.length - 1]?.words ?? "";
    const own = run?.act === undefined ? undefined : proposalOf(run.act, quote);
    if (own !== undefined) {
      asked.push(own);
    }
    return asked;
  }

  /** What code says in place of a reply the claim cut emptied, for a message that asked the writer: nothing to forget for a forget, else that no instruction was kept (or changed). */
  #floorOf(run: WriterRun): string {
    // The writer gave no answer while lines are held: they may well be what was meant, so "nothing to forget" would be false.
    return instructionText({ state: run.rows.length > 0 ? "not_changed" : "not_kept" });
  }

  /** The instruction writer's run for these messages: the one started beside the intake call, or one started now when the plan marked a rule the words' own cues did not. Never throws. */
  async #writerOf(read: IntakeRead, plan: IntakePlan | undefined, signal: AbortSignal): Promise<WriterRun | undefined> {
    if (plan === undefined || read.said === undefined || this.#host.instructionWriter === undefined || !ruleMarked(plan)) {
      return undefined;
    }
    return await this.#writerRun(read.said, signal);
  }

  /**
   * The writer asked once for these messages when the plan marked a rule: the lines held before them, the last turns of the chat, their words. Its act is undefined when it gave no usable
   * answer. Never throws.
   */
  async #writerRun(said: readonly IntakeSaid[], signal: AbortSignal): Promise<WriterRun | undefined> {
    const host = this.#host;
    try {
      const held = await host.standingRows?.();
      if (held === undefined || host.instructionWriter === undefined) {
        return undefined;
      }
      const message = said.map((each) => each.words).join("\n");
      const turns = await this.#turnsBefore(said.map((each) => each.seq));
      const ask = (): Promise<string | undefined> =>
        host.instructionWriter?.({ rows: held.map((row) => row.text), turns, message }, signal).catch((error: unknown) => {
          host.failed?.(error);
          return undefined;
        }) ?? Promise.resolve(undefined);
      const raw = await ask();
      if (raw === undefined) {
        host.settled?.("writer_timeout");
      }
      return { rows: held, turns, message, act: raw === undefined ? undefined : parseWriterAct(raw, held.length) };
    } catch (error) {
      host.failed?.(error);
      return undefined;
    }
  }

  /** The last turns of this chat before the person's messages `seqs`, oldest first, as the writer reads them. */
  async #turnsBefore(seqs: readonly number[]): Promise<readonly WriterTurn[]> {
    const { first, here } = await this.#mineOf(new Set(seqs));
    return here
      .filter((message) => message.seq < first)
      .flatMap((message) => {
        const text = chatWords(message);
        return text === undefined || text.trim() === "" ? [] : [{ from: message.from === "person" ? ("person" as const) : ("sylo" as const), text }];
      })
      .slice(-WRITER_TURNS);
  }

  /** The notes of `#keepStated`: what the person's own words state, written by the one writer. */
  async #keepNotes(agent: AgentTool, plan: IntakePlan, read: IntakeRead, signal: AbortSignal, asked: InstructionProposal[]): Promise<readonly Stated[]> {
    if (read.said === undefined) {
      return [];
    }
    // A stated sentence is cut from its message, so "yesterday" would lose the day that message gave; the day is put beside it (`datedOnClock`).
    const message = read.said.map((each) => each.words).join("\n");
    const zone = this.#host.settings?.()?.timeZone;
    const statements = [...keepsBy(plan, read.said)];
    const kept: Stated[] = [];
    await this.#keepEach(agent, statements, read, message, zone, signal, kept, asked);
    return kept;
  }

  /**
   * Lab: the standing instruction the writer's act gave (and a rail code found), kept before the turn's reply: each is checked (`keepInstruction`), written by the host from their own typed words
   * alone and told in code's own fixed line (`instructionText`) with the stored line quoted whole, which the reply carries first and the turn's model never repeats. A line is changed or dropped only
   * when the brief held it before this message.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the proposals: each is checked, written and told in the order the person sees
  async #keepInstructions(
    asked: readonly InstructionProposal[],
    said: readonly IntakeSaid[],
    run: WriterRun | undefined,
    signal: AbortSignal,
    noted = false,
  ): Promise<KeptStated & { readonly noted?: true }> {
    const host = this.#host;
    if (asked.length === 0 || host.keepInstruction === undefined) {
      return { stated: [], told: [], sentences: new Set() };
    }
    const sources: KeepSource[] = [
      ...said.map((each) => ({ seq: each.seq, words: each.words, theirs: true })),
      ...(run?.turns ?? []).map((each) => ({ seq: -1, words: each.text, theirs: false })),
    ];
    const told: string[] = [];
    const stated: Stated[] = [];
    // The brief as it stood before this message: the lines `n` names, and what the host may change, never a line this message wrote.
    const before =
      run?.rows ??
      (await host.standingRows?.().catch((error: unknown) => {
        host.failed?.(error);
        return undefined;
      })) ??
      [];
    const ranked = (proposal: InstructionProposal): number => (proposal.rail ? 0 : 1);
    const proposals = [...asked].sort((one, two) => ranked(one) - ranked(two));
    let settled = false;
    let notedTold = false;
    for (const proposal of proposals) {
      if (signal.aborted) {
        break;
      }
      try {
        const kept = await host.keepInstruction(proposal, sources, before);
        host.settled?.(kept.told === undefined ? "instruction:none" : `instruction:${kept.told.state}`);
        if (kept.told === undefined) {
          continue;
        }
        settled = true;
        if (this.#running !== undefined) {
          this.#running.instructed = true;
        }
        // A rail or a line code would not keep, beside the same words kept as a note this message: the note is what was kept, and the receipt says that, never "nothing was saved".
        const receipt = noted && (kept.told.state === "rail" || kept.told.state === "not_kept") ? notedReceipt(kept.told.state === "rail") : kept.told;
        notedTold ||= receipt.state === "noted";
        told.push(instructionText(receipt));
        const done = receipt.state === "kept" || receipt.state === "replaced" || receipt.state === "dropped" || receipt.state === "same";
        stated.push({ text: receipt.text ?? receipt.state, scope: { kind: "durable" }, instruction: done ? "kept" : "refused" });
      } catch (error) {
        host.failed?.(error);
      }
    }
    return { stated, told: [...new Set(told)], sentences: settled ? this.#cuedSentences(asked) : new Set(), ...(notedTold ? { noted: true as const } : {}) };
  }

  /** The sentences the writer's proposals rest on, folded: what an item of the plan that only says them is not left to the model. */
  #cuedSentences(asked: readonly InstructionProposal[]): ReadonlySet<string> {
    return new Set(asked.flatMap((each) => sentencesOf(each.quote).map((one) => foldedText(one))));
  }

  /** The person's standing instructions as lines; none when the host holds none or cannot read them. Never throws. */
  async #standing(): Promise<readonly string[]> {
    try {
      return (await this.#host.standingLines?.()) ?? [];
    } catch (error) {
      this.#host.failed?.(error);
      return [];
    }
  }

  /**
   * A refusal of the one writer that is no note: an ask that holds from now on (`standing`: the plan's `rule` is the one way in, so the refusal is silent) or a permission over a payment or a
   * card (told as a rail in code's own line). True when the refusal is one of those.
   */
  #handedOn(statement: Stated, refusal: string, asked: InstructionProposal[]): boolean {
    if (STANDING_REFUSED.test(refusal)) {
      return true;
    }
    if (statement.quote !== undefined && RAIL_REFUSED.test(refusal)) {
      asked.push({ kind: "add", text: statement.text, quote: statement.quote, rail: true });
      return true;
    }
    return false;
  }

  /**
   * Lab (`standingTastes`): runs a statement's note command with the plan's trait handed to the one writer for exactly the words it writes, which it keeps only on a fact they
   * ground; once the command ends, however it ended, a trait the writer never read is let go of.
   */
  async #withTrait<T>(statement: Stated, words: string, run: () => Promise<T>): Promise<T> {
    if (statement.trait === undefined) {
      return await run();
    }
    this.#host.keepTrait?.(words, statement.trait);
    try {
      return await run();
    } finally {
      this.#host.dropTrait?.(words);
    }
  }

  /** Writes each statement through the one writer, adding what it answered to `kept`. Never throws. */
  async #keepEach(
    agent: AgentTool,
    statements: readonly Stated[],
    read: IntakeRead,
    message: string,
    zone: string | undefined,
    signal: AbortSignal,
    kept: Stated[],
    asked: InstructionProposal[] = [],
  ): Promise<void> {
    for (const [at, statement] of statements.entries()) {
      this.#quietKeep = true;
      try {
        const dated = datedOnClock(statement.text, message, this.#host.now(), zone);
        // The voice is the one writer's (`keepFact`): the words go as they are, with the day beside a relative word.
        const command = keptNoteCommand(dated === undefined ? statement : { ...statement, text: dated });
        const result = await this.#withTrait(statement, dated ?? statement.text, () =>
          agent.execute(`intake-keep-${read.fresh[0] ?? 0}-${at}`, { command }, signal),
        );
        if (isKeptNote(result)) {
          this.#remember(statement.text);
          kept.push(markedSensitive(result, await this.#asRead(statement, result)));
        } else if (this.#handedOn(statement, resultText(result), asked)) {
          // Decided by `keepInstruction` from the person's own words, never a note.
        } else {
          // Whatever else the one writer answers (a repeat, a change in place, a refusal) is told as it is: the turn's reply says that outcome once, and never "saved" for a fact that was not.
          const lines = outcomeLine(result, statement).map((each) => markedSensitive(result, each));
          for (const each of lines) {
            this.#host.settled?.(settledReason(each));
          }
          kept.push(...lines);
        }
      } catch (error) {
        this.#host.failed?.(error);
      } finally {
        this.#quietKeep = false;
      }
    }
  }

  /**
   * Lab: what the person's message asks of memory, done by code before any line is shown and before the turn's model runs: the facts they stated, and a correction that names no thing. `memory`
   * says the message is a memory message (`memoryMessage`); `named` that a keep of it named a kept note (`namesKeptNote`).
   */
  async #settleMemory(
    read: IntakeRead,
    plan: IntakePlan,
    agent: AgentTool,
    has: (action: string) => boolean,
    noted: ReadonlySet<number>,
    actReceipts: readonly CarriedAct[],
    profileNamed: string | undefined,
    signal: AbortSignal,
    writing: WriterRun | undefined,
  ): Promise<{
    readonly stated: readonly Stated[];
    readonly memory: boolean;
    readonly told: readonly string[];
    readonly sentences: ReadonlySet<string>;
  }> {
    // An item whose note act code carried states nothing more to keep: the note is the statement, and the reply names only it.
    const unnoted =
      noted.size === 0 ? plan : { ...plan, items: plan.items.map((item, at) => (noted.has(at) && item.keep !== undefined ? withoutStates(item) : item)) };
    // A plain yes or no to an offer states nothing to keep: no note is made of that message, whatever the plan read in it.
    const keptAll = await this.#keepStated(agent, unnoted, unansweredRead(read, actReceipts), has, signal, writing);
    const kept = keptAll.stated;
    const stated = [...profileNamedLine(profileNamed), ...kept];
    const memory = this.#markMemory(memoryMessage(read, plan, actReceipts, stated.length > 0));
    return { stated, memory, told: keptAll.told, sentences: keptAll.sentences };
  }

  /** Marks the running turn as a memory message, whose free text waits for code's outcome (`memoryMessage`); the same answer back. */
  #markMemory(memory: boolean): boolean {
    const turnId = this.#running?.checkpoint.turnId;
    if (memory && turnId !== undefined) {
      this.#memoryTurns.add(turnId);
      if (this.#memoryTurns.size > MOVED_KEPT) {
        this.#memoryTurns = new Set([...this.#memoryTurns].slice(-MOVED_KEPT / 2));
      }
    }
    return memory;
  }

  /** Records a fact this turn's `keepFact` kept, for `#step`'s one hidden failure. */
  #remember(text: string): void {
    const turnId = this.#running?.checkpoint.turnId;
    const before = this.#keptFacts?.turnId === turnId ? (this.#keptFacts?.folds ?? []) : [];
    this.#keptFacts = { turnId, folds: [...before, noteFold(text)] };
  }

  /** The fact as the notes read it now, by the number the note command answered: what the turn is told was kept (never the number). The call's own words when the host cannot read it. */
  async #asRead(statement: Stated, result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): Promise<Stated> {
    const first = result.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))[0] ?? "";
    const id = Number(first.match(/#(\d+)/u)?.[1]);
    const words = Number.isSafeInteger(id) ? await this.#host.noteWords?.(id) : undefined;
    return words === undefined ? statement : { ...statement, text: words };
  }

  /**
   * The instruction the intake call carries where the mode's way changes it: lab's status line; with `recallChecks` the line that keeps a statement out of tasks, and with the general
   * memory the `states` line.
   */
  #intakeInstruction(withTasks = false): { readonly instruction?: string } {
    const base = this.#intakeBaseInstruction();
    // The line that explains `<tasks>` rides only with a call whose input holds one.
    if (withTasks) {
      return { instruction: `${base ?? INTAKE_INSTRUCTION}\n${INTAKE_TASKS_LINE}` };
    }
    return base === undefined ? {} : { instruction: base };
  }

  #intakeBaseInstruction(): string | undefined {
    return intakeTastesInstruction(false);
  }

  /** The manuals a plan's commands count as read: the intake's actions. */
  #intakeManuals(): ManualsRead {
    const manuals = new ManualsRead();
    for (const action of [...INTAKE_ACTIONS, "note add"]) {
      const [namespace = "", name = ""] = action.split(" ");
      manuals.add(namespace, name);
    }
    return manuals;
  }

  /**
   * Lab's acts: kept only after code's checks of the person's own words and the desk's routines, and only where the host does them (`ownActsOn`). Each is done from their message first,
   * before anything else of the plan and before the turn's model runs, under the plan's lock and the person's stop. An act done is no item left for the turn or for a task's brief (the
   * task would only ask again), so the plan goes on without it; one refused stays an item as it was written, and its receipt tells the turn it was not done.
   */
  async #actsFirst(
    read: IntakeRead,
    planned: IntakePlan,
    board: BoardIndex,
    has: (action: string) => boolean,
    clock: { readonly now: number; readonly zone: string | undefined },
    signal: AbortSignal,
  ): Promise<{
    readonly actsOn: ActsOn | undefined;
    readonly actReceipts: readonly CarriedAct[];
    readonly standing: IntakePlan;
    /** The plan items whose note act code carried: what such an item states is in that note, so nothing of it is kept again. */
    readonly noted: ReadonlySet<number>;
  }> {
    const plan = planned;
    const actsOn = await this.#actsOn(read);
    // A plain yes to an offer the host kept sets that item first: its receipt is read and claimed as an act's, and keeps every item of the plan (`at: -1`).
    const yes = await this.#offerYes(read, signal);
    // The answer to a which-one question of a removal or a change is the whole message: "note 19" names a note of the list, it is no note to save.
    const answeredWhich = yes?.own.kind === "remove" || yes?.own.kind === "edit";
    const actReceipts = [
      ...(yes === undefined ? [] : [yes]),
      ...(actsOn === undefined || answeredWhich ? [] : await this.#intakeActs(read, plan, compile(plan, board, has, clock, actsOn), signal)),
    ];
    // An act code speaks for (it ran, was already, or was refused with a code the receipt's data can say) is no item left, and a plain yes that code spoke for is the whole message (`codeSpeaks`).
    const home = this.#host.settings?.()?.timeZone;
    const language = this.#host.settings?.()?.language;
    // A watch is never an item done: its item keeps its route, and a task still makes the first look.
    const done = new Set(
      actReceipts
        .filter((each) => each.own.kind !== "watch" && (each.receipt.lines[0]?.ok === true || receiptText(each.own, home, language) !== undefined))
        .map((each) => each.at),
    );
    // One fact is one note: an item that only restates the words of a note act code carried (the call split one ask into two items) is that note, not a second job for the turn's model.
    const restated = restatedNotes(plan, actsOn === undefined ? [] : compile(plan, board, has, clock, actsOn), done);
    for (const at of restated) {
      done.add(at);
    }
    const yesSpoken = yes !== undefined && receiptText(yes.own, home, language) !== undefined;
    const noted = new Set([...actReceipts.filter((each) => each.own.kind === "note" && done.has(each.at)).map((each) => each.at), ...restated]);
    return {
      actsOn,
      actReceipts,
      noted,
      standing: yesSpoken || done.size > 0 ? { ...plan, items: yesSpoken ? [] : plan.items.filter((_item, at) => !done.has(at)) } : plan,
    };
  }

  /** Whether a connected computer is online now; the box is where work goes while none is. */
  #computerOnline(): boolean {
    return (this.#host.macs?.()?.online ?? 0) > 0;
  }

  /** Lab's way of compiling a plan: a correction of work a session carries is one typed steer. */
  #compileOptions(): CompileOptions {
    return { sessionSteers: true, codeJobs: true, knowOpen: true, appAsks: true, taskList: true };
  }

  /**
   * Lab: an act done from the person's message is also one of their asks, so a later "what did I ask" lists it: filed in their words and closed done with the act's own first line.
   * Through the turn's own tool and the sealed ledger, as any ask. A failed filing is left (the act was done), never retried.
   */
  async #fileActs(
    agent: AgentTool,
    plan: IntakePlan,
    receipts: readonly { readonly at: number; readonly receipt: ItemReceipt }[],
    has: (action: string) => boolean,
    signal: AbortSignal,
    first: number,
  ): Promise<void> {
    const filed = receipts
      .filter((each) => each.at >= 0 && each.receipt.lines[0]?.ok === true)
      .map((each) => {
        const item = actAskOf(plan.items[each.at]?.words ?? each.receipt.item.words, each.receipt.lines[0]?.first ?? "");
        return { ...item, lines: item.lines.filter((line) => has(actionOf(line.command))) };
      })
      .filter((item) => item.lines.length > 0);
    if (filed.length > 0) {
      await executeIntake(agent, filed, signal, `intake-acts-${first}`).catch((error: unknown) => this.#host.failed?.(error));
    }
  }

  /**
   * What `compile` needs to keep an act: the desk's routines with their ids (the host's records of them for this turn, never the call's) and the person's own messages the plan read.
   * None where the host does no acts, or no turn is running to put a card under.
   */
  async #actsOn(read: IntakeRead, _forgetsNote = false): Promise<ActsOn | undefined> {
    const turnId = this.#running?.checkpoint.turnId;
    if (this.#host.ownAct === undefined || this.#host.ownActsOn?.() !== true || turnId === undefined) {
      return undefined;
    }
    const routines = (this.#host.routineRecords?.(turnId) ?? []).map((each) => ({ id: each.id, title: each.title }));
    return { routines, said: read.said ?? [] };
  }

  /** The receipt of the person's yes to an open offer, as an act's (`OwnActReceipt`), or none: the host decides what the message answers, and a refusal stays in the receipt. Never throws. */
  async #offerYes(read: IntakeRead, signal: AbortSignal): Promise<CarriedAct | undefined> {
    const host = this.#host;
    if (host.offerYes === undefined || host.ownActsOn?.() !== true || signal.aborted) {
      return undefined;
    }
    const seqs = read.fresh.slice(-MAX_ACT_SEQS);
    const got = await host.offerYes?.(seqs, false).catch(() => undefined);
    if (got === undefined) {
      return undefined;
    }
    host.intakeAct?.({ kind: got.kind, outcome: actOutcome(got) });
    const item: CompiledItem = { route: "answer", words: "", lines: [], act: yesAct(got) };
    const [own = got] = await this.#withAgainst([got], signal);
    const line = receiptText(own, host.settings?.()?.timeZone, host.settings?.()?.language) ?? own.line;
    return { at: -1, receipt: actReceipt(item, { ok: own.outcome !== "refused", line, left: handedToModel(own) }), own };
  }

  /**
   * The receipts with the line of the person's that each reminder just set or moved goes against (`TurnsHost.remindersAgainst`): asked once for them all, after every one is written and its receipt
   * kept, so a stop or a failure here only leaves the line unsaid. Never throws.
   */
  async #withAgainst(receipts: readonly OwnActReceipt[], signal: AbortSignal): Promise<readonly OwnActReceipt[]> {
    const host = this.#host;
    const reminders = receipts.flatMap(remindersOf);
    if (host.remindersAgainst === undefined || reminders.length === 0 || signal.aborted) {
      return receipts;
    }
    let stopped = (): void => undefined;
    const stop = new Promise<undefined>((resolve) => {
      stopped = () => resolve(undefined);
      signal.addEventListener("abort", stopped, { once: true });
    });
    try {
      const said = [...((await Promise.race([host.remindersAgainst(reminders, signal), stop])) ?? [])];
      return receipts.map((receipt) => againstTold(receipt, () => said.shift()));
    } catch (error) {
      host.failed?.(error);
      return receipts;
    } finally {
      signal.removeEventListener("abort", stopped);
    }
  }

  /**
   * Does each act of the compiled plan by the host, one at a time in the plan's order, and keeps what became of it as a receipt the turn reads (`receiptLine`) and a claim the turn's
   * ledger holds. An act code dropped is counted, and its item stays the turn's. A stop ends the wait: the acts after it are not done, and say so. Never throws.
   */
  async #intakeActs(read: IntakeRead, plan: IntakePlan, items: readonly CompiledItem[], signal: AbortSignal): Promise<readonly CarriedAct[]> {
    const host = this.#host;
    const carried: { readonly at: number; readonly item: CompiledItem; readonly own: OwnActReceipt; readonly line?: string }[] = [];
    for (const [index, item] of items.entries()) {
      if (item.actDropped !== undefined) {
        host.intakeAct?.({ kind: item.actDropped.kind, outcome: "dropped", why: item.actDropped.why });
      }
      const act = item.act ?? item.watch;
      if (act === undefined) {
        continue;
      }
      if (host.ownAct === undefined || signal.aborted) {
        // The signal here is the person's own stop (the plan's time starts after the acts), so it is never said to be time used up.
        const line = "Not run: they stopped it first.";
        carried.push({ at: index, item, own: { kind: act.kind, outcome: "refused", code: "not_allowed", line }, line });
        continue;
      }
      // The messages the item is about (all of the batch for one no message holds), at most the host's twenty.
      const seqs = (seqsOfItem(plan.items[index]?.words ?? item.words, read.said ?? []) ?? read.fresh).slice(0, MAX_ACT_SEQS);
      // A stop, a timeout or a throw is not a refusal code can word (`not_allowed`): the turn's model is left to say it, as it was.
      const refused = (line: string): OwnActReceipt => ({ kind: act.kind, outcome: "refused", code: "not_allowed", line });
      // A stop or the act's time ends the wait: the act is then told as not done, and the host's once-only record covers a retry of it.
      const done = await new Promise<OwnActReceipt>((resolve) => {
        const timer = setTimeout(() => resolve(refused("It took too long, so it is not confirmed done.")), ACT_MS);
        const stopped = (): void => resolve(refused("Not done: they stopped it first."));
        signal.addEventListener("abort", stopped, { once: true });
        (async () => await host.ownAct?.(seqs, { ...act, index }))()
          .then((got) => resolve(got ?? refused("It could not be done just now.")))
          .catch(() => resolve(refused("It could not be done just now.")))
          .finally(() => {
            clearTimeout(timer);
            signal.removeEventListener("abort", stopped);
          });
      });
      host.intakeAct?.({ kind: act.kind, outcome: actOutcome(done) });
      carried.push({ at: index, item, own: done });
    }
    const told = await this.#withAgainst(
      carried.map((each) => each.own),
      signal,
    );
    return carried.map(({ at, item, own: done, line: fixed }, index) => {
      const own = told[index] ?? done;
      const line = fixed ?? receiptText(own, host.settings?.()?.timeZone, host.settings?.()?.language) ?? own.line;
      return { at, receipt: actReceipt(item, { ok: own.outcome !== "refused", line, left: handedToModel(own) }), own };
    });
  }

  /**
   * The line the person reads first for the compiled plan: code's own message when it carried something (`whole`: nothing is left for the turn's model; else the items left, without the
   * questions code answered), else the plan's first line as `#ackOf` keeps it.
   */
  async #firstLine(
    read: IntakeRead,
    carried: readonly CarriedAct[],
    items: readonly CompiledItem[],
    memory: boolean,
    told: readonly string[] = [],
  ): Promise<{ readonly ack: string; readonly items: readonly CompiledItem[]; readonly whole: boolean }> {
    const spoken = await this.#codeSpeech(read, carried, items, told);
    if (spoken !== undefined && (await this.#commitCode(read, spoken))) {
      return { ack: spoken.text, items, whole: !spoken.left };
    }
    return { ack: await this.#ackOf(read, items, memory), items, whole: false };
  }

  /**
   * Lab: what code says for a turn it carried whole, in fixed words: the receipts of the acts it did (a plain yes that set an offer included). `left`: an item of the plan is the turn's model's,
   * which then answers that alone, a question about what they keep included: it reads the store with its own commands. Undefined where nothing was carried, or code does no such turn here
   * (no call to put a line under, or no acts).
   */
  async #codeSpeech(
    read: IntakeRead,
    carried: readonly CarriedAct[],
    items: readonly CompiledItem[],
    told: readonly string[] = [],
  ): Promise<{ readonly text: string; readonly left: boolean; readonly report: CodeTurnReport } | undefined> {
    const host = this.#host;
    if (read.call === undefined || host.ownActsOn?.() !== true) {
      return undefined;
    }
    const home = host.settings?.()?.timeZone;
    const language = host.settings?.()?.language;
    // An instruction's receipt (`#keepInstructions`) is the first thing said: code's own line, like an act's.
    // Said to the person and to no model: a note of theirs that reads "The person's ..." while no name is held is said as the host worded it for them (`owner`).
    const said: string[] = [...told, ...carried.flatMap((each) => receiptText(each.own, home, language, true) ?? [])];
    let left = items.length > 0;
    // A note saved with a time it names offers a reminder for it (D-2): one line from the receipts' own fields, last, so the person's yes answers it.
    const alternatives = offeredBy(carried.map((each) => each.own));
    const offer = offerLine(alternatives);
    if (offer !== undefined) {
      said.push(offer);
    }
    const proposed = carried.reduce((count, each) => count + (each.own.offered?.length ?? 0), 0);
    // Code's which-one question is the whole of its turn: the item the plan left beside it that only answers is the same ask, and the model's words for it would be a second and third message.
    if (
      carried.some(askedWhich) &&
      items.every((item) => item.route === "answer" && item.act === undefined && item.watch === undefined && item.sessions !== true && item.know !== true)
    ) {
      left = false;
    }
    return said.length === 0
      ? undefined
      : {
          text: said.join("\n\n"),
          left,
          report: {
            kinds: carried.map((each) => each.own.kind),
            reads: 0,
            offered: offer !== undefined || proposed > 0,
            alternatives: alternatives.length + proposed,
          },
        };
  }

  /**
   * Lab: a name the plan carries as the person's own is offered to the host, which sets the profile's name only when none is held and their own words write it. The name set, when it was set. Never throws.
   */
  async #nameFromChat(plan: IntakePlan | undefined, read: IntakeRead, workTurn: string): Promise<string | undefined> {
    const given = plan?.items.find((item) => item.name !== undefined)?.name;
    // A Slack turn writes nothing to the profile: a name said in a thread is not their own word to the app.
    if (this.#slackTier(workTurn) !== undefined || read.said === undefined || this.#host.nameFromChat === undefined || given === undefined) {
      return undefined;
    }
    try {
      return (await this.#host.nameFromChat(
        given,
        read.said.map((each) => each.words),
      ))
        ? given
        : undefined;
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /**
   * Stores code's message for the turn's messages as the one line they have (`kind: "first"`), marked as code's own so the person's typed words are kept as they typed them. Whether it was
   * stored; a line the ledger dropped is not said, and the turn goes on as it did before.
   */
  async #commitCode(read: IntakeRead, spoken: { readonly text: string; readonly report: CodeTurnReport }): Promise<boolean> {
    const call = read.call;
    if (call === undefined) {
      return false;
    }
    const seqs = read.fresh;
    this.#asks.planFirst(seqs);
    let stored = false;
    await this.#commit(codeAuthored({ from: "sylo", messageId: this.#host.newId(), text: spoken.text }), call.turnId, call.wrote, Math.max(...seqs), {
      answers: seqs,
      kind: "first",
      landed: () => {
        stored = true;
      },
    }).catch((error: unknown) => this.#host.failed?.(error));
    if (stored) {
      this.#host.codeTurn?.(spoken.report);
    }
    return stored;
  }

  /** The turn's end when code carried the whole message: its line is kept as the plan's, the messages are handed on whole, and no run of the model starts. */
  async #codeTurnDone(
    base: Pick<IntakeRecord, "seqs" | "thread" | "ack" | "ackCommitted">,
    text: string,
    acted: readonly string[],
    carried: readonly CarriedAct[],
  ): Promise<IntakeTaken> {
    const claims = claimsOf(carried.map((each) => each.receipt));
    const ran = carried.some((each) => each.own.outcome !== "refused");
    await this.#keepIntake({
      ...base,
      state: "done",
      line: text,
      ...(claims.length === 0 ? {} : { claims }),
      ...(ran ? { ran } : {}),
      handedOn: true,
      handed: base.seqs,
      ...(acted.length === 0 ? {} : { acted }),
    });
    return { line: text, claims, ran, acked: true, acks: [text], handedOn: true, handed: base.seqs, acted };
  }

  /** The first line the person reads for a plan: stored when the compiled plan leaves nothing to the turn's model, else shown as a live step; "" when none was stored. */
  async #ackOf(read: IntakeRead, items: readonly CompiledItem[], memory: boolean): Promise<string> {
    const { ack: planned, fresh: seqs, call } = read;
    // Lab: an item that holds an act, kept or dropped at compile, has code's own receipt to follow: no first line is shown for it.
    const holdsAct = this.#host.ownActsOn?.() === true && items.some((item) => item.act !== undefined || item.actDropped !== undefined);
    // A memory message shows no line of the intake's: it sees no notes, so its line guesses at the value (`memoryMessage`). The person sees the presence state, then the reply.
    // But when its plan only starts a task there is no reply for a minute or more (staging, 2026-11-26: 106 s of nothing for "I've got $900 and 3 days in Lisbon,
    // sketch a plan"). It is met with code's own line (`TASK_STARTED_LINE`, in the person's language), which says the work began and nothing of what was kept, changed or refused.
    // In a language code has no line for it gets none, never the plan's, which guesses as above: the presence state says the Sylo is on it.
    const startsTask = items.some((item) => item.route === "new") && ackStands(items, true);
    if (call === undefined || holdsAct) {
      return "";
    }
    const own = startsTask ? workAckLine(this.#host.settings?.()?.language, true) : "";
    const line = memory ? own : planned;
    if (line === "") {
      return "";
    }
    // One message gets one reply from the main thread: the line is stored only when nothing is left to the turn's model (`ackStands`). With an `answer` item beside a task start the turn's
    // reply is the message's one answer and the line is a live step, so the task adds a card and never a second message.
    const stored = ackStands(items, true);
    // A commit that failed is tried once more, so a task of lab does not start in silence on one failed write.
    if (stored && ((await this.#commitAck(call, line, seqs)) || (await this.#commitAck(call, line, seqs)))) {
      call.endFrame();
      this.#toldFirst(call.turnId, "ack");
      return line;
    }
    call.show(planned);
    return "";
  }

  /** The first line shown as a live step (`IntakeCall.show`) is the turn's progress line from here: the turn's first words, or any later line, end it. */
  #liveFirst(turn: Turn, shown: (() => void) | undefined): void {
    if (shown === undefined) {
      return;
    }
    if (turn.gaveWay || turn.quiet) {
      shown();
      return;
    }
    turn.progressEnd?.();
    const end = (): void => {
      if (turn.progressEnd === end) {
        turn.progressEnd = undefined;
      }
      shown();
    };
    turn.progressEnd = end;
  }

  /**
   * The line a turn reads after a plan, and whether the plan was a chat (`chatOnly`) in a mode that asks the turn's first call ahead of it (`MessageTurnWay.speculateFirst`):
   * a chat plan's turn reads one constant line, so its first request does not wait for the plan's words. The kept
   * record holds this line, so a retry of the turn reads it too, with the board as it is then.
   */
  #lineOf(
    ack: string,
    read: IntakeRead,
    receipts: readonly ItemReceipt[],
    acts: readonly ItemReceipt[],
    stated: readonly Stated[],
  ): { readonly line: string; readonly chat: { readonly chat?: true } } {
    const chat =
      this.#message.speculateFirst === true &&
      ack === "" &&
      stated.length === 0 &&
      acts.length === 0 &&
      chatOnly(
        receipts.map((each) => each.item),
        receipts,
        read,
      );
    return chat ? { line: CHAT_RECEIPT, chat: { chat: true } } : { line: receiptLine(ack, receipts, acts, stated), chat: {} };
  }

  /** Keeps what became of a plan's commands (`done`) and gives what the turn takes from it. */
  async #intakeDone(
    base: Pick<IntakeRecord, "seqs" | "thread" | "ack" | "ackCommitted">,
    ack: string,
    read: IntakeRead,
    receipts: readonly ItemReceipt[],
    acted: readonly string[],
    acts: readonly ItemReceipt[] = [],
    stated: readonly Stated[] = [],
  ): Promise<IntakeTaken> {
    const { fresh: seqs } = read;
    const acked = ack !== "";
    // The plan passed the person's words on to a task that was going: what they asked for the task is done, whatever the turn's own reply does (`steeredLineOf`).
    const steered = steeredByPlan(receipts, read.ack);
    // The acts code did are read and claimed beside the plan's commands, but never decide who speaks for a message: an item that carried one is the turn's to answer (`handedOnWhole`).
    const { line, chat } = this.#lineOf(ack, read, receipts, acts, stated);
    const claims = [...statedClaims(stated), ...claimsOf([...receipts, ...acts])];
    // An item left to the model is filed as an ask by the plan; that filing alone is not work that ran.
    const ran =
      receipts.some((each) => each.item.route !== "answer" && each.lines.some((one) => one.ok)) || acts.some((each) => each.lines.some((one) => one.ok));
    // Handed on whole only when someone speaks for the ask: its first line went out (the person has read it), or a task it started will write the ask's one reply (its
    // first line was a live step, never stored). Nothing is then left for the turn's model to say. Each message by itself: a message the plan did whole is the task's,
    // whatever the plan left for the batch's other messages.
    const owned = acked || receipts.some((each) => each.item.route === "new" && each.lane !== undefined);
    // An act that ran is a receipt for the turn to say beside the task (the Done line): the message it is about is never handed on whole, so the turn still speaks.
    const said = read.said ?? [];
    const actOf = acts.filter((each) => each.lines.some((one) => one.ok)).map((each) => seqsOfItem(each.item.words, said));
    const handedOn = owned && handedOnWhole(receipts) && actOf.length === 0;
    const whole = actOf.includes(undefined)
      ? []
      : this.#wholeSeqs(owned, handedOn, seqs, receipts, said).filter((seq) => !actOf.some((each) => each?.includes(seq) === true));
    await this.#keepIntake({
      ...base,
      state: "done",
      line,
      ...(claims.length === 0 ? {} : { claims }),
      ...(ran ? { ran } : {}),
      ...(handedOn ? { handedOn } : {}),
      ...(whole.length === 0 ? {} : { handed: whole }),
      ...(acted.length === 0 ? {} : { acted }),
      ...steeredOf([steered]),
    });
    // A message the plan did whole with a task it started is that task's from here on: the ledger holds the turn off it, and a turn the edge restarts finds the owner.
    for (const receipt of receipts) {
      const mine = whole.filter((seq) => (seqsOfItem(receipt.item.words, said) ?? (said.length === 0 ? seqs : [])).includes(seq));
      if (receipt.lane !== undefined && mine.length > 0) {
        await this.#asks.handOn(mine, receipt.lane);
      }
    }
    return {
      line,
      claims,
      ran,
      acked,
      acks: acked ? [ack] : [],
      handedOn,
      handed: whole,
      acted,
      ...chat,
      ...steeredOf([steered]),
    };
  }

  /** The messages of the batch the plan did whole: all of them when it did all, else each by itself; none when neither its first line went out nor a task it started will speak for them. */
  #wholeSeqs(
    owned: boolean,
    batchWhole: boolean,
    seqs: readonly number[],
    receipts: readonly ItemReceipt[],
    said: readonly { readonly seq: number; readonly words: string }[],
  ): readonly number[] {
    if (!owned) {
      return [];
    }
    return batchWhole ? seqs : handedSeqs(receipts, said);
  }

  #markPlan(
    turnId: string,
    left: boolean,
  ): { readonly turnId: string; executing: number; left: boolean; done?: string | undefined; words?: string | undefined } {
    const mark = this.#planMark?.turnId === turnId ? this.#planMark : { turnId, executing: 0, left: false };
    mark.executing += 1;
    mark.left ||= left;
    this.#planMark = mark;
    return mark;
  }

  /** Whether the intake plan of any message the turn took ran a command: this turn's, or the one a retry began again from (its record says). */
  async #intakeDid(running: Running): Promise<boolean> {
    if (running.intakeRan) {
      return true;
    }
    const records = await this.#intakeRecords().catch(() => []);
    return records.some((each) => each.ran === true && each.seqs.some((seq) => running.read.has(seq)));
  }

  /**
   * What the plans kept for any of the messages `said` come to: their lines, their claims, whether a command ran and whether a first line went out. Undefined
   * when none. The lines all go after the batch's last input (`last`), so a plan of any other message only names it by its words (`namedLine`).
   */
  #intakeTaken(said: readonly { readonly seq: number; readonly words: string }[], records: readonly IntakeRecord[], last: number): IntakeTaken | undefined {
    const seqs = said.map((each) => each.seq);
    const mine = records.filter((each) => each.seqs.some((seq) => seqs.includes(seq)));
    // A first line the plan wrote but never stored is not the person's: a restart does not tell the model "you said" it.
    const outAck = (record: IntakeRecord): string => (record.ackCommitted === false ? "" : (record.ack ?? ""));
    const lineOf = (record: IntakeRecord): string =>
      record.seqs.includes(last)
        ? record.line
        : namedLine(
            record.line,
            said
              .filter((each) => record.seqs.includes(each.seq))
              .map((each) => each.words)
              .join(" / "),
          );
    return mine.length === 0
      ? undefined
      : {
          line: mine.flatMap((each) => (each.line === "" ? [] : [lineOf(each)])).join("\n"),
          claims: mine.flatMap((each) => each.claims ?? []),
          ran: mine.some((each) => each.ran === true),
          acked: mine.some((each) => outAck(each) !== ""),
          acks: mine.flatMap((each) => (outAck(each) === "" ? [] : [outAck(each)])),
          handedOn: mine.every((each) => each.handedOn === true),
          handed: mine.flatMap((each) => each.handed ?? (each.handedOn === true ? each.seqs : [])),
          acted: mine.flatMap((each) => each.acted ?? []),
          ...steeredOf(mine.map((each) => each.steered)),
        };
  }

  /** Two takings of one batch as one; undefined when neither said or did anything. */
  #intakeMerge(kept: IntakeTaken | undefined, fresh: IntakeTaken | undefined): IntakeTaken | undefined {
    const taken = [kept, fresh].filter((each) => each !== undefined);
    const line = taken
      .map((each) => each.line)
      .filter((each) => each !== "")
      .join("\n");
    const acked = taken.some((each) => each.acked);
    return line === "" && !acked
      ? undefined
      : {
          line,
          claims: taken.flatMap((each) => each.claims),
          ran: taken.some((each) => each.ran),
          acked,
          acks: taken.flatMap((each) => each.acks),
          handedOn: taken.every((each) => each.handedOn),
          handed: taken.flatMap((each) => each.handed),
          acted: taken.flatMap((each) => each.acted),
          ...steeredOf(taken.map((each) => each.steered)),
        };
  }

  /**
   * The plan of the intake call, run as the turn begins: the turn is made the one running here for the length of its commands (a stand-in for its run, which does not
   * exist yet), then the commands run, and what became of them is the line the turn's first message ends with. Undefined where there was nothing to say.
   */
  async #intakeRun(turn: Turn, intake: IntakeStart | undefined, read: IntakeRead | undefined, tool: SyloTool<C> | undefined): Promise<IntakeTaken | undefined> {
    if (intake === undefined || read === undefined) {
      return undefined;
    }
    // Lab: the plan's `links` field, kept with the turn before its commands run, so a task the plan starts is told too.
    if (read.plan?.links === true && turn.checkpoint.links !== true) {
      turn.checkpoint = { ...turn.checkpoint, links: true };
    }
    const first =
      read.fresh.length === 0
        ? undefined
        : await this.#intakeExecute(read, tool, intake.stop, turn.checkpoint.turnId, () => {
            // The intake call read these messages, as the model's first step would have.
            for (const seq of intake.seqs) {
              turn.read.add(seq);
            }
            this.#running = Object.assign(turn, { run: new EarlyRun(intake.stop) });
          });
    // A plan of questions alone (the compile's word, `questionTurnOf`) makes the turn a question turn; a turn that carries an earlier plan over is not one.
    if (first?.question === true && read.kept === undefined && this.#message.questionTurns !== undefined) {
      turn.checkpoint = { ...turn.checkpoint, questionTurn: true };
      // Held in memory only: a restart resumes with the turn's tools, as it did.
      turn.fromMemory = first.fromMemory === true;
    }
    turn.sessionAsk = first?.sessions === true || read.kept?.sessions === true;
    turn.askOnly = askedOnly(read, first);
    turn.ownAsk = first?.own === true || read.kept?.own === true;
    if (turn.sessionAsk) {
      await this.#host.freshSessions?.().catch((error: unknown) => this.#host.failed?.(error));
    }
    turn.unsorted = read.unsorted === true;
    const merged = this.#intakeMerge(read.kept, first);
    const taken = merged !== undefined && first?.chat === true && read.kept === undefined ? { ...merged, chat: true as const } : merged;
    if (taken !== undefined) {
      turn.acked = taken.acked;
      turn.acks.push(...taken.acks);
      turn.intakeRan = taken.ran;
      turn.intakeClaims.push(...taken.claims);
      turn.intakeActs.push(...taken.acted);
      turn.intakeSteered ??= taken.steered;
      turn.sent ||= taken.acked;
    }
    return taken;
  }

  /**
   * Messages that join the running turn are read first when the mode has intake: the call and its plan run beside the turn, the first line is committed whole, and
   * the turn is steered the messages with what was done for them. Returns whether the messages were taken up here; if the turn refuses the steer they stay queued
   * and the next turn reads their saved plan, without a second call.
   */
  #intakeSteer(running: Running, joining: readonly TurnInput[]): boolean {
    const held = this.#turnTool;
    // The plan reads the person's words, so it runs on the model of the chat the turn is in (an Uncensored chat's plan never goes to the turn model).
    const streamFn = this.#host.model(running.checkpoint.thread, running.checkpoint.input);
    if (held?.turnId !== running.checkpoint.turnId || streamFn === undefined || !this.#intakeWanted(running.checkpoint, joining)) {
      return false;
    }
    const said = this.#intakeWords(joining);
    if (said.length === 0) {
      return false;
    }
    let release = (): void => {};
    const flight = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const each of said) {
      this.#intaking.set(each.seq, flight);
    }
    const stop = new AbortController();
    this.#intakeStops.add(stop);
    (async () => {
      // the last of the person's own messages: a task's result that joins with them is no message, and the line is for a message
      const lastSeq = Math.max(...joining.map((each) => each.seq).filter(isMessage), ...said.map((each) => each.seq));
      const read = await this.#intakeRead(said, {
        turnId: running.checkpoint.turnId,
        streamFn,
        wrote: undefined,
        stop,
        last: lastSeq,
        show: once((label) => {
          this.#progress(running, label);
        }),
        frame: () => undefined,
        endFrame: () => undefined,
        boardAnswers: false,
      });
      const taken = this.#intakeMerge(read.kept, read.fresh.length === 0 ? undefined : await this.#intakeExecute(read, held.tool, stop, held.turnId));
      if (taken !== undefined) {
        running.intakeClaims.push(...taken.claims);
        running.intakeActs.push(...taken.acted);
        running.intakeSteered ??= taken.steered;
        running.intakeRan ||= taken.ran;
        running.acked ||= taken.acked;
        running.acks.push(...taken.acks);
      }
      const inputs = joining.map((input) => this.#sentFrom(input));
      const last = inputs.at(-1);
      const told =
        taken === undefined || taken.line === "" || last === undefined ? inputs : [...inputs.slice(0, -1), { ...last, text: `${last.text}\n\n${taken.line}` }];
      if (this.#running === running && running.run.steer(told)) {
        for (const message of joining) {
          this.#handed.add(message.seq);
        }
      }
    })()
      .catch((error: unknown) => this.#host.failed?.(error))
      .finally(() => {
        this.#intakeStops.delete(stop);
        for (const each of said) {
          if (this.#intaking.get(each.seq) === flight) {
            this.#intaking.delete(each.seq);
          }
        }
        release();
      });
    return true;
  }

  /** Where a note they ask for goes, beside a message that speaks of one while a computer that offers Obsidian is online (`vaultNoteLine`). */
  #vaultLine(input: readonly TurnInput[]): string | undefined {
    try {
      return vaultNoteLine(this.#wordsOf(input), this.#host.macs?.());
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The Hub's tool apps the person has or had, and where each stands for them, after a message (`hubAppsState`): from their record, never from their words. */
  async #hubAppsLine(seqs: readonly number[]): Promise<string | undefined> {
    try {
      const apps = await this.#host.hubApps?.(seqs);
      return apps === undefined ? undefined : hubAppsState(apps);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  #appsLine(): string | undefined {
    try {
      const names = this.#host.connectedApps?.() ?? [];
      const line = connectedAppsLine(names);
      const tools = line === undefined ? undefined : appToolsLines(names);
      return tools === undefined ? line : `${line}\n${tools}`;
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** An input as the model reads it: the person's words with what their attachments add, and the pictures shown. */
  #shown(input: TurnInput, extra: MessageExtra | undefined): TurnInput {
    if (extra === undefined || !isMessage(input.seq)) {
      return input;
    }
    return { ...input, text: withExtra(input.text, extra), ...(extra.pictures.length === 0 ? {} : { pictures: extra.pictures }) };
  }

  /** A turn one of the person's messages started has read the reactions on the messages in its view, so no reaction turn follows for those. */
  async #readInView(seqs: ReadonlySet<number>): Promise<void> {
    const inbox = this.#host.reactionInbox;
    const read = ((await inbox?.waiting()) ?? []).filter((reaction) => seqs.has(reaction.seq));
    if (read.length > 0) {
      await inbox?.take(read);
    }
  }

  /** A run returned: it yielded to the next slice, or the turn ends. Whether the drive should look for the next turn in this slice. */
  async #close(running: Running, result: AgentRunResult): Promise<boolean> {
    this.#unwatchSilence();
    this.#unholdFloor();
    running.progressEnd?.();
    if (result.outcome === "yielded") {
      return await this.#yielded(running);
    }
    await this.#owedWallet(running);
    // A lead that went out with a message's first delta but no commit (the turn failed mid-message) is still owed: it stays the turn's to say as it ends.
    if (running.quoting?.lead !== undefined) {
      running.checkpoint = { ...running.checkpoint, lead: running.quoting.lead };
      running.quoting = undefined;
    }
    // A turn whose first line already told the person (`acked`) may end having written nothing more:
    // that silence is its answer, as a reaction's is, never a "lost my train of thought" on top of the first line.
    // The lead, if no message carried it, is the reply: the turn that wrote nothing after it has answered, and is not told it lost its thread (rule 78).
    const said =
      (running.acked || running.checkpoint.lead !== undefined) && result.outcome === "done"
        ? undefined
        : noticeFor(result, running.checkpoint, this.#host.dayLimited?.() === true, this.#host.weekLimited?.() === true);
    const kept = await this.#unanswered(running, result, said);
    if (kept === "retried") {
      return true;
    }
    const { notice, requeued, put } = kept;
    const end: TurnEnd = {
      result,
      taken: running.taken,
      ...noticeEnd(notice, result, () => this.#host.newId()),
    };
    // What the turn read is asked for before it settles: the host forgets its marks as the turn ends.
    const read = this.#works !== undefined && kindOf(running.checkpoint) === "message" ? this.#host.workOf?.(running.checkpoint.turnId) : undefined;
    // Taken before the turn settles, which can settle an erase: a thread erased meanwhile keeps no record of the turn that answered its messages.
    const forgotten = this.#works?.forgotten(this.#thread);
    await this.#settle(running.checkpoint, end, running.gaveWay);
    // A turn that committed its answer: a read it let go of that is still running, or ends later, is kept for the chat's next turn and starts none of its own.
    if (result.answered && result.messages > 0 && notice === undefined && !requeued) {
      this.#answered.add(running.checkpoint.turnId);
      if (this.#answered.size > MOVED_KEPT) {
        this.#answered = new Set([...this.#answered].slice(-MOVED_KEPT / 2));
      }
      this.#late.quiet(running.checkpoint.turnId);
    }
    // The plans the intake call made for the messages this turn took are no longer needed: the turn that took them is over.
    // Not the plans of messages that went back on the queue: the next turn that takes them finds the plan and does not run it again.
    await this.#clearIntake(new Set([...running.read].filter((seq) => !put?.includes(seq)))).catch((error: unknown) => this.#host.failed?.(error));
    await this.#keepWork(running, read, forgotten);
    await this.#ledgerSettled(running, putQuestions(result, notice, requeued));
    // A turn that failed before taking any message would fail the same way on the same messages, so those wait for the next message instead,
    // and a broken model or catalogue can't spin. Those put back on the queue are held the same way (`#unheld`): only a message the turn never
    // took, or one that came since, starts the next.
    if (requeued) {
      return (await this.#waiting()).some((waiting) => isMessage(waiting.seq));
    }
    return result.outcome !== "failed" || running.taken > 0;
  }

  /** The turn's run stays saved and the drive takes it up again: the slice ended. */
  #carryOnNext(): void {
    this.#running = undefined;
    this.#handed.clear();
    this.#arm(this.#host.now(), true);
  }

  /** The run yielded its slice: the drive carries the turn on in the next, unless the person stopped it as the run returned (`stopAsked`). */
  async #yielded(running: Running): Promise<boolean> {
    if (running.stopAsked === true) {
      return await this.#stopWhereSaved();
    }
    this.#carryOnNext();
    return false;
  }

  /**
   * A turn the person stopped as its run returned (`stopAsked`), to yield its slice or to move: its saved run is stopped where it is, and the drive, going on, ends it at
   * once as it ends a turn a restart cut off (`#stopSaved`).
   */
  async #stopWhereSaved(): Promise<boolean> {
    await this.#stopSaved();
    this.#running = undefined;
    this.#handed.clear();
    return true;
  }

  /** Lab: whether the turn running now has the intake's `links` (`SyloContext.linksWanted`). */
  linksWanted(turnId: string): boolean {
    return this.#running?.checkpoint.turnId === turnId && this.#running.checkpoint.links === true;
  }

  /**
   * A model that failed before the turn wrote a word, for a reason that may pass, is asked once more, afresh, with the same messages; the
   * person hears nothing of it. When that fails too and the turn ran no commands, the messages go back on the queue, held until the person's next
   * message, and the notice says so (once: nothing restarts a turn on them before that). A turn that ran commands is not put back, since the
   * next turn would do them again: its messages stay taken, and the notice says some of it may be done. Otherwise the notice stands.
   */
  async #unanswered(
    running: Running,
    result: AgentRunResult,
    notice: Notice | undefined,
  ): Promise<"retried" | { readonly notice: Notice | undefined; readonly requeued: boolean; readonly put?: readonly number[] }> {
    const partway = await this.#cappedPartway(running, result, notice);
    if (partway !== undefined) {
      return { notice: partway, requeued: false };
    }
    const passing = result.outcome === "failed" && notice !== undefined && PASSING.includes(notice) && result.messages === 0;
    if (!passing || this.#host.queue.requeue === undefined) {
      return this.#kept(await this.#putBack(running, result), notice);
    }
    if (running.checkpoint.retried !== true && (await this.#retry(running))) {
      this.#host.retried?.({ notice, steps: result.steps, toolCalls: result.toolCalls, ...(result.failure === undefined ? {} : { failure: result.failure }) });
      return "retried";
    }
    // The person stopped the turn as its failed call ended: it is not asked again, and ends as a stopped turn does, with nothing more said and their messages
    // taken. A task's result it took goes back to be told, as for any turn that failed before it told anything.
    if (running.stopAsked === true) {
      return this.#kept(await this.#putBack(running, result), undefined);
    }
    // The intake plan's commands are not the run's tool calls, but they changed things all the same: a plan that ran counts as done.
    if (await this.#didSomething(running, result)) {
      // Whatever the model's trouble, the notice says some of it was done (a "try again" would ask for it twice). A document the turn wrote is
      // said by the notice itself (`noticeEnd`), which this one would hide. Commands that only read leave nothing to repeat: they do not count.
      return { notice: notice === "lost_thread" && result.wrote === true ? notice : "partway", requeued: false };
    }
    const back = await this.#putBack(running, result);
    const seqs = [...running.read].filter(isMessage);
    if (seqs.length === 0) {
      return this.#kept(back, notice);
    }
    // Held first: a restart between the two would otherwise leave them queued and free.
    await this.#hold(seqs);
    await this.#host.queue.requeue(seqs);
    // The model's own trouble is said as it is (rule 926); a failure with no kind says plainly that the message waits.
    return { notice: notice === "lost_thread" ? "unanswered" : notice, requeued: true, put: seqs };
  }

  /**
   * The notice of a turn that put none of the person's messages back. It stands, except that a turn which told a task's result and failed holds
   * that result for the next turn (`back`): the person sent nothing to send again, so "lost my train of thought" would ask for what they never wrote.
   */
  #kept(back: boolean, notice: Notice | undefined): { readonly notice: Notice | undefined; readonly requeued: boolean } {
    return back ? { notice: notice === "lost_thread" ? undefined : notice, requeued: true } : { notice, requeued: false };
  }

  /**
   * A turn that failed before it told or did anything puts the task results it took back in their inbox, to be told by the next turn: unlike the
   * person's messages, a result can't be sent again, and the task is over. Not when a command ran and succeeded, since the model may have acted on
   * what it read. True when any went back.
   */
  async #putBack(running: Running, result: AgentRunResult): Promise<boolean> {
    const inbox = this.#host.outcomes;
    const ids = [...running.read].filter(isOutcome).map((seq) => seq - OUTCOME_SEQ);
    if (inbox?.restore === undefined || ids.length === 0 || result.outcome !== "failed" || result.messages > 0 || running.checkpoint.reaction !== undefined) {
      return false;
    }
    if (result.toolCalls > 0 && (await this.#acted(running))) {
      return false;
    }
    return (await inbox.restore(ids)).length > 0;
  }

  /** Puts the task results among `seqs` back in their inbox, and gives the seqs that went back. */
  async #putBackTaken(seqs: readonly number[]): Promise<ReadonlySet<number>> {
    const inbox = this.#host.outcomes;
    const ids = seqs.filter(isOutcome).map((seq) => seq - OUTCOME_SEQ);
    if (inbox?.restore === undefined || ids.length === 0) {
      return new Set();
    }
    return new Set((await inbox.restore(ids)).map((id) => OUTCOME_SEQ + id));
  }

  /**
   * The notice of a turn that met the day's or the week's cap after it did something: "I can't take that on" would say the opposite of what happened.
   * Router words stand as written. Undefined for any other turn.
   */
  async #cappedPartway(running: Running, result: AgentRunResult, notice: Notice | undefined): Promise<Notice | undefined> {
    if ((notice !== "day_limit" && notice !== "sparks_out") || !(await this.#didSomething(running, result))) {
      return undefined;
    }
    return notice === "day_limit" ? "day_limit_partway" : "sparks_out_partway";
  }

  /** Whether the turn changed anything before it failed: the intake plan ran, or a command that is not a read succeeded. */
  async #didSomething(running: Running, result: AgentRunResult): Promise<boolean> {
    return (await this.#intakeDid(running)) || (result.toolCalls > 0 && (await this.#acted(running)));
  }

  /** Whether a command of the turn did something and succeeded, by its saved run; true when that cannot be read, since it may have. */
  async #acted(running: Running): Promise<boolean> {
    const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
    const saved = stored === undefined ? undefined : decodeCheckpoint(stored);
    return saved?.turnId !== running.checkpoint.turnId || saved.run === undefined || actedIn(saved.run.messages);
  }

  /**
   * Keeps a turn that failed on the model before it wrote anything, to be carried on afresh by the drive: its saved run without the failed
   * reply, marked as tried again so it is tried once. False when there is no saved run to carry on, or it wrote something after all.
   */
  async #retry(running: Running): Promise<boolean> {
    const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
    const saved = stored === undefined ? undefined : decodeCheckpoint(stored);
    const run = saved?.run;
    if (
      saved === undefined ||
      saved.turnId !== running.checkpoint.turnId ||
      saved.end !== undefined ||
      run === undefined ||
      run.committed > 0 ||
      run.partial.length > 0
    ) {
      return false;
    }
    const tail = run.messages.at(-1);
    const failedReply = tail?.role === "assistant" && !tail.content.some((part) => part.type === "toolCall");
    const messages = failedReply ? run.messages.slice(0, -1) : run.messages;
    // A stop the person pressed since the call failed (`stopAsked`) holds: the turn is not tried again. Asked again after the save too, which a stop may have landed during:
    // the turn then ends where it is, and its end replaces the save.
    if (messages.length === 0 || running.stopAsked === true) {
      return false;
    }
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...saved, retried: true, run: { ...run, failed: false, messages } }));
    if (running.stopAsked === true) {
      return false;
    }
    this.#running = undefined;
    this.#handed.clear();
    return true;
  }

  /** The words of a notice in the person's language (lab only: the setting is given in no other mode), else the English text. */
  #noticeText(notice: Notice, wrote: boolean): string {
    const words = noticeWordsFor(this.#host.settings?.()?.language);
    if (wrote) {
      return words?.writtenUp ?? WRITTEN_UP_TEXT;
    }
    return words?.turn[notice] ?? NOTICES[notice];
  }

  /**
   * Ends a turn: its end is written first, then what it says, then the checkpoint goes. A restart anywhere in between comes back here, and says
   * the line once: it's committed under the id the end chose. Presence leaves `thinking` only after your Sylo's last word. A reaction turn
   * that asked to hand on leaves the next turn's checkpoint in place of its own, in one write, so a restart loses neither or both.
   */
  async #settle(checkpoint: TurnCheckpoint, end: TurnEnd, gaveWay = false): Promise<void> {
    const { run: _run, ...kept } = checkpoint;
    const { turnId, startedAt } = checkpoint;
    // A lead no message carried (the turn wrote nothing after it) is the reply: it is committed alone, under an id the end keeps so a restart says it once.
    const leadId = this.#leadIdOf(checkpoint, end);
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...kept, end: leadId === undefined ? end : { ...end, leadId } }));
    if (checkpoint.lead !== undefined && leadId !== undefined && !gaveWay) {
      await this.#say(checkpoint.lead, leadId, turnId).catch((error: unknown) => this.#host.failed?.(error));
    }
    if (end.notice !== undefined && end.noticeId !== undefined) {
      await this.#say(this.#noticeText(end.notice, end.wrote === true), end.noticeId, turnId).catch((error: unknown) => this.#host.failed?.(error));
    }
    const next = this.#handedOnFrom(checkpoint, end);
    if (next === undefined) {
      await this.#host.checkpoints.delete(FRONT_TURN_KEY);
    } else {
      await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(next));
    }
    this.#running = undefined;
    this.#turnTool = undefined;
    this.#handed.clear();
    this.#host.turning(false);
    if (checkpoint.greeting === true) {
      this.#host.greeting?.ended(greetingEnd(end.result, gaveWay));
    }
    const waitedMs = this.#waited.get(turnId);
    this.#waited.delete(turnId);
    const report: TurnReport = {
      ...end.result,
      started: startOf(checkpoint),
      taken: end.taken,
      durationMs: this.#host.now() - startedAt,
      ...(waitedMs === undefined ? {} : { waitedMs }),
      notice: end.notice,
    };
    const traced = this.#traceState?.turnId === turnId ? this.#traceState.state : checkpoint.run;
    this.#traceState = undefined;
    this.#host.traced?.(turnId, traced?.messages ?? []);
    this.#host.ended?.(report, turnId);
  }

  /** The id a turn's unsent lead is committed under: the one its end already kept, or a new one; none when no lead is owed. */
  #leadIdOf(checkpoint: TurnCheckpoint, end: TurnEnd): string | undefined {
    return checkpoint.lead === undefined ? undefined : (end.leadId ?? this.#host.newId());
  }

  /** The turn a reaction turn that ended hands on to, not yet begun; undefined when it asked for none, or was stopped or failed. */
  #handedOnFrom(checkpoint: TurnCheckpoint, end: TurnEnd): TurnCheckpoint | undefined {
    const seq = checkpoint.input.map(reactedSeq).findLast((reacted) => reacted !== undefined);
    const { offer } = checkpoint;
    const asked = checkpoint.reaction !== undefined && checkpoint.handOff === true;
    if (!asked || offer === undefined || seq === undefined || !HANDS_ON_AFTER.includes(end.result.outcome)) {
      return undefined;
    }
    return {
      turnId: this.#host.newId(),
      startedAt: this.#host.now(),
      historyTo: checkpoint.historyTo,
      input: [HAND_ON_SEQ + seq],
      stalls: 0,
      handedOn: handOnNote(offer),
      ...(checkpoint.store === true ? { store: true } : {}),
    };
  }

  /**
   * A turn that can't be carried on: its checkpoint is unreadable, or resuming it keeps failing. It ends as a failed turn says it did, with why it was given up as its code,
   * and says its notice unless it had already answered: a reply it committed stands, and a second line would ask for what it did.
   */
  async #abandon(checkpoint: TurnCheckpoint | undefined): Promise<void> {
    const run = checkpoint?.run;
    const replies = repliesOf(run);
    const replied = committedReply(replies);
    const result: AgentRunResult = {
      outcome: "failed",
      steps: run?.steps ?? 0,
      toolCalls: run?.toolCalls ?? 0,
      messages: run?.committed ?? 0,
      ...replies,
      answered: replied,
      usage: run?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
      failure: this.#givenUpFor(checkpoint),
    };
    // A message turn a reset cut off before its first step, given up, takes the messages it began with: left queued, they would only start it again.
    const taken = run?.taken ?? (this.#countsStarts(checkpoint) ? checkpoint.input : []);
    // A task's result the turn took goes back for the next turn to tell, when nothing was told or done: the person never sent it, so can't send it
    // again. A turn that had none of the person's messages then has nothing to ask them for, and ends silent.
    // A message turn a reset cut off before its first step told and did nothing either: the results it began with go back the same way.
    const nothingDone = run === undefined ? this.#countsStarts(checkpoint) : run.committed === 0 && run.toolCalls === 0;
    const back: ReadonlySet<number> =
      checkpoint !== undefined && checkpoint.reaction === undefined && nothingDone ? await this.#putBackTaken(taken) : new Set();
    // A reaction turn that can't be carried on ends as silently as one that chose to say nothing, and so does a greeting (rule 218).
    const silent =
      replied ||
      checkpoint?.reaction !== undefined ||
      checkpoint?.greeting === true ||
      (checkpoint !== undefined && isFollowUp(checkpoint)) ||
      (back.size > 0 && !taken.some(isMessage));
    const end: TurnEnd = { result, taken: taken.length, ...(silent ? {} : { notice: "lost_thread", noticeId: this.#host.newId() }) };
    // The notice asks the person to send them again, so they don't start another turn that could fail the same way.
    await this.#consume(taken.filter((seq) => !back.has(seq)));
    await this.#clearIntake(new Set(taken.filter((seq) => !back.has(seq)))).catch((error: unknown) => this.#host.failed?.(error));
    const now = this.#host.now();
    await this.#settle(checkpoint ?? { turnId: this.#host.newId(), startedAt: now, historyTo: 0, input: [], stalls: 0 }, end);
  }

  /** Why a turn is given up (`#abandon`), as its end's code: its checkpoint unreadable, its alarms failing, its restarts without a step, or cut off before it began with its messages gone. */
  #givenUpFor(checkpoint: TurnCheckpoint | undefined): RunFailure {
    if (checkpoint === undefined) {
      return "given_up:unreadable";
    }
    if ((checkpoint.failures ?? 0) >= this.#maxRetries) {
      return "given_up:failures";
    }
    return checkpoint.stalls >= this.#maxStalls ? "given_up:stalls" : "given_up:cut_off";
  }

  async #stopSaved(): Promise<void> {
    const stored = await this.#host.checkpoints.get(FRONT_TURN_KEY);
    const checkpoint = stored === undefined ? undefined : decodeCheckpoint(stored);
    // A follow-up that has not begun is stopped by not beginning.
    if (checkpoint !== undefined && checkpoint.run === undefined && checkpoint.end === undefined && isFollowUp(checkpoint)) {
      await this.#host.checkpoints.delete(FRONT_TURN_KEY);
      return;
    }
    if (checkpoint?.run === undefined || checkpoint.end !== undefined) {
      return;
    }
    await this.#host.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint({ ...checkpoint, run: { ...checkpoint.run, stopped: true } }));
    this.#arm(this.#host.now());
  }

  async #say(text: string, messageId: string, turnId: string): Promise<void> {
    this.#host.send(this.#threaded({ type: "delta", messageId, text, turn: turnId }));
    await this.#commit({ from: "sylo", messageId, text }, turnId);
  }

  /**
   * The host does not start turns now (`cause`: only a task's key is held, or a move is under way): each chat with a message of the person's waiting
   * is told so, once for the wait, and the host hears it (`starved`). Returns at once. Nothing is started or armed here: the host's gate still decides.
   */
  declined(cause: "away" | "move"): void {
    this.#exclusively(async () => {
      const pending = (await this.#waiting()).filter((each) => isMessage(each.seq) && !this.#handed.has(each.seq));
      if (pending.length === 0) {
        return;
      }
      const told = await this.#tellWaiting(pending, this.#host.now(), WAITING_LINES[cause], 0);
      if (told.said) {
        this.#report(cause, pending, "none");
      }
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * Says `line` in each chat among `waiting` whose oldest message has waited `afterMs` and has not been told it waits: the chat is recorded as told
   * first and spoken to after, so a restart between loses one line and never doubles it. A chat is told again only when it has a message newer than
   * every one the line covered, after a turn of that chat took those. `said`: whether any line went out; `next`: when a chat not yet due will be.
   */
  async #tellWaiting(
    waiting: readonly TurnInput[],
    now: number,
    line: string,
    afterMs: number,
  ): Promise<{ readonly said: boolean; readonly next: number | undefined }> {
    const told = await this.#waitTolds();
    const chats = new Map<string | undefined, TurnInput[]>();
    for (const input of waiting) {
      chats.set(input.thread, [...(chats.get(input.thread) ?? []), input]);
    }
    const due: { readonly thread: string | undefined; readonly newest: number }[] = [];
    let next: number | undefined;
    for (const [thread, inputs] of chats) {
      const known = told.get(thread ?? "");
      if (known !== undefined && inputs.some((input) => input.seq <= known)) {
        continue;
      }
      const at = Math.min(...inputs.map((input) => input.at)) + afterMs;
      if (at > now) {
        next = Math.min(next ?? at, at);
      } else {
        due.push({ thread, newest: Math.max(...inputs.map((input) => input.seq)) });
      }
    }
    if (due.length === 0) {
      return { said: false, next };
    }
    for (const each of due) {
      const chat = each.thread ?? "";
      told.set(chat, each.newest);
      this.#waitLineAt.set(chat, now);
    }
    await this.#saveTold(told);
    for (const each of due) {
      await this.#sayWaiting(each.thread, line).catch((error: unknown) => this.#host.failed?.(error));
    }
    return { said: true, next };
  }

  async #waitTolds(): Promise<Map<string, number>> {
    if (this.#waitTold === "unread") {
      const stored = await this.#host.checkpoints.get(WAIT_TOLD_KEY);
      this.#waitTold = stored === undefined ? new Map() : readTold(stored);
    }
    return this.#waitTold;
  }

  async #saveTold(told: ReadonlyMap<string, number>): Promise<void> {
    if (told.size === 0) {
      await this.#host.checkpoints.delete(WAIT_TOLD_KEY);
      return;
    }
    await this.#host.checkpoints.put(WAIT_TOLD_KEY, new TextEncoder().encode(JSON.stringify(Object.fromEntries(told))));
  }

  /** A turn of `thread` starts and takes what waited there: the chat is told again if a message of it waits on something later. */
  async #untell(thread: string | undefined): Promise<void> {
    const told = await this.#waitTolds();
    if (told.delete(thread ?? "")) {
      await this.#saveTold(told);
    }
  }

  /**
   * One line of your Sylo's in `thread` (the main chat when absent) outside any turn: it names none, so it is no reply, marks nothing as read from
   * outside, and no model call carried it. The message it is about stays Delivered.
   */
  #sayWaiting(thread: string | undefined, text: string): Promise<void> {
    const host = this.#host;
    const messageId = host.newId();
    return host.serialize(
      async () => {
        const stored = await host.transcript.commit({ from: "sylo", messageId, text, ...(thread === undefined ? {} : { thread }) }, host.now());
        host.send({ type: "message", ...stored.message });
      },
      { aheadAfterMs: REPLY_AHEAD_MS },
    );
  }

  /**
   * Commits one of the turn `turnId`'s messages and sends it, naming the turn as its deltas did (the client protocol, rule 172). The name
   * rides on the frame alone: the transcript keeps none, and the host keeps what a replay needs of it.
   */
  #commit(
    message: SyloMessage,
    turnId: string,
    wrote?: number[],
    opens?: number,
    ask?: { readonly answers: readonly number[]; readonly kind: "first" | "answer"; readonly landed?: () => void },
  ): Promise<void> {
    const host = this.#host;
    return host.serialize(
      async () => {
        // The one gate: a message about a person's message goes out only from the actor that owns it, and a message has one first line (`ask-ledger.ts`).
        const speech = {
          answers: ask?.answers ?? this.#answersFor(turnId),
          by: { turn: turnId },
          kind: ask?.kind ?? "answer",
          messageId: message.messageId,
        } as const;
        const stored = await this.#asks.commit(speech, () =>
          // Threading copies the message and the copy loses the mark of code's own words (`codeAuthored`): put it back for the store's commit.
          host.transcript.commit(isCodeAuthored(message) ? codeAuthored(this.#threaded(message)) : this.#threaded(message), host.now()),
        );
        if (stored === undefined) {
          return;
        }
        host.replied?.(turnId, stored.message.seq, stored.message.thread);
        if (wrote !== undefined) {
          wrote.push(stored.message.seq);
        } else if (this.#running?.checkpoint.turnId === turnId) {
          this.#running.wrote.push(stored.message.seq);
        }
        host.offered?.(turnId, stored.message, host.limited?.(turnId) !== false);
        host.send({ type: "message", ...stored.message, turn: turnId });
        this.#wrote(turnId, stored.message.messageId, opens);
        ask?.landed?.();
      },
      { aheadAfterMs: REPLY_AHEAD_MS },
    );
  }

  /** The person's messages the turn `turnId` answers while it runs here: none for any other turn, a reaction's and a greeting's included, which are about no ask. */
  #answersFor(turnId: string): readonly number[] {
    const running = this.#running;
    return running?.checkpoint.turnId === turnId ? askedOf(running.checkpoint, running.read) : [];
  }

  /**
   * Notes that the turn `turnId` committed the message `messageId` in the thread it answers in. `opens`, the newest seq of the person's messages a first line
   * answers, makes it the message that opens the reply to them. Any other message opens it only when no message of this turn has since the person's newest
   * message the turn has read or is taking in (`openerOf`).
   */
  #wrote(turnId: string, messageId: string, opens?: number): void {
    const held = this.#opener;
    if (opens !== undefined) {
      this.#opener = { turnId, upTo: opens, messageId };
      return;
    }
    const newest = this.#newestAsk(turnId);
    if (held?.turnId !== turnId || held.upTo < newest) {
      this.#opener = { turnId, upTo: newest, messageId };
    } else if (held.messageId === undefined) {
      held.messageId = messageId;
    }
  }

  /** The seq of the person's newest message the turn `turnId` has read or been given; 0 when it is not the turn running here or answers none. */
  #newestAsk(turnId: string): number {
    return this.#running?.checkpoint.turnId === turnId ? (this.answering() ?? 0) : 0;
  }

  /**
   * The id of the message that opened the reply the turn `turnId` is writing in `thread`, for a task it starts now to be drawn in (client protocol, rule 172,
   * capability `reply_opener`): the first message this turn committed since the person's newest message it has read or is taking in, whether its first line
   * (intake) or its own words. None until the turn has written since then, so a task started before any words is a row of its own, never a guess.
   */
  openerOf(turnId: string, thread: string | undefined): string | undefined {
    const held = this.#opener;
    if (held?.turnId !== turnId || held.messageId === undefined || thread !== this.#thread) {
      return undefined;
    }
    return held.upTo >= this.#newestAsk(turnId) ? held.messageId : undefined;
  }

  /** Shows the person a command the turn runs, if it's one they'd recognize, and then how it went (the client protocol, rules 57 to 60). */
  #step(turnId: string | undefined, command: string, app?: StepWords): ((ok: boolean, answer?: string, code?: string) => void) | undefined {
    // the words made for the commands a person would recognize first; a Hub app's tool the person added is a step too ("Using Meeting notes")
    const words = stepFor(command, "turn", () => this.#host.computerFor?.(turnId) ?? "Mac") ?? app;
    if (words === undefined) {
      return undefined;
    }
    const step = { type: "step", stepId: this.#host.newId(), ...words } as const;
    // A fact code proposes on its own (`#keepStated`) shows no label at all, kept or refused: it is a memory message, so the note frame and the reply are the whole trace.
    if (this.#quietKeep) {
      return () => undefined;
    }
    // A repeat of a fact code kept shows only when it is kept: one a check refuses is nothing the person asked for.
    if (turnId !== undefined && turnId === this.#keptFacts?.turnId && repeatsKept(command, this.#keptFacts.folds)) {
      return (ok) => {
        if (ok) {
          this.#host.send(this.#threaded({ ...step, state: "running" }));
          this.#host.send(this.#threaded({ ...step, state: "done" }));
        }
      };
    }
    this.#host.send(this.#threaded({ ...step, state: "running" }));
    return (ok, _answer, code) =>
      this.#host.send(
        this.#threaded(ok || code === undefined || !STEP_CODE.test(code) ? { ...step, state: ok ? "done" : "failed" } : { ...step, state: "failed", code }),
      );
  }

  /**
   * What the turn is doing, in its own words: a model response's words that are not the answer (`ReplyWriter.end`), or the line a turn that shows nothing says
   * to the person. One `other` step, `running` now and `done` when the returned function is called, which is when the response's commands end or the turn
   * shows anything else. Live only: never stored, never replayed, never logged, so it is not a message and no reply to the person. None for a turn that gave
   * way, a quiet one (it shows nothing until it says a word), or words that are no label.
   */
  #progress(turn: Turn, label: string): (() => void) | undefined {
    if (turn.gaveWay || turn.quiet || label === "" || label.length > PROGRESS_LABEL_MAX) {
      return undefined;
    }
    turn.progressEnd?.();
    const end = this.#stepOf(label, () => {
      if (turn.progressEnd === end) {
        turn.progressEnd = undefined;
      }
    });
    turn.progressEnd = end;
    return end;
  }

  /** One live `other` step, running now and done when the returned function is called (once); `ended` is told first. Never stored. */
  #stepOf(label: string, ended?: () => void): (() => void) | undefined {
    if (label === "" || label.length > PROGRESS_LABEL_MAX) {
      return undefined;
    }
    const step = { type: "step", stepId: this.#host.newId(), kind: "other", label } as const;
    this.#host.send(this.#threaded({ ...step, state: "running" }));
    let done = false;
    return () => {
      ended?.();
      if (!done) {
        done = true;
        this.#host.send(this.#threaded({ ...step, state: "done" }));
      }
    };
  }

  /** `value` in the thread the turn answers in, if that's a side thread. */
  #threaded<T extends object>(value: T): T & { readonly thread?: string } {
    return this.#thread === undefined ? value : { ...value, thread: this.#thread };
  }

  /**
   * The thread of the newest of the person's messages among `seqs`: where a turn that took them answers, after a restart. With none of
   * theirs, the thread of the message whose reaction the turn answers, the latest of them.
   */
  async #threadOf(seqs: readonly number[]): Promise<string | undefined> {
    const newest = Math.max(0, ...seqs.filter(isMessage));
    const reacted = seqs.map(reactedSeq).findLast((each) => each !== undefined);
    const followed = seqs.map(followedSeq).findLast((each) => each !== undefined);
    const seq = newest > 0 ? newest : (reacted ?? followed ?? 0);
    if (seq === 0) {
      return undefined;
    }
    const latestSeq = await this.#host.transcript.latestSeq();
    const [message] = await this.#host.transcript.latest(seq - 1, Math.max(1, latestSeq - seq + 1));
    return message?.seq === seq && (message.from === "person" || newest === 0) ? message.thread : undefined;
  }

  /**
   * A delta of the turn's reply, with the quote `sylo chat reply` asked for and the lead `sylo about show --tell` asked for before it when it starts a new
   * message (rules 261 and 78): they go out with the message's first words, so no device shows them alone, and leave the checkpoint, so no other message
   * carries them.
   */
  #quoted(turn: Turn, frame: DeltaFrame): DeltaFrame {
    // A reply taken back (a delta that replaces) shows nothing: the message starts again with its next delta, quote and lead included (`ReplyWriter.takeBack`).
    if (frame.replace === true) {
      turn.lastSent = undefined;
      return frame;
    }
    const starts = frame.messageId !== turn.lastSent;
    turn.lastSent = frame.messageId;
    this.#toldFirst(turn.checkpoint.turnId, "reply");
    const reused = turn.quoting?.messageId === frame.messageId ? turn.quoting : undefined;
    const opening = starts ? (reused ?? this.#takeOpening(turn, frame.messageId)) : undefined;
    return opening === undefined ? frame : { ...frame, text: `${openingText(opening)}${frame.text}` };
  }

  /** What the message `messageId` opens with: what its deltas carried, or, for a message that streamed none, the lead the checkpoint still holds. */
  #openingOf(turn: Turn, messageId: string): Opening | undefined {
    if (turn.quoting?.messageId === messageId) {
      return turn.quoting;
    }
    return turn.checkpoint.lead === undefined ? undefined : this.#takeOpening(turn, messageId);
  }

  /** Takes the quote and the lead the checkpoint holds for the message `messageId`, which carries them from here; undefined when it holds neither. */
  #takeOpening(turn: Turn, messageId: string): Opening | undefined {
    const { replyTo: quote, lead, ...rest } = turn.checkpoint;
    if (quote === undefined && lead === undefined) {
      return undefined;
    }
    turn.checkpoint = rest;
    turn.quoting = { messageId, ...(quote === undefined ? {} : { quote }), ...(lead === undefined ? {} : { lead }) };
    return turn.quoting;
  }

  /**
   * The one boundary that keeps a chat from sitting silent: a turn the person's own words started that has shown nothing of itself `TURN_SILENCE_MS` after
   * its oldest message arrived (or after the chat was last told it waits) says `STILL_LINE` itself, whatever its model is doing. The model's call is the thing
   * that blocks, so this is a timer and not a check between steps. A resumed or retried turn counts from the same messages, and a line said for them is not said again.
   */
  #watchSilence(running: Running, from: { readonly input: readonly TurnInput[] } | { readonly resume: RunState }): void {
    const { checkpoint } = running;
    const taking = "input" in from ? from.input : undefined;
    if (!waitsOnPerson(checkpoint) || running.quiet || running.sent) {
      return;
    }
    // A resumed turn's messages were taken before, so it counts from when it began; a fresh one from when its oldest message arrived.
    const arrivals = (taking ?? []).filter((input) => isMessage(input.seq)).map((input) => input.at);
    const arrived = arrivals.length === 0 ? checkpoint.startedAt : Math.min(...arrivals);
    const said = this.#waitLineAt.get(this.#thread ?? "");
    const since = said !== undefined && said >= arrived ? said : arrived;
    const wait = Math.max(0, since + (this.#message.silenceMs ?? TURN_SILENCE_MS) - this.#host.now());
    const set = this.#host.setTimer?.bind(this.#host) ?? ((run: () => void, ms: number): unknown => setTimeout(run, ms));
    this.#unwatchSilence();
    this.#silence = set(() => {
      this.#silence = undefined;
      this.#breakSilence(running).catch((error: unknown) => this.#host.failed?.(error));
    }, wait);
  }

  /**
   * Lab (`MessageTurnWay.firstLineMs`): a message whose plan leaves every item to the turn's own reply is met with code's first line (`#answerLine`; none in a language it has
   * no line for), never the plan's, whose call had none of the turn's commands. At `firstLineMs` from the message's arrival, if the turn has committed or streamed nothing
   * (`turn.sent`), code shows it as the turn's step, once: a passing status, never a message, so it goes when the answer lands and only the
   * answer stays in the transcript. The turn is not `acked` and its reply is cut of nothing (`acks`); the silence guard does not say its line over it (`floorShown`). A reply that
   * started sooner shows no line. A plan that names work, holds an act or a keep, or was a board answer has its own line already.
   */
  #holdFloor(turn: Turn, planned: IntakeRead | undefined, intaken: IntakeTaken | undefined): void {
    const ms = this.#message.firstLineMs;
    const clock = this.#lineClock;
    const plan = planned?.plan;
    if (ms === undefined || clock === undefined || clock.turnId !== turn.checkpoint.turnId || clock.told || plan === undefined || intaken?.acked === true) {
      return;
    }
    if (
      namesWork(plan, true, true) ||
      plan.items.some((item) => item.act !== undefined || item.keep !== undefined || item.own === true || item.about !== undefined)
    ) {
      return;
    }
    const line = this.#answerLine();
    if (line === "") {
      return;
    }
    const set = this.#host.setTimer?.bind(this.#host) ?? ((run: () => void, wait: number): unknown => setTimeout(run, wait));
    this.#unholdFloor();
    this.#floor = set(
      () => {
        this.#floor = undefined;
        if (turn.sent || turn.acked || turn.gaveWay || this.#running?.checkpoint.turnId !== turn.checkpoint.turnId || this.#lineClock?.told === true) {
          return;
        }
        // The step path the silence guard's line takes (`#breakSilence`): live only, ended by the reply's first delta or message, never stored.
        if (this.#progress(turn, line) === undefined) {
          return;
        }
        turn.floorShown = true;
        this.#toldFirst(turn.checkpoint.turnId, "ack");
      },
      Math.max(0, clock.arrived + ms - this.#host.now()),
    );
  }

  #unholdFloor(): void {
    if (this.#floor === undefined) {
      return;
    }
    const clear = this.#host.clearTimer?.bind(this.#host) ?? ((handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>));
    clear(this.#floor);
    this.#floor = undefined;
  }

  #unwatchSilence(): void {
    if (this.#silence === undefined) {
      return;
    }
    const clear = this.#host.clearTimer?.bind(this.#host) ?? ((handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>));
    clear(this.#silence);
    this.#silence = undefined;
  }

  /** Whether the turn can still be the one that speaks: it is the running turn, has sent nothing, has not given way and shows no held first line (`#holdFloor`). */
  #silent(running: Running): boolean {
    return this.#running === running && !running.sent && !running.gaveWay && running.floorShown !== true;
  }

  async #breakSilence(running: Running): Promise<void> {
    const line = stillLine(this.#host.settings?.()?.language);
    if (line === "" || !this.#silent(running)) {
      return;
    }
    const answered = running.checkpoint.input.filter(isMessage);
    const known = await this.#stillTold();
    // Recorded as told first and spoken after, as `#tellWaiting` does: a restart between loses the line and never doubles it.
    if (!this.#silent(running) || (known !== undefined && answered.every((seq) => seq <= known))) {
      return;
    }
    await this.#host.checkpoints.put(STILL_TOLD_KEY, new TextEncoder().encode(String(Math.max(...answered))));
    if (!this.#silent(running)) {
      return;
    }
    // A line shown while the turn works, never a message: it does not stay in the transcript, and a reload shows none.
    this.#progress(running, line);
    this.#toldFirst(running.checkpoint.turnId, "still");
  }

  async #stillTold(): Promise<number | undefined> {
    const stored = await this.#host.checkpoints.get(STILL_TOLD_KEY);
    const seq = stored === undefined ? Number.NaN : Number(new TextDecoder().decode(stored));
    return Number.isFinite(seq) ? seq : undefined;
  }

  /**
   * Lab: what a message turn's reply says when the one reply boundary left it with no words (`ReplyTarget.emptied`): code's line, so the person's own message
   * is never left unanswered. Only a turn that answers a message of theirs and told them nothing before, never a follow-up, a reaction or a greeting.
   */
  #emptiedLine(turn: Turn, afterCut: boolean): string | undefined {
    const checkpoint = turn.checkpoint;
    if (turn.standingFloor !== undefined && !turn.instructed) {
      return turn.standingFloor;
    }
    if (afterCut) {
      return undefined;
    }
    return waitsOnPerson(checkpoint) && !turn.acked && checkpoint.lead === undefined
      ? (noticeWordsFor(this.#host.settings?.()?.language)?.noAnswer ?? NO_ANSWER_LINE)
      : undefined;
  }

  /**
   * Lab: a card turn's message as the person reads it (`#cardTurn`). Code's Wallet line goes once in a turn, under the first message that holds it whole within a frame
   * (`MAX_TEXT`, its opening included): one the line would take past a frame keeps its words, and the next message carries it, or it goes as a message of its own as the turn
   * ends (`#owedWallet`). Every message is still read for a false claim that the card was kept, which is the fixed line (`withoutCardClaim`). Any other turn's message is as written.
   */
  async #walletChecked(turn: Turn, text: string, opening: Opening | undefined): Promise<string> {
    const kind = await this.#cardTurn(turn.checkpoint.turnId);
    if (kind === undefined) {
      return text;
    }
    const tells = (said: string): boolean => {
      const shown = opening === undefined ? said : withOpening(opening, said);
      return shown.length <= MAX_TEXT && tellsCardLine(shown, kind);
    };
    // Both flags are the turn's checkpoint's (`TurnCheckpoint.walletTold`, `walletOwed`), kept with the run's next save: a turn carried on in a later slice or after a restart reads them.
    if (!toldLine(turn.checkpoint, kind)) {
      const lined = withWalletLine(text, kind);
      if (tells(lined)) {
        turn.checkpoint = walletTold(turn.checkpoint, kind);
        return lined;
      }
      turn.checkpoint = { ...turn.checkpoint, walletOwed: true };
    }
    const checked = withoutCardClaim(text, kind);
    if (checked !== text && tellsCardLine(checked, kind)) {
      turn.checkpoint = walletTold(turn.checkpoint, kind);
    }
    return checked;
  }

  /** Lab: the Wallet line no message of the card turn could hold within a frame (`#walletChecked`), said as a message of its own before the turn ends or moves to a task. */
  async #owedWallet(running: Running): Promise<void> {
    if (running.checkpoint.walletOwed !== true || running.gaveWay) {
      return;
    }
    const kind = (await this.#cardTurn(running.checkpoint.turnId).catch(() => undefined)) ?? "card";
    if (toldLine(running.checkpoint, kind)) {
      return;
    }
    running.checkpoint = walletTold(running.checkpoint, kind);
    await this.#say(cardTurnLine(kind), this.#host.newId(), running.checkpoint.turnId).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * Where a turn's replies go, each delta and message naming the turn (rule 172). A quiet turn's first word is what makes it show (rule
   * 128): presence follows just before that word does.
   */
  #replyTarget(turn: Turn): ReplyTarget {
    return {
      ...(this.#host.takesBack === true ? { takesBack: true as const } : {}),
      send: (frame, how) => {
        // A greeting that gave way sends nothing more, whatever its run still writes (rule 217).
        if (turn.gaveWay) {
          return;
        }
        // Nor does a turn that does not own the ask stream words for it: the commit of those words would be held back (`#commit`).
        if (
          !this.#asks.permits({
            answers: askedOf(turn.checkpoint, turn.read),
            by: { turn: turn.checkpoint.turnId },
            kind: "answer",
            messageId: frame.messageId,
          })
        ) {
          return;
        }
        turn.sent = true;
        turn.progressEnd?.();
        if (turn.quiet) {
          turn.quiet = false;
          this.#host.turning(true);
        }
        this.#host.send(this.#threaded({ ...this.#quoted(turn, frame), turn: turn.checkpoint.turnId }), how);
      },
      progress: (text) => this.#progress(turn, text),
      emptied: (afterCut) => this.#emptiedLine(turn, afterCut === true),
      commit: async (message) => {
        if (turn.gaveWay) {
          return;
        }
        turn.sent = true;
        turn.progressEnd?.();
        // A message that streamed no delta (a whole message at once) still carries a lead, which is never dropped (a quote it carries only with it).
        const opening = this.#openingOf(turn, message.messageId);
        if (opening !== undefined) {
          turn.quoting = undefined;
        }
        // A message too long to carry its quote goes without it, and past MAX_TEXT its own words are cut and never the lead: the message frame replaces
        // what the deltas built.
        const said = await this.#walletChecked(turn, message.text, opening);
        await this.#commit({ ...message, text: opening === undefined ? said : withOpening(opening, said) }, turn.checkpoint.turnId);
      },
      newMessageId: () => this.#host.newId(),
    };
  }
}

/** Lab: `checkpoint` with code's Wallet line told (`TurnCheckpoint.walletTold`): it is owed no more. */
function walletTold(checkpoint: TurnCheckpoint, kind: "card" | "account"): TurnCheckpoint {
  const { walletOwed: _owed, ...rest } = checkpoint;
  return kind === "card" ? { ...rest, walletTold: true } : { ...rest, accountTold: true };
}

/** Lab: whether the line a turn of this `kind` owes was told: a card's tells an account's too, never the reverse. */
function toldLine(checkpoint: TurnCheckpoint, kind: "card" | "account"): boolean {
  return checkpoint.walletTold === true || (kind === "account" && checkpoint.accountTold === true);
}

/** One reaction as a note says it: what a reaction turn may hand on, and what the turn handed on to is told. */
function saidOf({ message, emoji }: Pick<ReactedMessage, "message" | "emoji">): string {
  return reactionSaid([{ emoji, text: bodyOf(recordedWords(message)) }]);
}

/** The most a lead may be, in UTF-16 units: well within MAX_TEXT, so a lead is always carried whole. */
const LEAD_MAX = 4000;

/** Why a lead is refused (rule 78), as the model reads it: fixed words. */
const NO_LEAD = Object.freeze({
  code: "invalid_flag_value",
  message: "Those words are empty or too long to lead a reply.",
  hint: "Run sylo about show --topic what-i-can-do --tell short.",
});

/** Why a second, different lead is refused (rule 78), as the model reads it: fixed words, and nothing of what the first one says. */
export const LEAD_KEPT = Object.freeze({
  code: "not_allowed",
  message: "Their reply already starts with words shown to them as they are.",
  hint: "Write one short line after them; add no limit and never repeat them.",
});

/** What a message starts with before the model's own words: the message it replies to, and words written by code that lead the reply (rules 261 and 78). */
interface Opening {
  readonly messageId: string;
  readonly quote?: string;
  readonly lead?: string;
}

/** What goes before the model's words in an opening message: the quote as a header, a blank line, the lead, a blank line. */
function openingText({ quote, lead }: Opening): string {
  const led = lead === undefined ? "" : `${lead}\n\n`;
  return quote === undefined ? led : withQuote(quote, led);
}

/**
 * The model's words without any exact copy of the lead (trimmed, anywhere in them), so the person never reads the lead twice: a model told what the person
 * was shown has been seen to write it out again. Placement only: the words are compared, never read or kept. A deltas' stream cannot take back what it sent;
 * the message that commits, and a connection's sync, do not carry the copy.
 */
function withoutLead(lead: string | undefined, words: string): string {
  const copy = lead?.trim();
  if (copy === undefined || copy === "" || !words.includes(copy)) {
    return words;
  }
  return words
    .split(copy)
    .join("")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * A message's text under its opening. Too long for the frame: without a lead it goes without its quote, as it always has; with one, the quote goes first,
 * and then the model's words are cut, never the lead. With no words of the model's, the lead is the message.
 */
function withOpening(opening: Opening, said: string): string {
  const { quote, lead } = opening;
  const words = withoutLead(lead, said);
  const full = `${openingText(opening)}${words}`;
  if (lead === undefined) {
    return full.length <= MAX_TEXT ? full : words;
  }
  if (words.trim() === "") {
    return quote === undefined || withQuote(quote, lead).length > MAX_TEXT ? lead : withQuote(quote, lead);
  }
  const bare = `${lead}\n\n${words}`;
  if (full.length <= MAX_TEXT) {
    return full;
  }
  return bare.length <= MAX_TEXT ? bare : `${lead}\n\n${words.slice(0, MAX_TEXT - lead.length - 2).toWellFormed()}`.trimEnd();
}

/** Why a reply quotes nothing (rule 261), as the model reads it: fixed words, with nothing of what it typed. */
const NO_QUOTE = Object.freeze({
  code: "not_found",
  message: "No message here that you've read has those words.",
  hint: "Give a few words from it exactly as written, or answer without quoting.",
});

const NOT_RUNNING = Object.freeze({ code: "not_allowed", message: "Only a turn that is running does this." });

/** Why a reaction turn hands on to nothing, as the model reads it: fixed words. */
const NOT_AN_OFFER = Object.freeze({
  code: "not_allowed",
  message: "Their reaction isn't standing on your latest message here, so it is no yes to an offer.",
  hint: "Reply with nothing, or with one short line.",
});

/** Why your Sylo's reaction wasn't set, as the model reads it: fixed words, with nothing of the emoji in them. */
export const REACT_REFUSALS: Readonly<Record<Exclude<ReactAnswer, "kept">, { readonly code: string; readonly message: string; readonly hint?: string }>> =
  Object.freeze({
    no_message: { code: "not_found", message: "They've written nothing here to react to." },
    invalid: { code: "invalid_flag_value", message: "--emoji takes one emoji.", hint: "Such as 👍, with no space or text around it." },
    no_keys: { code: "unavailable", message: "Reacting isn't possible right now." },
  });

function threadPart(thread: string | undefined): { readonly thread?: string } {
  return thread === undefined ? {} : { thread };
}

/** A greeting that has sent nothing gives way to the person's message: stopped, and nothing it still writes goes out (rule 217). */
function giveWay(running: Running): void {
  if (running.checkpoint.greeting === true && !running.sent && !running.gaveWay) {
    running.gaveWay = true;
    running.run.stop();
  }
}

/** Whether a message carries pictures or files, which only a turn of its own reads (see `#route`). */
function carriesAttachments(input: TurnInput): boolean {
  const attachments: unknown = Reflect.get(input, "attachments");
  return Array.isArray(attachments) && attachments.length > 0;
}

/**
 * Whether the running turn takes no steering. A reaction turn has nothing to act on a message with, and neither has the follow-up a reply promising
 * something standing earned. Nor does a greeting, which gives way to
 * the message or is kept whole (rule 217): a greeting starts only with no message waiting, so one waiting now came after its start was
 * decided; while it was still starting, `admit` found no turn running to give way, so it gives way here, before its first word as ever.
 */

function takesNoSteering(running: Running, fresh: readonly TurnInput[]): boolean {
  if (running.checkpoint.greeting === true) {
    if (fresh.some((input) => isMessage(input.seq))) {
      giveWay(running);
    }
    return true;
  }
  // A follow-up has nothing to act on a message with, and its silence would leave the message unanswered: the message starts the next turn.
  return running.checkpoint.reaction !== undefined || isFollowUp(running.checkpoint);
}

/** A turn's run options with the hold every turn the person waits on has: no limits of a mode, a reaction or a greeting lets one command hold it longer. */
export function withCallHold<T extends { readonly limits: RunLimits }>(run: T): T {
  return { ...run, limits: { ...run.limits, callHoldMs: Math.min(run.limits.callHoldMs ?? FRONT_CALL_HOLD_MS, FRONT_CALL_HOLD_MS) } };
}

/**
 * Whether the person's own words started the checkpoint's turn and it is theirs to answer: a message turn whose inputs name at least one of their messages.
 * A task's report, a card's outcome, a routine's run, a reaction, a greeting and the follow-up of a promise name none, so nobody is waiting on them.
 */
function waitsOnPerson(checkpoint: TurnCheckpoint): boolean {
  return kindOf(checkpoint) === "message" && checkpoint.handedOn === undefined && !isFollowUp(checkpoint) && checkpoint.input.some(isMessage);
}

/** The most turns whose ids are remembered for a late read. */
const MOVED_KEPT = 64;
/** The most question asks a turn layer keeps open for their reply (`ChatTurns.#openKnows`). */
const OPEN_KNOWS_KEPT = 32;

/** What a read a question turn let go of at its deadline tells the model (`ChatTurns.#questionHold`): this reply is the answer, and it says plainly what it could not get. */
const QUESTION_HELD_CALL_HINT =
  "Answer now, in this reply, with what you have. If the figure did not come, say plainly that you could not get it. Do not say you are still checking, and do not run it again.";
/** What the one refused `task start` of a question turn says (`ChatTurns.#refusingStarts`). */
const QUESTION_NO_TASK = "A question is answered in this reply, not by a task.";
const QUESTION_NO_TASK_HINT = "Answer from what you have, or read what you need with a command now, and say plainly what you could not get.";

/** The line a question turn reads after the person's words: write the answer now, and for a child when their words say one reads it. One function for the turn and the call made ahead of it. */
function questionLine(said: string): string {
  return readerIsChild(said) ? `${QUESTION_TURN_ANSWER_FIRST} ${CHILD_READER_LINE}` : QUESTION_TURN_ANSWER_FIRST;
}

/** What started a turn, for its report. */
function startOf(checkpoint: TurnCheckpoint): TurnReport["started"] {
  if (checkpoint.reaction !== undefined) {
    return "reaction";
  }
  if (checkpoint.greeting === true) {
    return "greeting";
  }
  return checkpoint.handedOn === undefined ? "message" : "handed_on";
}

/** The kind a turn's calls name to the model layer (`CallKind`): a question turn's `question`, any other's its own kind. */
function turnCallKind(kind: TurnKind, question: boolean): CallKind {
  return question ? "question" : kind;
}

/** What a checkpoint's turn answers. */
function kindOf(checkpoint: TurnCheckpoint): TurnKind {
  if (checkpoint.reaction !== undefined) {
    return "reaction";
  }
  return checkpoint.greeting === true ? "greeting" : "message";
}

/**
 * How a greeting turn runs (rule 216): two calls at most, the second without commands, no step shown, and no nudge: it promises nothing. A
 * reply that says nothing is no message, so the greeting is then one that wrote nothing.
 */
/**
 * Whether a command starts a plain helper, which ends the turn once it went through. A browser task and an opened browser are not: the person
 * hears from the turn whether the browser is theirs now or the task waits for it.
 */
export function startsPlainHelper(command: string): boolean {
  return /^\s*(?:sylo\s+)?task\s+start\b/.test(command) && !/\s--(?:open|browser)\b/.test(command);
}

/** Whether a command starts a worker that does a job, plain or in a browser; a browser opened for the person to use is theirs, not a worker's job. */
export function startsWorker(command: string): boolean {
  return /^\s*(?:sylo\s+)?task\s+start\b/.test(command) && !/\s--open\b/.test(command);
}

/** Whether a command passes words on to a task that is going (`sylo task steer`): the turn's job is then that task's, as if it had started it. */
export function steersWorker(command: string): boolean {
  return /^\s*(?:sylo\s+)?task\s+steer\b/.test(command);
}

/** Whether a command only looks at how the workers are going. */
export function looksAtWorkers(command: string): boolean {
  return /^\s*(?:sylo\s+)?task\s+peek\b/.test(command);
}

const GREETING_RUN = Object.freeze({ limits: GREETING_TURN_LIMITS, dropsNonReplies: () => true });

/** How a greeting turn ended, for its host (rules 217 and 218): a turn that gave way, was stopped, wrote, or wrote nothing. */
function greetingEnd(result: AgentRunResult, gaveWay: boolean): GreetingEnd {
  if (gaveWay) {
    return "gave_way";
  }
  if (result.messages > 0) {
    return "written";
  }
  return result.outcome === "stopped" ? "stopped" : "silent";
}

/** Whether a turn shows nothing of itself yet: a reaction turn none of whose words has been committed. */
function isQuiet(checkpoint: TurnCheckpoint): boolean {
  return checkpoint.reaction !== undefined && (checkpoint.run?.committed ?? 0) === 0 && (checkpoint.run?.partial.length ?? 0) === 0;
}

/** A saved run's `replies` as its result carries them (`AgentRunResult.replies`): present only when there are some. */
function repliesOf(run: RunState | undefined): Pick<AgentRunResult, "replies"> {
  return run?.replies === undefined ? {} : { replies: run.replies };
}

/**
 * Whether a failed turn had already committed a reply, which the person has: then it ends with no failure line on top (`noticeFor`, `#abandon`). Only a message of an
 * answer counts (`AgentRunResult.replies`): one committed before its response was known to answer, such as the start of a reply its slice cut off, which the call made
 * again never ended, leaves the person with no answer.
 */
function committedReply(result: Pick<AgentRunResult, "replies">): boolean {
  return (result.replies ?? 0) > 0;
}

/**
 * A turn that ended without answering the person says so in one line, unless the person stopped it. A reaction turn never does: it may end
 * having said nothing (rule 128). Neither does a turn whose answer was its reaction, nor a greeting, which fails as if never asked (rule 218).
 * Nor a turn that failed after it committed a reply: the person has it, and a line on top would ask for what they were answered (the day's or the week's
 * limit, which says why the rest waits, is still said).
 */
function noticeFor(result: AgentRunResult, checkpoint: TurnCheckpoint, dayLimited: boolean, weekLimited: boolean): Notice | undefined {
  if (result.outcome === "stopped" || result.answered || checkpoint.reaction !== undefined || checkpoint.greeting === true || isFollowUp(checkpoint)) {
    return undefined;
  }
  if (checkpoint.reacted === true && result.outcome === "done") {
    return undefined;
  }
  const limit = limitNotice(result, dayLimited, weekLimited);
  if (limit !== undefined) {
    return limit;
  }
  if (result.outcome === "failed" && committedReply(result)) {
    return undefined;
  }
  if (result.outcome === "failed" && result.problem !== undefined) {
    return `model_${result.problem}`;
  }
  return result.outcome === "step_cap" || result.outcome === "cost_ceiling" ? "out_of_room" : "lost_thread";
}

/** What fills the home files' slots, from a host that may have it: none when it has none, or when making them failed, which it is told. */
export async function homeSlots(
  host: { home?(workId: string): Promise<PromptSlots | undefined>; failed?(error: unknown): void },
  workId: string,
): Promise<PromptSlots | undefined> {
  try {
    return await host.home?.(workId);
  } catch (error) {
    host.failed?.(error);
    return undefined;
  }
}

/** The item without the act the plan carried for it. */
function _omitAct(item: IntakeItem): IntakeItem {
  const { act: _act, ...rest } = item;
  return rest;
}
