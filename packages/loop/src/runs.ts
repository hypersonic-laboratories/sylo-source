// Background runs: the work your Sylo does beside the conversation, as many at once as the person chose (ten unless they chose another number), each its own pi Agent with its own checkpoint. The
// conversation starts one with `sylo task start`, which returns at once: the run never works inside that call, but in the host's alarms, in
// slices, as a turn does. What it finds reaches the person as your Sylo's messages, carrying its id. What reaches it from the conversation (a
// steer aimed at it, its question's answer, or what the conversation passes on) waits in its mail: it takes it at its next step while it
// works. A run that asks the person ends its step there and waits, holding no slice, until mail resumes it.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { Standing } from "@sylo/cli/challenge";
import { CommandError } from "@sylo/cli/command";
import {
  type BackgroundRuns,
  briefSite,
  type NewRun,
  type OpenFailure,
  type OpenOutcome,
  pageOrigin,
  type RunView,
  type TaskAskChoices,
  type TaskEndFields,
} from "@sylo/cli/context";
import type { Observation } from "@sylo/protocol/box/observation";
import type { BookFor, Detail } from "@sylo/protocol/client/details";
import {
  type ComputerWord,
  type DeltaFrame,
  isProgressMessage,
  isSiteName,
  MAX_RUN_STEPS,
  MAX_STEP_WORDS,
  MAX_STEP_WROTE,
  type MessageFrame,
  RUN_PROGRESS_MINOR,
  type RunEndFrame,
  type RunPlace,
  type RunStartFrame,
  type RunStepFrame,
  type RunUpdateFrame,
  type ServerFrame,
  type TaskRecord,
  taskRecordSchema,
  withWords,
} from "@sylo/protocol/client/frames";
import { checkTaskHead, debriefSchema, keptTaskEnd, MAX_RUN_SUMMARY, TASK_END_KEYS } from "@sylo/protocol/client/journal";
import { CHATGPT_NOT_ELIGIBLE_TEXT, MODEL_PROBLEM_WORDS } from "@sylo/protocol/client/model";
import { plainTitle } from "@sylo/protocol/client/plain-title";
import { TASKS_AT_ONCE_DEFAULT } from "@sylo/protocol/client/prefs";
import { isTaskEmoji } from "@sylo/protocol/client/task-emoji";
import { uiMessagePlainText } from "@sylo/protocol/client/ui";
import { isHubApp, type WorkSource } from "@sylo/protocol/client/work-source";
import { estimateTokens } from "@sylo/protocol/tokens";
import { MAX_ASK_DONE } from "@sylo/protocol/work-ledger";
import { withoutAccount } from "./account-ids.ts";
import { decodeAct, type SameAct } from "./act.ts";
import { MOST_KEPT } from "./acts-made.ts";
import {
  type AgentRun,
  type AgentRunOptions,
  type AgentRunResult,
  BACKGROUND_RUN_LIMITS,
  BROWSER_RUN_LIMITS,
  type CallKind,
  type GoalReport,
  type RunFailure,
  type RunInput,
  type RunLimits,
  type RunState,
  type RunUsage,
  type StallReport,
  type StreamFn,
  startAgentRun,
  type ThinkingLevel,
  type TypedCommandReport,
  type WrapClaimReport,
} from "./agent-run.ts";
import { TAPPABLE_ASK_HINT, TAPPABLE_ASK_MESSAGE } from "./ask-answers.ts";
import { mayCommit } from "./ask-ledger.ts";
import { handedPictures, photoIds, pictureExtras } from "./attachment-turn.ts";
import { foldedSteps } from "./browser-context.ts";
import { BrowserWatch, type Stuck, WATCH_TIMES, type WatchTimes } from "./browser-watch.ts";
import {
  type Asked,
  type ClosingCause,
  decodeRunCheckpoint,
  encodeRunCheckpoint,
  type FollowedRef,
  type Notice,
  type OpenBrowser,
  type RunCheckpoint,
  type RunEnd,
  type RunEndReason,
} from "./checkpoint.ts";
import { chipsText, isChipsText } from "./chips.ts";
import { startRefusal } from "./chrome-gate.ts";
import { isCodeJobBrief } from "./code-job.ts";
import { type FitLimits, fitContext, seriesFit } from "./context-fit.ts";
import type { Domain } from "./domains.ts";
import { ENDED_LATELY_MS, ENDED_WORDS, type EndedTask } from "./ended-tasks.ts";
import type { GeneralMemory } from "./general-memory.ts";
import type { GoalRequest, GoalVerdict, GoalVerdictRead } from "./goal-check.ts";
import { inView, isWatchNote, noteRuns, ownReactionNote, PROGRESS_HEAD_ROOM, TASK_HISTORY, taskReadsChats, withReactions } from "./history.ts";
import { askingLabel, waitingForComputerLabel } from "./hosts.ts";
import { type HubAppState, hubAppsState } from "./hub-apps-state.ts";
import { readingMasked } from "./masked-reads.ts";
import { limitNotice, noticeEnd, REPLY_TOO_LONG_TEXT, WRITTEN_UP_TEXT } from "./notice-end.ts";
import { noticeWordsFor } from "./notice-words.ts";
import type { OfferEndAsk } from "./offer-end.ts";
import { onFileLine } from "./on-file.ts";
import { chatWords, recordedWords, recordOf, tapOnOutside } from "./person-record.ts";
import { holdsAnyPicks } from "./picks-owed.ts";
import {
  type PersonSettings,
  type PromptAutonomy,
  type PromptInput,
  type PromptKeeping,
  type PromptMacs,
  type PromptSlots,
  type PromptTask,
  START_PAGE_TAIL,
  systemPrompt,
  tailText,
  taskInstructions,
  withAutonomy,
  withKeeping,
  withMacs,
  withSettings,
  withSlots,
  withSyloName,
} from "./prompt.ts";
import { quoteOf, withQuote } from "./quote.ts";
import { placing, type ReplyTarget, type UiBlockReport } from "./reply.ts";
import { replyParts } from "./reply-parts.ts";
import { withoutSourcesInHistory } from "./reply-sources.ts";
import { REPORT_TOLD_MS, ReportClock, TOLD_RETRY_MS } from "./report-clock.ts";
import { askClosing, hasFindings } from "./run-closing.ts";
import type { RunCompaction } from "./run-compaction.ts";
import { seesSideChats } from "./side-chats.ts";
import { guideDomains } from "./skill-pack.ts";
import {
  type BrowserDid,
  browserStep,
  fitLabel,
  type KnownElement,
  keptLine,
  MAX_RESULT,
  recordedSteps,
  type StepEnd,
  type StepWords,
  stepFor,
  withCall,
} from "./steps.ts";
import type {
  CheckpointStore,
  Committed,
  PersonMessage,
  ReactionStore,
  Run,
  RunMail,
  RunMailStore,
  RunStep,
  RunStore,
  SetReaction,
  SteerMatch,
  SyloMessage,
  TranscriptStore,
} from "./store.ts";
import { MAX_BROWSED_SITES, originOf, ownWords, withoutSteers } from "./store.ts";
import type { SyloTool } from "./sylo-tool.ts";
import {
  checkedName,
  copiesWords,
  fallbackName,
  isOneEmoji,
  NAMING_CHAT_LINES,
  NAMING_LINE_CHARS,
  NAMING_MS,
  type NamingAsk,
  type NamingLine,
  nameOf,
  type WrittenName,
} from "./task-naming.ts";
import { startWordsOf, TaskReports } from "./task-report.ts";
import { type DriveSlice, homeSlots, type ResumeReport, THREAD_HEADS_LOOKED_AT } from "./turns.ts";
import { type VerdictSource, type WatchVerdict, watchTarget } from "./watch-verdict.ts";
import { COMPACT_AT_TOKENS, type SummaryRequest } from "./work-history.ts";

/** A lock limit as given, or its default. */
function lockLimit(given: number | undefined, fallback: number): number {
  return given ?? fallback;
}

/** One line about the runs' lock (`Runs.#exclusively`): `held` while a holder still has it, `ended` when it lets go, `waited` for a task that queued long. */
export interface LockReport {
  readonly holder: string;
  readonly state: "held" | "ended" | "waited";
  readonly ms: number;
  /** For `waited`: the task that held the lock when this one queued. */
  readonly behind?: string;
}

export type RunFrame = DeltaFrame | MessageFrame | RunStartFrame | RunUpdateFrame | RunStepFrame | RunEndFrame;

/** The launch steps of a run, in order, as `RunsHost.phase` hears them begin. */
export type RunPhase = "launch" | "tool" | "history" | "prompt" | "agent_run" | "running";

/** What `RunsHost.phase` hears: content-free. */
export interface RunPhaseReport {
  readonly phase: RunPhase;
  readonly runId: string;
  readonly resumed: boolean;
  readonly stalls: number;
  readonly browser: boolean;
}

/** How a start's app ask was decided: booleans only, never words (`RunsHost.appDecided`). */
export interface AppAskDecision {
  readonly decided: boolean;
  readonly owners: boolean;
  readonly ownBrief: boolean;
  readonly wordsMatch: boolean;
  readonly briefMatch: boolean;
  readonly browserAsked: boolean;
}

export interface RunsHost<C> {
  /** Whether the task `runId` read or wrote a sensitive fact: such a task is never summarised. True when absent. */
  sensitiveWork?(runId: string): boolean;
  /** The estimated tokens at which this series is summarised (`compactMark`); at most `COMPACT_AT_TOKENS`, which is what a task reads when this is absent. Its cuts wait for it (`seriesFit`). */
  compactAt?(): number | undefined;
  /**
   * The tokens the model that reads the task holds, request and reply, when that is small enough to bound (a model on the person's computer): a lab task then keeps
   * its summary within the mark and cuts a call's results to fit (`AgentRunOptions.room`). None for Sylo's models and an own cloud key.
   */
  room?(): number | undefined;
  /** A message of a task's was held back because another actor owns the person's message it answers (`ask-ledger.ts`): its kind and why, never its words. */
  askDropped?(report: { readonly kind: "first" | "answer"; readonly why: "owner" | "second_first" | "first_unplanned" }): void;
  /** A message of a run was committed: for the marks a message carries with it from then on (a note of work that read something sensitive). */
  committed?(message: Committed<SyloMessage>): void;
  /** One call of the background model for a summary of a long task's older steps, booked as `runId`'s; none when absent, and the task keeps `fitContext`'s cut. */
  summarise?(runId: string): ((request: SummaryRequest, signal: AbortSignal) => Promise<string | undefined>) | undefined;
  /**
   * One call of the turn's own model, booked as `runId`'s, that reads a task's closing reply against the task's commands (`claimed.ts`): whether the reply tells of
   * something made, kept or sent that they do not show. None when absent.
   */
  claimed?(
    runId: string,
    browser: boolean,
  ): ((reply: string, ledger: readonly string[], signal: AbortSignal, others?: readonly string[]) => Promise<boolean | "denied">) | undefined;
  /**
   * One call of the turn's own model, booked as `runId`'s, that says whether every question a task's closing reply ends on is an optional offer (`offer-end.ts`), once the task
   * acted and its reply came whole. Asked under `OFFER_END_ASK_MS`; `cancel` is given the call's abort. Absent: no reply is cut.
   */
  offerEnds?(runId: string, browser: boolean, ask: OfferEndAsk, cancel: (abort: () => void) => void): Promise<boolean>;
  /** Passed by the edge and read by nothing: the goal check is gone (left optional until the sweep deletes the three hooks). */
  goalCheck?(runId: string, browser: boolean): ((request: GoalRequest, signal: AbortSignal) => Promise<GoalVerdictRead | undefined>) | undefined;
  goalChecked?(report: GoalReport): void;
  goalEnded?(runId: string, goal: GoalVerdict): void;
  /**
   * A message of your Sylo's a task wrote, as it was committed: the host remembers which labels it offered and whether the task could have been steered by outside
   * content, so a message of the person's that equals one is known as a tap on it and not as words they typed (the commands spec, rule 169).
   */
  offered?(message: { readonly messageId: string; readonly text: string; readonly runId?: string }): void;
  /**
   * The person's tap on a quick reply that work which had read outside content offered (`PersonMessage.tapped` is `outside`) joined the task `runId`: the label is
   * words that work wrote, so the task is limited work from here on, as one that read outside content (the commands spec, rule 37). The host marks it.
   */
  tappedOutside?(runId: string): void;
  /**
   * Whether the answer to card `cardId` is the person's own words: a card that work clear of outside content asked, so its options are no page's. The answer to any other card
   * is a tap on words outside work wrote, and limits the task it joins as a tap on an outside quick reply does. A host that cannot say reads no card as outside.
   */
  cardWords?(cardId: string): boolean;
  /** A browser task handed its page to the person (it asked them to take over): where the browser is Sylo's own, the page is watched for a move from here. */
  handedOver?(runId: string): void;
  /** Whether the day's paid work is used up, which is why a run that ended without its findings says so, rather than that it got stuck. */
  dayLimited?(): boolean;
  /** Whether the person's Sparks for the week are used up: said apart from the day's limit, as it lasts until the week renews. */
  weekLimited?(): boolean;
  /** Dollars of cost as the Sparks they are (the client protocol, rule 634); without it a run's frames say nothing of Sparks. */
  sparksOf?(usd: number): number;
  /**
   * Everything booked for the task `runId` so far, in dollars: its row in the account's ledger, the one place a task's cost is kept (the model, the judges, the searches, the cloud box's
   * seconds it used). None when nothing was booked for it, and for a host that keeps no row. The only source of a task's Sparks where the host keeps one (`costOf`).
   */
  spentOn?(runId: string): number | undefined;
  readonly transcript: TranscriptStore;
  readonly runs: RunStore;
  readonly mail: RunMailStore;
  /** Where each run's checkpoint lives, under `runCheckpointKey()`. */
  readonly checkpoints: CheckpointStore;
  /** The reactions set on the transcript: a run reads the person's on each of their messages it takes (the client protocol, rule 125). */
  readonly reactions?: Pick<ReactionStore, "between">;
  /** The name the person gave your Sylo, if they gave one: the prompt has it go by that name. */
  syloName?(): string | undefined;
  /** The creature the person chose, in words ("a fox"); none for a bot or before a choice. */
  syloLook?(): string | undefined;
  /** The person's settings the prompt carries, such as what they'd like to be called; none when they set none. */
  settings?(): PersonSettings | undefined;
  /**
   * The person's setting for what your Sylo keeps, for the prompt of the work that starts now; nothing when there is nothing to say. The
   * prompt only tells the model: the store its commands reach is what refuses.
   */
  keeping?(): PromptKeeping | undefined;
  /**
   * What fills the home files' slots for the run that starts or carries on now: the person's brief, made again only when it changes.
   * Nothing when absent; a run whose slots can't be made carries on all the same, with the slots' seeds.
   */
  home?(): Promise<PromptSlots | undefined>;
  /**
   * What the person's notes call to mind for the words of a task's brief (`TurnsHost.recall` for a message), to go after the brief of a task as it
   * starts. Nothing when no note speaks to it, or when absent. Asked once, as the task begins; a task that carries on after a restart is not asked again.
   * `owns` is whether the task may read their sensitive notes (the person's own live turn started it): only then does the block say some exist.
   */
  recall?(runId: string, words: string, owns: boolean): Promise<string | undefined>;
  /**
   * The person's Personal Info as kept, for the line naming its kinds (`onFileLine`) after the brief of a task as it starts: undefined while it
   * can't be read, which says nothing, and absent where a host keeps none.
   */
  details?(): Promise<readonly Detail[] | undefined>;
  /** The people they book for (rule 1017), which the same line names with the kinds kept for each; none when absent or unreadable. */
  people?(): Promise<readonly BookFor[] | undefined>;
  /** What the prompt says of the person's autonomy level (commands spec, rule 76): the level read, or nothing when none was read. */
  autonomy?(): PromptAutonomy | undefined;
  /** The Macs the person has linked, which a run's prompt says are online or not; undefined, or absent, when they have linked none. */
  macs?(): PromptMacs | undefined;
  /**
   * The word for the computer a `sylo mac` call of the run `runId` is on or waits for: the one it went to or chose, else the person's computers. Never reads
   * storage where every computer linked is a Mac; a Mac's when absent.
   */
  computerFor?(runId: string): ComputerWord;
  /** The computer the run `runId` chose, where one that isn't a Mac is linked; none for Macs alone, without a read, or for a run that chose none. */
  chosenComputer?(runId: string): ComputerWord | undefined;
  /**
   * Whether a task may start with its first page in the person's own Chrome (the commands spec, rule 140), asked when one is started with `--in chrome`:
   * `on` is the name of the one of their browsers it was asked for in, if one was named. Undefined says yes; a refusal, which is only ever a fact about
   * their browsers (none connected, several, a name that fits none or many), is the error the task's start fails with.
   */
  chrome?(on?: string): Promise<CommandError | undefined>;
  /**
   * Where a browser start that names no browser opens, in a mode that opens in their Chrome first (rule 268): their connected Chrome when it is
   * usable, else your own browser. Facts only; absent, a start with no `--in` opens in your own browser.
   */
  placeFor?(start: { readonly ownBrief: boolean; readonly reachable: boolean }): Promise<"chrome" | "cloud">;
  /**
   * Whether the person's Chrome is the only browser there is: your Sylo lives on their computer, which has no browser of its own (the commands
   * spec, rule 214). Then every browser task is asked for in their Chrome whatever `--in` says, and one that can't have it starts nothing.
   */
  onlyChrome?(): boolean;
  /**
   * Their Chrome is not merely offline: it said it lost the key that proves it (site data cleared, or dropped when the disk filled), and no Chrome has been
   * paired since. A start asked for in their Chrome then starts nothing and says so (`CHROME_LOST_LINE`) rather than going on in your own browser unannounced.
   */
  chromeLost?(): boolean;
  /** The side thread the conversation answers in now, if it's one: a run it starts stays there (the client protocol, rule 55). */
  thread?(): string | undefined;
  /** Whether the mode in force lets the main chat see and steer the work of the side chats; absent: no chat sees another's. */
  coordinates?(): boolean;
  /** Whether every chat and task reaches every other's work by address: a peek and a steer from any turn or task. Absent: the walls of `coordinates`. */
  crossTalks?(): boolean;
  /** The title the person gave a side chat, for the tag on its tasks in the main chat's list; none when it has none or is not known. */
  chatTitle?(thread: string): string | undefined;
  /**
   * A task's first call reads the chat it started in (`historyTo`), and that may hold words from outside: an email's heads-up (`notes`), the notes of the
   * tasks `runs` names (the host knows which of them read outside content; a clean task's note is the person's own work and marks nothing), or a
   * reply of your Sylo's (`seqs`) that a turn which had read outside content wrote. The host marks the task as one that read outside content, as the turns' `replaysOutside`.
   */
  replaysOutside?(runId: string, view: { readonly notes: boolean; readonly runs: readonly string[]; readonly seqs: readonly number[] }): void;
  /**
   * A task is being started by a turn or a task that proved clean (`startMarks`: it had read nothing from outside and had none in view): told just before its
   * `run_start` is sent, so whoever keeps a record of the start (the work ledger's lane, whose title is that turn's words) can leave it unmarked. Fail-closed: a
   * start that does not say this (a run the host opens itself, or a path added later) is taken to carry outside words.
   */
  startingClean?(runId: string): void;
  /** The person started the ended run `from` again as the new run `to`, with its title and brief as they were. */
  startedAgain?(from: string, to: string): void;
  /** A task put a question to the person (`sylo task ask`): its words, and the thread it works in. The work ledger keeps it as a row until their own words answer it. */
  asked?(question: { readonly runId: string; readonly words: string; readonly thread?: string | undefined; readonly said?: boolean | undefined }): void;
  /** What your Sylo calls the person, so what it passes on to a task never shows them a line about themselves by name. Absent: none known. */
  personName?(): string | undefined;
  /**
   * The model for a run, or undefined when none is configured: runs then wait. `work` says what the run is, for the account's books: a browser task's
   * model work is booked as the browser's, any other run's as background work; `runId` names the run, for a host that keeps a run on the endpoint that
   * last served it. Absent, as when only asking whether a model is configured.
   */
  model(work?: { readonly browser: boolean; readonly runId?: string }): StreamFn | undefined;
  /** The `sylo` tool for one run, its handlers reaching the runs through `runs` and the run itself through `work`; undefined runs it without one. */
  tool(runs: BackgroundRuns, work: RunWork, resumed?: RunState): SyloTool<C> | undefined;
  /**
   * What a task that follows a skill is told, once, as a block after its brief: the skill's name, the commands and sites it keeps the task to, and its
   * instructions (the commands spec, rule 184). Undefined when the skill cannot be read now: the task then runs with no command (`RunWork.skill`).
   */
  skillBlock?(skill: FollowedRef, browser: boolean): Promise<string | undefined>;
  /**
   * A line to put after the brief of a task that follows no skill when the brief is about a skill the Hub holds (the commands spec, rule 200): it tells
   * the task which skill to read, so it does not have to remember to search. Ours, in the task's first message and never in the prompt prefix. A
   * failure is reported through `failed` and the task starts without the line.
   */
  skillHint?(runId: string, brief: string, appAsk?: boolean): Promise<string | undefined>;
  /**
   * The person's apps, as the line after a brief names them, for a task that follows a skill and so is told no `skillHint`: its first message
   * still names their apps' commands. A failure is reported through `failed` and the task starts without it.
   */
  appsHint?(runId: string, brief: string): Promise<string | undefined>;
  /** Lab: the run was decided to be an app ask at its start (`RunsOptions.appAsk`); called before the start returns, so the host can show the app being built. */
  appAsked?(runId: string): void;
  /** Lab: how a start's app ask was decided, content-free (`AppAskDecision`); called once per non-opening start where the mode has an app predicate. */
  appDecided?(runId: string, decision: AppAskDecision): void;
  /** The general memory as the person's notes render it now, for a task's first message; never throws, undefined when it cannot be made. */
  generalMemory?(): Promise<GeneralMemory | undefined>;
  /** Lab: the profiles of `domains` as one block within `maxTokens`, for the guide the brief is about; undefined when none has anything. */
  preload?(
    domains: readonly Domain[],
    maxTokens: number,
  ): Promise<{ readonly text: string; readonly tokens: number; readonly shown: readonly Domain[] } | undefined>;
  /** Lab: what a task's first message showed of the general memory, content-free, for the host's log. */
  memoryShown?(report: { readonly full: true; readonly lines: number; readonly tokens: number; readonly preload?: string }): void;
  /**
   * The Hub's tool apps the person has added or removed, and where each stands as their record is at the moment a task launches for the first time
   * (`hubAppsState`), for the line a turn is told after the person's message: read from the Hub desk the host holds in memory, never from the brief or any
   * app's own words. Empty for a store build's task. A browser task is never asked. A throw is reported through `failed` and the task starts without the line.
   */
  hubApps?(runId: string): readonly HubAppState[];
  /** Whether a device host the run may call is connected, so a run waiting for one carries on; none is when absent. */
  hostOnline?(runId: string): boolean;
  /** Sends a frame to every open connection. */
  send(frame: RunFrame): void;
  /** Content-free: who started a run, told once at its start (`intake` a turn's plan, `model` a turn's own call). */
  origin?(report: { readonly origin: "intake" | "model" }): void;
  /**
   * Runs `task` in the order the host handles frames in, so a message is never committed between a connection's replay and its opening. Tasks
   * in that order may wait for the runs' lock, so the runs never wait for it while they hold their lock (the lock order, `Runs.#exclusively`).
   */
  serialize(task: () => Promise<void>): Promise<void>;
  /** The runs that haven't ended, or how they stand, changed: presence follows. */
  changed(): void;
  /** A run ended without taking some of the person's messages, which went back to the queue: the turns take them now. */
  requeued(): void;
  now(): number;
  /** A fresh id: for a message, or the start of a run's. */
  newId(): string;
  /** Calls `drive()` at `at` or soon after, durably: an alarm. Keeps an earlier request. */
  driveAt(at: number): void;
  /**
   * Calls `drive()` at `at` or soon after, durably, like `driveAt`, but never inside the alarm now running: for a clock nothing waits on, whose due time
   * must not hold that alarm open. `driveAt` when absent.
   */
  driveLater?(at: number): void;
  /** Calls `drive()` again once this slice is over, durably, for a run that yielded it; `driveAt(now)` when absent. */
  driveNext?(): void;
  /**
   * A task started with `--long` (the commands spec, rule 227) asks for its own key: true when a device was asked. Absent, none is, and the start says the task
   * keeps going only while the person is around. Only ever called for a task the person's own live request started (`mine` in `#startIn`); `accounts` is the
   * start's word that the task works in their connected accounts.
   */
  keyFor?(runId: string, task: { readonly browser: boolean; readonly accounts: boolean }): boolean;
  /** Whether a run may take a step now: false for every run but the keyed tasks while only their keys are held (key release spec, rule 71). Absent, all may. */
  mayDrive?(runId: string): boolean;
  /** A run ended: `runId` names it; `startedBy` is the seq of the message of the person's that started it, when one did (the live run no longer holds it). */
  ended?(report: RunReport, runId: string, startedBy?: number): void;
  /** Just before `ended`: pi's messages of the run, content, for a debug trace only, as the turns' `traced` (client protocol, rule 649). */
  traced?(runId: string, messages: readonly Message[]): void;
  /** A run was found in its saved state and launched (after a restart, or woken from a pause); not called for the relaunch of a run that yielded its slice. */
  resumed?(report: ResumeReport): void;
  /**
   * Settles once every write so far is on disk, as the turns' (`TurnsHost.durable`): asked after a launch's stall is counted, and after a launch's count is
   * written as it begins (`Runs.#launchBegun`), before the run goes on.
   */
  durable?(): Promise<void>;
  /**
   * A run's launch reached `phase`, said as it begins: the last one a restart leaves names the step it was in (lab only, content-free): the phase's name, the
   * run's id (which the host hashes), whether it was resumed and its stalls so far.
   */
  phase?(report: RunPhaseReport): void;
  /** A model reply wrote `sylo` commands as text, which ran nothing and which the person never got. */
  typedCommand?(report: TypedCommandReport): void;
  /** Decides whether two acts that the canonical forms leave open are the same (`SameAct`); a task that carries a turn on is refused such an act without it. */
  readonly sameAct?: SameAct | undefined;
  /** Runs `work` as the work of the task `runId`, so what a check made for it books is on its row (`AccountSpend.inRun`). Absent, it runs as it is. */
  inRun?<T>(runId: string, work: () => T): T;
  /** The `sylo` command line a run's reply is writing, as it streams (`AgentRunOptions.writing`): it must not wait. */
  writing?(command: string): boolean;
  /** A run's wrap-up said your Sylo is doing something now, which nothing does. */
  wrapClaim?(report: WrapClaimReport): void;
  /** A run was told it is going round in circles, or ended for it: counts only. */
  stall?(report: StallReport): void;
  /** Lab: a watch's verdict was reached at a task's closing reply (`watchVerdict`): enums and a flag only, never an amount or a word. */
  watchVerdict?(report: WatchVerdictReport): void;
  /** Lab: the task `runId` found the target its starting turn's watch card was opened for already met: that turn's unsigned card is withdrawn (a signed routine is never touched); true only when a card was withdrawn. Absent: nothing is withdrawn. */
  watchMet?(turnId: string): boolean;
  /** A block a run wrote was committed rewritten or as plain text, or a travel task ended with no list on screen: enums and counts only. */
  uiBlock?(report: UiBlockReport): void;
  /** Lab's map blocks: a committed message's text with the pins of its `Map` written in (`ReplyWriterOptions.placeBlock`), booked on the task `runId`'s own guards. Absent in every other mode. */
  placeBlock?(text: string, runId: string): Promise<string>;
  /** Lab's sources of a reply (`AgentRunOptions.sources`): the replies name the pages the work's own results hold. Absent in every other mode. */
  sources?: true;
  /** Something failed that the person can't see, for the host's error tracker. */
  failed?(error: unknown): void;
  /** Words a steer passed on that the run ended without reading: how many, for the log. */
  unread?(report: { readonly words: number }): void;
  /** A task held the runs' lock for a long time, or waited long for it: its name and the milliseconds, never anything it carries. */
  lockHeld?(report: LockReport): void;
  /** Where a browser task's box hears of it; none when absent, and then a browser task's calls find no box. */
  readonly browser?: BrowserRunsHost;
  /**
   * The browser a browser run is in (the client protocol, rule 766): the cloud's, or the person's own Chrome with the host it works on, the id of the `hands`
   * grant it was paired under, when that is known. None while the run is bound to no browser, which an update then says nothing of.
   */
  placeOf?(runId: string): { readonly place: RunPlace; readonly hostId?: string } | undefined;
  /** Whether a request only a full device's Vault answers waits on the run, a sign-in or a payment: its hand-over says so (the client protocol, rule 915). */
  vaultAsked?(runId: string): boolean;
  /**
   * What a sign-in or payment that waits on the person waits for, so its lines in the chat say what they really have to do: a code the site texted them, or one no
   * inbox held, which they type in the chat (`texted`, `missing_code`); a request their phone or computer answers (`vault`); undefined when neither waits. Absent:
   * `vault` where `vaultAsked` says so.
   */
  signinWaitOf?(runId: string): SigninWait | undefined;
  /**
   * Lab only: a run whose step ends with a final reply while its mail holds a sign-in outcome it has not read takes one more step to read it, so a result the
   * run was waiting for is never lost to the reply it wrote before it arrived. Absent or false: the run ends as it did.
   */
  readsOutcomeBeforeEnding?(): boolean;
  /**
   * Lab only: the one line a task's final message starts with, ahead of its own words, when a sign-in it started did not end signed in (read once, as the task ends done): the
   * report the conversation reads and the task's own reply are the same words, so a "Done" never tells a sign-in that did not happen. Absent or undefined: the words are the task's.
   */
  signInUnmet?(runId: string): string | undefined;
  /**
   * Lab only: the ids of the app drafts a task started and has not installed. A task whose final reply comes with one open takes one more step to install it (or say why not),
   * and one that ends done anyway starts its final message with a line saying the app is not installed yet, so the page or the words it wrote are never taken for the app.
   */
  openAppDrafts?(runId: string): readonly string[];
  /**
   * Lab only: whether this task was decided an app ask at its start (`appAsk`) and has not installed an app since. A task whose final reply
   * comes with that unmet takes one more step to make and install the app (or say why not), and one that ends done anyway starts its final message with a line saying no app
   * was installed, so its own words or a page it wrote are never taken for the app.
   */
  appAskUnmet?(runId: string): boolean;
  /**
   * What names the person's account in the words of a task that opened a sign-in request (the sign-in re-spec, section D): their emails, numbers and names, as
   * Personal Info and their connected mailboxes keep them (possibly none), and undefined for a task that opened no sign-in request. The words of that task leave the
   * run with each said as "your account", and so is every other email address the person did not write in the run (`withoutAccount`). Values, never logged.
   * `words` are the task's own (its title, its brief, what it started with): a mode may mark a task by them when they ask to sign in, a task that opened no request.
   */
  accountIds?(runId: string, words?: readonly string[]): readonly string[] | undefined;
  /**
   * The head a done task's end is written (the client protocol, rules 634 and 874), once, from the task's closing words: one sentence of what it found and, when
   * something else matters, a short account under it. One short call of the background model, quoting the words as data; none when absent or when it cannot
   * answer, and the end then keeps the first sentence of what the task wrote. Its answer is checked here (`checkTaskHead`) before anything is kept or sent.
   */
  writeHead?(view: HeadView, signal: AbortSignal): Promise<{ readonly line?: string; readonly more?: string } | undefined>;
  /** One line about a head written: how it went, how long it took and whether it has an account. Never its words. */
  headWritten?(report: HeadReport): void;
  /**
   * Lab's `namesTasks`: the title, emoji and brief of a task the person's own turn starts, written by one short call of the background model that reads the chat before
   * it (`task-naming.ts`), so a task is named for the work and never for their message. Its answer is checked there before anything is kept; none when absent.
   */
  nameTask?(ask: NamingAsk, signal: AbortSignal): Promise<WrittenName | undefined>;
  /** One line about a task named: how (`named`, `given`, `fallback`) and how long it took. Never its words. */
  taskNamed?(report: { readonly how: "named" | "given" | "fallback"; readonly ms: number }): void;
}

/** What `RunsHost.writeHead` reads of a task that finished: its title, the brief it started with, and the closing words it wrote (washed of the person's account ids). */
export interface HeadView {
  /** The run, so the host books the call with that run's own guards (the Hub app that started it, if one did). */
  readonly runId: string;
  readonly title: string;
  readonly brief: string;
  readonly words: string;
}

/** How one head went (`RunsHost.headWritten`): `written`, or `fallback:<why>` where the end keeps the first sentence of what the task wrote. */
export interface HeadReport {
  readonly outcome: "written" | `fallback:${string}`;
  readonly ms: number;
  readonly more: boolean;
}

/** What the host's box hears of the browser tasks (the commands spec, rule 82): one works in it at a time. */
export interface BrowserRunsHost {
  /** A browser task launches in a slice, `fresh` the first time: its box comes up now, or is held, so its first call finds it starting. */
  launched(runId: string, fresh: boolean): void;
  /**
   * It waits on the person: its box parks if no answer comes in time. `busy`: another browser task works in the box meanwhile, which stays
   * up for it.
   */
  waiting(runId: string, busy?: boolean): void;
  /**
   * It ended: its box parks after a while unless another starts, or at once when `close` says so, as an opened browser's does (rule 101).
   * `busy`: another browser task works in the box meanwhile, so the box stays up for it. `held`: the person held its browser, or was handed it,
   * as it ended, so a page they were typing on is not pictured. `thread`: the side thread the run worked in, if any, since the live run is gone by
   * now and a run reloaded after a restart was never launched here.
   */
  ended(runId: string, close?: boolean, busy?: boolean, held?: boolean, thread?: string): void;
  /** The person, holding its browser, answered it in words instead of handing the browser back: the box's control comes back (rule 343). */
  released?(runId: string): void;
  /**
   * An opened browser's page (the commands spec, rule 100), once `launched` brought its box up: `url` in a tab in front, or a blank tab. The
   * site its page is on, if it has one; undefined when the box couldn't be started or reached.
   */
  open?(runId: string, url: string | undefined): Promise<{ readonly site?: string } | { readonly failed: OpenFailure } | undefined>;
}

/** What a run's tool reaches of the run itself: its id, and the ways it waits on one of the person's devices. */
export interface RunWork {
  readonly runId: string;
  /** From inside the run: it waits once its step ends, until a device host it may call connects or `until` passes. */
  waitForHost(until: number): Promise<void>;
  /** A call it made waits on the person's answer on a device, or no longer does: told to the person's devices as a wait. */
  asking(asking: boolean): void;
  /** A browser task's own ways; absent for any other run. */
  readonly browser?: BrowserWork;
  /**
   * A plain task's browser, leased at the first browser command: the same ways a browser task has, which do nothing until `lease` ran.
   * Absent for a browser task, which holds its browser from its start, and in a mode that has none.
   */
  readonly lazyBrowser?: BrowserWork;
  /** Takes the browser for a task that has none yet, once: their Chrome first, else a place of your own browser, which it waits for when every one is taken (rule 82). */
  lease?(signal: AbortSignal): Promise<void>;
  /** The skill the run follows from its first step, when the run that started it did (the commands spec, rule 184). */
  readonly skill?: FollowedRef;
}

/** A question a task asked the person and how they answered: the label of an option they tapped is words the task wrote, so it is marked. */
export interface PersonExchange {
  readonly question: string;
  readonly answer: string;
  /** The answer was an option of a question the task asked (a card or a quick reply), words the task wrote, and not the person's own. */
  readonly viaOption: boolean;
}

/**
 * Only what the person themselves said to a task, apart from every word the task, a page or your Sylo wrote: the start words of their own turn,
 * the messages they typed since, and each question the task asked them with the answer they gave. Nothing here is the brief, a relay or the question's
 * own words standing in for an answer.
 */
export interface PersonSaid {
  readonly words: readonly string[];
  /** The `seq` of the message each of `words` came in, where the mail had one (the same order); a message's place is what the delivery ledger of `sylo remote` is kept by. */
  readonly seqs?: readonly (number | undefined)[];
  readonly exchanges: readonly PersonExchange[];
}

/** What a browser task's command line tells the run of what happened in the box. */
export interface BrowserWork {
  /** The page it's on is on another site now, by its host: the run's updates say so (the client protocol, rule 337). */
  site(host: string | undefined): void;
  /** A call took this long in the box: what counts toward its box time, never a wait on the person. */
  worked(ms: number): void;
  /** It looked at a page: its address, and whether that page refuses it or is a check for people. A new address is progress; a refusal, or a check that stands, is stuck. */
  looked(url: string, standing: Standing | undefined): void;
  /** The box carried out one of its calls. */
  acted(): void;
  /**
   * What a call of the task did, as a step of its record (client protocol, rule 849): the box's answer, and the elements the task had seen before
   * it (`browserStep` says the title and the second line). `site` is the host of the page it ended on. A look at a page the last step already
   * looked at adds none, and an open that brought the task to a new site is that site's "Opened …" step already.
   */
  did(observation: Observation, known: readonly KnownElement[], site: string | undefined): void;
  /** One content-free line for the task's record (fixed words only), as a step of it: a stopped sign-in names its reason and fill step. */
  noted?(line: string): void;
  /**
   * It met a step only the person may take: it asks them to take over (rule 342) once it asks, until they answer. `"signin"` is the sign-in's own word
   * that the person has to act now (the edge's sign-in attempt): its line in the chat says they're wanted to sign in, even while a Vault request waits.
   */
  handOver(need?: HandNeed): void;
  /** Whether the person holds the browser now (rule 341): its actions then reach no box (the commands spec, rule 86). */
  held(): boolean;
  /**
   * True: a held press's go-ahead is asked for as a yes and pressed by the task itself (the commands spec, rule 85), in place of handing
   * it over. Absent: a held press is handed over.
   */
  pressAsks?: true;
  /**
   * A press was held for the person's go-ahead (`true`) or one went (`false`), with `pressAsks`: where a run follows it, the question the task asks next goes to the
   * person themselves, not the conversation. Memory only. Absent where nothing follows it.
   */
  pressHeld?(held: boolean): void;
  /** True: a held press's question and a question about paying go to the person itself: the task's `sylo task ask` then says so (`TaskAskChoices.direct`). Absent: neither. */
  asksDirect?: true;
  /**
   * What it was asked to do, as a press is judged against it (the commands spec, rule 85): its brief, then each message of the person's and
   * each relay of your Sylo's it has taken since, in order. Memory only: after a restart only the brief and what it takes from then count.
   */
  asked(): string;
  /**
   * What the person themselves said to it (`PersonSaid`), which is all a site of theirs may be chosen from (the commands spec, rule 85): `asked` mixes in the
   * brief the model wrote, what your Sylo passed on and the task's own questions, none of which is theirs.
   */
  said(): PersonSaid;
  /** Its current tab is in the person's own Chrome now, or back in your own browser: a check there is given the longest time (the commands spec, rule 85). */
  inChrome(on: boolean): void;
  /** Its command went on in their Chrome because a page of your own browser refused it (the commands spec, rule 140): the steps say so. */
  wentOn(): void;
  /**
   * It was asked for in their Chrome, which could not take it (not connected, several and none chosen, or the one line serving another of theirs):
   * it stays in their Chrome, its card says why, and it may not go to your own browser until the person's own message reaches it (`mayLeaveChrome`,
   * the commands spec, rule 140). Nothing for a task that was not asked for in their Chrome.
   */
  chromeMissed(why: ChromeMiss): void;
  /** Whether a command of the task may move it from their Chrome to your own browser: false from the time their Chrome could not take what the person asked for, until their own message reaches it. */
  mayLeaveChrome(): boolean;
  /**
   * A place of your own browser for a task in their Chrome that has to leave it (rule 82), taken in one step so no other task can take it between
   * the check and the move: the one gate for every such move. It resolves at once when a place is free, and otherwise the task is Queued, its card
   * naming no Chrome, until one is; a task that already has a place there resolves at once. The place is the task's for good once its current tab is
   * in your own browser, else `releaseCloud` gives it back. Rejects with the signal's reason when the task is stopped while it waits.
   */
  cloudPlace(signal: AbortSignal): Promise<void>;
  /**
   * Takes a place of your own browser for a command that opens a page there from their Chrome, or says there is none (rule 82). The place counts
   * from now, before the page opens, until `releaseCloud` or until the task's current tab is there.
   */
  reserveCloud(): boolean;
  /** Gives back what `reserveCloud` took, when the command did not take the task to your own browser. */
  releaseCloud(): void;
}

/** Why a task asked for in their Chrome is not in it. */
export type ChromeMiss = "not_connected" | "several" | "other_browser";

/** Content-free: counts, codes and durations. */
export interface RunReport extends AgentRunResult {
  /** How it ended, as the person's devices hear it. */
  readonly ended: RunEndFrame["outcome"];
  readonly durationMs: number;
  readonly notice: Notice | undefined;
  /** The one line of its own it ended with, when nothing else told its end (`closingOf`): which kind, never its words. */
  readonly closing?: ClosingCause;
  /** The run was one the host moves itself (an import): it earns nothing as a task done does. */
  readonly external?: true;
  /** Why it ended when it was no work of its own (`unused`: an opened browser nobody used); such an end earns nothing as a task done does. */
  readonly reason?: RunEndReason;
  /** `Run.cleanStart`, as the run had it to its end. */
  readonly cleanStart?: true;
}

export interface RunsOptions {
  /** How long a finished task's chat may go without a line about its result before Sylo writes one itself (`REPORT_TOLD_MS`). */
  readonly toldMs?: number;
  readonly limits?: RunLimits;
  /**
   * Lab (a mode whose skills hold create-an-app): whether words ask for an app. A task the person's own turn started (their words, nothing outside read) is decided once at its
   * start, from their words or its brief, and the decision is kept with its checkpoint; any other start is never an app ask.
   */
  readonly appAsk?: (text: string) => boolean;
  /** A browser task's limits; its box time is `maxBoxMs`. */
  readonly browserLimits?: RunLimits;
  readonly maxBoxMs?: number;
  /** How long a browser task may stand on a check for people or move nothing before the person is asked, and how long they have to answer. */
  readonly watch?: WatchTimes;
  /** The most runs that go at once, or how many now (the person's own number of tasks at once): one started past it waits its turn (`maxWaiting`) and starts by itself when one ends. */
  readonly maxRuns?: number | (() => number);
  /**
   * The most runs that wait for a place among those that go (a number, or how many now); one started past that is refused. A quiet host's choice (a routine
   * names 0: it skips a firing while one runs). The person's own Sylo never passes it, so the queue's guard (`MAX_QUEUED_RUNS`) is the only limit there.
   */
  readonly maxWaiting?: number | (() => number);
  /** The tasks as the conversation's prompt lists them also say when each started and the asks it carries (`PromptInput.ledger`). */
  readonly ledger?: boolean;
  /** How many browser tasks work in the browser at once, each in a window of its own (the commands spec, rule 82); the rest wait. */
  readonly browserSlots?: number | (() => number);
  /** How long an opened browser stays open with nobody watching or driving it (the commands spec, rule 101). */
  readonly openIdleMs?: number;
  /** How long a task holds the runs' lock before it is said in the log (`LOCK_SLOW_MS`). */
  readonly lockSlowMs?: number;
  /** How long the command that opens a browser waits to learn whether it opened (rule 100). */
  readonly openWaitMs?: number;
  /** A run starts steps for about this long in one slice, then yields to the next, so an alarm busy with runs ends often. */
  readonly steppingMs?: number;
  /** After a step, the next starts only if the slice has this much time left: enough for a whole step. */
  readonly stepReserveMs?: number;
  /** A run resumed this many times without completing a step is given up, with a message saying so. */
  readonly maxStalls?: number;
  /** A run whose launches failed this many times in a row (threw, or the object was reset in them) is given up, the same way. */
  readonly maxRetries?: number;
  /**
   * How much a run's model thinks before each reply. Low by default: with none, it tends to end a reply on what it means to do next ("let me
   * try one more source") instead of doing it, and a reply without commands ends the run.
   */
  readonly thinking?: ThinkingLevel;
  /** How much a browser task's model thinks, in place of `thinking`: its steps are many and small. */
  readonly browserThinking?: ThinkingLevel;
  /**
   * How much a hard task's model thinks, in place of `thinking` (`hardTask`): the same model, given more room to reason. Never a browser task, whose steps
   * are many and small. Absent: a hard task thinks as any other.
   */
  readonly hardThinking?: ThinkingLevel;
  /**
   * A routine's runs (the commands spec, rule 212): one whose last reply says nothing writes nothing, neither a message nor the line of a run that
   * ended without its findings, so nothing is notified. One that failed, was cut off or reached a limit still says its line.
   */
  readonly quiet?: boolean;
  /**
   * The check-in (the client protocol, rule 896), which is a quiet run and more: its reply is held whole until it ends, so that one cut off part way
   * writes nothing, and a failed or cut-off run says nothing in the chat, since the person never asked for it and it may run up to seven times a day.
   */
  readonly checkIn?: boolean;
  /**
   * A quiet run whose reply that says nothing (".") is still a reply: it is committed, for the host's gate to read (a look routine in the lab mode, where code adds
   * the person's own news that the reply left out). The host's transcript decides whether anything is shown, as it does for a reply it cannot read.
   */
  readonly keepsNonReplies?: boolean;
  /** The most a run's brief may take in its first message, in estimated tokens, where it is not `TASK_BRIEF_MAX_TOKENS`: a routine's brief is its words and its seed. */
  readonly briefTokens?: number;
}

/** What the pre-loads of a task's first message share, in estimated tokens (a message turn's is `TURN_PRELOAD_TOKENS`). */
export const TASK_PRELOAD_TOKENS = 2400;

/** What a quiet run's model is told with its task: an empty reply is how it says nothing, and the person then gets nothing. */
export const QUIET_RUN_NOTE =
  "If you find nothing worth telling them this time, end with an empty reply: they get no message and no notification. Never write that there is nothing new.";

/** The tasks that go at once where the host names no number: the one every person starts with, on every plan and every kind of server (the commands spec, rule 82). */
export const MAX_RUNS = TASKS_AT_ONCE_DEFAULT;
/**
 * The runs that may wait for a place when every place is taken (the commands spec, rule 82): a runaway guard for a looping model, not a cap on the person's
 * tasks. Every waiting task is a lane on the work ledger, so lanes must never outrun it: the most that go (`TASKS_AT_ONCE_MAX`, 32) and this many wait make
 * 192 lanes, under half of `MAX_OPEN_ROWS` (400, asks, lanes and holds together), which leaves the rest for asks and holds.
 */
export const MAX_QUEUED_RUNS = 160;
/** How long a task waits for a place before it ends as not started: later, it would launch on the words and grants of a start the person has forgotten. */
export const ROOM_WAIT_MAX_MS = 24 * 60 * 60_000;
/** What a task shows while the tasks that go at once are all going and it waits for one to end. */
export const WAITING_FOR_ROOM_LABEL = "Waiting for other tasks";
/** The browser tasks that work in the browser at once (the commands spec, rule 82): a window each, which the container's memory carries with room to spare. */
export const BROWSER_SLOTS = 4;
/** How long a stopped run winding down holds nothing against a new one (rule 82); after it, it counts again until it has ended. */
export const STOP_GRACE_MS = 30_000;
/** A browser task's box time (the commands spec, rule 82): what its calls took, never its waits on the person. */
export const MAX_BOX_MS = 60 * 60_000;
/** What a browser task shows while another has the browser (rule 82). */
export const WAITING_FOR_BROWSER_LABEL = "Waiting for the browser";
/** What an opened browser shows while its box starts (the commands spec, rule 100). */
export const OPENING_LABEL = "Opening your browser";
/** The steps a browser task keeps of the person taking its browser and giving it back, as the app words them. */
const TOOK_CONTROL_LABEL = "You took control";
const HANDED_BACK_LABEL = "You handed it back";
const PAGE_MOVED_LABEL = "The page moved on";
const HOLD_LAPSED_LABEL = "Your screen closed, so it went on";
/** The line in the thread when the person's hold of the browser lapsed because their screen was gone, and the task went on without them. */
export const HOLD_LAPSED_LINE = "Your screen closed while you had the browser, so I took it back and carried on.";
/** How a hold of the person's ended: they handed it back, the page they were on moved on, or their screen was gone for too long. */
export type HandedBack = "person" | "moved" | "lapsed";

/** What a hand-over waits on the person for, when its caller knows: a sign-in only they can finish now. Its line in the chat names it (rule 342). */
export type HandNeed = "signin";

/** What a hand-over that waits on the person's sign-in or payment waits for (`RunsHost.signinWaitOf`): a code they type in the chat, or a Vault request. */
export type SigninWait = "texted" | "missing_code" | "vault";
const HAND_BACK_LABELS: Readonly<Record<HandedBack, string>> = { person: HANDED_BACK_LABEL, moved: PAGE_MOVED_LABEL, lapsed: HOLD_LAPSED_LABEL };
/** How long an opened browser stays open with nobody watching or driving it, unless the deployment sets another (rule 101). */
export const OPEN_IDLE_MS = 10 * 60_000;
/** How long `sylo task start --open` waits to learn whether the browser opened, so that its result never says it opened when nothing did (rule 100). */
export const OPEN_WAIT_MS = 30_000;
/** A task holding the runs' lock this long is said in the log, by name, while it still holds it and again when it ends (`Runs.#exclusively`). */
/** The most of a steer's words that the line about an unread one repeats. */
const MAX_UNREAD_WORDS = 120;
export const LOCK_SLOW_MS = 2_000;
/** What a task reads when the person handed the browser back and the page as it was couldn't be read (the commands spec, rules 87 and 102). */
export const HANDED_BACK_UNSEEN = "The person handed the browser back. Observe the page to see it as it is now.";
/** Lab: how long after a task starts its first look may take before a watch it holds opens its card without waiting longer (`#watchCeiling`). */
export const WATCH_LOOK_MS = 45_000;
/** A watch's verdict reached at a task's closing reply (`watchVerdict`): what it was, where its price came from, and whether it came at the ceiling (`WATCH_LOOK_MS`). */
export interface WatchVerdictReport {
  readonly outcome: WatchVerdict;
  readonly source: VerdictSource;
  readonly ceiling: boolean;
}

/** What a task reads when the page it was handed over changed by itself (a sign-in finished, a popup closed, or only a step of it): it goes on without a hand back, and looks to judge whether they are done. */
export const PAGE_MOVED_UNSEEN =
  "The page they were on changed. Observe it to see where it is now. If they are still in the middle of it (a sign-in step, a code, a payment), ask them again with sylo task ask --takeover and end your reply. Otherwise go on.";
/** What a hand-over reads when their hold of the browser lapsed with their screen gone: control came back to the task, and nothing they did there is known. */
export const HOLD_LAPSED_UNSEEN =
  "The person's screen closed while they had the browser, so it is back with you. They may not have finished. Observe the page to see it as it is now.";
/**
 * The line every hand back carries right after its first line, so that it sits in the head of the message and survives the cut of an older page (the
 * commands spec, rules 87 and 102). It is the browser prompt's own sentence, word for word (`prompt/browser.md`; a test holds that they match): a
 * task that has just read the page the person left would otherwise take it for one that stays, and tell them so.
 */
export const WINDOW_CLOSES = "Your window closes when your reply ends the task, so never say a page stays open.";
/** What a browser task reads when another browser task used the browser while it waited on a question of the person's (rule 82). */
export const BROWSER_LENT = "Another browser task used the browser while you waited. Observe the page to see it as it is now.";
/** The longest a new task's first message waits for what its brief calls to mind and for the Personal Info line: the recall's own wait (1.5 s) and a read or two. */
const KNOWN_WAIT_MS = 3000;
/** The longest `#prepare` waits on a skill's text or the home files for one run before that run goes without (a skill's block as "can't be read now"). */
const PREPARE_WAIT_MS = 5000;
/** How long what `#prepare` read for a run that has not launched is used before it is read again. */
const PREPARED_FRESH_MS = 60_000;
/** What a task that follows a skill is told when the skill can't be read: no command runs here. */
const CANNOT_READ_SKILL =
  "This task follows a reviewed skill that can't be read now, so no command runs here. Tell the person plainly that you could not do it, in one short message.";
const STEPPING_MS = 3 * 60_000;
const STEP_RESERVE_MS = 5 * 60_000;
const MAX_STALLS = 3;
const MAX_RETRIES = 3;
const RUN_ID_LENGTH = 8;
const MAX_TITLE = 80;
const NEUTRAL_TITLE = "Task";
/** The longest step label and the longest brief a run's frames carry (client protocol, rules 278 and 280). */
const MAX_STEP_LABEL = 80;
/** The kind of step the words in a piece of mail make (rule 790); an outcome makes none. */
const STEP_OF_MAIL: Readonly<Record<RunMail["from"], "steer" | "told" | undefined>> = { person: "steer", relay: "told", outcome: undefined };
const MAX_BRIEF = 600;
/** The longest question and one-line summary a run's frames carry, and how often its Sparks go out on their own (client protocol, rules 633 and 634). */
const MAX_QUESTION = 600;
/** The longest a done task head may take to write before its end keeps the first sentence of what the task wrote instead. */
export const HEAD_MS = 3_000;
const SPARKS_EVERY_MS = 10_000;
/** A peek at the runs going also shows the runs that ended this recently, at most this many. */
const RECENTLY_MS = 60 * 60_000;
const MAX_RECENT = 4;
/** The most of a task's reply that an answer about the ended task repeats: its first line, cut. */
const MAX_SAID = 100;
/** How long after it ends a task's job is held from a start of the same job by a later message (`Runs.#startedBefore`): a status question's span. */
export const RESTARTED_WITHIN_MS = 10 * 60_000;
/** How many of the person's most recent turns a refusal of their Chrome is remembered for (`startRefusal`). */
const MAX_REFUSED_TURNS = 16;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * The most words a task's reply may have and still be held back as a promise of work it didn't start: a longer one is an answer, whatever it
 * says it could do next, and goes to the person as it is rather than waiting on what the model writes after a note.
 */

/** Your Sylo's own words about a run that ended without its findings: never an error code, a limit or how it works inside. */
export const RUN_NOTICES: Readonly<Record<Notice, (title: string) => string>> = Object.freeze({
  lost_thread: (title: string) => `Sorry, I got stuck on "${title}" and had to stop. Want me to try again?`,
  unanswered: (title: string) => `Sorry, I got stuck on "${title}" and had to stop. Want me to try again?`,
  partway: (title: string) => `Sorry, I got stuck on "${title}" and had to stop. Want me to try again?`,
  out_of_room: (title: string) => `"${title}" needed more digging than I could do in one go, so I stopped there. Want me to keep going?`,
  day_limit: (title: string) => `I had to stop "${title}" because I've reached my limit for today. Ask me again tomorrow and I'll pick it up.`,
  sparks_out: (title: string) => `I had to stop "${title}" because I've used up this week's Sparks. Ask me again once they refill and I'll pick it up.`,
  // A task that acted before the cap says the same as one that did not: it stopped, and the ask can be made again.
  day_limit_partway: (title: string) => `I had to stop "${title}" because I've reached my limit for today. Ask me again tomorrow and I'll pick it up.`,
  sparks_out_partway: (title: string) => `I had to stop "${title}" because I've used up this week's Sparks. Ask me again once they refill and I'll pick it up.`,
  stuck: (title: string) => `I stopped "${title}": it was stuck on a check I couldn't get past, and I didn't hear back. Want me to try again?`,
  stalled: (title: string) => `I stopped "${title}": it had stopped moving, and I didn't hear back. Want me to try again?`,
  no_answer: (title: string) =>
    `I stopped "${title}": it was waiting on you (to sign in, take over, or finish a step on your phone or Mac) and I didn't hear back. Ask me again when you're ready.`,
  not_started: (title: string) => `I couldn't start "${title}": my other tasks kept every place for too long. Want me to try again?`,
  model_down: (title: string) => `I had to stop "${title}": having trouble reaching the model (${MODEL_PROBLEM_WORDS.down}). Ask me again in a moment.`,
  model_overloaded: (title: string) =>
    `I had to stop "${title}": having trouble reaching the model (${MODEL_PROBLEM_WORDS.overloaded}). Ask me again in a moment.`,
  model_rate_limited: (title: string) =>
    `I had to stop "${title}": having trouble reaching the model (${MODEL_PROBLEM_WORDS.rate_limited}). Ask me again in a moment.`,
  model_refused: (title: string) => `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.refused}). Check the key in Settings.`,
  model_no_money: (title: string) =>
    `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.no_money}). Top up the account, or switch back to Sylo in Settings.`,
  model_bad_model: (title: string) =>
    `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.bad_model}). Pick another model in Settings.`,
  model_signed_out: (title: string) =>
    `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.signed_out}). Sign in to ChatGPT again in Settings.`,
  model_not_eligible: (title: string) =>
    `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.not_eligible}). ${CHATGPT_NOT_ELIGIBLE_TEXT}`,
  model_plan_limit: (title: string) =>
    `I had to stop "${title}": having trouble reaching your model (${MODEL_PROBLEM_WORDS.plan_limit}). Ask me again once your ChatGPT plan's limit resets.`,
});

/**
 * What stopped a run, as `Runs.stop` is told: the person (their Stop, or Not now on a hand-over), a sign-in or a payment they turned down, a hand-over
 * nobody took, their browser going, the conversation's own cancel (the turn that cancelled is speaking), or the thread being erased (the chat is going).
 * The last two leave no closing line; each of the others has one (`CLOSING_LINES`).
 */
export type StopCause = Exclude<ClosingCause, "done"> | "conversation" | "erased";

/**
 * The one line a task that reports to the conversation says of its own when nothing else tells its end (rule 82): a task stopped having written nothing
 * (the conversation has no result to tell), and one done with nothing written. Never an error code or a limit; the title is quoted as `RUN_NOTICES` does.
 */
export const CLOSING_LINES: Readonly<Record<ClosingCause, (title: string) => string>> = Object.freeze({
  done: (title: string) => `"${title}" is done.`,
  person: (title: string) => `Stopped "${title}", as you asked.`,
  signin_declined: (title: string) => `You said no to the sign-in, so I stopped "${title}".`,
  payment_declined: (title: string) => `You said no to the payment, so I stopped "${title}".`,
  handover_lapsed: (title: string) => `I stopped "${title}": it waited for you to take over, and the wait ran out.`,
  browser_gone: (title: string) => `Something kept closing my window in your Chrome, so I stopped "${title}".`,
});

/** The id a run's closing line is committed under: the run's own, so any path that says it twice lands on one message (the store keeps one per id). */
export function closingId(runId: string): string {
  return `end-${runId}`;
}

/**
 * Whether the conversation tells a task's end: its result is handed over (`TaskReports`). The test `#postReport` holds to, and the one `closingOf` is
 * the other side of, so an end is told by one of them and never both or neither: words, or a task that failed (it always says why).
 */
export function reportTold(end: Pick<RunEnd, "report">, ending: RunEndFrame["outcome"]): boolean {
  return end.report !== undefined && (end.report.text.trim() !== "" || ending === "failed");
}

/**
 * Which closing line a run ends with, if any. Only a task that reports to the conversation has one, and only when nothing else tells its end: not its
 * own notice (a limit, a model that cannot be reached), not the conversation's telling of its result, not a stop the conversation or an erasure made.
 */
export function closingOf(end: RunEnd, reports: boolean, stop: StopCause | undefined): ClosingCause | undefined {
  if (!reports || end.noticeId !== undefined) {
    return undefined;
  }
  const ending = endingOf(end.result);
  if (reportTold(end, ending)) {
    return undefined;
  }
  if (ending === "done") {
    return "done";
  }
  if (ending !== "stopped" || stop === undefined || stop === "erased") {
    return undefined;
  }
  // A stop the conversation made has its words in the turn's reply.
  return stop === "conversation" ? undefined : stop;
}

/** How many messages after a task's end are looked through for a word of the conversation's about its result. */
const TOLD_LOOKBACK = 400;
/** How much of a task's own words its fixed line carries. */
const TOLD_WORDS = 300;

/**
 * The one line a finished task's chat is owed when no turn has told the result (I1): the task's title, then the first of its words. A task that wrote
 * none says why it ended, else only that it did.
 */
export function toldLine(title: string, ending: RunEndFrame["outcome"], report: { readonly text: string; readonly why?: string }, language?: string): string {
  const held = noticeWordsFor(language);
  const words = Array.from(oneLine(report.text !== "" ? report.text : (report.why ?? "")));
  if (words.length === 0) {
    return ending === "done" ? (held?.closing ?? CLOSING_LINES).done(title) : (held?.unfinished(title) ?? `"${title}" ended without finishing.`);
  }
  return `"${title}": ${words.slice(0, TOLD_WORDS).join("")}${words.length > TOLD_WORDS ? "..." : ""}`;
}

/** How many messages after the one that asked for a run's work are looked through for the person's newer ones. */
const LATE_LOOKBACK = 64;

/** Where a run's checkpoint is kept: apart from the front turn's, whose key has no colon. */
export function runCheckpointKey(runId: string): string {
  return `run:${runId}`;
}

/** Where a run's count of launches begun and not seen through is kept beside its checkpoint (`Runs.#launchBegun`): a number, nothing of the run's. */
function runLaunchesKey(runId: string): string {
  return `run-launches:${runId}`;
}

/** A count of launches as it is kept; anything that is not one reads as none. */
function launchesOf(stored: Uint8Array | undefined): number {
  const count = stored === undefined ? 0 : Number(new TextDecoder().decode(stored));
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

const QUESTION_START = /^(?:what|which|when|where|who|why|how|is|are|can|could|should|do|does|did|will|would)\b/i;

/** Whether a message reads as a question of its own rather than an answer: it ends with a question mark, or starts like a question. */
export function isQuestion(text: string): boolean {
  const trimmed = text.trim();
  return /\?\s*$/.test(trimmed) || QUESTION_START.test(trimmed);
}

/**
 * A task as it starts: what the command asked for, and where it came from. The command cannot say it (`NewRun` has no source); the starting work does, always,
 * so a start that forgets it does not compile and no task reads as the person's own ask by default.
 */
type SourcedRun = NewRun & {
  readonly source: WorkSource;
  readonly turn?: string;
  readonly opener?: string;
  /** The acts (`encodeAct`) the starting run is barred from, which the task is barred from too (`ActsMade`). Said by the loop alone, never by a command. */
  readonly barred?: readonly string[];
  /** What the start gave before it was named (`#named`), set by the loop alone. */
  readonly given?: { readonly title: string; readonly brief: string };
  /** Kept with the run (`Run.cleanStart`). Said by the loop alone, never by a command. */
  readonly cleanStart?: true;
};

/** Work the host does itself, to be shown as a run (client protocol, rule 297). */
export interface NewExternalRun {
  readonly runId: string;
  /** What it is: an import shows as that kind on the wire, a phone call's run as a task. */
  readonly kind: "import" | "call";
  readonly title: string;
  readonly brief?: string;
  /** Where it came from (client protocol, rule 1029): the host says, as it knows what started the work. */
  readonly source: WorkSource;
}

/** The host's way to its own runs. Each call is handled in its turn among the runs'. */
export interface ExternalRuns {
  /** Opens the run, at progress 0. False when a run of that id is going or has gone, so opening again changes nothing. */
  open(request: NewExternalRun): Promise<boolean>;
  /** Starts the step `label`, and raises the progress to `percent` when given (never lowering it). A run that isn't going is left. */
  step(runId: string, label: string, percent?: number): Promise<void>;
  /** The run waits for `label` (shown on devices), or no longer does. */
  hold(runId: string, label: string | undefined): Promise<void>;
  /** Ends the run. */
  end(runId: string, outcome: "done" | "failed"): Promise<void>;
  /** Ends the run `stopped`, as the person's `stop` naming it does: what it had sent stays. A run that isn't going is left. */
  stop(runId: string): Promise<void>;
  /** Whether an external run of this id is going. */
  has(runId: string): boolean;
}

/** A run that hasn't ended, the question it waits on, and how it waits on a device. */
interface Live {
  run: Run;
  asked: Asked | undefined;
  /** It waits for a device host to connect, until this time. */
  hostWait: number | undefined;
  /** A call it made waits on the person's answer on a device: kept in memory, as the call is. */
  asking: boolean;
  /** A press is held for the person's go-ahead (`BrowserWork.pressHeld`): its question goes to them directly, until a press goes or the run takes a message. Memory only. */
  goAhead?: boolean;
  /** What an external run waits for, if it does: kept in memory, as an Ask is. */
  holding?: string | undefined;
  /** What its first message adds after the brief (`#known`), begun as it started so the launch finds it made; memory only, taken once. */
  known?: Promise<string | undefined> | undefined;
  /** The turn that started it was the person's own, live, so it may read their sensitive facts (rule 372); the checkpoint keeps it across a restart. */
  readsSensitive?: true;
  /** The person asked for the task's first page to open in their own Chrome (the commands spec, rule 140); the checkpoint keeps it across a restart. */
  place?: "chrome" | undefined;
  /** With `place`: the name of the one of their browsers it was asked for in; the checkpoint keeps it across a restart. */
  on?: string;
  /** With `place`: it is in your own browser now, as a command took it there; the checkpoint keeps it across a restart. */
  missedChrome?: true;
  /** With `place`: their Chrome could not take what the person asked for, so the task may not go to your own browser until their own message reaches it; the checkpoint keeps it across a restart. */
  chromeHeld?: true | undefined;
  /** When the hold was set: only a message of the person's sent after it lifts it. */
  chromeHeldAt?: number | undefined;
  /** The skill the starting run followed; the task follows it too. The checkpoint keeps it across a restart. */
  skill?: FollowedRef;
  /** Lab: a code job (its brief opened with the session's start, before naming or a steer rewrote it); its commands wait on that start (`codeJobGate`). Memory only. */
  codeJob?: true;
  /** The title and brief the start gave, before it was named (`#named`): a second start of the same message is found by them too. Memory only. */
  given?: { readonly title: string; readonly brief: string };
  /** The seq of the person's message the starting turn had taken, when it answered one: what a late first message of the run quotes (`#lateAsk`). The checkpoint keeps it across a restart. */
  startedBy?: number;
  /** The intake plan of the turn started it (`IntakeMark`): `left` is whether the plan left a thing for the turn's model. Memory only: a restart forgets it. */
  intake?: { readonly left: boolean };
  /** The box carried out one of its calls (`BrowserWork.acted`): from then on a run is not given up for a better place. Memory only. */
  acted?: true;
  /** Its first message has been written, so none after it quotes the ask again. Memory only: after a restart a run's first message to come is taken for its first. */
  quoted?: true;
  /** For each piece of mail your Sylo passed on, the seq of the person's message the turn was answering, until the run takes it. Memory only: a restart forgets it. */
  relayedFor?: Map<number, number>;
  /** A browser task waiting for the browser while another has it; it launches once that one ends or waits on the person. */
  queued?: boolean;
  /**
   * A task that waits for a place among the tasks that go at once (`maxRuns`): it launches once one ends, and counts as `queued` to everything that looks
   * at what is launched. The checkpoint keeps it across a restart.
   */
  roomWait?: boolean;
  /** Memory only: a command of a task in their Chrome is opening a page in your own browser, and the place it will take counts from now (`reserveCloud`). */
  cloudReserved?: boolean;
  /** Memory only: a task in their Chrome that must leave it waits Queued for a place of your own browser (`cloudPlace`); nothing names their Chrome for it meanwhile. */
  cloudWait?: boolean;
  /** Another browser task used the browser while this one waited on the person's answer: memory only, it reads the note once it goes on. */
  lent?: boolean;
  /** The site a browser task is on, by its host, which its updates say. Memory only: the next page says it again. */
  site?: string | undefined;
  /** The sites a browser task's page reached, by host, in order and once each; the ended record keeps them. Memory only, as `site` is. */
  visited?: string[];
  /** The site the task reached last, until the step of the call that brought it there is written: that step is the site's own "Opened …". */
  freshVisit?: string | undefined;
  /** It asked the person to take over, until they answer it (rule 342). */
  handover?: boolean;
  /**
   * The sign-in it waits on is Sylo's own work (`awaitSignIn` with `quiet`): the run holds as for any request but stays `running` and says nothing of a wait, until
   * the sign-in truly needs the person (`signInNeedsPerson`). Memory only: a run restored after a restart holds as the default does.
   */
  quietSignIn?: boolean | undefined;
  /** The sign-in attempt that turned to the person (`signInNeedsPerson`), until it is back at work: a quiet hold of its wait that comes after shows the wait. Memory only. */
  personWantedBy?: string | undefined;
  /** When the page was last handed to the person (asked to take over, or taken): a move of the page that happened before this is no answer to it. Memory only. */
  handAt?: number | undefined;
  /**
   * A hand-over met mid-step whose line in the chat waits for the step's end, when it is known whether the task's own words asked the person (rule 342);
   * `firm` when the sign-in said the person must act, so a Vault request waiting is no reason to leave it unsaid. Memory only.
   */
  needLine?: { readonly need?: HandNeed; readonly firm: boolean } | undefined;
  /** Its starting words, when they are the person's own, gave a password (`givesPassword`): its hand-over's line says your Sylo types none. Memory only, read at each launch. */
  passwordGiven?: boolean | undefined;
  /** The person was told of this wait on them, by the hand-over's line or by the task's own question, until the task goes on. Memory only. */
  needSaid?: boolean | undefined;
  /**
   * Its brief is the person's request (the commands spec, rule 85): the turn that started it was their own and had read no outside content.
   * The checkpoint keeps it across a restart.
   */
  ownBrief?: true | undefined;
  /** Its start decided it was an app ask (`RunsOptions.appAsk`). The checkpoint keeps it across a restart. */
  appAsk?: true | undefined;
  /** The mail your Sylo passed on from a turn that was the person's own and had read no outside content, by id. Memory only. */
  ownRelays?: ReadonlySet<number>;
  /** The mail it passed on from work that said it had nothing from outside (`cleanStart`), by id. Memory only. */
  cleanRelays?: ReadonlySet<number>;
  /** The photos a piece of mail brings a task that is working, by the mail's id. Memory only, until its next launch, which shows them from its checkpoint. */
  givenPhotos?: ReadonlyMap<number, readonly string[]> | undefined;
  /** The question it last asked the person, until their answer is taken. Memory only. */
  question?: string | undefined;
  /**
   * The person's request since it started, in order (`BrowserWork.asked`): the person's own messages it has taken, each with the question it
   * answered, and what your Sylo passed on from their own turns. Memory only.
   */
  words?: string[];
  /** Their own words since it started, without the questions it asked (`Goal.added`). Memory only. */
  added?: string[];
  /**
   * What the person typed since it started (`BrowserWork.said`), apart from what the task wrote: their messages with no question to answer, and each
   * question the task asked with the answer they gave, marked `tapped` when the answer is the label of an option they tapped on its card. Memory only.
   */
  said?: { words: string[]; seqs: (number | undefined)[]; exchanges: PersonExchange[] };
  /**
   * A device took a hand-over it asked for, and the task is still held: it is the person's to finish, which `handingOver` says until the task is
   * released. Memory only, as a restart forgets what `hadFill` does too.
   */
  handedOver?: boolean;
  /** The person holds its browser (rule 341): it launches no step until they hand it back or answer it, as its checkpoint keeps. */
  control?: boolean;
  /** The screen that holds it (capability `screen_holds`), set and cleared with `control` in one write, as its checkpoint keeps; words only, it grants nothing. */
  heldBy?: string | undefined;
  /** A browser opened for the person (the commands spec, rule 100), until a note makes it a task of its own; `opened` once it was handed over. */
  open?: boolean;
  opened?: boolean;
  /** A view of its browser is open on one of the person's devices: memory only, as the views are. */
  viewed?: boolean;
  /** Since when nobody has watched or driven an opened browser (rule 101); undefined while someone does. */
  idleFrom?: number | undefined;
  /** The Sparks a helper's frames last said it had used, and when (rule 634): memory only, the next step says it again. */
  sparks?: number;
  sparksAt?: number;
  /**
   * The marks of its checkpoint that say what it waits on, kept while it is parked (`#open`, `#paused`), so a drive with nothing new for it opens nothing: let go at
   * every write of its checkpoint (`#putCheckpoint`). Memory only.
   */
  parked?: ParkMarks | undefined;
  /** How many times its checkpoint was written here, so marks read before a write are never kept after it (`#parkAs`). */
  written?: number;
}

/** What a parked run's checkpoint says it waits on, which is all a drive reads of it to leave it parked (`#parks`). */
type ParkMarks = Pick<RunCheckpoint, "paused" | "asked" | "hostWait" | "control">;

/** The marks a parked run is kept by (`Live.parked`), taken from its checkpoint. */
function parkMarksOf(checkpoint: RunCheckpoint): ParkMarks {
  return {
    ...(checkpoint.paused === undefined ? {} : { paused: checkpoint.paused }),
    ...(checkpoint.asked === undefined ? {} : { asked: checkpoint.asked }),
    ...(checkpoint.hostWait === undefined ? {} : { hostWait: checkpoint.hostWait }),
    ...(checkpoint.control === undefined ? {} : { control: checkpoint.control }),
  };
}

/** A run working here, in this slice. */
/** What a launch needs that waits on others (`Runs.#prepare`): the skill's text, and the home files' slots. */
interface Prepared {
  readonly at: number;
  readonly skill: readonly [string | undefined, string | undefined];
  readonly slots: PromptSlots | undefined;
}

/** The head a done task's end was written (`Runs.#headOf`): its line, and the account under it when one was kept. */
interface Head {
  readonly line: string;
  readonly debrief?: string;
}

interface Running {
  readonly runId: string;
  /** The newest checkpoint, its `run` what the agent last saved: what every write stores. */
  checkpoint: RunCheckpoint;
  agent: AgentRun | undefined;
  writing: Promise<void>;
  /** The first message a helper wrote in this slice, which its end's summary is made of where no head was written for it (rule 634). */
  reply?: string;
  /** A message of this run held a `Fares` or a `Stays` block: the list a travel skill ends on is on screen. */
  listed?: boolean;
  /** What a task that reports to the conversation wrote, message by message, in place of messages of its own (rule 82). */
  report?: string[];
  /** Lab: the task found the target already met (`--met`, or a grounded `--price`), its starting turn's watch card withdrawn: its closing reply says so in code's words (`closingWords`). Memory only. */
  met?: true;
  /** Lab: the line the watch's card opened with before the closing reply (the ceiling, `#watchCeiling`), told once with that reply. Memory only. */
  watchLine?: string | undefined;
  /** Lab: the price the task gave with `sylo task finish --price`, which `watchVerdict` checks against what it read. Memory only. */
  price?: number;
  /** The person stopped it. */
  stopped?: true;
  /** What stopped it: the first cause wins, as the stop does. */
  stopCause?: StopCause;
  /** When it was stopped: for a short while after, it holds nothing against a new run (`#stopping`). */
  stoppedAt?: number;
  /** The watch stopped it: nobody answered when it stood on a page it couldn't get past, or (`waited`) on a step only the person could take. */
  stuck?: Stuck | "waited";
  /** Its closing call is under way (`#closingAnswer`): a stop ends it. */
  closing?: AbortController | undefined;
  /** Its agent is its own model run, whose result names every act and press its commands made (`AgentRunResult.acts`, `pressed`); a stand-in's result knows none. */
  records?: true;
}

/**
 * What the intake plan of the turn is doing, as the starter reads it (`Turns.intake`): `executing` while its commands run, which is when a start is the plan's and not
 * the turn model's, and `left` when it left a thing for the model (an item routed to `answer`), so the model's own start for the message may be another ask.
 */
export interface IntakeMark {
  readonly executing: boolean;
  readonly left: boolean;
  /** What finished looks like for the plan item whose commands run now, from the person's words alone; the task that item starts keeps it. A command never says it. */
  readonly done?: string;
  /** With `done`'s item: its own words, set only when the plan has two or more jobs; the task that item starts is handed these and not the whole message. */
  readonly words?: string;
}

/** What a conversation says of the work it starts (client protocol, rules 172 and 1029): where it came from, the turn, and the message that opened the reply. */
interface StartingFrom {
  readonly source: () => WorkSource;
  readonly turn?: () => string | undefined;
  readonly opener?: () => string | undefined;
  /** The acts the starting turn is barred from (`Turns.barOf`): a task it starts is barred from them too, so a task is no way round the bar. None where it has none. */
  readonly barred?: () => readonly string[];
}

/**
 * The run a conversation starts from a command's flags. A command builds a task from its flags and has no say in where it came from: the starting work does.
 * A Hub app's call is the one code that names itself, keeping the thread of the turn it was called in.
 */
function sourcedRun(starter: StartingFrom, named: NewRun, from: Parameters<BackgroundRuns["start"]>[2]): SourcedRun {
  const {
    source: _unsaid,
    turn: _unnamed,
    opener: _unopened,
    barred: _unbarred,
    cleanStart: _unproven,
    ...flags
  } = named as NewRun & {
    readonly source?: unknown;
    readonly turn?: unknown;
    readonly opener?: unknown;
    readonly barred?: unknown;
    readonly cleanStart?: unknown;
  };
  const turn = starter.source();
  const barred = starter.barred?.() ?? [];
  const turnId = starter.turn?.();
  const openerId = starter.opener?.();
  // Only a hub app's call names itself (`by: "app"` and an app id): any other `from` is ignored, so the one code that says it stays the hub app's.
  const hubCall = from !== undefined && from.by === "app" && isHubApp(from.app) ? from : undefined;
  const source: WorkSource = hubCall === undefined ? turn : { ...hubCall, ...(turn.thread === undefined ? {} : { thread: turn.thread }) };
  return {
    ...flags,
    source,
    ...(turnId === undefined ? {} : { turn: turnId }),
    ...(openerId === undefined ? {} : { opener: openerId }),
    ...(barred.length === 0 ? {} : { barred }),
  };
}

/** What the command that opened a browser learns of it: settled once, by the opening's end or its failure. */
interface Opening {
  readonly settled: PromiseWithResolvers<OpenOutcome>;
  /** Whether the command is waiting for the outcome now, and will tell the model: then a failure posts no notice of its own. */
  heard: boolean;
  /** Why the page didn't open, as the box said. */
  failure?: OpenFailure;
  /** The command stopped waiting before the outcome: the run's end drops this record. */
  gaveUp?: true;
}

/** The hook that places a task's map pins, booked on the task's own guards: none where the host has none (every mode but lab's). */
function placeFor<C>(host: RunsHost<C>, runId: string): ((text: string) => Promise<string>) | undefined {
  const place = host.placeBlock;
  return place === undefined ? undefined : (text) => place.call(host, text, runId);
}

/** The sources of a task's replies: named from its own results, and its links kept where its record says the person wanted them; none where the host has none (every mode but lab's). */
function sourcesOfRun<C>(host: RunsHost<C>, links: boolean): Pick<AgentRunOptions<C>, "sources" | "plainLinks" | "keepsLinks"> {
  // Where the host names sources (lab), its replies pass the one reply boundary too: no citation in the words, the sources under the last message.
  return host.sources === undefined ? {} : { sources: {}, plainLinks: true, keepsLinks: () => links };
}

export class Runs<C> {
  readonly #host: RunsHost<C>;
  readonly #limits: RunLimits;
  readonly #browserLimits: RunLimits;
  readonly #maxBoxMs: number;
  readonly #watchTimes: WatchTimes;
  /** What each browser task that works here has done lately, to tell one that stands still: memory only, rebuilt from its checkpoint. */
  readonly #watches = new Map<string, BrowserWatch>();
  readonly #maxRuns: () => number;
  readonly #maxWaiting: () => number;
  readonly #ledger: boolean;
  readonly #browserSlots: () => number;
  /** A browser task is about to take the box from an opened browser it closes: that one's box stays up for it. */
  #boxWanted: boolean = false;
  /** The box parked or went and the runs that end with it are being settled: none of them closes the box again. */
  #boxGoing: boolean = false;
  readonly #openIdleMs: number;
  readonly #lockSlowMs: number;
  readonly #openWaitMs: number;
  /** The openings under way, by run: what became of each, for the command that started it. Memory only. */
  readonly #openings = new Map<string, Opening>();
  readonly #steppingMs: number;
  readonly #stepReserveMs: number;
  readonly #maxStalls: number;
  readonly #maxRetries: number;
  readonly #thinking: ThinkingLevel;
  readonly #browserThinking: ThinkingLevel | undefined;
  readonly #hardThinking: ThinkingLevel | undefined;
  readonly #quiet: boolean;
  readonly #checkIn: boolean;
  readonly #keepsNonReplies: boolean;
  readonly #briefTokens: number | undefined;
  readonly #appAskOf: RunsOptions["appAsk"];
  /** The runs that have had their one closing call in this process (`#closingAnswer`). */
  readonly #closedOnce = new Set<string>();
  readonly #live = new Map<string, Live>();
  /** The turns (the person's message a start came from) whose start asked for their Chrome and was refused it: memory only, as a turn is. */
  readonly #chromeRefusedTurns = new Set<number>();
  /** What a launch needs that waits on others, read before the lock by `#prepare` and taken by the launch. */
  readonly #prepared = new Map<string, Prepared>();
  readonly #running = new Map<string, Running>();
  /** The runs whose last launch yielded its slice and that this object has driven again since not: that relaunch is a slice's next step, not a resume (`#launch`). */
  readonly #yielded = new Set<string>();
  /**
   * Each run's count of launches begun and not seen through (`#launchBegun`, `#launchSeen`), as kept on disk beside its checkpoint and read once here. A launch that
   * throws, or that the object is reset in before it is through, stays counted, and a run whose count reaches `#maxRetries` is given up. The alarm's retry count
   * gives up nothing: the turns or any one task fail the alarm.
   */
  readonly #launchFailed = new Map<string, number>();
  /** The runs whose count of launches may be on disk now (read there as more than none, or written since): only those have it deleted (`#launchSeen`). Memory only. */
  readonly #launchesKept = new Set<string>();
  /**
   * The runs a launch of which this object has seen through: the next launch of one, its count at none, is counted in memory alone (`#launchBegun`). Memory
   * only, so the first launch of each life of the object is always written.
   */
  readonly #launchedHere = new Set<string>();

  /** Lab: a sign-in outcome that reached a run while it was writing, held until its final reply is checked (`readsOutcomeBeforeEnding`). */
  readonly #lateOutcome = new Map<string, string>();
  readonly #lateLetter = new Map<string, number>();
  /** Tasks in their Chrome waiting for a place of your own browser (rule 82), each with what lets its command go on once it has one. */
  readonly #placeWaiters = new Map<string, { readonly free: () => void; readonly stop: (reason: unknown) => void }>();
  /** The runs that ended since this object started, newest last, for a peek at what just finished. Only ever a few. */
  #ended: Run[] = [];
  /** The ended runs the person started again from their card (`retry`), by id, so a second press on the same card starts nothing more. Memory only. */
  readonly #retried = new Set<string>();
  /** The ids among `#ended` that were imports, which run on their own and are never said to a turn as a task. */
  readonly #endedExternal = new Set<string>();
  /** The first words each run that ended said in its chat (`Settled.said`), by id, for the runs in `#ended` and those settling: what the line of tasks that ended quotes. Memory only. */
  readonly #endedSaid = new Map<string, string>();
  /** The acts each run's own commands carried out, by name (`EndedTask.carried`), from the result its agent ended with: what the line of tasks that ended says it ran. Memory only. */
  readonly #endedCarried = new Map<string, readonly string[]>();
  // Starting, launching, steering, stopping and ending runs are handled one at a time, so mail is either handed to a run working here or found
  // by its next launch, and a run is never launched while it's being stopped.
  #exclusive: Promise<unknown> = Promise.resolve();
  /** The task holding the runs' lock now, for the log (`#exclusively`). */
  #holder: { readonly name: string; readonly since: number } | undefined;
  /**
   * The runs whose end is written and whose line is being said through the host's order: the rest of their end follows it (`#settle`). Each keeps how it ended
   * and the first words it says, since from here on it is ended to every reader of the turn's (the list, a peek, a steer), while its record still says it goes.
   */
  readonly #settling = new Map<string, Settled>();
  /** Those ends still to come, which a drive waits for before it returns. */
  readonly #ending = new Set<Promise<void>>();
  /** The moves of blocked tasks to the person's Chrome that are under way, by run: one at a time for a task, and the drive that began one waits for it. */

  /** The results of the tasks that ended, waiting for the conversation to tell them (rule 82). */
  readonly #reports: TaskReports;
  /** The lines finished tasks owe their chats if no turn has told the result by then (I1), and how long a turn has. */
  readonly #told: ReportClock;
  readonly #toldMs: number;
  /** The lines being said now: a drive that starts meanwhile leaves them to it. */
  #telling: Promise<void> | undefined;

  constructor(host: RunsHost<C>, options: RunsOptions = {}) {
    this.#host = readingMasked(host, ["transcript", "mail"]);
    this.#reports = new TaskReports(host.checkpoints);
    this.#told = new ReportClock(host.checkpoints);
    this.#toldMs = options.toldMs ?? REPORT_TOLD_MS;
    this.#limits = options.limits ?? BACKGROUND_RUN_LIMITS;
    this.#browserLimits = options.browserLimits ?? BROWSER_RUN_LIMITS;
    this.#maxBoxMs = options.maxBoxMs ?? MAX_BOX_MS;
    this.#watchTimes = options.watch ?? WATCH_TIMES;
    this.#maxRuns = countOf(options.maxRuns, MAX_RUNS);
    this.#maxWaiting = countOf(options.maxWaiting, MAX_QUEUED_RUNS);
    this.#ledger = options.ledger === true;
    this.#browserSlots = countOf(options.browserSlots, BROWSER_SLOTS);
    this.#openIdleMs = options.openIdleMs ?? OPEN_IDLE_MS;
    this.#lockSlowMs = lockLimit(options.lockSlowMs, LOCK_SLOW_MS);
    this.#openWaitMs = options.openWaitMs ?? OPEN_WAIT_MS;
    this.#steppingMs = options.steppingMs ?? STEPPING_MS;
    this.#stepReserveMs = options.stepReserveMs ?? STEP_RESERVE_MS;
    this.#maxStalls = options.maxStalls ?? MAX_STALLS;
    this.#maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.#thinking = options.thinking ?? "low";
    this.#browserThinking = options.browserThinking;
    this.#hardThinking = options.hardThinking;
    this.#quiet = options.quiet === true;
    this.#checkIn = options.checkIn === true;
    this.#keepsNonReplies = options.keepsNonReplies === true;
    this.#briefTokens = options.briefTokens;
    this.#appAskOf = options.appAsk;
  }

  /** Reads the runs that haven't ended, before anything reaches them. Returns whether one has work to carry on now. */
  async load(): Promise<boolean> {
    this.#live.clear();
    this.#openings.clear();
    let due = false;
    for (const run of await this.#host.runs.unfinished()) {
      const checkpoint = await this.#checkpoint(run.runId, run);
      // A task parked on the person (a card, a hand-over, their hands, a question) keeps its window, so it is never queued again: once they answer it goes on
      // at once, and the window it holds counts (rule 82). Only a task that was working waits for a free slot.
      const parked = liveOf(run, checkpoint, false, this.#host.now());
      const onPerson = waitsOnPerson(parked, checkpoint) || checkpoint?.asked !== undefined;
      const queued = run.browser === true && !onPerson && this.#browserFull();
      const back = queued ? liveOf(run, checkpoint, true, this.#host.now()) : parked;
      // A hold on a sign-in attempt that was quiet (memory only) comes back as any hold does: the run waits, and the attempt restored with it shows no better (fails closed).
      this.#live.set(run.runId, back.asked?.card !== undefined && back.run.status === "running" ? { ...back, run: { ...back.run, status: "waiting" } } : back);
      if (run.external !== undefined) {
        // The host moves it; the one thing a restart may owe it is the end it had written.
        due ||= checkpoint?.end !== undefined;
        continue;
      }
      // An opened browser is looked at once, which sets the alarm for its close.
      due ||= checkpoint?.open !== undefined;
      due ||= checkpoint?.paused !== true || (await this.#host.mail.pending(run.runId)).length > 0 || this.#hostReady(run.runId, checkpoint);
      if (checkpoint?.paused === true && checkpoint.hostWait !== undefined) {
        this.#host.driveAt(checkpoint.hostWait);
      }
    }
    await this.#endedBack();
    // A result owed to a chat survives the restart with its clock: the alarm is set again, and a line whose time passed meanwhile is said now.
    const owedAt = await this.#told.next().catch(() => undefined);
    if (owedAt !== undefined) {
      this.#driveLater(owedAt);
      due ||= owedAt <= this.#host.now();
    }
    return due;
  }

  /**
   * The tasks that ended in the last `ENDED_LATELY_MS`, read back from the store after a restart (when it can say which ended), so the line of tasks that ended
   * and a peek still know them: a restart a moment after a task's reply must not make a question about it read as one for a task never started. Only the
   * conversation's tasks come back (an import's or a call's record no longer says it was one), the newest `MAX_RECENT`; a record that can't be read is left out.
   */
  async #endedBack(): Promise<void> {
    const store = this.#host.runs;
    if (this.#ended.length > 0 || store.endedBetween === undefined) {
      return;
    }
    const now = this.#host.now();
    try {
      const ends = (await store.endedBetween(now - ENDED_LATELY_MS, now)).slice(-MAX_RECENT);
      const runs = await Promise.all(ends.map((end) => store.get(end.runId).catch(() => undefined)));
      this.#ended = runs.filter(
        (run): run is Run => run !== undefined && run.endedAt !== undefined && endedStatus(run.status) !== undefined && run.source?.app === "chat",
      );
      // And the first words each said, read back from its chat, for the line of tasks that ended.
      for (const run of this.#ended) {
        const said = await this.#saidAfter(run.runId);
        if (said !== undefined) {
          this.#endedSaid.set(run.runId, said);
        }
      }
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  /** The runs that haven't ended, oldest first. */
  live(): readonly Run[] {
    return [...this.#live.values()].map((live) => live.run);
  }

  /** Read by the edge's inbox list; no task asks through the conversation, so there is no inbox of their questions. */
  get questions(): undefined {
    return undefined;
  }

  /** The tasks' results the conversation has not told yet, as the turns' inbox reads them (the commands spec, rule 82). */
  get results(): TaskReports {
    return this.#reports;
  }

  /** Your Sylo's words to a task that is going, from another chat or task where they reach each other (`crossTalks`): never the person's. Rejects when it is not going. */
  passOn(runId: string, text: string): Promise<RunView> {
    return this.#relay(runId, text);
  }

  /** A side thread was erased: the runs that ended there leave the peek at what just finished, as they left the store. */
  forget(thread: string): void {
    this.#reports.forget(thread).catch((error: unknown) => this.#host.failed?.(error));
    this.#told.forget(thread).catch((error: unknown) => this.#host.failed?.(error));
    this.#ended = this.#ended.filter((run) => run.thread !== thread);
  }

  /** What a waiting run waits for (`waitsForOf`), and for one waiting for a computer, the one it chose where the host names it. */
  #waitsFor(live: Live): Pick<PromptTask, "waitsFor" | "computer"> {
    const waits = waitsForOf(live);
    const chosen = waits.waitsFor === "mac" ? this.#host.chosenComputer?.(live.run.runId) : undefined;
    return chosen === undefined ? waits : { ...waits, computer: chosen };
  }

  /** The word for the computer a run's `sylo mac` call is on or waits for (`RunsHost.computerFor`): their Mac, PC or computer. */
  #computer(runId: string): ComputerWord {
    return this.#host.computerFor?.(runId) ?? "Mac";
  }

  /**
   * What a run that waits says it waits for, as `run_update` and presence put it: an Ask on a device, a device to connect, or the browser; and
   * for a browser task that works, the site it's on. Nothing for a run the person holds (rule 341): every screen of theirs hears the same words, and
   * only the screen that holds it has control, so each screen words the hold from `control` and `heldBy` itself (capability `screen_holds`).
   */
  label(runId: string): string | undefined {
    const live = this.#live.get(runId);
    if (live?.control === true) {
      return undefined;
    }
    if (live?.asking === true) {
      return askingLabel(this.#computer(runId));
    }
    if (live?.holding !== undefined) {
      return live.holding;
    }
    if (live?.queued === true) {
      return live.roomWait === true ? WAITING_FOR_ROOM_LABEL : this.#waitingForBrowserLabel();
    }
    if (live?.hostWait !== undefined) {
      return waitingForComputerLabel(this.#computer(runId));
    }
    if (live?.open === true && live.opened !== true) {
      return OPENING_LABEL;
    }
    return live?.site === undefined || live.run.status === "waiting" ? undefined : siteLabel(live.site);
  }

  /** The browser's places may have changed, as its box said what it speaks once linked: browser tasks waiting go now if one is free (rule 82). */
  slotsChanged(): Promise<void> {
    return this.#exclusively("slots", () => this.#nextBrowserTask());
  }

  /** Whether a browser task waits for the browser, which no one but another task has: no wait on the person, so presence doesn't ask them. */
  queued(runId: string): boolean {
    return this.#live.get(runId)?.queued === true;
  }

  /**
   * Whether a browser task has handed the person the browser to do what only they may, such as paying (the client protocol, rule 342), or a device
   * took that hand-over and still holds it: the box's stills are not taken of its page meanwhile (rule 870).
   */
  handingOver(runId: string): boolean {
    const live = this.#live.get(runId);
    return live?.handover === true || live?.handedOver === true;
  }

  /** Whether the browser is the person's now: held, or handed over to them. */
  #personHas(runId: string): boolean {
    return this.held(runId) || this.handingOver(runId);
  }

  /** Whether the person holds a browser task's browser (the client protocol, rule 341). */
  held(runId: string): boolean {
    return this.#live.get(runId)?.control === true;
  }

  /** The screen a held run names as its holder (capability `screen_holds`), none for a hold that names none or a run not held; words only, it grants nothing. */
  heldBy(runId: string): string | undefined {
    const live = this.#live.get(runId);
    return live?.control === true ? live.heldBy : undefined;
  }

  /**
   * The person takes a browser task's browser over (rule 341): from now its actions reach no box, it pauses once the step it may be in ends,
   * and it launches no other until they hand the browser back or answer it in words. False for a run that isn't a browser task working in
   * the box. Returns once the hold is kept, before the step ends. `may` is asked when the take's turn comes in the run's own queue, after the
   * work queued ahead of it, as that work may have changed what the take is allowed for; false from it holds nothing. (A take is not made to wait for
   * the step in flight: the step ends once the run is held, and a held run launches no call, so no request opens after the check.)
   */
  takeOver(runId: string, may?: () => boolean, by?: string): Promise<boolean> {
    return this.#exclusively("take-over", () => (may?.() === false ? Promise.resolve(false) : this.#takeOver(runId, by)));
  }

  /**
   * Says again which screen holds a browser task the person already holds (capability `screen_holds`), when a take was not given and the task stays held by another
   * view: the screens that were told another holder read the hold as it is. Nothing for a run that is not held or that `by` already holds.
   */
  holdBy(runId: string, by: string): Promise<void> {
    return this.#exclusively("take-over", () => this.#holdBy(runId, by));
  }

  /**
   * The run's update again, as it stands now: what its update says can change with no event of the run's own, such as a request for the person's
   * Vault that ended (the client protocol, rule 915). Nothing for a run that has ended or doesn't wait.
   */
  tell(runId: string): void {
    const live = this.#live.get(runId);
    if (live?.run.status === "waiting") {
      this.#host.send(this.#updateFrame(live));
    }
  }

  /**
   * The person hands the browser back (rule 341): the task resumes, and reads `text`, the hand-back's line and the page as it is now (the
   * commands spec, rule 87), as the result of a call made in its place, so nothing the person typed or did reaches it. False when they
   * didn't hold it.
   */
  async handBack(runId: string, text: string, how: HandedBack = "person"): Promise<boolean> {
    const said: { line?: SyloMessage } = {};
    try {
      return await this.#exclusively("hand-back", () => this.#handedBack(runId, text, how, said));
    } finally {
      // The thread's line goes through the host's order, so it is committed with the lock let go (the lock order, `#exclusively`); its delta was shown, so
      // it is committed whatever failed after it.
      if (said.line !== undefined) {
        await this.#commit(said.line).catch((error: unknown) => this.#host.failed?.(error));
      }
    }
  }

  /** When the task's page was last handed to the person (asked to take over, or taken), while that stands. */
  handedAt(runId: string): number | undefined {
    const live = this.#live.get(runId);
    // Only a hand-over the task asked for has a time: a take the person starts themselves is theirs to finish, however many pages it takes (a page moving is no end of it).
    return live !== undefined && (live.handover === true || live.handedOver === true) ? live.handAt : undefined;
  }

  /**
   * The page a task handed to the person moved on by itself (it navigated away, a popup closed, or it settled on a new address), so the task goes on
   * as if they had handed the browser back, with no hand back: whether they hold the browser now or only the task's question for them stands. False when
   * nothing was handed over. The page is told as a fact of its movement, never its address (`PAGE_MOVED_UNSEEN`). `changedAt` is when it moved, as the
   * browser says it (none: now).
   */
  pageMoved(runId: string, text: string = PAGE_MOVED_UNSEEN, changedAt?: number): Promise<boolean> {
    return this.#exclusively("page-moved", async () => {
      const live = this.#live.get(runId);
      if (live === undefined || live.run.browser !== true || this.#settling.has(runId)) {
        return false;
      }
      // A page that settled before it was handed over is not their answer to it; the move they made after is.
      if (changedAt !== undefined && live.handAt !== undefined && changedAt <= live.handAt) {
        return false;
      }
      if (live.control === true) {
        // Control returns only when the hand-over the task asked for is finished: a take the person began on their own is not one.
        return live.handedOver === true ? await this.#handedBack(runId, text, "moved", {}) : false;
      }
      if (live.handover !== true || live.asked === undefined) {
        return false;
      }
      // Their question for the take-over is answered by the page itself: the mail resumes the task, which reads it as the answer.
      await this.#host.mail.relay(runId, text, this.#host.now(), "outcome");
      live.handover = false;
      this.#watches.get(runId)?.answered(this.#host.now());
      await this.#moment(live, PAGE_MOVED_LABEL);
      await this.#deliver(runId);
      this.#host.changed();
      return true;
    });
  }

  /** Hands the browser back, holding the runs' lock: whether anything was. The line the thread is told once the lock is let go goes in `said` (`handBack`). */
  async #handedBack(runId: string, text: string, how: HandedBack, said: { line?: SyloMessage }): Promise<boolean> {
    const live = this.#live.get(runId);
    if (live?.control !== true) {
      return false;
    }
    // The mail first: the release tells devices the task goes on, which only holds once the mail that resumes it is saved.
    await this.#host.mail.relay(runId, text, this.#host.now(), "outcome");
    await this.#release(live, false, how);
    if (how === "lapsed") {
      // Said in the thread, in a line of its own: the person left with the browser in their hands, and is told that it came back and the task went on.
      const messageId = this.#host.newId();
      said.line = inThread(live.run, { from: "sylo" as const, messageId, text: HOLD_LAPSED_LINE, runId });
      this.#host.send(inThread(live.run, { type: "delta", messageId, text: HOLD_LAPSED_LINE, runId }));
    }
    if (live.open === true) {
      await this.#handedBackOpen(live);
      return true;
    }
    await this.#deliver(runId);
    return true;
  }

  /**
   * Whether a view of a browser task's browser is open on one of the person's devices, as the views say it changes: an opened browser
   * nobody watches or drives closes after a while (the commands spec, rule 101). Returns at once.
   */
  viewing(runId: string, open: boolean): void {
    this.#exclusively("viewing", async () => {
      const live = this.#live.get(runId);
      if (live === undefined || (live.viewed === true) === open) {
        return;
      }
      live.viewed = open;
      await this.#idleChanged(live);
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * The box parked or went on its own: an opened browser waiting on the person has nothing left to show, so it closes as unused, or fails
   * for a box that went (the commands spec, rule 101). Returns at once.
   */
  boxGone(why: "parked" | "lost"): void {
    this.#exclusively("box-gone", async () => {
      // The box is gone or going: a run that ends with it asks the host to close nothing, or it would close the box that starts next.
      this.#boxGoing = true;
      try {
        for (const live of [...this.#live.values()]) {
          const saved = live.open === true && live.opened === true && !this.#running.has(live.run.runId) ? await this.#checkpoint(live.run.runId) : undefined;
          if (saved?.open === undefined) {
            continue;
          }
          if (why === "lost") {
            await this.#settle(live.run, saved, { result: resultOf(saved, "failed", "box_lost") });
          } else {
            await this.#closeOpened(live, saved, "unused");
          }
        }
      } finally {
        this.#boxGoing = false;
      }
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** A device host connected: a run waiting for one carries on. Returns at once. */
  hostConnected(): void {
    if ([...this.#live.values()].some((live) => live.hostWait !== undefined)) {
      this.#host.driveAt(this.#host.now());
    }
  }

  /** Whether `runId` follows a skill (the commands spec, rule 184). */
  followsSkill(runId: string): boolean {
    return this.#live.get(runId)?.skill !== undefined;
  }

  /** Whether the person asked for the first page of `runId` to open in their own Chrome (the commands spec, rule 140). */
  prefersChrome(runId: string): boolean {
    const live = this.#live.get(runId);
    return live !== undefined && inChromeNow(live);
  }

  /** The name of the one of their browsers `runId` was asked to work in, if it named one (the commands spec, rule 140). */
  chromeOn(runId: string): string | undefined {
    return this.#live.get(runId)?.on;
  }

  /**
   * Whether the turn that started `runId` was the person's own, live, so the task may read their sensitive facts (rule 372). Never for a task a Hub app's call
   * started, whatever its record says: that is read from the run's source here, so no mark saved before, and no path that sets one, gives it the person's say (the apps spec, rule 19).
   */
  /** Whether the task is a code job: its brief opened with the session's start, which a naming or a steer may since have rewritten. */
  isCodeJob(runId: string): boolean {
    const live = this.#live.get(runId);
    return live?.codeJob === true || isCodeJobBrief(live?.run.brief);
  }

  readsSensitive(runId: string): boolean {
    return this.#live.get(runId)?.readsSensitive === true && !this.startedByApp(runId);
  }

  /** Whether `runId` is going and the work that started it had nothing from outside (`Run.cleanStart`); false when that isn't known. */
  startedClean(runId: string): boolean {
    return this.#live.get(runId)?.run.cleanStart === true;
  }

  /** Whether `runId` was decided at its start to be an app ask (`RunsOptions.appAsk`). Never for a Hub app's task. */
  appAsk(runId: string): boolean {
    return this.#live.get(runId)?.appAsk === true && !this.startedByApp(runId);
  }

  /** Whether `runId` is a task whose brief the person's own turn wrote with nothing from outside read (the commands spec, rule 85). Never for a Hub app's task. */
  ownsBrief(runId: string): boolean {
    return this.#live.get(runId)?.ownBrief === true && !this.startedByApp(runId);
  }

  /**
   * Whether the person's own turn started `runId`, so it may use their Chrome whatever it follows or reads (the commands spec, rule 140). The same fact
   * as `readsSensitive`, named for what the browser asks of it.
   */
  startedByPerson(runId: string): boolean {
    return this.readsSensitive(runId);
  }

  /**
   * Whether the brief of `runId` is the person's own request, which the press judge reads a press against (the commands spec, rule 85). A task that
   * follows a skill is held to the skill's own steps, so what it presses is not read as asked for, though the person started it (`startedByPerson`).
   */
  briefIsPersons(runId: string): boolean {
    return this.readsSensitive(runId) && !this.followsSkill(runId);
  }

  /**
   * The seq of the person's message the turn that started `runId` had taken, if it answered one: where the conversation a run's facts cite is
   * anchored. None for a run a reaction, a card's outcome, a routine or your Sylo's own opening started, and none for a Hub app's task: the message its turn answered is
   * the person's say, which payments and the task's notes would read as asked for it.
   */
  startedBy(runId: string): number | undefined {
    return this.startedByApp(runId) ? undefined : this.#live.get(runId)?.startedBy;
  }

  /**
   * Where the work of `runId` came from (client protocol, rule 1029), as it started: what its notes and cards say they came from, with the run named.
   * None for a run that isn't going here, and for one started before sources, which reads as the conversation, by the person.
   */
  sourceOf(runId: string): WorkSource | undefined {
    return this.#live.get(runId)?.run.source;
  }

  /**
   * The name of the turn that started `runId`, which the run's messages carry (client protocol, rule 172): where the cards for what the task changed stand,
   * under the reply of the turn that started it. None for a run no turn started (a routine's, a reaction's) or one that isn't going here.
   */
  turnOf(runId: string): string | undefined {
    return this.#live.get(runId)?.run.turn;
  }

  /**
   * Whether a Hub app's call (not a Remote session, which the schema also lets say `by: "app"`) started `runId`: its brief is the app's words, so from its first step it is outside content, never the person's own request
   * (the apps spec, rule 19). Read from the source the run keeps, so it holds after a restart.
   */
  startedByApp(runId: string): boolean {
    return ofHubApp(this.sourceOf(runId));
  }

  /**
   * The runs as the conversation's prompt lists them. With `answeringIn`, the thread the turn answers in (undefined: the main chat), each run of
   * another chat comes back as a bare `elsewhere` mark with none of its words (no id, title, step, site or brief): a title is written from what the
   * person said in that chat, so the prompt may count such a task and never say it. The thread is required, so a caller that lists tasks to a turn
   * cannot forget it; `allTasks` is for the code that reads the account's tasks for no chat's turn.
   */
  tasks(answeringIn: string | undefined): readonly PromptTask[] {
    return this.#listed(answeringIn);
  }

  /** Every task going, whole, for code that works on the account and writes nothing into a chat's turn (the browser's slots, the feed's ideas, the home brief). */
  allTasks(): readonly PromptTask[] {
    return this.#listed(ALL_CHATS);
  }

  #listed(answeringIn: string | undefined | typeof ALL_CHATS): readonly PromptTask[] {
    // A run whose end is being said has ended for a chat's turn (it is in `endedTasks`), whatever its record says until the end is through. Code for no
    // chat's turn (the browser's slots) still counts it until it lets its browser go.
    return [...this.#live.values()]
      .filter((live) => live.run.external === undefined && (answeringIn === ALL_CHATS || !this.#settling.has(live.run.runId)))
      .map((live): PromptTask => {
        const across = answeringIn !== ALL_CHATS && live.run.thread !== answeringIn && this.#seesAcross(answeringIn);
        if (answeringIn !== ALL_CHATS && live.run.thread !== answeringIn && !across) {
          return ELSEWHERE_TASK;
        }
        return {
          id: live.run.runId,
          ...(across ? { chat: this.#chatTag(live.run.thread) } : {}),
          title: live.run.title,
          waiting: live.run.status === "waiting" && live.queued !== true,
          ...this.#waitsFor(live),
          ...(live.site === undefined ? {} : { site: live.site }),
          ...lastStep(live.run),
          ...(live.open === true ? { open: true } : {}),
          ...browserOf(live),
          // A ledger quotes the brief only of a task whose brief is the person's own: one that read or carried outside content keeps to its title.
          ...(this.#ledger ? ledgerOf(live) : {}),
        };
      });
  }

  /**
   * The tasks that ended since this object last woke, newest last, for a turn to be told that a task it spoke of was started and how it ended: a task the
   * person stopped from its card is no longer in `tasks`, and read there as one that never started. An import is left out, as `tasks` leaves it. With
   * `answeringIn`, the thread the turn answers in (undefined: the main chat), each one of another chat comes back as an `elsewhere` mark with no title
   * (only how and when it ended), as in `tasks`.
   */
  endedTasks(answeringIn: string | undefined): readonly EndedTask[] {
    // A task of this chat comes with the first words of its reply, so a turn reads what it said; one of another chat with none of its words.
    const said = (run: Run, status: EndedTask["status"], endedAt: number, words: string | undefined): EndedTask => {
      if (run.thread !== answeringIn && !this.#seesAcross(answeringIn)) {
        return { title: "", status, endedAt, elsewhere: true };
      }
      const carried = this.#endedCarried.get(run.runId);
      return {
        id: run.runId,
        title: run.title,
        status,
        endedAt,
        ...(run.thread === answeringIn ? {} : { chat: this.#chatTag(run.thread) }),
        ...(words === undefined ? {} : { said: words }),
        ...(carried === undefined ? {} : { carried }),
      };
    };
    const ended = this.#ended
      .filter((run) => run.endedAt !== undefined && run.status !== "running" && run.status !== "waiting" && !this.#endedExternal.has(run.runId))
      .map((run) => said(run, run.status as EndedTask["status"], run.endedAt as number, this.#endedSaid.get(run.runId)));
    // A run whose end is being said has ended, as `tasks` no longer lists it.
    const settling = [...this.#live.values()]
      .filter((live) => live.run.external === undefined)
      .flatMap((live) => {
        const settled = this.#settling.get(live.run.runId);
        return settled === undefined ? [] : [said(live.run, settled.outcome, settled.endedAt, settled.said)];
      });
    return [...ended, ...settling];
  }

  /** The conversation's way to the runs. Asking is a run's own, so the conversation is refused it. */
  conversation(starter: {
    readonly ownersTurn?: () => boolean;
    readonly answering?: () => number | undefined;
    /** Whether the turn has read outside content (an email, a page): such a turn does not choose which of their browsers a task works in. */
    readonly readOutside?: () => boolean;
    /**
     * Whether the turn's words carry outside content it did not read itself: it replays a reply written after outside content was read, a task's
     * note or an email's heads-up. Its tasks are not the person's own brief any more than a turn that read it (the commands spec, rule 72).
     */
    readonly carriesOutside?: () => boolean;
    /**
     * Whether the work that starts the task, or passes words on to it, has nothing from outside that `Run.cleanStart` counts: kept with the task and read by nothing
     * else. The two marks above decide it when absent.
     */
    readonly cleanStart?: () => boolean;
    /** What the turn's intake plan is doing (`IntakeMark`); undefined where no plan ran. A command never says it. */
    readonly intake?: () => IntakeMark | undefined;
    /** The person's own words the turn answers, verbatim, oldest first: what a task they asked for is handed beside its brief (rule 82). */
    readonly said?: () => Promise<readonly string[] | undefined>;
    /** Where the work this conversation starts came from, read as each task starts (client protocol, rule 1029); a command never says it. */
    readonly source: () => WorkSource;
    /** The turn that starts the work, read as each task starts: what the task commits in the chat names it (client protocol, rule 172). A command never says it. */
    readonly turn?: () => string | undefined;
    /**
     * The message that opened the reply the work is started in, read as each task starts and kept with it (client protocol, rule 172, capability `reply_opener`):
     * the one row a client joins the task's words to. Undefined when the turn has written no words since the person's newest message. A command never says it.
     */
    readonly opener?: () => string | undefined;
    /** The acts the starting turn is barred from (`Turns.barOf`): a task it starts is barred from them too. None where it has none. A command never says it. */
    readonly barred?: () => readonly string[];
  }): BackgroundRuns {
    return {
      // Whether the starting turn is the person's own is read now, as the task starts, and kept with it: a reaction's turn, a card's outcome
      // or your Sylo speaking first starts a task that reads no sensitive fact (rule 372).
      start: (named, _signal, from) => {
        const run = sourcedRun(starter, named, from);
        const { source } = run;
        if (run.on !== undefined && starter.readOutside?.() === true) {
          return Promise.reject(namedByOutside());
        }
        const { owners, ownBrief, startedBy, outside } = startMarks(starter, source);
        // Where their Chrome is the only browser (rule 214), every browser task is asked for there.
        const placed = this.#host.onlyChrome?.() === true ? placedInChrome(run) : run;
        const clean = !ofHubApp(source) && (starter.cleanStart?.() ?? !outside);
        const asked = clean ? { ...placed, cleanStart: true as const } : placed;
        return this.#startWithWords(asked, owners, startedBy, ownBrief, starter.said, outside, starter.intake?.());
      },
      opening: (id, signal) => this.#learnOpening(id, signal),
      steer: (id, text) => {
        // A run's chat is part of its identity: its result, cards and closing message land there, so a steer from another chat can never answer
        // that chat's ask. One refusal at the one place words reach a run from the conversation; cancel stays open to every chat.
        const going = this.#live.get(id);
        if (going !== undefined && !this.#mine(going.run)) {
          return Promise.reject(elsewhereSteer());
        }
        const answering = starter.answering?.();
        const own = starter.ownersTurn?.() === true && starter.readOutside?.() !== true && starter.carriesOutside?.() !== true;
        return this.#relay(id, text, answering, own, undefined, starter.cleanStart?.() ?? own).then(async (relayed) => {
          // A correction the plan passed on that changes what finished looks like: the task is judged against the newest.
          const mark = starter.intake?.();
          if (own && mark?.executing === true && mark.done !== undefined) {
            await this.#setDone(id, mark.done);
          }
          return relayed;
        });
      },
      cancel: (id) => {
        // Only the person ends an import, from their device (rule 303): a turn's cancel is refused.
        if (this.#live.get(id)?.run.external !== undefined) {
          return Promise.reject(new CommandError({ code: "not_allowed", message: "An import runs on its own; only the person can stop it, from Tasks." }));
        }
        // A task working here is told to stop at once, whoever holds the runs' lock; what is left of its end waits its turn.
        const stopped = this.#stopNow(id, "conversation");
        return stopped !== undefined ? Promise.resolve(stopped) : this.#exclusively("cancel", () => this.#cancel(id, "conversation"));
      },
      peek: (id) => this.#peek(id),
      ask: () => Promise.reject(new CommandError({ code: "not_allowed", message: "Only a task asks this way; ask them in your reply instead." })),
      step: () => Promise.reject(new CommandError({ code: "not_allowed", message: "Only a task shows steps." })),
      finish: () => Promise.reject(new CommandError({ code: "not_allowed", message: "Only a task keeps what it has for them this way." })),
    };
  }

  /**
   * Where one of the person's messages goes before it's stored: the run a `steer` names, if that run hasn't ended; else the turns (undefined), which read what a
   * person types against the board. `tappedOn` is the message of your Sylo's whose button the person tapped: the run whose question that message is takes the tap, however many runs wait and whatever was said since,
   * and a tap on any other message is never read as an answer to a run.
   */
  target(message: PersonMessage, tappedOn?: string): Promise<string | undefined> {
    return this.#target(message, tappedOn);
  }

  /**
   * The person's messages that waited in the turns' queue, oldest first, admitted while no run could be told apart (a sealed Sylo without
   * keys): each one `target` aims at a run now moves into that run's mail, and the run resumes. A message is weighed as it would have been
   * as it came, against what was said before it. Read after `load`, before the turns drive. Returns the seqs moved.
   */
  claimQueued(queued: readonly Committed<PersonMessage>[]): Promise<readonly number[]> {
    return this.#exclusively("claim-queued", async () => {
      const moved: number[] = [];
      for (const message of queued) {
        const runId = await this.#target(message);
        if (runId !== undefined && (await this.#host.mail.claim(runId, message.seq))) {
          moved.push(message.seq);
          await this.#deliver(runId);
        }
      }
      return moved;
    });
  }

  /** `target`. */
  async #target(message: PersonMessage, tappedOn?: string): Promise<string | undefined> {
    if (message.runId !== undefined) {
      // A run the host moves itself has no one to read it.
      const named = this.#live.get(message.runId);
      return named !== undefined && named.run.external === undefined ? message.runId : undefined;
    }
    if (tappedOn !== undefined && recordOf(message).tapped !== undefined) {
      return this.#askedBy(message, tappedOn);
    }
    return undefined;
  }

  /**
   * The run a tap is the answer of: the one whose question is the message `tappedOn` names, which is waiting on the person in the thread the question was said
   * in (a question that went to a card or the conversation has no row of its own). None for a tap on any other message, which goes to the turns as the words it is.
   */
  async #askedBy(message: PersonMessage, tappedOn: string): Promise<string | undefined> {
    const tappedAt = (await this.#host.transcript.byId(tappedOn))?.seq;
    if (tappedAt === undefined) {
      return undefined;
    }
    const waiting = [...this.#live.values()].find((live) => live.asked !== undefined && live.asked.seq === tappedAt && live.asked.card === undefined);
    return waiting !== undefined && waiting.run.thread === message.thread && waiting.run.external === undefined ? waiting.run.runId : undefined;
  }

  /** Mail reached `runId`: a run working here takes it at its next step, and one that waits resumes. Returns at once. */
  mailed(runId: string): void {
    this.#exclusively("mailed", () => this.#deliver(runId)).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * From inside a run's command: the run opened approval card `cardId`, or a sign-in request of that id, and waits on it, pausing once its
   * step ends, until the outcome reaches it (`approvalOutcome`, `signinOutcome`) or the person steers it on. Nothing is said in the thread:
   * the card is what the person sees.
   */
  awaitApproval(runId: string, cardId: string): Promise<void> {
    return this.#exclusively("await-approval", () => this.#awaitApproval(runId, cardId, false));
  }

  /**
   * From inside a browser task's command: the task opened sign-in attempt `attemptId` and waits on it as `awaitApproval` does. `quiet` is a sign-in that Sylo does by itself
   * (lab, the level that signs in with no tap): the run holds the same way (it pauses once its step ends and the outcome is its next message) but stays `running` and
   * sends no `waiting` update, so nothing shows "Needs your OK" over work that has nothing to answer. `signInNeedsPerson` turns it to waiting for as long as a person must act.
   */
  awaitSignIn(runId: string, attemptId: string, options: { readonly quiet: boolean }): Promise<void> {
    return this.#exclusively("await-approval", () =>
      this.#awaitApproval(runId, attemptId, options.quiet && this.#live.get(runId)?.personWantedBy !== attemptId),
    );
  }

  /**
   * The sign-in a quiet hold waits on turned to the person (`wanted`: a code only they have, a question only they answer) or back to work: the run shows waiting then, and
   * running after. Nothing for a run that does not hold a quiet sign-in, one that has ended, or a state it already shows.
   */
  signInNeedsPerson(runId: string, attemptId: string, wanted: boolean): Promise<void> {
    return this.#exclusively("sign-in-needs-person", () => this.#signInNeedsPerson(runId, attemptId, wanted));
  }

  /**
   * An approval card's outcome for the run that opened it (the commands spec, rule 41): posted to its mail, which it reads as it is, and the
   * run resumes. False when the run has ended, so the caller hands the outcome to the turns instead.
   */
  approvalOutcome(runId: string, text: string): Promise<boolean> {
    return this.#outcome(runId, text, "approval");
  }

  /**
   * How a browser task's sign-in request ended, filled or not (the commands spec, rule 105): the line and the page as it is now, posted to
   * its mail as the answer to its question, which it reads as it is, and the task resumes. False when the task has ended.
   */
  signinOutcome(runId: string, text: string): Promise<boolean> {
    return this.#outcome(runId, text, "signin");
  }

  #outcome(runId: string, text: string, kind: "approval" | "signin"): Promise<boolean> {
    return this.#exclusively("outcome", async () => {
      if (!this.#live.has(runId)) {
        return false;
      }
      const letter = await this.#host.mail.relay(runId, text, this.#host.now(), "outcome");
      await this.#deliver(runId);
      if (kind === "signin" && this.#host.readsOutcomeBeforeEnding?.() === true && this.#running.get(runId)?.agent !== undefined) {
        this.#lateOutcome.set(runId, text);
        this.#lateLetter.set(runId, letter.id);
      }
      return true;
    });
  }

  /**
   * The host's way to a run it does itself, which no agent carries (client protocol, rule 297): it opens the run, moves its progress and
   * steps, says what it waits for, and ends it. The person's `stop` ends it as it ends any run, and the host is told through `ended`.
   */
  external(): ExternalRuns {
    return {
      open: (request) => this.#exclusively("open-external", () => this.#openExternal(request)),
      step: (runId, label, percent) => this.#exclusively("step-external", () => this.#stepExternal(runId, label, percent)),
      hold: (runId, label) => this.#exclusively("hold-external", () => this.#holdExternal(runId, label)),
      end: (runId, outcome) => this.#exclusively("end-external", () => this.#endExternal(runId, outcome)),
      stop: (runId) => this.#exclusively("stop-external", () => this.#stopExternal(runId)),
      has: (runId) => this.#live.get(runId)?.run.external !== undefined,
    };
  }

  /** Opens an external run once: false when a run of that id is going, or has gone. */
  async #openExternal(request: NewExternalRun): Promise<boolean> {
    const host = this.#host;
    if (this.#live.has(request.runId) || (await host.runs.get(request.runId)) !== undefined) {
      return false;
    }
    const now = host.now();
    const title = runTitle(request.title);
    const run: Run = {
      runId: request.runId,
      kind: "working",
      status: "running",
      startedAt: now,
      title,
      progress: 0,
      external: request.kind,
      ...(request.brief === undefined ? {} : { brief: Array.from(oneLine(request.brief)).slice(0, MAX_BRIEF).join("") }),
      source: request.source,
    };
    await host.runs.put(run);
    this.#live.set(run.runId, { run, asked: undefined, hostWait: undefined, asking: false });
    host.send(startFrame(run, true));
    host.changed();
    return true;
  }

  async #stepExternal(runId: string, label: string, percent: number | undefined): Promise<void> {
    if (this.#live.get(runId)?.run.external !== undefined) {
      await this.#step(runId, label, percent);
    }
  }

  /** The run waits for `label`, or no longer waits (undefined). */
  async #holdExternal(runId: string, label: string | undefined): Promise<void> {
    const live = this.#live.get(runId);
    if (live?.run.external === undefined || live.holding === label) {
      return;
    }
    if (label === undefined) {
      live.holding = undefined;
    } else {
      live.holding = fitLabel(oneLine(label), MAX_STEP_LABEL);
    }
    live.run = { ...live.run, status: label === undefined ? "running" : "waiting" };
    this.#host.send(this.#updateFrame(live));
    this.#host.changed();
  }

  async #endExternal(runId: string, outcome: "done" | "failed"): Promise<void> {
    const live = this.#live.get(runId);
    if (live?.run.external === undefined) {
      return;
    }
    await this.#settle(live.run, undefined, {
      result: { ...resultOf(undefined, "failed", outcome === "failed" ? "external" : undefined), outcome, answered: outcome === "done" },
    });
  }

  async #stopExternal(runId: string): Promise<void> {
    if (this.#live.get(runId)?.run.external !== undefined) {
      await this.#cancel(runId, "erased");
    }
  }

  /**
   * Starts a run that failed or was stopped again as a new task, for the person's Try again on its card (client protocol, capability `task_card_ops`): its title,
   * emoji and brief as it kept them, in the chat it began in. Only a task the conversation started and the person's device names; a run going, one never kept,
   * an import, a routine's or an app's, and one already started again change nothing. The brief is the model's words, never marked the person's own, and the
   * start reads no outside content, so the new task is as limited as any other work nobody typed. Returns whether a task started.
   */
  async retry(runId: string): Promise<boolean> {
    if (this.#retried.has(runId) || this.#live.has(runId)) {
      return false;
    }
    const kept = this.#ended.find((run) => run.runId === runId) ?? (await this.#host.runs.get(runId));
    const source = kept?.source;
    if (
      kept === undefined ||
      (kept.status !== "failed" && kept.status !== "stopped") ||
      kept.external !== undefined ||
      kept.brief === undefined ||
      kept.brief === "" ||
      (source !== undefined && source.app !== "chat")
    ) {
      return false;
    }
    this.#retried.add(runId);
    try {
      const { seq: _asked, ...again } = source ?? {
        app: "chat" as const,
        by: "person" as const,
        ...(kept.thread === undefined ? {} : { thread: kept.thread }),
      };
      const { id: started } = await this.#startWithWords(
        {
          title: kept.title,
          brief: kept.brief,
          ...(kept.emoji === undefined ? {} : { emoji: kept.emoji }),
          ...(kept.browsed === true ? { browser: true as const } : {}),
          ...(kept.cleanStart === true ? { cleanStart: true as const } : {}),
          source: again,
        },
        false,
        undefined,
        false,
        undefined,
        true,
      );
      this.#host.startedAgain?.(runId, started);
      return true;
    } catch (error) {
      this.#retried.delete(runId);
      if (!(error instanceof CommandError)) {
        this.#host.failed?.(error);
      }
      return false;
    }
  }

  /** Stops a run, as the person's `stop` naming it does: it ends `stopped` with what it had sent. Unknown or ended runs are left. Returns at once. */
  stop(runId: string, cause: StopCause): void {
    if (this.#stopNow(runId, cause) !== undefined) {
      return;
    }
    this.#exclusively("stop", () => this.#cancel(runId, cause)).catch((error: unknown) => {
      if (!(error instanceof CommandError)) {
        this.#host.failed?.(error);
      }
    });
  }

  /**
   * The host's alarm: carries on every run that has work, until `slice` ends or each one yields, pauses or ends. Safe to call again at any
   * time, retries included: a run already working here isn't launched twice.
   */
  async drive(slice: DriveSlice): Promise<void> {
    // Alongside the rest of the drive, which it neither delays nor waits for the runs of: the lines owed are said as soon as the alarm calls.
    this.#telling ??= this.#tellDue()
      .catch((error: unknown) => this.#host.failed?.(error))
      .finally(() => {
        this.#telling = undefined;
      });
    // a stopped task holds no place from its stop (rule 82), and the person may have raised their number: the tasks waiting for a place go
    await this.#exclusively("room", () => this.#promoteWaiting());
    // What a launch waits on others for is made before the lock, which no read of a skill or of the home files may hold.
    await this.#prepare().catch((error: unknown) => this.#host.failed?.(error));
    const { launched, failure } = await this.#exclusively("launch", () => this.#launchAll(slice));
    await Promise.all(launched.map((running) => this.#follow(running)));
    await Promise.all([...this.#ending]);
    // Thrown once the runs that did launch have yielded or ended, so the runtime retries the alarm for the one that didn't.
    if (failure !== undefined) {
      throw failure.error;
    }
  }

  /**
   * Runs `task` holding the runs' lock. The lock order: the host's order (`RunsHost.serialize`, the frames' queue) comes first, then this lock.
   * A task in the host's order may take this lock; a task holding this lock never waits for the host's order, or for anything that does, as a
   * frame queued there may be waiting for this very lock. What a run says goes through the host's order, so it is committed with the lock let
   * go: a question between two turns of the lock (`#askThrough`), the line a run ends with before the rest of its end (`#settle`).
   */
  #exclusively<T>(holder: string, task: () => Promise<T>): Promise<T> {
    const queuedAt = Date.now();
    const behind = this.#holder?.name;
    const turn = Promise.withResolvers<void>();
    const before = this.#exclusive;
    this.#exclusive = turn.promise;
    return before.then(async () => {
      const startedAt = Date.now();
      const held = { name: holder, since: startedAt };
      this.#holder = held;
      const waitedMs = startedAt - queuedAt;
      if (waitedMs >= this.#lockSlowMs) {
        this.#lockReport({ holder, state: "waited", ms: waitedMs, ...(behind === undefined ? {} : { behind }) });
      }
      const release = (): void => {
        if (this.#holder === held) {
          this.#holder = undefined;
        }
        turn.resolve();
      };
      // Said while it is still held, so a holder that never ends is in the log too. The lock is never taken from a live holder: two holders in the
      // critical section at once would launch a run twice, and every state it guards assumes one.
      const slow = setTimeout(() => this.#lockReport({ holder, state: "held", ms: Date.now() - startedAt }), this.#lockSlowMs);
      try {
        return await task();
      } finally {
        clearTimeout(slow);
        const ms = Date.now() - startedAt;
        if (ms >= this.#lockSlowMs) {
          this.#lockReport({ holder, state: "ended", ms });
        }
        release();
      }
    });
  }

  /** Tells the host which task held the runs' lock and for how long: names and numbers only. A log that throws is not the lock's failure. */
  #lockReport(report: LockReport): void {
    try {
      this.#host.lockHeld?.(report);
    } catch {
      // A log's failure holds nothing.
    }
  }

  async #follow(running: Running): Promise<void> {
    try {
      // The acts a run made go into no report or record, as their words are in them: only their names are kept, for the line of tasks that ended (`EndedTask.carried`).
      // A stand-in's result names none it could know: the line then says nothing of them.
      const { acts, pressed, ...result } = await (running.agent?.done ?? Promise.reject(new Error("a run was followed before it started")));
      if (running.records === true) {
        this.#endedCarried.set(running.runId, [...actionsOf(acts), ...(pressed ?? [])]);
      } else {
        this.#endedCarried.delete(running.runId);
      }
      // A lab run that failed with findings in hand writes its answer from them first (`#closingAnswer`), before the runs' lock is taken, as the head is.
      const closed = await this.#closingAnswer(running, result);
      // The head of a done task is written before the runs' lock is taken: a model call never holds every other task's start and end.
      const head = await this.#headOf(running, closed);
      await this.#exclusively("close", () => this.#close(running, closed, head));
    } catch (error) {
      this.#host.failed?.(error);
    } finally {
      this.#closedOnce.delete(running.runId);
    }
  }

  /**
   * A start from the conversation, with the person's own words handed to the task (rule 82): read before the runs' lock is taken, and only for a
   * turn of theirs that read no outside content, which is what makes the brief their request too.
   */
  async #startWithWords(
    asked: SourcedRun,
    owners: boolean,
    startedBy: number | undefined,
    ownBrief: boolean,
    said: (() => Promise<readonly string[] | undefined>) | undefined,
    outside: boolean,
    intake?: IntakeMark,
  ): Promise<RunView> {
    // In a mode that opens in their Chrome first, a start that names no browser is placed before anything else reads where it goes (rule 268).
    const request = await this.#placed(asked, ownBrief);
    // One ask, one task: a start the plan already made for this message answers here, before the device is asked anything.
    const made = this.#alreadyStarted(request, startedBy, intake);
    if (made?.same === true) {
      return this.#exclusively("already", () => this.#alreadyView(made.live, request.pictures));
    }
    // A task one job of a split message starts is handed that job's words: the message's other jobs are other tasks', not its own.
    const planned = intake?.executing === true && intake.words !== "" ? intake.words : undefined;
    // The person's own words are read for every start of their turn: the app decision rests on them, whatever the brief's provenance (`#asksForApp`).
    const spoken = owners && request.open === undefined ? (planned ?? startWordsOf((await said?.().catch(() => undefined)) ?? [])) : undefined;
    const words = ownBrief && request.open === undefined ? spoken : undefined;
    // Named before the lock, which no model call may hold: the start as it goes, with what it gave kept for finding a second start of the message.
    const named = request.open === undefined ? await this.#naming(request, owners, planned, said) : request;
    // Whether their Chrome can take it is asked of their device before the lock, which no round trip to a device may hold.
    await this.#chromeGate(request, startedBy);
    return this.#exclusively("start", async () => {
      // Asked again under the lock: the plan's task may have gone, or acted, while the device was asked.
      const first = this.#alreadyStarted(request, startedBy, intake);
      if (first !== undefined && (first.same || first.live.acted === true)) {
        return await this.#alreadyView(first.live, request.pictures);
      }
      // The plan started it in another place and it has done nothing yet: it gives way to the place the turn asked for, ended with no line of its own, so the
      // message has one task, not two.
      if (first !== undefined) {
        await this.#cancel(first.live.run.runId, "conversation");
      }
      // The new start is the message's one task from here on: marked as the plan's was, so a third start for the message finds it too.
      return await this.#startIn(named, owners, startedBy, ownBrief, words, outside, first === undefined ? intake : { executing: true, left: false }, spoken);
    });
  }

  /**
   * A browser start that names no browser, placed by the host where the mode opens in their Chrome first (`RunsHost.placeFor`, rule 268): `place: "chrome"` when their Chrome is usable,
   * else as it came, which opens in your own browser. A start that named one (`--in`), a run with no browser and the home's start (always their Chrome) are left as they are.
   */
  async #placed(request: SourcedRun, ownBrief: boolean): Promise<SourcedRun> {
    const browser = request.browser === true || request.open !== undefined;
    if (!browser || request.place !== undefined || this.#host.placeFor === undefined || this.#host.onlyChrome?.() === true) {
      return request;
    }
    const reachable = request.open?.url?.startsWith("http://") !== true;
    return (await this.#host.placeFor({ ownBrief, reachable })) === "chrome" ? { ...request, place: "chrome" } : request;
  }

  /** A start of the person's own turn named for its work (`#named`); any other given an emoji that fits it where it has none (`#withEmoji`). */
  #naming(
    request: SourcedRun,
    owners: boolean,
    planned: string | undefined,
    said: (() => Promise<readonly string[] | undefined>) | undefined,
  ): Promise<SourcedRun> {
    return owners ? this.#named(request, planned, said) : this.#withEmoji(request);
  }

  /**
   * `request` named for its work where the mode names tasks (`RunsHost.nameTask`): the person's words for it, the chat of the thread it starts in and, for a turn moved
   * to the background, that turn's own work so far are read, and the title, emoji and brief it starts with are the namer's, checked (`nameOf`). Elsewhere as it was.
   */
  async #named(request: SourcedRun, planned: string | undefined, said: (() => Promise<readonly string[] | undefined>) | undefined): Promise<SourcedRun> {
    const host = this.#host;
    if (host.nameTask === undefined) {
      return request;
    }
    const started = host.now();
    const words = planned !== undefined ? [planned] : ((await said?.().catch(() => undefined)) ?? []);
    const chat = await this.#namingChat();
    const ask: NamingAsk = {
      words,
      title: request.title,
      brief: request.brief,
      kind: namingKind(request),
      chat,
    };
    // A start's `--url` line stays under the brief it was given: the task opens that page whatever its brief says.
    const at = request.brief.search(START_PAGE_TAIL);
    const page = at < 0 ? undefined : request.brief.slice(at);
    // A start no plan made is the turn's own model's, which read the thread: a brief of its own (not their words with a page line) stands (`nameOf`).
    const own = planned === undefined && !copiesWords(at < 0 ? request.brief : request.brief.slice(0, at), words);
    const given = { ...(request.emoji === undefined ? {} : { emoji: request.emoji }), ...(own ? { thread: true as const } : {}) };
    const { name, how } = await nameOf(ask, given, (each) => withDeadline((signal) => host.nameTask?.(each, signal) ?? Promise.resolve(undefined), NAMING_MS));
    host.taskNamed?.({ how, ms: host.now() - started });
    const brief = page === undefined || name.brief.endsWith(page) ? name.brief : `${name.brief.replace(START_PAGE_TAIL, "")}${page}`;
    return { ...request, title: name.title, emoji: name.emoji, brief, given: { title: request.title, brief: request.brief } };
  }

  /**
   * A start that is no turn of the person's (a routine's run, a reaction) keeps its own title and brief: where the mode names tasks and it gave no emoji, the namer picks
   * one that fits it, reading only the start. A Hub app's start, and every start elsewhere, is as it was.
   */
  async #withEmoji(request: SourcedRun): Promise<SourcedRun> {
    const host = this.#host;
    // A Hub app's start is the app's own work (the apps spec, rule 19): it is named by the app, and booked to it, never here.
    if (host.nameTask === undefined || isOneEmoji(request.emoji) || ofHubApp(request.source)) {
      return request;
    }
    const started = host.now();
    const ask: NamingAsk = { words: [], title: request.title, brief: request.brief, kind: namingKind(request), chat: [] };
    const written = checkedName(await withDeadline((signal) => host.nameTask?.(ask, signal) ?? Promise.resolve(undefined), NAMING_MS), []);
    host.taskNamed?.({ how: written.emoji === undefined ? "fallback" : "named", ms: host.now() - started });
    return { ...request, emoji: written.emoji ?? fallbackName(ask, undefined).emoji };
  }

  /** The chat the namer reads: the newest lines of the thread the task starts in, each cut to its room. None when it can't be read. */
  async #namingChat(): Promise<readonly NamingLine[]> {
    const around = await this.#host.transcript.newest(this.#host.thread?.(), NAMING_CHAT_LINES).catch(() => undefined);
    return (around?.messages ?? []).flatMap((each): NamingLine[] => {
      const said = chatWords(each);
      const text =
        said === undefined
          ? ""
          : Array.from((each.from === "sylo" ? uiMessagePlainText(said) : said).trim())
              .slice(0, NAMING_LINE_CHARS)
              .join("");
      return text === "" ? [] : [{ from: each.from === "sylo" ? "sylo" : "person", text }];
    });
  }

  /**
   * The task already started for the same message, for a start the turn's model makes now (the one boundary of one ask, one task): the browser task the intake
   * plan started for it, when the plan left nothing for the model; or any task of the same kind (browser or not) a start made for that message in the same
   * turn, under the same title or with the same brief (a task whose title and brief both differ is another ask of the message, and starts). Undefined for one
   * the plan itself makes, an opened browser, a start that answers no message, a task of the other kind, and every start for another message. `same` is whether that task works where this start asks for.
   */
  #alreadyStarted(
    request: SourcedRun,
    startedBy: number | undefined,
    intake: IntakeMark | undefined,
  ): { readonly live: Live; readonly same: boolean } | undefined {
    if (startedBy === undefined || request.open !== undefined || intake?.executing === true) {
      return undefined;
    }
    const live = [...this.#live.values()].find((each) => {
      if (each.startedBy !== startedBy || each.open === true || each.run.external !== undefined || this.#stopping(each) || this.#settling.has(each.run.runId)) {
        return false;
      }
      // One ask is one task, whatever the title, the brief, the turn or the kind: the live one is the answer.
      // Not across sites: a browser ask naming two sites is a task for each (`oneTaskPerSite`), so a live task on another site, or on no site the brief names but under another
      // title and brief, is another job of the message.
      if (!(request.browser === true && each.intake?.left === false)) {
        return !this.#otherSite(each, request);
      }
      // The browser task the plan started for the message is the ask's task; a task that is no browser's is not.
      return each.run.browser === true;
    });
    if (live === undefined) {
      return undefined;
    }
    const plansIt = request.browser === true && live.intake?.left === false;
    // A live task of another title or kind is the ask's task wherever it works: the start is refused with its id, never moved or doubled.
    return { live, same: !plansIt || ((live.place ?? "cloud") === (request.place ?? "cloud") && live.on === request.on) };
  }

  /**
   * Whether a live browser task and a start for the same message work on different sites: when both name one and they differ, or only one names a site. Two briefs that name none are one
   * ask, whatever their words, unless what differs between them is a numbered or dotted name ("site1" and "site2"), which is two things asked.
   */
  #otherSite(live: Live, request: SourcedRun): boolean {
    if (request.browser !== true || live.run.browser !== true) {
      return false;
    }
    const mine = briefSite(request.brief);
    const theirs = briefSite(live.given?.brief ?? live.run.brief ?? "");
    if (mine !== undefined || theirs !== undefined) {
      return mine !== theirs;
    }
    const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}](?:[\p{L}\p{N}.]*[\p{L}\p{N}])?/gu) ?? []);
    const ours = wordsOf(`${request.title} ${request.brief}`);
    const others = wordsOf(`${live.run.title} ${live.given?.brief ?? live.run.brief ?? ""}`);
    return [...ours, ...others].some((word) => (!ours.has(word) || !others.has(word)) && /[\d.]/u.test(word));
  }

  /** The view of a task already started for the message, which the start answers in place of a second one; the photos that start named are given to the task. */
  async #alreadyView(live: Live, pictures: readonly string[] | undefined): Promise<RunView> {
    if (pictures === undefined) {
      return { ...(await this.#view(live)), already: true };
    }
    await this.#givePictures(live, pictures);
    return { ...(await this.#view(live)), already: true, given: true };
  }

  /**
   * Gives a going task photos of the person's: its checkpoint keeps them for every launch from here on, and one working now is handed them as a steer hands words. One
   * that is stopping to wait is not steered, since mail would answer what it waits on: it sees them as it goes on. Called under the runs' lock, which a launch holds too.
   */
  async #givePictures(live: Live, pictures: readonly string[]): Promise<void> {
    const { runId } = live.run;
    const stored = this.#running.has(runId) ? undefined : await this.#checkpoint(runId);
    const running = this.#running.get(runId);
    const saved = running?.checkpoint ?? stored;
    if (saved === undefined || saved.end !== undefined || this.#live.get(runId) !== live || this.#settling.has(runId)) {
      throw await this.#notGoing(runId);
    }
    const has = saved.pictures ?? [];
    const fresh = pictures.filter((id) => !has.includes(id));
    if (fresh.length === 0) {
      return;
    }
    const checkpoint = { ...saved, pictures: [...has, ...fresh] };
    if (running === undefined) {
      await this.#putCheckpoint(runId, checkpoint);
      return;
    }
    running.checkpoint = checkpoint;
    await this.#write(running);
    if (saved.asked === undefined && saved.hostWait === undefined && live.control !== true) {
      await this.#relay(runId, PHOTOS_GIVEN, undefined, false, fresh);
    }
  }

  /**
   * Where the chat ends as a task starts, so every slice of it reads the same chat. None for an opened browser (it reads the message
   * that asked for it and no more, once a note of theirs starts it), for a quiet run (a routine's: it does not come from a chat, and reads none), and for a task the chat search is closed to (`taskReadsChats`:
   * a browser task, and one the person's own live turn did not start): that one reads only the message that started it (`#startingMessage`).
   */
  async #chatEnd(
    opening: boolean,
    work: { readonly readsSensitive: boolean; readonly browser: boolean; readonly following: boolean },
  ): Promise<number | undefined> {
    return opening || this.#quiet || !taskReadsChats(work) ? undefined : await this.#host.transcript.latestSeq();
  }

  async #startIn(
    asked: SourcedRun,
    owners: boolean,
    startedBy?: number,
    ownBrief = false,
    startWords?: string,
    outside = true,
    intake?: IntakeMark,
    appWords: string | undefined = startWords,
  ): Promise<RunView> {
    // Short enough for presence's label, which the client protocol caps at 80.
    const title = runTitle(asked.title);
    const opening = asked.open !== undefined;
    // The app decision comes before the browser one: a task that builds an app needs `sylo bundle`, which the in-browser command line lacks, so it starts plain.
    const appAsk = this.#asksForApp({ opening, owners, ownBrief }, appWords, asked.brief);
    const request = plainWhen(appAsk, asked);
    const browser = request.browser === true || opening;
    this.#mayStart(request);
    // Every place among the tasks that go at once taken, or older tasks still waiting for one (rule 82): it waits its turn, as a browser task waits for the
    // browser, and starts by itself. The drive this start asks for hands a free place to the oldest waiter first, so no promotion runs on the turn's path.
    const wait = this.#placeFor() === "wait";
    const host = this.#host;
    if (browser) {
      await this.#closeUnusedOpened();
    }
    const runId = await this.#newRunId();
    const now = host.now();
    const chatEnd = await this.#chatEnd(opening, { readsSensitive: owners, browser, following: request.skill !== undefined });
    // The checkpoint goes first: one without its run is never found, while a run without its checkpoint would be given up.
    await host.checkpoints.put(
      runCheckpointKey(runId),
      encodeRunCheckpoint({
        ...firstCheckpoint(runId, request, now, owners, startedBy, ownBrief, chatEnd, startWords, planDoneOf(ownBrief, intake), appAsk),
        ...(wait ? { roomWait: true as const } : {}),
        ...watchMark(request),
        ...linksMark(request),
        ...picturesMark(request),
      }),
    );
    const queued = this.#queuedAtStart(request, browser, wait);
    const thread = host.thread?.();
    const run = startedRun(request, {
      runId,
      now,
      title: this.#titleWithoutAccount(runId, title, request.brief, { ownBrief, startWords }),
      thread,
      queued,
      browser,
    });
    await host.runs.put(run);
    const live = startedLive(run, request, { owners, ownBrief, startedBy, queued, wait, intake });
    this.#live.set(runId, live);
    this.#markAppAsk(live, appAsk);
    this.#reportAppAsk(live, { opening, owners, ownBrief }, appWords, asked);
    host.origin?.({ origin: this.#originOf(intake) });
    this.#beginKnown(live, request.brief, browser, opening);
    this.#expectOpening(runId, opening, queued);
    if (!outside) {
      host.startingClean?.(runId);
    }
    host.send(startFrame(run, true));
    const away = this.#askedKey(request, { runId, browser, ownBrief, startedBy });
    // An opened browser says so from its start (the client protocol, rule 505), and one asked for in their Chrome names it from its start (rule 766),
    // queued or launching.
    if (queued || opening || live.place === "chrome") {
      host.send(this.#updateFrame(live));
    }
    await this.#moment(live, wait ? WAITING_FOR_ROOM_LABEL : startLabel(queued, opening));
    host.changed();
    host.driveAt(now);
    // Where a browser task works, said as it was bound, so the model can't tell the person the other place (rule 140).
    const started = liveView(live, 0, this.#browserSlots());
    return away === undefined ? started : { ...started, away };
  }

  /**
   * Whether the person's own words or the brief ask for an app, by the mode's predicate (`RunsOptions.appAsk`); never where the mode sets none. The person's
   * words count on any start of their turn, since outside content cannot write them and the decision grants nothing; the brief, which outside content may have
   * shaped, counts only when it is the person's own.
   */
  #asksForApp(start: { readonly opening: boolean; readonly owners: boolean; readonly ownBrief: boolean }, words: string | undefined, brief: string): boolean {
    return !start.opening && start.owners && (this.#matchesApp(words) || (start.ownBrief && this.#matchesApp(brief)));
  }

  #matchesApp(text: string | undefined): boolean {
    return text !== undefined && this.#appAskOf?.(text) === true;
  }

  /** Tells the host how the start's app ask was decided: booleans only, so the next miss is measured and not inferred. */
  #reportAppAsk(
    live: Live,
    start: { readonly opening: boolean; readonly owners: boolean; readonly ownBrief: boolean },
    words: string | undefined,
    asked: SourcedRun,
  ): void {
    if (start.opening || this.#appAskOf === undefined) {
      return;
    }
    this.#host.appDecided?.(live.run.runId, {
      decided: live.appAsk === true,
      owners: start.owners,
      ownBrief: start.ownBrief,
      wordsMatch: start.owners && this.#matchesApp(words),
      briefMatch: this.#matchesApp(asked.brief),
      browserAsked: asked.browser === true,
    });
  }

  /** Keeps the start's app decision on the run and tells the host, before the start returns. */
  #markAppAsk(live: Live, asked: boolean): void {
    if (asked) {
      live.appAsk = true;
      this.#host.appAsked?.(live.run.runId);
    }
  }

  /**
   * A job that must go on with no device there asks for its own key once, at its start, while the person who asked holds the device that is asked (rule 227).
   * Only their own live request may ask: a turn that read outside content, a task's start, a routine's run or any start without a message of theirs behind it
   * is told the task keeps going only while they are around, whatever it set. Undefined for a start that did not ask to go on away.
   */
  #askedKey(
    request: SourcedRun,
    start: { readonly runId: string; readonly browser: boolean; readonly ownBrief: boolean; readonly startedBy: number | undefined },
  ): RunView["away"] {
    if (request.long !== true) {
      return undefined;
    }
    const mine = start.ownBrief && start.startedBy !== undefined && !this.#quiet;
    return awayOf(mine && this.#host.keyFor?.(start.runId, { browser: start.browser, accounts: request.accounts === true }) === true);
  }

  /**
   * Whether a task started now waits: for a place among the tasks that go at once (`wait`), or, for a browser task started while another has the box, for
   * the browser (rule 82). It shows as waiting and launches once that one ends or waits on the person; one that goes lends the browser it takes.
   */
  #queuedAtStart(request: SourcedRun, browser: boolean, wait: boolean): boolean {
    const own = browser && request.place !== "chrome";
    const queued = wait || (own && this.#browserFull());
    if (own && !queued) {
      this.#lendBrowser();
    }
    return queued;
  }

  /**
   * Refuses a start that must not happen (`startRefusal`, the one decision): a first page asked for in their Chrome that it can't take, and, in the
   * turn that was refused for it, any start in your own browser. A task the person's own turn did not start never uses their Chrome (outside content
   * may not choose it).
   */
  async #chromeGate(request: SourcedRun, startedBy: number | undefined): Promise<void> {
    const asked = request.place === "chrome";
    const chrome = asked ? { refused: await this.#host.chrome?.(request.on) } : undefined;
    const refused = startRefusal({
      browser: request.browser === true || request.open !== undefined,
      chrome,
      place: request.place,
      refusedThisTurn: false,
    });
    if (refused === undefined) {
      return;
    }
    if (asked && startedBy !== undefined) {
      this.#chromeRefusedTurns.add(startedBy);
      // Turns are the person's messages one at a time: the few most recent are all a turn's own starts can follow.
      while (this.#chromeRefusedTurns.size > MAX_REFUSED_TURNS) {
        this.#chromeRefusedTurns.delete(this.#chromeRefusedTurns.values().next().value as number);
      }
    }
    // A Chrome that lost its key is no blip to wait for: it starts nothing and says why and how to connect it again.
    if (asked && refused.error.code === "not_connected" && this.#host.onlyChrome?.() !== true && this.#host.chromeLost?.() === true) {
      throw chromeLost();
    }
    throw refused;
  }

  #mayStart(request: SourcedRun): void {
    // An opened browser has no brief until the person's note gives it one (the commands spec, rule 100).
    if (request.open === undefined && request.brief.trim() === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "A task needs a brief with some words in it." });
    }
  }

  /**
   * The runs that go now: every one that has not ended and is not the host's own, a stopped one winding down, or one that waits for a place (`roomWait`).
   */
  #going(): number {
    return [...this.#live.values()].filter((each) => each.run.external === undefined && !this.#stopping(each) && each.roomWait !== true).length;
  }

  /**
   * Whether a task started now goes at once (a place is free among the tasks that go at once and no older task waits for one) or waits its turn (the commands
   * spec, rule 82). It waits when every place is taken or any task already waits, so it never goes ahead of an older waiter. Only the queue's runaway guard
   * (`maxWaiting`, `MAX_QUEUED_RUNS` for the person's Sylo) refuses, saying so.
   */
  #placeFor(): "now" | "wait" {
    const maxRuns = this.#maxRuns();
    const waiting = [...this.#live.values()].filter((each) => each.roomWait === true);
    const queued = waiting.some((each) => !this.#settling.has(each.run.runId));
    if (this.#going() < maxRuns && !queued) {
      return "now";
    }
    return "wait";
  }

  /**
   * A browser opened for the person that nobody is watching or driving gives way to a browser task that finds every slot taken (rule 82): it
   * closes as unused, as it would have in a while. One they watch or drive keeps it, and so does one in their own Chrome, which holds no place to give. The one idle longest goes first, and only as many as the
   * waiting task needs, so one the person handed back a moment ago is the last to go and may keep the room the task did not need.
   */
  async #closeUnusedOpened(): Promise<void> {
    if (!this.#browserFull()) {
      return;
    }
    this.#boxWanted = true;
    try {
      const idle = [...this.#live.values()]
        .filter((live) => live.open === true && live.opened === true && this.#takesPlace(live) && this.#closesAt(live) !== undefined)
        .sort((a, b) => (a.idleFrom ?? 0) - (b.idleFrom ?? 0));
      for (const live of idle) {
        if (!this.#browserFull()) {
          break;
        }
        const saved = await this.#checkpoint(live.run.runId);
        if (saved !== undefined && !this.#running.has(live.run.runId) && this.#closesAt(live) !== undefined) {
          await this.#closeOpened(live, saved, "unused");
        }
      }
    } finally {
      this.#boxWanted = false;
    }
  }

  /**
   * Whether a browser task has the browser: it isn't waiting for it, and it isn't waiting on a question of the person's. A task that asked
   * one and has paused lets the next go (rule 82): the person may take a while, and the browser is idle meanwhile. One waiting on a
   * sign-in card, a hand-over or the person's hands keeps its window, as they are about to use it, but takes no slot (`#takesPlace`).
   */
  #holdsBrowser(live: Live): boolean {
    if (!this.#active(live)) {
      return false;
    }
    // A hand-over nobody answered in its time lets the browser go to the next task (I1): it goes on in its window when the person comes back.
    const waitsOnCard = live.handover === true || live.asked?.card !== undefined;
    if (waitsOnCard && live.control !== true && this.#watches.get(live.run.runId)?.asking?.again === true && !this.#running.has(live.run.runId)) {
      return false;
    }
    const asked = live.asked;
    const asking = asked !== undefined && asked.card === undefined && live.control !== true && live.handover !== true && live.open !== true;
    return !(asking && !this.#running.has(live.run.runId));
  }

  /** "Waiting for the browser", and when tasks that hold it are waiting on the person, how many: from the runs' state, not from any model's words (I1). */
  #waitingForBrowserLabel(): string {
    const onPerson = [...this.#live.values()].filter((each) => this.#holdsBrowser(each) && waitsOnPerson(each, undefined)).length;
    if (onPerson === 0 || this.#windows() < this.#windowsMax()) {
      return WAITING_FOR_BROWSER_LABEL;
    }
    return `${WAITING_FOR_BROWSER_LABEL}: ${onPerson === 1 ? "a task is" : `${onPerson} tasks are`} waiting on you`;
  }

  /** A run going on, which for a browser task means: it reads first that another used the browser while it waited on the person. */
  async #browserTurn(live: Live, mail: readonly RunMail[]): Promise<readonly RunMail[] | undefined> {
    if (live.run.browser !== true) {
      return mail;
    }
    if (live.lent !== true) {
      return mail;
    }
    live.lent = false;
    if (mail.length === 0) {
      return mail;
    }
    await this.#host.mail.relay(live.run.runId, BROWSER_LENT, this.#host.now(), "outcome");
    return this.#host.mail.pending(live.run.runId);
  }

  /** The browser goes to a task while others wait on the person's answer: each reads, once the answer comes, that the page may have changed. */
  #lendBrowser(): void {
    for (const live of this.#live.values()) {
      if (live.run.browser === true && live.queued !== true && !this.#holdsBrowser(live)) {
        live.lent = true;
      }
    }
  }

  /** Who started a run, for the content-free origin log. */
  #originOf(intake: IntakeMark | undefined): "intake" | "model" {
    return intake?.executing === true ? "intake" : "model";
  }

  async #newRunId(): Promise<string> {
    // Always 8 characters: the prompt's budget counts a run's id at that length, so a collision draws a fresh id instead of widening it.
    for (let tries = 0; tries < 16; tries++) {
      const id = this.#host.newId().replaceAll("-", "").slice(0, RUN_ID_LENGTH);
      if (ID.test(id) && !this.#live.has(id) && (await this.#host.runs.get(id)) === undefined) {
        return id;
      }
    }
    throw new Error("no free run id");
  }

  /**
   * Passes words on to run `runId` from the conversation, never waiting on the runs' lock: a steer is a turn of the conversation, and nothing a
   * task's step holds may hold it. It checks the run, posts the words to the run's mail (a write that waits for nobody), notes who heard them,
   * and hands them to the run's agent when one works here. The agent reads them at its next step; a run that ends before it does leaves them
   * unread, and the conversation is told so (`#returnMail`), so "passed on" never turns into words that vanished. A run whose browser the person
   * holds takes them when that is handed back, which needs the lock, so that part is done in its turn and not waited on.
   */
  async #relay(runId: string, text: string, answering?: number, own = false, pictures?: readonly string[], clean = false): Promise<RunView> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      throw await this.#notGoing(runId);
    }
    if (live.run.external !== undefined) {
      throw new CommandError({ code: "not_allowed", message: "That task is the app's own work; it takes no message." });
    }
    // A task whose end is written reads nothing more: its reply is said or being said, so the words are refused and never "passed on" to be lost.
    const ending = await this.#endWritten(runId);
    if (ending !== undefined) {
      throw ending;
    }
    // The words show among the task's steps as passed on from them (rule 82): never written about them by their name.
    if (aboutThem(text, this.#host.personName?.())) {
      throw new CommandError({
        code: "invalid_flag_value",
        message:
          'Those words start with their name, as if about them, so nothing was passed on. Write the request itself, as they would say it: "Only direct flights".',
      });
    }
    const mail = await this.#host.mail.relay(runId, text, this.#host.now());
    if (this.#live.get(runId) !== live || this.#settling.has(runId)) {
      // The run ended, or began to, while the words were posted: they reached no one, and the caller learns so as it would have a moment later.
      await this.#host.mail.consume([mail.id]);
      throw await this.#notGoing(runId);
    }
    if (answering !== undefined) {
      live.relayedFor = new Map(live.relayedFor).set(mail.id, answering);
    }
    if (own) {
      live.ownRelays = new Set(live.ownRelays).add(mail.id);
    }
    if (clean) {
      live.cleanRelays = new Set(live.cleanRelays).add(mail.id);
    }
    if (pictures !== undefined) {
      live.givenPhotos = new Map(live.givenPhotos).set(mail.id, pictures);
    }
    await this.#handOn(runId);
    return this.#view(live);
  }

  /** Changes the "done when" a person-started task keeps (the intake plan's steer): the one the run holds while it works, else the one stored. */
  async #setDone(runId: string, done: string): Promise<void> {
    const line = Array.from(done.trim()).slice(0, MAX_ASK_DONE).join("");
    const running = this.#running.get(runId);
    if (running !== undefined) {
      if (running.checkpoint.ownBrief === true && running.checkpoint.open === undefined) {
        running.checkpoint = { ...running.checkpoint, done: line };
        await this.#write(running);
      }
      return;
    }
    const saved = await this.#checkpoint(runId);
    if (saved?.ownBrief === true && saved.open === undefined) {
      await this.#putCheckpoint(runId, { ...saved, done: line });
    }
  }

  /**
   * Hands a run the mail it has, without the lock where it needs none: an agent working here is steered at once, and a run with none carries on at
   * its next launch. A run whose browser the person holds is handed back by words (`#deliver`), under the lock and apart from the caller, as the
   * hand-back's own work is.
   */
  async #handOn(runId: string): Promise<void> {
    if (this.#live.get(runId)?.control === true) {
      this.#exclusively("deliver", () => this.#deliver(runId)).catch((error: unknown) => this.#host.failed?.(error));
      return;
    }
    const agent = this.#running.get(runId)?.agent;
    if (agent === undefined) {
      // Waiting, or between slices: the next launch takes the mail.
      if (this.#live.has(runId)) {
        this.#host.driveAt(this.#host.now());
      }
      return;
    }
    // Refused once the run is answering or ending: the mail stays, for its next launch or, once it has ended, for the turns.
    agent.steer(await this.#inputs(await this.#host.mail.pending(runId), this.#live.get(runId)?.givenPhotos));
    if (this.#running.get(runId)?.agent !== agent && this.#live.has(runId)) {
      // It closed meanwhile, between two slices or to wait: the next launch takes the mail.
      this.#host.driveAt(this.#host.now());
    }
  }

  async #deliver(runId: string): Promise<void> {
    const held = this.#live.get(runId);
    if (held?.control === true) {
      // Words reaching a task whose browser the person holds hand it back (the client protocol, rule 343).
      await this.#release(held, true);
    }
    const running = this.#running.get(runId);
    if (running?.agent === undefined) {
      // Waiting, or between slices: the next launch takes the mail.
      if (this.#live.has(runId)) {
        this.#host.driveAt(this.#host.now());
      }
      return;
    }
    // Refused once the run is answering or ending: the mail stays, for its next launch or, once it has ended, for the turns.
    running.agent.steer(await this.#inputs(await this.#host.mail.pending(runId)));
  }

  /**
   * Puts the words the run has just read among its steps (rule 790), when they were sent: the person's own message as a `steer` step, and
   * what your Sylo passed on from the conversation as a `told` one. An outcome is no steer. It is written as the run takes the mail, so
   * words it never reads (the run ended first, and they go back to the conversation) are no step, and once for each piece of mail, even
   * after a restart. It goes before the step the run is on when that began after the words were sent, else last (`withWords`); the next step still ends the one running. The words are the run's
   * content, sealed with its steps; a steer also keeps which message it copied, so deleting that message forgets the words (rule 644).
   */
  #noteTaken(runId: string, mailId: number): Promise<void> {
    return this.#exclusively("note-taken", async () => {
      const live = this.#live.get(runId);
      const letter = live === undefined ? undefined : (await this.#host.mail.pending(runId)).find((each) => each.id === mailId);
      if (live === undefined || letter === undefined || live.run.external !== undefined) {
        return;
      }
      const note = await this.#stepOfMail(live.run.steps ?? [], letter, live.relayedFor?.get(letter.id));
      if (note === undefined) {
        return;
      }
      const question = live.question;
      const words = requestOf(live, letter);
      if (words !== undefined) {
        live.words = [...(live.words ?? []), words];
        // the person's own text alone, without the question the task asked: what the outcome check reads as "added"
        live.added = [...(live.added ?? []), letter.text];
      }
      this.#liftHold(live, letter);
      if (letter.from === "person") {
        await this.#heardFrom(live, letter, question);
      }
      const updated: Run = { ...live.run, steps: recordedSteps(withWords(live.run.steps ?? [], note)) };
      await this.#host.runs.put(this.#asStored(live, updated));
      live.run = updated;
      this.#host.send(stepFrame(runId, note));
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** The step for one piece of mail, or none when it is an outcome, has no words, or already has its step. */
  async #stepOfMail(steps: readonly RunStep[], letter: RunMail, answered?: number): Promise<RunStep | undefined> {
    const kind = STEP_OF_MAIL[letter.from];
    const flat = oneLine(letter.text);
    const label = fitLabel(flat, MAX_STEP_LABEL);
    // the whole of the words when the label cut them (rule 790), as long as a brief
    const whole = Array.from(flat).length > Array.from(label).length ? fitLabel(flat, MAX_STEP_WORDS) : label;
    if (kind === undefined || label === "" || steps.some((step) => step.mail === letter.id)) {
      return undefined;
    }
    const seq = kind === "steer" ? letter.seq : answered;
    const copied = seq === undefined ? undefined : (await this.#host.transcript.bySeqs([seq]))[0];
    if (seq !== undefined && copied === undefined) {
      // The message was deleted or erased meanwhile: its words are no step.
      return undefined;
    }
    const thread = copied?.thread;
    return {
      stepId: nextStepId(steps),
      state: "done",
      label,
      ...(whole === label ? {} : { words: whole }),
      at: letter.at,
      kind,
      mail: letter.id,
      ...(seq === undefined ? {} : { seq }),
      ...(thread === undefined ? {} : { thread }),
    };
  }

  /**
   * The person deleted a message, or erased a thread: the steps of the runs going that copied its words say `Deleted message` instead (rule
   * 644), shown again to every device as the same step. The runs that have ended are the store's to forget; the caller does that too.
   */
  forgetSteers(match: SteerMatch): Promise<void> {
    return this.#exclusively("forget-steers", async () => {
      for (const live of this.#live.values()) {
        const updated = withoutSteers(live.run, match);
        if (updated === undefined) {
          continue;
        }
        await this.#host.runs.put(this.#asStored(live, updated));
        const before = live.run.steps ?? [];
        live.run = updated;
        for (const step of updated.steps ?? []) {
          if (before.find((each) => each.stepId === step.stepId)?.label !== step.label) {
            this.#host.send(stepFrame(live.run.runId, step));
          }
        }
      }
    });
  }

  /**
   * Stops a run that is working here and returns its view, or returns undefined for any other (nothing to signal, so the rest is under the lock).
   * It only sets what the run reads and signals its agent, all at once and never waiting, so a Stop reaches a task whatever holds the runs' lock:
   * the task ends `stopped` with what it had sent, and its end is settled as it closes. Safe to repeat.
   */
  #stopNow(runId: string, cause: StopCause): RunView | undefined {
    const live = this.#live.get(runId);
    const running = this.#running.get(runId);
    if (live === undefined || running?.agent === undefined) {
      return undefined;
    }
    running.stopped = true;
    running.stopCause ??= cause;
    running.stoppedAt ??= this.#host.now();
    // A command of it waiting for a place of your own browser has no signal of its own at every call site: the stop ends the wait.
    this.#placeWaiters.get(runId)?.stop(new Error("The task was stopped."));
    running.agent.stop();
    running.closing?.abort();
    return view({ ...live.run, status: "stopped" }, undefined, undefined);
  }

  async #cancel(runId: string, cause: StopCause): Promise<RunView> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      const stored = await this.#host.runs.get(runId);
      if (stored === undefined) {
        throw notFound();
      }
      // An ended task of this chat says what it ended with, so a cancel meant to change it is not taken for one that stopped it.
      const said = endedStatus(stored.status) !== undefined && this.#mine(stored) ? await this.#saidAfter(runId) : undefined;
      return { ...view(stored, undefined, undefined), ...saidOf(said) };
    }
    // A run whose end is being said has ended: it is told as ended, never as one still going.
    const settled = this.#settling.get(runId);
    if (settled !== undefined) {
      return settledView(live.run, this.#mine(live.run) ? settled : { outcome: settled.outcome, endedAt: settled.endedAt });
    }
    const stopped = this.#stopNow(runId, cause);
    if (stopped !== undefined) {
      return stopped;
    }
    const checkpoint = await this.#checkpoint(runId);
    // A run already ending, whose line is being said, ends as it was going to.
    const ended = await this.#settle(live.run, checkpoint, { result: resultOf(checkpoint, "stopped") }, cause);
    return view(ended ?? live.run, undefined, undefined);
  }

  /**
   * Whether a task is this chat's to be shown to the conversation: the chat the turn answers in (undefined: the main chat) is the run's own.
   * A task's title and question are written from what the person said in its chat, so a peek shows only this chat's tasks and answers the id of
   * another chat's as one that is not known. (A cancel stays open to every chat: its answer names no title.) Only the person, from Tasks, sees every chat's tasks.
   */
  #mine(run: Run): boolean {
    const thread = this.#host.thread?.();
    return run.thread === thread || this.#seesAcross(thread);
  }

  /** Whether a turn answering in `thread` sees the work of every chat: the main chat's, in a mode that coordinates (`seesSideChats`, the one predicate). */
  #seesAcross(thread: string | undefined): boolean {
    return seesSideChats(this.#host.coordinates?.() === true, thread) || this.#host.crossTalks?.() === true;
  }

  /** How a task of a side chat is tagged in the main chat's list: the chat's title, or the plain words for one with none. */
  #chatTag(thread: string | undefined): string {
    return (thread === undefined ? undefined : this.#host.chatTitle?.(thread)) ?? "";
  }

  async #peek(runId: string | undefined): Promise<readonly RunView[]> {
    if (runId === undefined) {
      // What ended lately too, so a run that finished a moment ago doesn't read as one that never started.
      // A run whose end is being said is among those that ended, with what it said, never "working".
      const going = await Promise.all([...this.#live.values()].filter((each) => this.#mine(each.run)).map((each) => this.#peekView(each)));
      const since = this.#host.now() - RECENTLY_MS;
      const ended = await Promise.all(this.#ended.filter((run) => this.#mine(run) && (run.endedAt ?? 0) >= since).map((run) => this.#endedView(run)));
      return [...going, ...ended];
    }
    const live = this.#live.get(runId);
    if (live !== undefined) {
      if (!this.#mine(live.run)) {
        throw notFound();
      }
      return [await this.#peekView(live)];
    }
    const stored = await this.#host.runs.get(runId);
    if (stored === undefined || !this.#mine(stored)) {
      throw notFound();
    }
    return [await this.#endedView(stored)];
  }

  /** A live run as a peek shows it: as it goes, or, once its end is being said, as ended with what it said. */
  async #peekView(live: Live): Promise<RunView> {
    const settled = this.#settling.get(live.run.runId);
    return settled === undefined ? await this.#view(live) : settledView(live.run, settled);
  }

  /** A stored run as a peek shows it: one that ended carries the first words it said in its chat, read back. */
  async #endedView(run: Run): Promise<RunView> {
    const said = endedStatus(run.status) === undefined ? undefined : await this.#saidAfter(run.runId);
    return { ...view(run, undefined, undefined), ...saidOf(said) };
  }

  async #view(live: Live): Promise<RunView> {
    const saved = this.#running.get(live.run.runId)?.checkpoint ?? (await this.#checkpoint(live.run.runId));
    const shown = liveView(live, saved?.run?.steps ?? 0, this.#browserSlots(), workSite(saved?.brief, live.site));
    // A step shown before a sign-in marked the task is said again as its words are now, as the title is.
    return shown.now === undefined ? shown : { ...shown, now: this.#plain(live.run.runId, shown.now) };
  }

  /** The most tokens of a task's brief its first message holds: a routine's own, none in lab, else the loop's. */
  get #briefMax(): number | undefined {
    return this.#briefTokens ?? Number.POSITIVE_INFINITY;
  }

  /** A run's own way to the runs: it may ask, and in lab start, steer, cancel and peek too. Elsewhere a task never starts a task. */
  #own(runId: string): BackgroundRuns {
    const refuse = (): Promise<never> => Promise.reject(cannotStartTasks());
    // Where chats and tasks reach each other (`crossTalks`) a task peeks at every task and steers any other with your Sylo's words, never the person's; no mode else.
    const across = this.#host.crossTalks?.() === true;
    // A task's starts carry its own source and none of a person's marks (no owner's turn, nothing proved unread), so what it starts is outside work as the conversation's own marks say.
    const source = this.#live.get(runId)?.run.source;
    const peer = source === undefined ? undefined : this.conversation({ source: () => source });
    if (peer !== undefined) {
      return {
        start: peer.start,
        steer: (id, text, signal) => (id === runId ? refuse() : peer.steer(id, text, signal)),
        cancel: (id, signal) => (id === runId ? refuse() : peer.cancel(id, signal)),
        peek: peer.peek,
        ask: (question, _signal, choices) => this.#askThrough(runId, question, choices),
        step: (label, percent, _signal, title) => this.#exclusively("step", () => this.#step(runId, label, percent, title)),
        finish: (fields) => this.#exclusively("finish", () => this.#finish(runId, fields)),
      };
    }
    return {
      start: refuse,
      steer: across ? (id, text) => (id === runId ? refuse() : this.#relay(id, text)) : refuse,
      cancel: refuse,
      peek: across ? (id) => this.#peek(id) : refuse,
      ask: (question, _signal, choices) => this.#askThrough(runId, question, choices),
      step: (label, percent, _signal, title) => this.#exclusively("step", () => this.#step(runId, label, percent, title)),
      finish: (fields) => this.#exclusively("finish", () => this.#finish(runId, fields)),
    };
  }

  #work(runId: string): RunWork {
    const browser: BrowserWork = {
      site: (host) => this.#site(runId, host),
      worked: (ms) => this.#worked(runId, ms),
      looked: (url, standing) => this.#looked(runId, url, standing),
      acted: () => this.#acted(runId),
      did: (observation, known, site) => this.#did(runId, observation, known, site),
      noted: (line) => {
        const live = this.#live.get(runId);
        if (live !== undefined) {
          this.#exclusively("moment", () => this.#moment(live, line)).catch((error: unknown) => this.#host.failed?.(error));
        }
      },
      handOver: (need) => this.#handOver(runId, need),
      held: () => this.#live.get(runId)?.control === true,
      pressAsks: true as const,
      asksDirect: true as const,
      pressHeld: (held: boolean) => {
        const live = this.#live.get(runId);
        if (live !== undefined) {
          live.goAhead = held;
        }
      },
      asked: () => this.#requestOf(this.#live.get(runId)),
      said: () => this.#saidBy(this.#live.get(runId)),
      inChrome: (on) => this.#inChrome(runId, on),
      wentOn: () => this.#wentOn(runId),
      chromeMissed: (why) => this.#chromeMissed(runId, why),
      mayLeaveChrome: () => this.#live.get(runId)?.chromeHeld !== true,
      cloudPlace: (signal) => this.#cloudPlace(runId, signal),
      reserveCloud: () => this.#reserveCloud(runId),
      releaseCloud: () => {
        const live = this.#live.get(runId);
        if (live !== undefined) {
          live.cloudReserved = false;
        }
      },
    };
    return {
      runId,
      waitForHost: (until) => this.#exclusively("wait-for-host", () => this.#waitForHost(runId, until)),
      asking: (asking) => this.#hostAsking(runId, asking),
      ...(this.#live.get(runId)?.run.browser === true ? { browser } : {}),
      ...(this.#leases(runId) ? { lazyBrowser: browser, lease: (signal: AbortSignal) => this.#lease(runId, signal) } : {}),
      ...(this.#live.get(runId)?.skill === undefined ? {} : { skill: this.#live.get(runId)?.skill as FollowedRef }),
    };
  }

  /** The page the person moved a held browser task to is on `host` (the client protocol, rule 504); false when the task is not live or already names it. */
  siteHeld(runId: string, host: string): boolean {
    const live = this.#live.get(runId);
    if (live?.run.browser !== true || live.control !== true || live.site === host) {
      return false;
    }
    this.#site(runId, host, false);
    return true;
  }

  /** A browser task's page moved to another site: its updates say which while it works (the client protocol, rule 337). */
  #site(runId: string, site: string | undefined, visit = true): void {
    const live = this.#live.get(runId);
    if (live === undefined || live.site === site) {
      return;
    }
    live.site = site;
    // The sites the person goes to by hand are theirs, not the task's record of where it went.
    if (visit) {
      this.#visit(live, site);
    }
    // A task the person holds is waiting, and its header names the page they are on.
    if (live.run.status === "running" || live.control === true) {
      this.#host.send(this.#updateFrame(live));
      this.#host.changed();
    }
  }

  /** Notes a site a browser task's page reached for its ended record: valid host names only, once each, the first few. */
  #visit(live: Live, site: string | undefined): void {
    if (live.run.browser !== true || site === undefined || !isSiteName(site)) {
      return;
    }
    const visited = live.visited ?? [];
    if (visited.length < MAX_BROWSED_SITES && !visited.includes(site)) {
      live.visited = [...visited, site];
      live.freshVisit = site;
      const at = this.#host.now();
      // A screen that reloads while the task goes on reads when its page got there from the record, not from when the screen first heard of it.
      this.#exclusively("moment", () => this.#moment(live, openedLabel(site), { site, at })).catch((error: unknown) => this.#host.failed?.(error));
    }
  }

  /** A call of a browser task as a step: written behind the page's own "Opened …" step when the call brought the task to a new site. */
  #did(runId: string, observation: Observation, known: readonly KnownElement[], site: string | undefined): void {
    const live = this.#live.get(runId);
    if (live === undefined || live.run.browser !== true) {
      return;
    }
    // A run that opened a sign-in never quotes the account's display name: the same mark `#plain` reads (a site's own name for the person is in no list).
    const words = browserStep(observation, known, { signedIn: this.#host.accountIds?.(runId) !== undefined });
    if (words.opened && site !== undefined && live.freshVisit === site) {
      live.freshVisit = undefined;
      return;
    }
    this.#exclusively("moment", () => this.#callStep(live, words)).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** A browser task's current tab is in the person's own Chrome now, or is back in your own browser: a check there is given the longest time. */
  #inChrome(runId: string, on: boolean): void {
    this.#watchOf(runId)?.inChrome(on);
    // Its card names the browser it is in from its update's host (the client protocol, rule 766): a move between them is told at once.
    const live = this.#live.get(runId);
    if (live !== undefined) {
      if (!on) {
        this.#leftChrome(live);
      }
      this.#host.send(this.#updateFrame(live));
    }
  }

  /**
   * A task asked for in their Chrome went to your own browser: from now to its end it takes a place there, as its window there stays open, and
   * nothing names their Chrome for it before it works there again. Kept, so a restart does neither either.
   */
  #leftChrome(live: Live): void {
    if (live.place !== "chrome" || live.missedChrome === true) {
      return;
    }
    live.missedChrome = true;
    live.cloudReserved = false;
    this.#keepMissed(live);
  }

  /** That a task left their Chrome, in its checkpoint, so a restart neither names their Chrome for it nor forgets its place. */
  #keepMissed(live: Live): void {
    const running = this.#running.get(live.run.runId);
    if (running === undefined) {
      return;
    }
    running.checkpoint = { ...running.checkpoint, missedChrome: true };
    this.#write(running).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** Whether a task is in their Chrome and holds no place of your own browser: the only kind that has to take one before it opens a page there. */
  #needsCloudPlace(live: Live | undefined): live is Live {
    return live !== undefined && live.place === "chrome" && live.missedChrome !== true && live.cloudReserved !== true;
  }

  /**
   * Takes a place of your own browser for a task in their Chrome, in one step with the check (rule 82): the place counts at once, so no other
   * start can take it between this check and the page opening. False when every place is taken. The one gate for a move from their Chrome to
   * your own browser: nothing else may take a task there without holding a place.
   */
  #reserveCloud(runId: string): boolean {
    const live = this.#live.get(runId);
    if (!this.#needsCloudPlace(live)) {
      return true;
    }
    if (this.#browserFull()) {
      return false;
    }
    live.cloudReserved = true;
    return true;
  }

  /**
   * A place of your own browser for a task in their Chrome that has to leave it: taken now when one is free, else the task is Queued (the card
   * says it waits for the browser, and nothing of it names their Chrome) and goes on, in a place, once one is free. The person's ask is not
   * dropped, and no fifth window opens.
   */
  async #cloudPlace(runId: string, signal: AbortSignal): Promise<void> {
    const live = this.#live.get(runId);
    if (!this.#needsCloudPlace(live)) {
      return;
    }
    if (this.#reserveCloud(runId)) {
      return;
    }
    await this.#waitForPlace(live, signal);
  }

  /** Whether a task may still lease a browser: this one is a plain task of the person's work, not an external run, not a code job. */
  #leases(runId: string): boolean {
    const live = this.#live.get(runId);
    return live !== undefined && live.run.browser !== true && live.run.external === undefined && !this.isCodeJob(runId);
  }

  /**
   * Leases a browser for a plain task at its first browser command (`RunWork.lease`), and never earlier: their Chrome first where the mode opens there (`placeFor`, rule 268), else a
   * place of your own browser, waited for while every one is taken (rule 82). From the lease the run is a browser task in its record (its card, its box time, a look and a hand-over, a
   * restart finding its place), kept on the run's row before the box starts, so a crash between leaves a task that resumes with its browser and never a box with no task.
   */
  async #lease(runId: string, signal: AbortSignal): Promise<void> {
    if (!this.#leases(runId)) {
      return;
    }
    const live = this.#live.get(runId) as Live;
    const host = this.#host;
    this.#leaseGoes(runId, signal);
    const chrome = host.onlyChrome?.() === true || (await host.placeFor?.({ ownBrief: live.ownBrief === true, reachable: true })) === "chrome";
    if (!chrome && this.#browserFull()) {
      // As at a browser task's start, a browser opened for the person that nobody watches or drives gives way first (rule 82).
      await this.#exclusively("lease-room", () => this.#closeUnusedOpened());
    }
    if (!this.#leases(runId)) {
      return;
    }
    this.#leaseGoes(runId, signal);
    // Counted before the task joins the places, so it is not one of the windows it waits on.
    const full = !chrome && this.#browserFull();
    live.run = { ...live.run, browser: true, browserAt: host.now() };
    // Parked in the same step the run becomes a browser task (no await between), so a place freed while the writes below run finds it queued and hands it over.
    const waiting = full ? this.#waitForPlace(live, signal) : undefined;
    waiting?.catch(() => undefined);
    if (chrome) {
      live.place = "chrome";
    }
    await host.runs.put(live.run);
    const running = this.#running.get(runId);
    if (running !== undefined && chrome) {
      running.checkpoint = { ...running.checkpoint, place: "chrome" };
      await this.#write(running);
    }
    if (waiting !== undefined) {
      await waiting;
    } else if (!chrome) {
      this.#lendBrowser();
    }
    // From the lease the watch holds it as any browser task: a check or a hand-over nobody answers in its time ends it (I1). Not while it waited for a place.
    const holding = this.#running.get(runId);
    if (holding !== undefined) {
      holding.checkpoint = this.#watched(runId, holding.checkpoint, true);
    }
    host.browser?.launched(runId, true);
    host.send(this.#updateFrame(live));
    host.changed();
  }

  /** A lease goes on only for a task still going: one stopped or ending, or whose call was let go of, takes no browser. */
  #leaseGoes(runId: string, signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.#settling.has(runId) || this.#running.get(runId)?.stopped === true) {
      throw new CommandError({ code: "unavailable", message: "This task is stopping, so nothing was done in the browser." });
    }
  }

  /** The task waits Queued for a place of your own browser until one is free (`#nextBrowserTask` hands it over), or until `signal` aborts. */
  async #waitForPlace(live: Live, signal: AbortSignal): Promise<void> {
    const { runId } = live.run;
    signal.throwIfAborted();
    const turn = new Promise<void>((resolve, reject) => {
      const stop = (reason: unknown) => {
        signal.removeEventListener("abort", onAbort);
        this.#placeWaiters.delete(runId);
        live.queued = false;
        live.cloudWait = false;
        reject(reason);
      };
      const onAbort = () => stop(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      this.#placeWaiters.set(runId, {
        free: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        stop,
      });
    });
    live.queued = true;
    // Its Chrome tie is released while it waits, so its card names no Chrome (prefersChrome); the place it takes when one is free is its own to keep.
    live.cloudWait = true;
    live.run = { ...live.run, status: "waiting" };
    await this.#host.runs.put(live.run);
    this.#watchOf(runId)?.inChrome(false);
    await this.#moment(live, WAITING_FOR_BROWSER_LABEL);
    this.#host.send(this.#updateFrame(live));
    this.#host.changed();
    await turn;
  }

  /** Their Chrome could not take a task asked for there: its card says why, and it holds in their Chrome until the person's own message reaches it. */
  #chromeMissed(runId: string, why: ChromeMiss): void {
    const live = this.#live.get(runId);
    if (live === undefined || live.run.browser !== true || live.place !== "chrome" || live.missedChrome === true || live.chromeHeld === true) {
      return;
    }
    this.#holdChrome(live, true);
    this.#exclusively("moment", () => this.#moment(live, CHROME_MISS_LABELS[why])).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * Their own message reaches the task (their live turn's words passed on count: that turn read nothing from outside): what they said of their Chrome is
   * theirs to change, so the hold on it is lifted. Words a page or a mail put in a turn's mouth lift nothing.
   */
  #liftHold(live: Live, letter: RunMail): void {
    const theirs = letter.from === "person" || live.ownRelays?.has(letter.id) === true;
    // Only words sent after the hold was set can answer it.
    if (theirs && live.chromeHeld === true && (live.chromeHeldAt === undefined || letter.at >= live.chromeHeldAt)) {
      this.#holdChrome(live, false);
    }
  }

  /** The hold on a task asked for in their Chrome, in its live record and its checkpoint, so a restart neither lifts it nor sets it again. */
  #holdChrome(live: Live, held: boolean): void {
    if ((live.chromeHeld === true) === held) {
      return;
    }
    live.chromeHeld = held ? true : undefined;
    live.chromeHeldAt = held ? this.#host.now() : undefined;
    const running = this.#running.get(live.run.runId);
    if (running === undefined) {
      return;
    }
    const { chromeHeld: _lifted, chromeHeldAt: _at, ...rest } = running.checkpoint;
    running.checkpoint = held ? { ...rest, chromeHeld: true, ...(live.chromeHeldAt === undefined ? {} : { chromeHeldAt: live.chromeHeldAt }) } : rest;
    this.#write(running).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** A browser task's command went on in their Chrome because a page of your own browser refused it (the commands spec, rule 140): the steps say so. */
  #wentOn(runId: string): void {
    const live = this.#live.get(runId);
    if (live === undefined || live.run.browser !== true) {
      return;
    }
    this.#exclusively("moment", () => this.#moment(live, WENT_ON_LABEL)).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** Box time a browser task's call took, kept with its next save. */
  #worked(runId: string, ms: number): void {
    const running = this.#running.get(runId);
    if (running !== undefined && Number.isFinite(ms) && ms > 0) {
      running.checkpoint = { ...running.checkpoint, boxMs: (running.checkpoint.boxMs ?? 0) + Math.round(ms) };
    }
  }

  #watchOf(runId: string): BrowserWatch | undefined {
    return this.#watches.get(runId);
  }

  /** The box carried out one of a browser task's commands: it moves, and on a check it is one of the task's tries, the last of which brings the check's time. */
  #acted(runId: string): void {
    const going = this.#live.get(runId);
    if (going !== undefined) {
      going.acted = true;
    }
    const watch = this.#watchOf(runId);
    if (watch === undefined) {
      return;
    }
    const now = this.#host.now();
    watch.progressed(now);
    watch.tried();
    if (watch.dueAt !== undefined) {
      this.#host.driveAt(Math.max(now, watch.dueAt));
    }
  }

  /** A browser task looked at a page: a page that refuses it is stuck now, and a check that stands is stuck once the grace has gone. */
  #looked(runId: string, url: string, standing: Standing | undefined): void {
    const watch = this.#watchOf(runId);
    if (watch === undefined) {
      return;
    }
    const now = this.#host.now();
    watch.looked(now, url, standing);
    if (standing === "block") {
      this.#host.driveAt(now);
    } else if (standing === "check" || standing === "blank") {
      // When the check would stand: after the grace once the task has made its tries, else at the longest; each look of it asks again.
      this.#host.driveAt(Math.max(now, watch.dueAt ?? now + this.#watchTimes.challengeMs));
    }
  }

  /** What the person asked a task to do: its brief, when their own turn wrote it, then each message of theirs since (the commands spec, rule 85). */
  #requestOf(live: Live | undefined): string {
    return [this.#ownWords(live), ...(live?.words ?? [])].filter((words) => words.trim() !== "").join("\n\n");
  }

  /** What the person themselves said to a task (`BrowserWork.said`) since it began: what they typed, and each answer to its questions. Their words from before are the starting turn's, kept by origin. */
  #saidBy(live: Live | undefined): PersonSaid {
    return { words: live?.said?.words ?? [], seqs: live?.said?.seqs ?? [], exchanges: live?.said?.exchanges ?? [] };
  }

  /** What the person said to the task `runId` since it began (`PersonSaid`); none for a run that is not live. Their words from before it began are the starting turn's. */
  personSaid(runId: string): PersonSaid | undefined {
    const live = this.#live.get(runId);
    return live === undefined ? undefined : this.#saidBy(live);
  }

  /** Notes what the person said in a message the task took: typed words, or an answer to its question, the tap of an option marked as one. */
  async #heardFrom(live: Live, letter: RunMail, question: string | undefined): Promise<void> {
    const text = letter.text.trim();
    if (text === "") {
      return;
    }
    const message = letter.seq === undefined ? undefined : (await this.#host.transcript.bySeqs([letter.seq]))[0];
    const tapped = message === undefined || message.from !== "person" || !ownWords(originOf(message));
    if (message?.from === "person" && tapOnOutside(message, this.#host)) {
      this.#host.tappedOutside?.(live.run.runId);
    }
    const kept = live.said ?? { words: [], seqs: [], exchanges: [] };
    if (question === undefined && !tapped) {
      kept.words.push(letter.text);
      kept.seqs.push(letter.seq);
    } else {
      kept.exchanges.push({ question: question ?? "", answer: letter.text, viaOption: tapped });
    }
    live.said = kept;
  }

  /**
   * What the person's own turn asked of a task, when it read no outside content: their words as they wrote them (rule 82), else, for a task that
   * kept none (it began before they were kept), its brief. The brief the model wrote is never the request when their words are there.
   */
  #ownWords(live: Live | undefined, kept?: RunCheckpoint): string {
    if (live?.ownBrief !== true) {
      return "";
    }
    const checkpoint = kept ?? this.#running.get(live.run.runId)?.checkpoint;
    return checkpoint?.startWords ?? checkpoint?.brief ?? "";
  }

  /** A watch on a task whose first page opens in the person's own Chrome: a check there is given the longest time. */
  #watchIn(watch: BrowserWatch, place: "chrome" | undefined): BrowserWatch {
    watch.inChrome(place === "chrome");
    return watch;
  }

  /** Asking for the person on a check for people is as good as the watch's own ask: if they don't come, the task stops. */
  #askedOnCheck(runId: string, running: Running): void {
    const watch = this.#watches.get(runId);
    if (watch === undefined || watch.asking !== undefined) {
      return;
    }
    const at = this.#host.now();
    // A hand-over on an ordinary page (a sign-in that waits on the Vault, a consent) waits on the person just as a check does: it has the same clock (I1).
    const onCheck = watch.onPage;
    const why = onCheck ?? "stalled";
    watch.asked(at, why, onCheck === undefined);
    running.checkpoint = { ...running.checkpoint, stuck: { at, why, ...(onCheck === undefined ? { handover: true as const } : {}) } };
    this.#host.driveAt(at + this.#watchTimes.answerMs);
  }

  /** A browser task met a step only the person may take: once it asks, its devices show it as asking them to take over (rule 342). */
  #handOver(runId: string, need?: HandNeed): void {
    const live = this.#live.get(runId);
    const running = this.#running.get(runId);
    if (live === undefined) {
      return;
    }
    if (running === undefined) {
      // Between steps the task has said all it will until the person answers: a sign-in that turned to them is said by the run itself (rule 342).
      if (need !== undefined) {
        this.#needNow(live, need);
      }
      return;
    }
    const asked = live.handover === true;
    live.handover = true;
    if (!asked) {
      live.handAt = this.#host.now();
      this.#host.handedOver?.(runId);
    }
    running.checkpoint = { ...running.checkpoint, handover: true };
    this.#askedOnCheck(runId, running);
    // Its line waits for the step's end, when it is known whether the task's own words asked them (`#paused`).
    if (!asked || need !== undefined) {
      const known = need ?? live.needLine?.need;
      live.needLine = { ...(known === undefined ? {} : { need: known }), firm: need !== undefined || live.needLine?.firm === true };
    }
    if (!asked) {
      // Waiting on the person frees the slot at once (rule 82): the next browser task goes now, not when this slice ends.
      this.#exclusively("slots", () => this.#nextBrowserTask()).catch((error: unknown) => this.#host.failed?.(error));
    }
    // A hand-over that waits on a request only a device's Vault answers (a sign-in or a payment) asks the person to take over nothing: their device answers it,
    // by itself or on their tap, and the request has its own card. The task is handed over (its update says it waits), but no "Asked you to take control" is
    // said for it, which at the level that signs in with no tap would be an ask that is gone before anyone reads it. A code they type in the chat is no Vault
    // request: it keeps its note.
    if (!asked && this.#signinWait(runId) !== "vault") {
      const label = askedLabel(live);
      this.#exclusively("moment", () => this.#moment(live, label)).catch((error: unknown) => this.#host.failed?.(error));
    }
  }

  /** A sign-in turned to the person while the task's step is over: said now while the task waits, else at its next pause. */
  #needNow(live: Live, need: HandNeed): void {
    if (live.run.status === "waiting") {
      this.#sayNeed(live, need);
    } else {
      live.needLine = { need, firm: true };
    }
  }

  /**
   * The hand-over's one line in the chat (rule 342): the task waits on the person to take over or sign in, and nothing it wrote to them says so. Said once
   * for each wait, never while they hold the browser or while a question of the task's own stands, and committed with the runs' lock let go (`#exclusively`).
   */
  #sayNeed(live: Live, need: HandNeed | undefined): void {
    const { run } = live;
    if (live.needSaid === true || live.control === true || (live.asked?.text ?? "") !== "" || run.browser !== true || run.external !== undefined) {
      return;
    }
    live.needSaid = true;
    const runId = run.runId;
    const text = needsYouText(need, hostWord(live.site), this.#signinWait(runId), this.#gavePassword(live));
    const messageId = this.#host.newId();
    this.#host.send(inThread(run, { type: "delta", messageId, text, runId }));
    this.#commit(inThread(run, { from: "sylo", messageId, text, runId })).catch((error: unknown) => this.#host.failed?.(error));
  }

  /** What the run's sign-in or payment waits on the person for (`RunsHost.signinWaitOf`), or `vault` from `vaultAsked` where the host says no more. */
  #signinWait(runId: string): SigninWait | undefined {
    if (this.#host.signinWaitOf !== undefined) {
      return this.#host.signinWaitOf(runId);
    }
    return this.#host.vaultAsked?.(runId) === true ? "vault" : undefined;
  }

  /**
   * Whether the person's own words to a task gave a password (`givesPassword`): the words of their turn that started it, or its brief when it kept
   * none and their turn wrote it (read at its launch), then what they typed to it since. The brief of a turn that read outside content is never theirs.
   */
  #gavePassword(live: Live): boolean {
    return live.passwordGiven === true || (live.said?.words ?? []).some((words) => givesPassword(words));
  }

  /** Holds a browser task for the person (rule 341): a hand-over it asked for ends, as they now take over (rule 342). */
  async #takeOver(runId: string, by?: string): Promise<boolean> {
    const live = this.#live.get(runId);
    if (live === undefined || live.run.browser !== true || live.queued === true) {
      return false;
    }
    if (live.control === true) {
      // Held already: a take by another screen moves the hold's name and says so, as every screen words the hold from it.
      await this.#holdBy(runId, by);
      return true;
    }
    // The watch stopped it first: the person is not told they have a browser that is being closed.
    if (this.#settling.has(runId) || this.#running.get(runId)?.stuck !== undefined) {
      return false;
    }
    takenBy(live, by);
    this.#watches.get(runId)?.answered(this.#host.now());
    const running = this.#running.get(runId);
    if (running === undefined) {
      const saved = await this.#checkpoint(runId);
      if (saved !== undefined) {
        const { handover: _, stuck: __, ...rest } = saved;
        await this.#putCheckpoint(runId, { ...heldCheckpoint(rest, live), paused: true });
      }
    } else {
      const { handover: _, stuck: __, ...rest } = running.checkpoint;
      running.checkpoint = heldCheckpoint(rest, live);
      await this.#write(running);
    }
    live.run = { ...live.run, status: "waiting" };
    await this.#host.runs.put(live.run);
    await this.#moment(live, TOOK_CONTROL_LABEL);
    this.#host.send(this.#updateFrame(live));
    this.#host.browser?.waiting(runId, this.#othersWorking(runId));
    await this.#idleChanged(live);
    this.#host.changed();
    // Their hands free the slot at once (rule 82), as a hand-over's do: the next browser task goes now, not when this slice ends (or never, for a take between slices).
    this.#exclusively("slots", () => this.#nextBrowserTask()).catch((error: unknown) => this.#host.failed?.(error));
    return true;
  }

  /** The name of a held run's holder changes to `by` (a different screen than the one it has), kept and told; nothing for a run not held, or a take that names none. */
  async #holdBy(runId: string, by: string | undefined): Promise<void> {
    const live = this.#live.get(runId);
    if (live === undefined || live.control !== true || by === undefined || live.heldBy === by) {
      return;
    }
    live.heldBy = by;
    const running = this.#running.get(runId);
    if (running === undefined) {
      const saved = await this.#checkpoint(runId);
      if (saved !== undefined && saved.control === true) {
        await this.#putCheckpoint(runId, { ...saved, heldBy: by });
      }
    } else {
      running.checkpoint = { ...running.checkpoint, heldBy: by };
      await this.#write(running);
    }
    this.#host.send(this.#updateFrame(live));
    this.#host.changed();
  }

  /** The person no longer holds the task's browser: they handed it back from a view, or answered the task in words (`byWords`). */
  async #release(live: Live, byWords: boolean, how: HandedBack = "person"): Promise<void> {
    const { runId } = live.run;
    live.control = false;
    live.heldBy = undefined;
    live.handedOver = false;
    this.#watches.get(runId)?.answered(this.#host.now());
    if (!byWords) {
      await this.#moment(live, HAND_BACK_LABELS[how]);
    }
    const running = this.#running.get(runId);
    if (running === undefined) {
      const saved = await this.#checkpoint(runId);
      if (saved !== undefined) {
        const { control: _, handedOver: __, heldBy: ___, ...rest } = saved;
        await this.#putCheckpoint(runId, rest);
      }
    } else {
      const { control: _, handedOver: __, heldBy: ___, ...rest } = running.checkpoint;
      running.checkpoint = rest;
      await this.#write(running);
    }
    // The card follows the real state at once, whether or not the task is mid-step. Taking over set it waiting, and what hands the browser back
    // (the hand-back's outcome, or the person's words) is mail that answers whatever the task asked and resumes it, so it is going again, and its
    // devices drop "You have control" now rather than when it next launches (a task slow to launch never leaves the card holding a control that
    // is gone). Its question is answered by that mail, so it is no longer asked (a launch does this only for a run still waiting). An opened
    // browser handed back stays open and says so itself, and a run that is ending stays ending: its end is the next frame.
    if (live.open !== true && !this.#settling.has(runId)) {
      if (live.run.status === "waiting") {
        live.asked = undefined;
        live.run = { ...live.run, status: "running" };
        await this.#host.runs.put(live.run);
      }
      this.#host.send(this.#updateFrame(live));
    }
    if (byWords) {
      this.#host.browser?.released?.(runId);
    }
    await this.#idleChanged(live);
    this.#host.changed();
  }

  /**
   * An opened browser handed back from a view stays open, and the person's note or words (a `steer`) make it a task of its own whenever they come
   * (the commands spec, rule 102); with none it closes as any unused one does (rule 101), its clock restarted by the hand back.
   */
  async #handedBackOpen(live: Live): Promise<void> {
    const host = this.#host;
    host.send(this.#updateFrame(live));
    host.changed();
    if ((await host.mail.pending(live.run.runId)).some((letter) => letter.from !== "outcome")) {
      host.driveAt(host.now());
    }
  }

  /** An opened browser's clock (the commands spec, rule 101): stopped while a view of it is open or the person holds it, else running. */
  async #idleChanged(live: Live): Promise<void> {
    if (live.open !== true || live.opened !== true) {
      return;
    }
    const used = live.viewed === true || live.control === true;
    if (used === (live.idleFrom === undefined)) {
      return;
    }
    const now = this.#host.now();
    live.idleFrom = used ? undefined : now;
    await this.#saveOpen(live.run.runId, ({ idleFrom: _, ...open }) => (used ? open : { ...open, idleFrom: now }));
    if (!used) {
      this.#host.driveAt(now + this.#openIdleMs);
    }
  }

  /** Changes what an opened browser's checkpoint keeps of it: the one the opening holds while it runs, else the one stored. */
  async #saveOpen(runId: string, change: (open: OpenBrowser) => OpenBrowser): Promise<void> {
    const running = this.#running.get(runId);
    if (running !== undefined) {
      if (running.checkpoint.open !== undefined) {
        running.checkpoint = { ...running.checkpoint, open: change(running.checkpoint.open) };
        await this.#write(running);
      }
      return;
    }
    const saved = await this.#checkpoint(runId);
    if (saved?.open !== undefined) {
      await this.#putCheckpoint(runId, { ...saved, open: change(saved.open) });
    }
  }

  /**
   * Marks the run waiting for a device host: once its step ends it pauses, until one it may call connects, `until` passes, or mail resumes it. A
   * run that waits on a device isn't waiting for the person's words, so no message is routed to it as an answer.
   */
  async #waitForHost(runId: string, until: number): Promise<void> {
    const running = this.#running.get(runId);
    const live = this.#live.get(runId);
    if (running === undefined || live === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Only a task that's working can wait." });
    }
    running.checkpoint = { ...running.checkpoint, hostWait: until };
    await this.#write(running);
    live.hostWait = until;
    // Stored even when an Ask already shows it waiting, which only memory holds.
    live.run = { ...live.run, status: "waiting" };
    await this.#host.runs.put(live.run);
    this.#host.send(
      this.#withHost({ type: "run_update", runId, state: "waiting", label: this.label(runId) ?? waitingForComputerLabel(this.#computer(runId)) }),
    );
    this.#host.changed();
  }

  /** An Ask on a device for one of the run's calls opened or closed: the run shows as waiting meanwhile, in memory only (rule 83). */
  #hostAsking(runId: string, asking: boolean): void {
    const live = this.#live.get(runId);
    if (live === undefined || live.asking === asking) {
      return;
    }
    live.asking = asking;
    const label = this.label(runId);
    const waiting = label !== undefined || live.asked !== undefined || live.control === true;
    live.run = { ...live.run, status: waiting ? "waiting" : "running" };
    this.#host.send(
      this.#withHost(
        waiting
          ? { type: "run_update", runId, state: "waiting", ...(label === undefined ? {} : { label }), ...questionMember(live) }
          : { type: "run_update", runId, state: "running" },
      ),
    );
    this.#host.changed();
  }

  /** Whether a run paused for a device host carries on: it asked the person nothing, and one it may call connected or its wait is over. */
  #hostReady(runId: string, checkpoint: ParkMarks | undefined): boolean {
    if (checkpoint?.paused !== true || checkpoint.asked !== undefined || checkpoint.hostWait === undefined) {
      return false;
    }
    return this.#host.hostOnline?.(runId) === true || this.#host.now() >= checkpoint.hostWait;
  }

  /**
   * Shows the person's devices what the run is doing now (client protocol, rules 277 and 280): the step before it is done, this one runs, and
   * with `percent` the run's progress, which never goes down. The same label again, with no higher number, shows nothing new.
   */
  async #step(runId: string, label: string, percent: number | undefined, title?: string): Promise<void> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Only a task that's working can show a step." });
    }
    const text = fitLabel(oneLine(this.#plain(runId, label)), MAX_STEP_LABEL);
    if (text === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "A step needs some words." });
    }
    if (percent !== undefined && (!Number.isInteger(percent) || percent < 0 || percent > 100)) {
      throw new CommandError({ code: "invalid_flag_value", message: "A percent is a whole number from 0 to 100." });
    }
    const host = this.#host;
    const before = live.run.steps ?? [];
    const progress = percent === undefined ? live.run.progress : Math.max(live.run.progress ?? 0, percent);
    const raised = progress !== undefined && progress !== live.run.progress;
    // The title the run has is washed again whenever a step is shown: it was made before a sign-in marked the task, and the mark can come later.
    const renamed = this.#renamed(live, title ?? this.#unwashedTitle(live));
    const next = advance(before, text, host.now());
    if (next.changed.length === 0 && !raised && renamed === undefined) {
      return;
    }
    const updated: Run = {
      ...live.run,
      steps: recordedSteps(next.steps),
      title: renamed ?? live.run.title,
      ...(progress === undefined ? {} : { progress }),
    };
    // Written before it is held, so a write that fails leaves the run as it was and the same step can be shown again.
    await host.runs.put(this.#asStored(live, updated));
    live.run = updated;
    for (const step of next.changed) {
      this.#sendStep(live, step);
    }
    this.#sayUpdate(live, raised, renamed);
  }

  /** Sends the run's update when its progress went up or it was retitled, which only that update carries (capability `run_title`). */
  #sayUpdate(live: Live, raised: boolean, title: string | undefined): void {
    if (raised || title !== undefined) {
      this.#host.send({ ...this.#updateFrame(live), ...(title === undefined ? {} : { title }) });
    }
  }

  /**
   * The title a task gives itself because the person's words changed what it is about (`sylo task step --title`), washed as every title is (`runTitle`: one line, no
   * markup, at most `MAX_TITLE`, no account id); none when it gives none, when it is the neutral title or the one the run has, or when the run is ending or stopped.
   */
  #renamed(live: Live, title: string | undefined): string | undefined {
    const { runId } = live.run;
    if (title === undefined || this.#settling.has(runId) || this.#running.get(runId)?.stopped === true) {
      return undefined;
    }
    const washed = runTitle(this.#plain(runId, title));
    return washed === NEUTRAL_TITLE || washed === live.run.title ? undefined : washed;
  }

  /**
   * Keeps what the task has for the person beside its end (client protocol, rule 634), on its checkpoint so a restart keeps it: each list given replaces
   * that list, the others stay, and every value is laid flat and bounded by `keptTaskEnd`, the one place it is made. Nothing is shown or sent now: it is
   * copied to the record, the live `run_end` and the conversation's report when the task ends. It ends nothing and adds no step.
   */
  async #finish(runId: string, fields: TaskEndFields): Promise<void> {
    const running = this.#running.get(runId);
    if (running === undefined || this.#live.get(runId) === undefined || this.#settling.has(runId) || running.stopped === true) {
      throw new CommandError({ code: "not_allowed", message: "Only a task that's working can keep this." });
    }
    const live = this.#live.get(runId);
    // A target with no price in it is met when the task says so: the card the starting turn opened is taken back (only the watch's own turn, never a signed routine). A price target
    // is decided by `--price` and code, and a reserved watch is left alone: its card opens as for any target not found met.
    if (fields.met === true && running.checkpoint.watchCard === true && live?.run.turn !== undefined && this.#targetOf(running) === undefined) {
      if (this.#host.watchMet?.(live.run.turn) === true) {
        running.met = true;
      }
    }
    if (fields.price !== undefined) {
      running.price = fields.price;
    }
    const held = running.checkpoint.finish;
    const kept = keptTaskEnd(Object.fromEntries(TASK_END_KEYS.map((key) => [key, fields[key]?.map((line) => this.#plain(runId, line)) ?? held?.[key]])));
    const { finish: _, ...rest } = running.checkpoint;
    running.checkpoint = Object.keys(kept).length === 0 ? rest : { ...rest, finish: kept };
    await this.#write(running);
  }

  /**
   * A moment of a browser task the person's screens know of (it waited for the browser, asked them to take over, they took control or handed it
   * back) as a done step with the words the app gives it, so a screen that was not watching reads the same task as one that was. A failed write
   * is reported and the run goes on.
   */
  async #moment(live: Live, label: string | undefined, page?: { readonly site: string; readonly at: number }): Promise<void> {
    if (label === undefined || live.run.browser !== true || live.run.external !== undefined || this.#live.get(live.run.runId) !== live) {
      return;
    }
    try {
      const before = live.run.steps ?? [];
      // a task whose object was rebuilt (its visits forgotten) does not say the page it is on again, as its record's newest page step names it; a
      // page back on a site it had left before the restart is said, so the record's last page step is its last page
      if (page !== undefined && before.findLast((each) => isMoment(each) && each.site !== undefined)?.site === page.site) {
        return;
      }
      const step: RunStep = {
        stepId: nextStepId(before, "m"),
        state: "done",
        label: fitLabel(this.#plain(live.run.runId, label), MAX_STEP_LABEL),
        at: page?.at ?? this.#host.now(),
        ...(page === undefined ? {} : { site: page.site }),
      };
      const updated: Run = { ...live.run, steps: recordedSteps([...before, step]) };
      await this.#host.runs.put(this.#asStored(live, updated));
      live.run = updated;
      this.#sendStep(live, step);
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  /** A call of a browser task as a done step: a look at the page the step before it looked at too is that step still. A failed write is reported and the run goes on. */
  async #callStep(live: Live, words: BrowserDid): Promise<void> {
    if (live.run.external !== undefined || this.#live.get(live.run.runId) !== live) {
      return;
    }
    try {
      const before = live.run.steps ?? [];
      // the page's own words (an account menu is named for the person) leave the run as "your account" where the task signed in
      const said = (text: string | undefined): string | undefined => (text === undefined ? undefined : this.#plain(live.run.runId, text));
      const label = fitLabel(this.#plain(live.run.runId, words.label), MAX_STEP_LABEL);
      const [detail, call, result] = [said(words.detail), said(words.call), said(words.result)];
      const last = before.findLast((each) => !isWords(each));
      if (words.look && last?.label === label && last.detail === detail) {
        return;
      }
      const step: RunStep = {
        stepId: nextStepId(before, "m"),
        state: "done",
        label,
        at: this.#host.now(),
        kind: words.kind,
        ...(detail === undefined ? {} : { detail }),
        ...(call === undefined ? {} : { call }),
        ...(result === undefined ? {} : { result }),
      };
      const updated: Run = { ...live.run, steps: recordedSteps([...before, step]) };
      await this.#host.runs.put(this.#asStored(live, updated));
      live.run = updated;
      this.#sendStep(live, step);
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  /** Sends a step to the person's devices: the task's row draws it. A step is never a message of the chat (rule 82). */
  #sendStep(live: Live, step: RunStep): void {
    this.#host.send(stepFrame(live.run.runId, step));
  }

  /**
   * A message a task that reports to the conversation wrote, as a step of its record (rule 849): it is no message of the chat (rule 82), so the run
   * keeps it, whole, where the person's steers and the steps are. The label is its first line and `words` the whole, at most `MAX_STEP_WROTE`. A failed write is reported and the run goes on.
   */
  #wroteStep(live: Live, text: string): Promise<void> {
    const whole = cutWords(text.trim(), MAX_STEP_WROTE);
    if (whole === "") {
      return Promise.resolve();
    }
    return this.#exclusively("wrote-step", async () => {
      if (this.#live.get(live.run.runId) !== live) {
        return;
      }
      const before = live.run.steps ?? [];
      const label = fitLabel(whole.split("\n").find((line) => line.trim() !== "") ?? whole, MAX_STEP_LABEL);
      const step: RunStep = {
        stepId: nextStepId(before, "w"),
        state: "done",
        label,
        at: this.#host.now(),
        kind: "wrote",
        ...(whole === label ? {} : { words: whole }),
      };
      const updated: Run = { ...live.run, steps: recordedSteps([...before, step]) };
      await this.#host.runs.put(this.#asStored(live, updated));
      live.run = updated;
      this.#host.send(stepFrame(live.run.runId, step));
    }).catch((error: unknown) => this.#host.failed?.(error));
  }

  /**
   * A command a helper runs that the person would recognize, as a step (rule 635): it runs from the command's start and ends done or failed
   * with the command. The same words again right after reopen the step they closed, so a helper repeating itself adds no line. Returns the
   * step's id for `#finishStep`, or nothing when the step was already showing or the run is gone.
   */
  async #commandStep(runId: string, words: StepWords): Promise<string | undefined> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      return undefined;
    }
    const host = this.#host;
    const label = fitLabel(words.label, MAX_STEP_LABEL);
    const before = live.run.steps ?? [];
    const last = before.at(-1);
    const again =
      last !== undefined &&
      last.state !== "running" &&
      last.label === label &&
      last.kind === words.kind &&
      last.site === words.site &&
      last.detail === words.detail &&
      last.call === words.call;
    const now = host.now();
    const next = again
      ? {
          steps: before.map((step) => (step === last ? { ...step, state: "running" as const, at: now } : step)),
          changed: [{ ...last, state: "running" as const, at: now }],
        }
      : advance(before, label, now, words);
    const started = next.changed.at(-1);
    if (started === undefined) {
      return undefined;
    }
    const updated: Run = { ...live.run, steps: recordedSteps(next.steps) };
    await host.runs.put(this.#asStored(live, updated));
    live.run = updated;
    for (const step of next.changed) {
      this.#sendStep(live, step);
    }
    return started.stepId;
  }

  /** The command behind step `stepId` ended: the step is done, or failed when the command was refused. A step already closed or gone is left. */
  async #finishStep(runId: string, stepId: string, ok: boolean, answer?: string): Promise<void> {
    const live = this.#live.get(runId);
    const step = live?.run.steps?.find((each) => each.stepId === stepId);
    if (live === undefined || step === undefined || step.state !== "running") {
      return;
    }
    const result = step.call === undefined ? undefined : keptLine(answer, MAX_RESULT);
    const closed: RunStep = { ...step, state: ok ? "done" : "failed", at: this.#host.now(), ...(result === undefined ? {} : { result }) };
    const updated: Run = { ...live.run, steps: (live.run.steps ?? []).map((each) => (each === step ? closed : each)) };
    await this.#host.runs.put(this.#asStored(live, updated));
    live.run = updated;
    this.#host.send(stepFrame(runId, closed));
  }

  /** Hears of a command a helper runs, for the step it makes (rule 635). What it shows never stops the command: a failed write is reported and the command goes ahead. */
  #watch(runId: string, command: string, generic: StepWords | undefined, app: StepWords | undefined, keepsCall: boolean): StepEnd | undefined {
    // the words made for the commands a person would recognize first, then a Hub app's tool the person added; any other command is the step its own action's definition says (steps.ts `genericStep`)
    const said = stepFor(command, "task", () => this.#computer(runId)) ?? app ?? generic;
    if (said === undefined) {
      return undefined;
    }
    // the step keeps the command line it ran from and, when it ends, the answer it got (client protocol, rule 849), unless its parsed namespace is one that keeps neither
    const words = keepsCall ? withCall(said, command) : said;
    const started = this.#exclusively("command-step", () => this.#commandStep(runId, words)).catch((error: unknown) => {
      this.#host.failed?.(error);
      return undefined;
    });
    // Queued the moment the command ends, behind its own start and ahead of whatever starts next.
    return (ok, answer) => {
      void this.#exclusively("finish-step", async () => {
        const stepId = await started;
        if (stepId !== undefined) {
          await this.#finishStep(runId, stepId, ok, answer);
        }
      }).catch((error: unknown) => this.#host.failed?.(error));
    };
  }

  /** The run as it is written: a wait for an Ask on a device is in memory only (rule 83), so it is not what is stored. */
  #asStored(live: Live, run: Run): Run {
    return live.asking && live.asked === undefined && live.hostWait === undefined ? { ...run, status: "running" } : run;
  }

  /**
   * The run's `run_update` as it stands: its state, what it waits for, the person holding its browser or else a hand-over (never both, rule
   * 342), and its progress unless `withProgress` is false.
   */
  #updateFrame(live: Live, withProgress = true): RunUpdateFrame {
    const label = this.label(live.run.runId);
    const waiting = live.run.status === "waiting";
    return this.#withHost({
      type: "run_update",
      runId: live.run.runId,
      state: waiting ? "waiting" : "running",
      ...(label === undefined ? {} : { label }),
      ...(withProgress && live.run.progress !== undefined ? { progress: live.run.progress } : {}),
      ...(waiting && live.control === true ? { control: "person" as const, ...(live.heldBy === undefined ? {} : { heldBy: live.heldBy }) } : {}),
      ...(waiting && live.handover === true && live.control !== true ? { handover: true } : {}),
      ...siteOf(live),
      ...(live.open === true ? { open: true } : {}),
      ...(waiting ? questionMember(live) : {}),
      ...sparksMember(live),
    });
  }

  /**
   * A run's update with the place the run is in, and the host it works on when that is the person's own Chrome (the client protocol, rule 766): on every
   * update a run sends and in the sync, so a client never has to read an update that lacks it as the run being in the cloud.
   */
  #withHost(update: RunUpdateFrame): RunUpdateFrame {
    const where = this.#host.placeOf?.(update.runId);
    const hosted = where === undefined ? update : { ...update, place: where.place, ...(where.hostId === undefined ? {} : { hostId: where.hostId }) };
    return update.handover === true && this.#host.vaultAsked?.(update.runId) === true ? { ...hosted, vault: true } : hosted;
  }

  /**
   * The frames of every run that hasn't ended, for a sync (client protocol, rule 281) to a connection of `minor`: its start, with the progress
   * and brief it has, its update if it waits, has a label or has progress, and the steps it holds, the last two for minor 23 or more alone.
   */
  syncFrames(minor: number): ServerFrame[] {
    const modern = minor >= RUN_PROGRESS_MINOR;
    return [...this.#live.values()].flatMap((live): ServerFrame[] => {
      const update = this.#updateFrame(live, modern);
      const told =
        live.run.status === "waiting" ||
        update.label !== undefined ||
        (update.progress ?? 0) > 0 ||
        update.open === true ||
        update.sparks !== undefined ||
        update.place !== undefined;
      const steps = modern ? (live.run.steps ?? []).slice(-MAX_RUN_STEPS).map((step) => stepFrame(live.run.runId, step)) : [];
      return [startFrame(live.run, modern), ...(told ? [update] : []), ...steps];
    });
  }

  /**
   * Shows the person the run's question, and marks the run waiting: once its step ends it pauses, until mail resumes it. The question is
   * committed between two turns of the runs' lock, never holding it (the lock order, `#exclusively`).
   */
  async #askThrough(runId: string, asked: string, given: TaskAskChoices = {}): Promise<void> {
    const question = this.#plain(runId, asked);
    let choices: TaskAskChoices = given.options === undefined ? given : { ...given, options: given.options.map((option) => this.#plain(runId, option)) };
    // A task's question has one route: the run's own thread, as buttons, and a tap reaches this run (`#target`). So every question is direct, whether or
    // not a press was held first, and none of it goes to the conversation. Taking over is the person's to do, and so is a check for people the page stands on: those reach them as
    // the card and the task's line. So is the go-ahead a held press waits for and a question about paying (the commands spec, rules 85 and 107): the
    // conversation never answers either on their behalf, and neither takes anything over (no card, no line, no push beyond the question's own).
    if (choices.takeover !== true && this.#watches.get(runId)?.onCheck !== true) {
      choices = this.#tappable(choices);
    }
    const { message, text } = await this.#exclusively("ask", async () => {
      const asking = this.#ask(runId, withButtons(question, choices.options));
      // What the run keeps of its question is its words and the answers listed, as ever; the row of buttons is for the screen.
      return { ...asking, text: withOptions(question, choices.options) };
    });
    const committed = await this.#commit(message);
    await this.#exclusively("asked", () => this.#asked(runId, { seq: committed.seq, text }));
    if (choices.takeover === true) {
      await this.#exclusively("hand-over-time", async () => this.#timeHandOver(runId));
    }
  }

  /**
   * The row under a question is the answers the task gave, and only those: the task chose the question's shape (Yes and No, the choices of a pick, or none for an answer typed in
   * the composer), so nothing is added from its words. An answer too long for a button is refused with how to give them, so a question is never left as bullet lines.
   */
  #tappable(choices: TaskAskChoices): TaskAskChoices {
    if (choices.options === undefined || choices.options.length === 0 || fitsButtons(choices.options)) {
      return choices;
    }
    throw new CommandError({ code: "invalid_flag_value", message: TAPPABLE_ASK_MESSAGE, hint: TAPPABLE_ASK_HINT });
  }

  /**
   * The task asked the person to take over, in its own words: a page only they can act on (a sign-in, a consent, a check) is theirs, and the task goes on by
   * itself when that page moves (`pageMoved`). Meanwhile it is not left waiting for ever: the watch's time to answer runs, and a page that does not
   * change is put to them once more before the task stops (`#reask`).
   */
  #timeHandOver(runId: string): void {
    const live = this.#live.get(runId);
    const running = this.#running.get(runId);
    const watch = this.#watches.get(runId);
    if (live === undefined || running === undefined || watch === undefined || live.control === true) {
      return;
    }
    const at = this.#host.now();
    watch.asked(at, watch.onPage ?? "challenge", true);
    const asking = watch.asking;
    if (asking === undefined) {
      return;
    }
    running.checkpoint = {
      ...running.checkpoint,
      stuck: { at: asking.at, why: asking.why, handover: true, ...(asking.again === true ? { again: true as const } : {}) },
    };
    this.#host.driveAt(asking.at + this.#watchTimes.answerMs);
  }

  /** Shows the run's question as it is written, and gives the message that commits it. */
  #ask(runId: string, question: string): { readonly message: SyloMessage; readonly text: string } {
    const live = this.#live.get(runId);
    const text = question.trim();
    if (!this.#running.has(runId) || live === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Only a task that's working can ask." });
    }
    if (text === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "A question needs some words." });
    }
    const messageId = this.#host.newId();
    const place = live.run;
    this.#host.send(inThread(place, { type: "delta", messageId, text, runId }));
    return { message: inThread(place, { from: "sylo", messageId, text, runId }), text };
  }

  /** The run's question is committed: the run waits on it. One stopped or ended meanwhile has nothing to wait for, and the question stays said. */
  async #asked(runId: string, asked: Asked): Promise<void> {
    const running = this.#running.get(runId);
    const live = this.#live.get(runId);
    if (running === undefined || live === undefined) {
      return;
    }
    const host = this.#host;
    const { text } = asked;
    // Its own words asked them: a hand-over of this wait needs no line of its own (rule 342).
    if (text !== "") {
      live.needSaid = true;
    }
    // The question is said in the run's own thread (a message of its own), so the row that keeps it is marked as put to the person: `said`.
    host.asked?.({ runId, words: text, thread: live.run.thread, said: true });
    // A task that asks them to take over while its page is a check for people is as good as the watch's own ask (the commands spec, rule 210).
    if (this.#watches.get(runId)?.onCheck === true) {
      this.#handOver(runId);
    }
    running.checkpoint = { ...running.checkpoint, asked };
    await this.#write(running);
    live.asked = asked;
    live.question = text;
    // It has spoken to the person since they asked: what it says after their answer follows that exchange, not their first message.
    live.quoted = true;
    // Stored even when an Ask on a device already shows it waiting, which only memory holds.
    const shown = live.run.status === "waiting";
    live.run = { ...live.run, status: "waiting" };
    await host.runs.put(live.run);
    // A helper's question rides on its update, even where an Ask on a device already showed the wait (rule 633).
    if (isHelper(live.run)) {
      host.send(this.#updateFrame(live));
    } else if (!shown) {
      host.send(this.#withHost({ type: "run_update", runId, state: "waiting", ...(live.handover === true ? { handover: true } : {}), ...siteOf(live) }));
    }
    host.changed();
  }

  async #awaitApproval(runId: string, cardId: string, quiet: boolean): Promise<void> {
    const running = this.#running.get(runId);
    const live = this.#live.get(runId);
    if (running === undefined || live === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Only a task that's working can wait for an approval." });
    }
    const asked: Asked = { seq: 0, text: "", card: cardId };
    running.checkpoint = { ...running.checkpoint, asked };
    // A sign-in request or card a browser task waits on has the answer clock a check has, whatever the page (I1).
    if (live.run.browser === true) {
      this.#askedOnCheck(runId, running);
    }
    await this.#write(running);
    live.asked = asked;
    live.quietSignIn = quiet ? true : undefined;
    if (quiet) {
      return;
    }
    if (live.run.status !== "waiting") {
      live.run = { ...live.run, status: "waiting" };
      await this.#host.runs.put(live.run);
      // A browser task waiting on a sign-in request asks the person to take over too (the commands spec, rule 106), as a question does.
      this.#host.send(this.#withHost({ type: "run_update", runId, state: "waiting", ...(live.handover === true ? { handover: true } : {}), ...siteOf(live) }));
    }
    this.#host.changed();
  }

  /** A sign-in that turns to the person after its step ended found no running step to mark (`#handOver`): its update says the hand-over itself (and since when), as the undoing unsays it. */
  #markHandOver(live: Live): void {
    if (live.handover !== true) {
      live.handAt = this.#host.now();
      live.handover = true;
    }
  }

  async #signInNeedsPerson(runId: string, attemptId: string, wanted: boolean): Promise<void> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      return;
    }
    // (told before the hold is made, the hold is made as a wait on the person)
    if (wanted) {
      live.personWantedBy = attemptId;
    } else if (live.personWantedBy === attemptId) {
      live.personWantedBy = undefined;
    }
    if (live.quietSignIn !== true || live.asked?.card !== attemptId || this.#settling.has(runId) || live.run.status === (wanted ? "waiting" : "running")) {
      return;
    }
    if (wanted) {
      this.#markHandOver(live);
      live.run = { ...live.run, status: "waiting" };
      await this.#host.runs.put(live.run);
      this.#host.send(this.#updateFrame(live));
      // The hand-over met between two steps is said now, as it would have been had the run already waited (`#needNow`).
      const due = live.needLine;
      if (due !== undefined && this.#running.get(runId) === undefined) {
        live.needLine = undefined;
        this.#sayNeed(live, due.need);
      }
    } else {
      live.handover = false;
      live.needSaid = undefined;
      // The person holding the browser, or an Ask on a device, is a wait of its own that this one does not end.
      if (live.control === true || live.asking) {
        return;
      }
      live.run = { ...live.run, status: "running" };
      await this.#host.runs.put(live.run);
      this.#host.send(this.#updateFrame(live));
    }
    this.#host.changed();
  }

  /**
   * Launches every run that has work now. One whose launch throws doesn't hold back the rest, and never loses the ones launched before it,
   * which would run on with nobody to follow and close them: the first failure is kept for the drive to throw once they are followed.
   */
  async #launchAll(slice: DriveSlice): Promise<{ readonly launched: Running[]; readonly failure?: { readonly error: unknown } }> {
    const launched: Running[] = [];
    let failure: { readonly error: unknown } | undefined;
    for (const live of [...this.#live.values()]) {
      if (this.#running.has(live.run.runId) || this.#host.mayDrive?.(live.run.runId) === false) {
        continue;
      }
      try {
        const running = await this.#open(live, slice);
        if (running !== undefined) {
          launched.push(running);
        }
        await this.#launchSeen(live.run.runId).catch((error: unknown) => this.#host.failed?.(error));
      } catch (error) {
        // Counted already, on disk, as the launch began (`#launchBegun`).
        if (failure === undefined) {
          failure = { error };
        } else {
          this.#host.failed?.(error);
        }
      }
    }
    return failure === undefined ? { launched } : { launched, failure };
  }

  /** Launches a run that has work now: a new one, one a slice or a restart cut off, or one that waited and has mail. */
  async #open(live: Live, slice: DriveSlice): Promise<Running | undefined> {
    const { runId } = live.run;
    // A run parked here with nothing new is left so without opening its sealed checkpoint again.
    const parked = await this.#stillParked(live);
    if (parked !== undefined) {
      this.#waitsOut(parked);
      return undefined;
    }
    const written = live.written ?? 0;
    const stored = await this.#host.checkpoints.get(runCheckpointKey(runId));
    const checkpoint = ofRun(stored === undefined ? undefined : decodeRunCheckpoint(stored), live.run);
    if (checkpoint?.end !== undefined) {
      await this.#settle(live.run, checkpoint, checkpoint.end);
      return undefined;
    }
    if (live.run.external !== undefined || live.queued === true) {
      return undefined;
    }
    let mail = await this.#host.mail.pending(runId);
    if (checkpoint?.open !== undefined) {
      return this.#openBrowser(live, checkpoint, mail, slice);
    }
    // While the person holds its browser, nothing but their words or the browser handed back moves it (rule 341). A hand-back's line still
    // waiting for its launch when they took the browser again moves nothing: launched on it, the task would lose the hold with no word to their
    // devices and work in a box they hold, and their next hand-back would find nothing held to give back.
    if (checkpoint !== undefined && this.#parks(runId, checkpoint, mail)) {
      this.#waitsOut(checkpoint);
      this.#parkAs(live, written, checkpoint);
      return undefined;
    }
    if (live.skill !== undefined && this.#prepared.get(runId) === undefined) {
      // Its skill's instructions are read before the lock (`#prepare`): a run that started since waits for the next drive, with nothing taken.
      this.#host.driveAt(this.#host.now());
      return undefined;
    }
    const ready = await this.#browserTurn(live, mail);
    if (ready === undefined) {
      return undefined;
    }
    mail = ready;
    const launchFailures = await this.#launchFailures(runId);
    if (checkpoint === undefined || checkpoint.stalls >= this.#maxStalls || launchFailures >= this.#maxRetries) {
      await this.#settle(live.run, checkpoint, {
        result: resultOf(checkpoint, "failed", this.#givenUpFor(checkpoint, launchFailures)),
        notice: "lost_thread",
        noticeId: this.#host.newId(),
      });
      return undefined;
    }
    await this.#launchBegun(runId);
    const streamFn = this.#host.model({ browser: live.run.browser === true, runId: live.run.runId });
    return streamFn === undefined ? undefined : this.#launch(live, checkpoint, mail, streamFn, slice);
  }

  /** An earlier request may have taken its wait's place at the host, so each drive that leaves a run waiting on a device asks for its wait's end again. */
  #waitsOut(marks: ParkMarks): void {
    if (marks.control !== true && marks.asked === undefined && marks.hostWait !== undefined) {
      this.#host.driveAt(marks.hostWait);
    }
  }

  /** The marks a run parked here is kept by (`Live.parked`) when it still has nothing to go on, read without opening its checkpoint; undefined otherwise. */
  async #stillParked(live: Live): Promise<ParkMarks | undefined> {
    const { parked } = live;
    if (parked === undefined || live.run.external !== undefined || live.queued === true) {
      return undefined;
    }
    return this.#parks(live.run.runId, parked, await this.#host.mail.pending(live.run.runId)) ? parked : undefined;
  }

  /**
   * An opened browser (the commands spec, rules 100 to 102): opened and handed over first; then, with a note, launched as a task of its own;
   * else closed once nobody has watched or driven it for a while, and left waiting until then.
   */
  async #openBrowser(live: Live, saved: RunCheckpoint, mail: readonly RunMail[], slice: DriveSlice): Promise<Running | undefined> {
    const noted = mail.some((letter) => letter.from !== "outcome");
    if (!noted && saved.open?.opened === true) {
      await this.#openWaits(live, saved);
      return undefined;
    }
    if (await this.#givenUp(live, saved)) {
      return undefined;
    }
    await this.#launchBegun(live.run.runId);
    if (!noted) {
      return this.#opening(live, saved);
    }
    const streamFn = this.#host.model({ browser: true, runId: live.run.runId });
    return streamFn === undefined ? undefined : this.#madeTask(live, saved, mail, streamFn, slice);
  }

  /** How many launches of `runId` were begun and not seen through, here or before a restart (`#launchFailed`). */
  async #launchFailures(runId: string): Promise<number> {
    const known = this.#launchFailed.get(runId);
    if (known !== undefined) {
      return known;
    }
    const count = launchesOf(await this.#host.checkpoints.get(runLaunchesKey(runId)));
    if (count > 0) {
      this.#launchesKept.add(runId);
    }
    this.#launchFailed.set(runId, count);
    return count;
  }

  /**
   * A launch of `runId` begins: it is counted before anything of it runs, on disk, so one that throws, or that the object is reset in (its stall's write
   * included), stays counted after a restart. The one exception costs nothing on the drives of a run that goes well: a launch whose count is none, after
   * one this object saw through, is counted in memory alone. If it throws, the next launch writes its count, and the count is on disk from then on; if the
   * object is reset in it, the next life's first launch is written, as each life's is. So a launch that resets the object every time is still given up,
   * after one reset more at most: `#maxRetries` + 1.
   */
  async #launchBegun(runId: string): Promise<void> {
    const count = (await this.#launchFailures(runId)) + 1;
    this.#launchFailed.set(runId, count);
    if (count === 1 && this.#launchedHere.has(runId)) {
      return;
    }
    // Marked before the write, which may land even when it throws.
    this.#launchesKept.add(runId);
    await this.#host.checkpoints.put(runLaunchesKey(runId), new TextEncoder().encode(String(count)));
    await this.#host.durable?.();
  }

  /** The launch of `runId` went through, or nothing was launched: its count starts over. What goes wrong after it is the stall count's (`#maxStalls`). */
  async #launchSeen(runId: string): Promise<void> {
    if ((this.#launchFailed.get(runId) ?? 0) === 0) {
      return;
    }
    if (this.#launchesKept.has(runId)) {
      // Deleted first: a delete that fails leaves the count in memory as it is on disk, and the next launch counts on from it.
      await this.#host.checkpoints.delete(runLaunchesKey(runId));
      this.#launchesKept.delete(runId);
    }
    this.#launchFailed.set(runId, 0);
    this.#launchedHere.add(runId);
  }

  /** A run resumed too often without a step, or whose launches failed too often, is given up, saying so in a line. */
  async #givenUp(live: Live, saved: RunCheckpoint): Promise<boolean> {
    const launchFailures = await this.#launchFailures(live.run.runId);
    if (saved.stalls < this.#maxStalls && launchFailures < this.#maxRetries) {
      return false;
    }
    await this.#settle(live.run, saved, {
      result: resultOf(saved, "failed", this.#givenUpFor(saved, launchFailures)),
      notice: "lost_thread",
      noticeId: this.#host.newId(),
    });
    return true;
  }

  /** Why a run is given up, as its end's code (`RunFailure`): its checkpoint unreadable, its resumes without a step, or its launches failing. */
  #givenUpFor(checkpoint: RunCheckpoint | undefined, launchFailures: number): RunFailure {
    if (checkpoint === undefined) {
      return "given_up:unreadable";
    }
    if (checkpoint.stalls >= this.#maxStalls) {
      return "given_up:stalls";
    }
    return launchFailures >= this.#maxRetries ? "given_up:launches" : "given_up:other";
  }

  /** An opened browser waiting on the person: closed once its time unused is over, else woken then. */
  async #openWaits(live: Live, saved: RunCheckpoint): Promise<void> {
    const closesAt = this.#closesAt(live);
    if (closesAt === undefined) {
      return;
    }
    if (this.#host.now() < closesAt) {
      this.#host.driveAt(closesAt);
      return;
    }
    await this.#closeOpened(live, saved, "unused");
  }

  /** When an opened browser closes unused: the time unused since nobody watched or drove it; never while someone does. */
  #closesAt(live: Live): number | undefined {
    return live.idleFrom === undefined || live.viewed === true || live.control === true ? undefined : live.idleFrom + this.#openIdleMs;
  }

  /**
   * Brings an opened browser's box up and opens its page, with no model call: a run whose agent is the opening, which pauses once the page
   * is open, so a stop, a take-over or a note meanwhile is handled as for any run working here.
   */
  async #opening(live: Live, saved: RunCheckpoint): Promise<Running> {
    const host = this.#host;
    const { runId } = live.run;
    const running: Running = { runId, checkpoint: { ...saved, stalls: saved.stalls + 1 }, agent: undefined, writing: Promise.resolve() };
    await this.#write(running);
    host.browser?.launched(runId, true);
    const stopped = Promise.withResolvers<AgentRunResult>();
    const opened = (host.browser?.open?.(runId, saved.open?.url) ?? Promise.resolve(undefined)).then(
      (page): AgentRunResult => {
        if (page === undefined || "failed" in page) {
          const opening = this.#openings.get(runId);
          if (opening !== undefined && page !== undefined) {
            opening.failure = page.failed;
          }
          return resultOf(running.checkpoint, "failed", "browser_unopened");
        }
        live.site = page.site;
        this.#visit(live, page.site);
        return { ...resultOf(running.checkpoint, "failed"), outcome: "paused" };
      },
      (): AgentRunResult => resultOf(running.checkpoint, "failed", "browser_unopened"),
    );
    running.agent = {
      done: Promise.race([opened, stopped.promise]),
      steer: () => false,
      personWrote: () => undefined,
      workMoved: () => undefined,
      stop: () => stopped.resolve(resultOf(running.checkpoint, "stopped")),
      streaming: () => undefined,
      save: async () => false,
    };
    this.#running.set(runId, running);
    return running;
  }

  /** An opened browser's opening ended: handed over, the person asked to take over with nobody watching or driving it yet, or ended. */
  async #handedOver(running: Running, live: Live, result: AgentRunResult): Promise<void> {
    const host = this.#host;
    if (result.outcome !== "paused") {
      const failed = result.outcome === "failed";
      // The command that opened it is waiting to tell the model, in its own words: the notice would only say it again, less plainly.
      const told = this.#openings.get(live.run.runId)?.heard === true;
      this.#opened(live.run.runId, { outcome: "failed" });
      await this.#settle(live.run, running.checkpoint, {
        result,
        ...(failed && !told ? { notice: "lost_thread" as const, noticeId: host.newId() } : {}),
      });
      return;
    }
    const now = host.now();
    const held = live.control === true;
    const used = held || live.viewed === true;
    const open: OpenBrowser = { ...running.checkpoint.open, opened: true, ...(used ? {} : { idleFrom: now }) };
    const { handover: _, ...rest } = running.checkpoint;
    running.checkpoint = { ...rest, stalls: 0, paused: true, open, ...(held ? {} : { handover: true as const }) };
    await this.#write(running);
    live.opened = true;
    live.idleFrom = open.idleFrom;
    const asked = live.handover === true;
    live.handover = !held;
    live.run = { ...live.run, status: "waiting" };
    await host.runs.put(live.run);
    if (!held && !asked) {
      await this.#moment(live, askedLabel(live));
    }
    host.send(this.#updateFrame(live));
    host.browser?.waiting(live.run.runId, this.#othersWorking(live.run.runId));
    host.changed();
    this.#opened(live.run.runId, { outcome: "opened" });
    const noted = (await host.mail.pending(live.run.runId)).some((letter) => letter.from !== "outcome");
    if (noted) {
      host.driveAt(now);
    } else if (open.idleFrom !== undefined) {
      host.driveAt(open.idleFrom + this.#openIdleMs);
    }
  }

  /**
   * The person's note makes an opened browser a browser task of its own in the same browser (the commands spec, rule 102): the note, word
   * for word, is its brief, and it reads first the page as they handed it back, or, when their words handed it back, a line to look at it.
   */
  async #madeTask(live: Live, saved: RunCheckpoint, mail: readonly RunMail[], streamFn: StreamFn, slice: DriveSlice): Promise<Running> {
    const host = this.#host;
    const { runId } = live.run;
    const notes = mail.filter((letter) => letter.from !== "outcome");
    await host.mail.consume(notes.map((letter) => letter.id));
    if (!mail.some((letter) => letter.from === "outcome")) {
      await host.mail.relay(runId, `${HANDED_BACK_UNSEEN}\n${WINDOW_CLOSES}`, host.now(), "outcome");
    }
    const pages = (await host.mail.pending(runId)).filter((letter) => letter.from === "outcome");
    const brief = notes.map((letter) => letter.text.trim()).join("\n\n");
    const { open: _, handover: __, paused: ___, ownBrief: wasOwn, startWords: words, done, ...rest } = saved;
    // The brief is every note it is made of, so it is the person's own only when each note is: their message, or words passed on from a turn of
    // theirs that read nothing from outside. One note from anywhere else (a steer a turn that read a page or a mail relayed) makes it no one's words.
    const own = live.ownBrief === true && notes.length > 0 && notes.every((letter) => letter.from === "person" || live.ownRelays?.has(letter.id) === true);
    live.open = false;
    live.opened = false;
    live.idleFrom = undefined;
    live.handover = false;
    live.ownBrief = own ? true : undefined;
    // A note of work with outside content in view is the brief from here on, and what Try again starts from.
    const { cleanStart, ...run } = live.run;
    const clean = cleanStart === true && notes.every((letter) => letter.from === "person" || live.cleanRelays?.has(letter.id) === true);
    live.run = { ...run, brief: briefOf(brief), ...(clean ? { cleanStart } : {}) };
    const kept = own
      ? {
          ...(wasOwn === true ? { ownBrief: true as const } : {}),
          ...(words === undefined ? {} : { startWords: words }),
          ...(done === undefined ? {} : { done }),
        }
      : {};
    return this.#launch(live, { ...rest, brief, ...kept }, pages, streamFn, slice);
  }

  /** An opened browser that starts now has its outcome awaited by the command that started it; one that waits behind another has not. */
  #expectOpening(runId: string, opening: boolean, queued: boolean): void {
    if (opening && !queued) {
      this.#openings.set(runId, { settled: Promise.withResolvers<OpenOutcome>(), heard: false });
    }
  }

  /** Settles what the command that opened a browser learns, once: the first outcome stands. */
  #opened(runId: string, outcome: Exclude<OpenOutcome, { readonly outcome: "pending" }>): void {
    const opening = this.#openings.get(runId);
    if (opening === undefined) {
      return;
    }
    opening.settled.resolve(outcome.outcome === "failed" && opening.failure !== undefined ? { ...outcome, reason: opening.failure } : outcome);
    if (opening.gaveUp === true) {
      this.#openings.delete(runId);
    }
  }

  /**
   * What became of the browser a command opened, waited for up to `openWaitMs`: the command tells the model, so it never says the browser is
   * open when nothing opened (the commands spec, rule 100). A browser still starting at the end of the wait is `pending`, and a failure after
   * it posts its notice as any run's end does.
   */
  async #learnOpening(runId: string, signal: AbortSignal): Promise<OpenOutcome> {
    const opening = this.#openings.get(runId);
    if (opening === undefined || signal.aborted) {
      return { outcome: "pending" };
    }
    opening.heard = true;
    const timer = Promise.withResolvers<OpenOutcome>();
    // A wait that ends unanswered, by its time or by the turn's stop, leaves the notice to the run.
    const gaveUp = (): void => {
      opening.heard = false;
      opening.gaveUp = true;
      timer.resolve({ outcome: "pending" });
    };
    const timeout = setTimeout(gaveUp, this.#openWaitMs);
    signal.addEventListener("abort", gaveUp, { once: true });
    try {
      return await Promise.race([opening.settled.promise, timer.promise]);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", gaveUp);
      if (!opening.gaveUp) {
        this.#openings.delete(runId);
      }
    }
  }

  /**
   * Asks now for what a new task's first message adds after its brief, apart from the queue every start and launch takes its turn in, so no start
   * waits on it. An opened browser has no brief yet (the commands spec, rule 100): its launch asks for it.
   */
  #beginKnown(live: Live, brief: string, browser: boolean, opening: boolean): void {
    if (!opening) {
      const known = this.#known(live.run.runId, live.run.title, briefOf(brief), browser, live.readsSensitive === true);
      // Awaited only at launch: a run cancelled before then must not leave a rejection nobody handles (the launch still sees it).
      known.catch(() => undefined);
      live.known = known;
    }
  }

  /** What a new task's first message adds: what `#known` made as it started, or made now when it was begun before a restart. Taken once. */
  async #knownFor(live: Live, brief: string | undefined, browser: boolean): Promise<string | undefined> {
    const made = live.known ?? this.#known(live.run.runId, live.run.title, brief ?? "", browser, live.readsSensitive === true);
    live.known = undefined;
    return await made;
  }

  /**
   * What a new task's first message adds after its brief: the notes its words call to mind, picked as a message's are (no model call), and the line
   * naming the kinds of Personal Info kept. Begun together; a part that fails is left out and reported, and one that has not answered within
   * `KNOWN_WAIT_MS` is left out too, so nothing waits on it for long. `owns` is whether the task may read their sensitive notes, which the recall
   * says when it has any to say.
   */
  async #known(runId: string, title: string, brief: string, browser: boolean, owns: boolean): Promise<string | undefined> {
    const host = this.#host;
    const attempt = async <T>(ask: () => Promise<T | undefined>): Promise<T | undefined> => {
      try {
        return await ask();
      } catch (error) {
        host.failed?.(error);
        return undefined;
      }
    };
    const words = `${title}\n${brief.replace(START_PAGE_TAIL, "")}`.trim();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), KNOWN_WAIT_MS);
    });
    // Each part has the wait to itself: a recall that never answers does not take the line with it.
    // Like the recall's sensitive reads, the person's own live turn only: a task a mail or a routine started gets neither the memory nor a pre-load.
    const general = owns;
    const [recalled, details, people, memory, preloaded] = await Promise.all([
      Promise.race([attempt(async () => (words === "" ? undefined : await host.recall?.(runId, words, owns))), late]),
      Promise.race([attempt(async () => await host.details?.()), late]),
      Promise.race([attempt(async () => await host.people?.()), late]),
      Promise.race([attempt(async () => (general ? await host.generalMemory?.() : undefined)), late]),
      Promise.race([attempt(async () => (general && !browser ? await this.#preloadFor(runId, brief) : undefined)), late]),
    ]);
    clearTimeout(timer);
    if (memory !== undefined && memory.text !== "") {
      host.memoryShown?.({
        full: true,
        lines: memory.items.length,
        tokens: estimateTokens(memory.text),
        ...(preloaded === undefined ? {} : { preload: preloaded.note }),
      });
    }
    const parts = [
      // The general memory comes first and in full: a task has no earlier copy to say "as above" about.
      memory?.text,
      recalled,
      onFileLine(details, browser ? "browser" : "task", owns ? people : undefined),
      preloaded?.text,
    ].filter((part) => part !== undefined && part !== "");
    return parts.length === 0 ? undefined : parts.join("\n\n");
  }

  /** Lab: the profiles of the domains the guide the brief is about declares, from the same hint a task's skill line is made from; undefined when it names none or none has anything. */
  async #preloadFor(runId: string, brief: string): Promise<{ readonly text: string; readonly note: string } | undefined> {
    const host = this.#host;
    const hint = await host.skillHint?.(runId, brief, this.appAsk(runId));
    const domains = [...new Set([...(hint ?? "").matchAll(/sylo skill read --name ([a-z0-9-]+)/gu)].flatMap(([, id]) => guideDomains(id ?? "")))];
    const loaded = domains.length === 0 ? undefined : await host.preload?.(domains, TASK_PRELOAD_TOKENS);
    return loaded === undefined ? undefined : { text: loaded.text, note: `${loaded.shown.join("+").toLowerCase()}:${loaded.tokens}` };
  }

  /** Ends an opened browser `done` (the commands spec, rules 101 and 102): its box parks now, unless another browser task waits for it. */
  async #closeOpened(live: Live, saved: RunCheckpoint, reason: RunEndReason): Promise<void> {
    const result: AgentRunResult = { ...resultOf(saved, "failed"), outcome: "done", answered: true };
    await this.#settle(live.run, saved, { result, reason });
  }

  /**
   * What a task is told of skills after its brief: the block of the skill it follows, and on its first launch the line naming the one its brief is
   * about with the person's apps, or for a task following a skill their apps alone. A browser task is told it too: its command line is the
   * conversation's, `sylo skill` and their apps' commands included.
   */
  async #skillParts(live: Live, first: boolean, brief: string): Promise<readonly [string | undefined, string | undefined]> {
    if (live.skill !== undefined) {
      return Promise.all([this.#skillBlock(live.skill, live.run.browser === true), first ? this.#appsHint(live.run.runId, brief) : undefined]);
    }
    return [undefined, first ? await this.#skillHint(live.run.runId, brief) : undefined];
  }

  /** The line naming the person's apps for a task that follows a skill, or undefined when they have none or the host fails. */
  async #appsHint(runId: string, brief: string): Promise<string | undefined> {
    try {
      return await this.#host.appsHint?.(runId, brief);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /**
   * Reads, for every run that may launch in this drive, what its launch needs from others: the block of the skill it follows or the line naming
   * the skill its brief is about (a router's or a model's answer), and the home files' slots. The runs' lock is never held across them; a part
   * that fails or is slow is left out, a skill's block as "can't be read now". Kept until the run launches, and made again if it waits long.
   */
  async #prepare(): Promise<void> {
    const now = this.#host.now();
    for (const runId of [...this.#prepared.keys()]) {
      if (!this.#live.has(runId)) {
        this.#prepared.delete(runId);
      }
    }
    await Promise.all([...this.#live.values()].map((live) => this.#prepareOne(live, now)));
  }

  /** `#prepare` for one run: nothing for a run that is working, queued, the host's own, kept fresh already, or with nothing to launch with. */
  async #prepareOne(live: Live, now: number): Promise<void> {
    const host = this.#host;
    const { runId } = live.run;
    const kept = this.#prepared.get(runId);
    if (this.#running.has(runId) || live.run.external !== undefined || live.queued === true || (kept !== undefined && now - kept.at < PREPARED_FRESH_MS)) {
      return;
    }
    // A run that follows a skill is always prepared; any other only when it has something to launch with, so a run waiting on the person asks nothing,
    // and one parked here with nothing new is not opened to find that out.
    if (live.skill === undefined && (await this.#stillParked(live)) !== undefined) {
      return;
    }
    const written = live.written ?? 0;
    const stored = await host.checkpoints.get(runCheckpointKey(runId));
    const saved = ofRun(stored === undefined ? undefined : decodeRunCheckpoint(stored), live.run);
    if (saved === undefined || saved.end !== undefined || saved.open !== undefined) {
      return;
    }
    if (live.skill === undefined && !(await this.#hasWork(runId, saved))) {
      this.#parkAs(live, written, saved);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), PREPARE_WAIT_MS);
    });
    const made = Promise.all([this.#skillParts(live, saved.run === undefined, saved.brief), homeSlots(host, runId)]);
    made.catch(() => undefined);
    const result = await Promise.race([made, late]);
    clearTimeout(timer);
    const prepared: Prepared =
      result === "late"
        ? { at: now, skill: [live.skill === undefined ? undefined : CANNOT_READ_SKILL, undefined], slots: undefined }
        : { at: now, skill: result[0], slots: result[1] };
    this.#prepared.set(runId, prepared);
  }

  /**
   * Whether a run that follows no skill has something to launch with: not one the person holds (unless their words came), nor one paused with no
   * mail and nothing to wait out.
   */
  async #hasWork(runId: string, saved: ParkMarks): Promise<boolean> {
    return !this.#parks(runId, saved, await this.#host.mail.pending(runId));
  }

  /** The line that names the skill a task's brief is about, or undefined: a task already following one, or one that carries on after a restart, is told nothing. */
  async #skillHint(runId: string, brief: string): Promise<string | undefined> {
    try {
      return await this.#host.skillHint?.(runId, brief, this.appAsk(runId));
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The Hub's tool apps the person has or had, as a turn is told them (`hubAppsState`), for a task's first message: undefined when none is nameable or the host fails. */
  #hubLine(runId: string): string | undefined {
    try {
      const apps = this.#host.hubApps?.(runId);
      return apps === undefined ? undefined : hubAppsState(apps);
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /** The block a task that follows `skill` is told, or the line that says it cannot be read now (the task then has no command to run). */
  async #skillBlock(skill: FollowedRef, browser: boolean): Promise<string> {
    try {
      const block = await this.#host.skillBlock?.(skill, browser);
      if (block !== undefined) {
        return block;
      }
    } catch (error) {
      this.#host.failed?.(error);
    }
    return CANNOT_READ_SKILL;
  }

  /**
   * Starts the watch on a launched browser task and arms its first check. A person who answered has the task start over; one who hasn't is
   * still waited on, and the time they have to answer runs on. The checkpoint the run keeps.
   */
  #watched(runId: string, checkpoint: RunCheckpoint, browser: boolean): RunCheckpoint {
    const { stuck, ...answered } = checkpoint;
    if (!browser) {
      return checkpoint;
    }
    const unanswered = checkpoint.asked === undefined && checkpoint.handover !== true ? undefined : stuck;
    const now = this.#host.now();
    const kept = this.#watches.get(runId);
    if (unanswered !== undefined) {
      if (kept?.asking === undefined) {
        this.#watches.set(runId, this.#watchIn(new BrowserWatch(now, this.#watchTimes, unanswered), checkpoint.place));
      }
    } else if (kept === undefined) {
      this.#watches.set(runId, this.#watchIn(new BrowserWatch(now, this.#watchTimes), checkpoint.place));
    } else {
      kept.resumed(now);
    }
    this.#host.driveAt(unanswered === undefined ? now + this.#watchTimes.stallMs : Math.max(now, unanswered.at + this.#watchTimes.answerMs));
    return unanswered === undefined ? answered : checkpoint;
  }

  /** A run that launches with no question open is no longer waiting: it is running again, and its devices are told. */
  async #unwait(live: Live, asked: RunCheckpoint["asked"]): Promise<void> {
    // A task that goes on past what it waited for says its next hand-over afresh; one relaunched still waiting has said this one (rule 342).
    if (asked === undefined) {
      live.needSaid = undefined;
    }
    if (asked === undefined && live.quietSignIn === true) {
      // A quiet hold of a sign-in is over: its card is answered, though the run never showed waiting for it.
      live.quietSignIn = undefined;
      live.personWantedBy = undefined;
      live.asked = undefined;
    }
    if (asked === undefined && live.run.status === "waiting") {
      live.asked = undefined;
      live.run = { ...live.run, status: "running" };
      await this.#host.runs.put(live.run);
      this.#host.send(this.#updateFrame(live, false));
      this.#host.changed();
    }
  }

  /** How much a run's model thinks: a browser task at the browser's own level where there is one, a hard task (`hardTask`) at the hard level where there is one. */
  #thinkingFor(live: Live): ThinkingLevel {
    if (live.run.browser === true) {
      return this.#browserThinking ?? this.#thinking;
    }
    return this.#hardThinking !== undefined && hardTask(live.run) ? this.#hardThinking : this.#thinking;
  }

  async #launch(live: Live, saved: RunCheckpoint, mail: readonly RunMail[], streamFn: StreamFn, slice: DriveSlice): Promise<Running> {
    const host = this.#host;
    const { runId } = live.run;
    const resume = saved.run;
    const checkpoint = launchedCheckpoint(saved, mail);
    const phase = (name: RunPhase): void => {
      try {
        host.phase?.({ phase: name, runId, resumed: resume !== undefined, stalls: checkpoint.stalls, browser: live.run.browser === true });
      } catch (error) {
        host.failed?.(error);
      }
    };
    phase("launch");
    const { asked } = checkpoint;
    const browser = live.run.browser === true;
    const running: Running = { runId, checkpoint: this.#watched(runId, checkpoint, browser), agent: undefined, writing: Promise.resolve() };
    await this.#write(running);
    // The stall just counted is on disk before the run goes on: a reset in its launch then counts, and one that resets every time is given up (`#maxStalls`).
    await host.durable?.();
    live.hostWait = undefined;
    restoreHold(live, checkpoint, host.now());
    // A restart between saving mail a run took and taking it away leaves it in both.
    await host.mail.consume(resume?.taken ?? []);
    await this.#unwait(live, asked);
    // A relaunch of a yield this object made is the same run going on in its next slice, perhaps at once in the same alarm: `resumed` is for a run found
    // in its saved state, as after a restart, and not logged for every step of the last minutes of a slice.
    const afterYield = this.#yielded.delete(runId);
    if (resume !== undefined && !afterYield) {
      host.resumed?.({ steps: resume.steps, stalls: checkpoint.stalls, retryCount: slice.retryCount });
    }
    if (browser) {
      host.browser?.launched(runId, resume === undefined);
    }
    phase("tool");
    const tool = host.tool(this.#own(runId), this.#work(runId), resume);
    // A task that follows a skill is told its instructions with its brief, on every launch: the checkpoint holds the skill's id and hash, not its body.
    // Made before the lock (`#prepare`); a run that wasn't (one just opened as a task) goes without the skill line and the home files' slots.
    const prepared = this.#prepared.get(runId);
    this.#prepared.delete(runId);
    const [skillBlock, skillLine] = prepared?.skill ?? [undefined, undefined];
    // A task's first message carries what its brief calls to mind and what Personal Info holds; one carrying on after a restart already holds them
    // (its saved messages are put back, so what a first message said is not said again), and so does the Hub apps line.
    const slots = prepared?.slots;
    const hub = browser || resume !== undefined ? undefined : this.#hubLine(runId);
    phase("history");
    const [known, chat] = await Promise.all([
      resume === undefined ? this.#knownFor(live, saved.brief, browser) : undefined,
      this.#chatHistory(live, saved.historyTo),
    ]);
    const history = [...chat, ...givenPictures(saved, chat)];
    live.givenPhotos = undefined;
    let steps = resume?.steps ?? 0;
    phase("prompt");
    const prompt = this.#promptFor(saved, browser, tool, slots);
    const stateBlock = tailText(prompt);
    phase("agent_run");
    running.records = true;
    running.agent = startAgentRun({
      streamFn,
      systemPrompt: systemPrompt(prompt),
      ...(stateBlock === undefined ? {} : { state: stateBlock }),
      history,
      instructions: [
        taskInstructions(live.run.title, saved.brief, saved.startWords, this.#briefMax, saved.done),
        pageLine(live.run.page),
        skillLine,
        hub,
        skillBlock,
        known,
        quietNote(this.#quiet),
      ]
        .filter((part) => part !== undefined)
        .join("\n\n"),
      input: await this.#inputs(mail),
      speaks: "answers",
      thinking: this.#thinkingFor(live),
      // Named on each call for the model layer's log, by the run's place.
      callKind: runCallKind(browser),
      ...this.#compactionFor(runId),
      ...this.#fitFor(),
      ...this.#roomFor(),
      ...quietReplies(this.#quiet, this.#checkIn, this.#keepsNonReplies),
      nudge: () => {
        // Lab: a sign-in outcome that came while this reply was being written is read before the run ends, not lost to it (the step it earns reads the page).
        const late = this.#lateOutcome.get(runId);
        if (late !== undefined) {
          this.#lateOutcome.delete(runId);
          const letter = this.#lateLetter.get(runId);
          this.#lateLetter.delete(runId);
          if (letter !== undefined) {
            host.mail.consume([letter]).catch((error: unknown) => host.failed?.(error));
          }
          return late;
        }
        return undefined;
      },
      pause: () => running.checkpoint.asked !== undefined || running.checkpoint.hostWait !== undefined || running.checkpoint.control === true,
      ...(isHelper(live.run)
        ? {
            watch: (command: string, generic: StepWords | undefined, app: StepWords | undefined, keepsCall: boolean) =>
              this.#watch(runId, command, generic, app, keepsCall),
          }
        : {}),
      ...(tool === undefined ? {} : { tool }),
      limits: browser ? this.#browserLimits : this.#limits,
      computer: () => this.#computer(runId),
      ...(browser ? this.#browserRun() : {}),
      reply: this.#replyTarget(live, running, resume?.partial, resume?.partialRunsOn),
      durable: {
        id: runId,
        save: (state) => {
          // A run that completes a step is making progress again, so its stalls start over.
          const stalls = state.steps > steps ? 0 : running.checkpoint.stalls;
          if (state.steps > steps) {
            this.#watches.get(runId)?.stepped(host.now());
          }
          steps = state.steps;
          running.checkpoint = { ...running.checkpoint, stalls, run: state };
          this.#spent(live, costOf(host, runId, state.usage.costUsd));
          return this.#write(running);
        },
        ...(resume === undefined ? {} : { resume }),
      },
      slice: { endsAt: slice.endsAt, reserveMs: Math.max(this.#stepReserveMs, slice.endsAt - (host.now() + this.#steppingMs)), now: () => host.now() },
      onTaken: async (input) => {
        // Any message ends a held press's wait for a go-ahead: a question asked after it is the conversation's again.
        live.goAhead = false;
        // A timeline that can't be written never holds the words back from the run.
        await this.#noteTaken(runId, input.seq);
        await host.mail.consume([input.seq]);
      },
      onError: (error) => host.failed?.(error),
      onTypedCommand: (report) => host.typedCommand?.(report),
      // A call of the judge is the task's work, so it books on the task's row.
      sameAct: sameActOf(host, runId),
      // A task started by a barred run is barred from the same acts, at every launch (`ActsMade`): the run saves them in its state too, which a restart reads.
      ...launchBar(saved),
      writing: (command: string) => this.#writing(command),
      onUiBlock: (report) => host.uiBlock?.(report),
      ...placing(placeFor(host, runId)),
      ...sourcesOfRun(host, saved.links === true),
      onWrapClaim: (report) => host.wrapClaim?.(report),
      onStall: (report) => host.stall?.(report),
    });
    this.#running.set(runId, running);
    // The person's starting words are in the checkpoint, which the run's end takes from memory before a hand-over's line is said: read once here.
    live.passwordGiven = startGavePassword(live, saved);
    phase("running");
    return running;
  }

  /**
   * Hears the command a run's reply is writing, as it streams (`AgentRunOptions.writing`), for the host. True when the host is done with it. It never waits and never throws
   * into the stream.
   */
  #writing(command: string): boolean {
    try {
      return this.#host.writing === undefined || this.#host.writing(command) === true;
    } catch (error) {
      this.#host.failed?.(error);
      return false;
    }
  }

  /** A run's prompt: the clock and the devices online move, so they go in a message after the brief (`PromptInput.tail`), and the prompt reads the same bytes on every launch. */
  #promptFor(saved: RunCheckpoint, browser: boolean, tool: ReturnType<RunsHost<C>["tool"]>, slots: PromptSlots | undefined): PromptInput {
    return {
      tail: true,
      place: browser ? "browser" : "task",
      index: tool?.commandLine.index(),
      now: saved.startedAt,
      ...withSyloName(this.#host.syloName?.(), this.#host.syloLook?.()),
      ...withSettings(this.#host.settings?.()),
      ...(browser ? {} : withMacs(this.#host.macs?.())),
      ...withKeeping(this.#host.keeping?.()),
      ...withSlots(slots),
      ...withAutonomy(this.#host.autonomy?.()),
    };
  }

  /**
   * A helper's cost so far, as Sparks (rule 634). The current value is always kept, so any update the helper has to send otherwise (its wait,
   * a sync) carries it; only the standalone send is held to one every 10 s.
   */
  #spent(live: Live, sparks: number | undefined): void {
    const host = this.#host;
    if (sparks === undefined || !isHelper(live.run)) {
      return;
    }
    if (sparks <= 0 || sparks === live.sparks) {
      return;
    }
    live.sparks = sparks;
    const now = host.now();
    // A helper that waits on the person may wait for hours, so its wait always shows what it has cost by then.
    if (live.run.status !== "waiting" && live.sparksAt !== undefined && now - live.sparksAt < SPARKS_EVERY_MS) {
      return;
    }
    live.sparksAt = now;
    host.send(this.#updateFrame(live));
  }

  /**
   * The last messages of the chat a task started in, up to when it started, as pi's messages: what the person and your Sylo said there, so the task
   * never starts blind (the same window a turn reads, `inView`). The same on every slice, since it reads only what was kept by then. A run the window is
   * closed to reads the message that started it alone (`#startingMessage`), and there is none when the messages can't be read now: the task goes on without them.
   */
  async #chatHistory(live: Live, historyTo: number | undefined): Promise<Message[]> {
    if (historyTo === undefined) {
      return await this.#startingMessage(live);
    }
    const host = this.#host;
    try {
      const since = Math.max(0, (await host.transcript.latestSeq()) - historyTo);
      // Only the chat the task started in (rule 56), as a turn reads its own: heads are clear metadata, and only the messages kept are opened.
      const heads = await host.transcript.heads(0, THREAD_HEADS_LOOKED_AT + since);
      const here = heads.filter((head) => head.thread === live.run.thread && head.seq <= historyTo).slice(-(TASK_HISTORY.messages + PROGRESS_HEAD_ROOM));
      // A task's progress line is no model's history and takes no place of the window: left out before the window is counted, from heads read past its reach.
      const earlier = (await host.transcript.bySeqs(here.map((head) => head.seq)))
        .filter((message) => !(message.from === "sylo" && isProgressMessage(message.messageId)))
        .slice(-TASK_HISTORY.messages);
      // Quick replies are for the screen: the model reads none of them.
      const kept = inView(
        // Lab: the sources paragraph code wrote under a reply is cut, as in a turn's history.
        this.#host.sources === undefined
          ? earlier.filter((message) => message.seq <= historyTo && !(message.from === "sylo" && isChipsText(message.text)))
          : withoutSourcesInHistory(earlier.filter((message) => message.seq <= historyTo && !(message.from === "sylo" && isChipsText(message.text)))),
        TASK_HISTORY,
        // The task's own ask is read whole however long; the rest of the window gives way to it.
        live.startedBy,
      );
      host.replaysOutside?.(live.run.runId, {
        notes: kept.some(isWatchNote),
        runs: noteRuns(kept),
        seqs: kept.filter((message) => message.from === "sylo").map((message) => message.seq),
      });
      return withReactions(kept, [], await pictureExtras(kept));
    } catch (error) {
      host.failed?.(error);
      return [];
    }
  }

  /**
   * What a task the chat window is closed to reads of the chat (`taskReadsChats`): the person's own message that started it, in the chat it started in,
   * and nothing else, a browser opened for them included. None for a quiet run, a run no message of theirs started, and when the message can't be read now.
   * It is theirs and not outside content, so it marks nothing.
   */
  async #startingMessage(live: Live): Promise<Message[]> {
    const { startedBy } = live;
    if (startedBy === undefined || this.#quiet) {
      return [];
    }
    try {
      const asked = (await this.#host.transcript.bySeqs([startedBy]))[0];
      if (asked?.from !== "person" || asked.thread !== live.run.thread) {
        return [];
      }
      // A browser task is shown the pictures of the message that started it too, as it shows a task the window.
      return withReactions([asked], [], await pictureExtras([asked]));
    } catch (error) {
      this.#host.failed?.(error);
      return [];
    }
  }

  /** Cuts a task's results once, at the series' compaction mark (`seriesFit`). */
  #fitFor(): { readonly fit?: FitLimits } {
    return { fit: seriesFit(this.#host.compactAt?.()) };
  }

  /** The room of the model that reads a task, where it is small (a model on the person's computer): each call and the reply are kept within it. */
  #roomFor(): Pick<AgentRunOptions<C>, "room"> {
    const room = this.#host.room?.();
    return room === undefined || !Number.isFinite(room) || room <= 0 ? {} : { room };
  }

  /** What a browser task's checkpoint keeps of its messages: `fitContext` with the series' limits, which cuts the older pages and pictures with the rest in one walk. */
  #kept<M extends AgentMessage>(messages: readonly M[]): M[] {
    const { fit } = this.#fitFor();
    return fitContext(messages, fit);
  }

  /**
   * What a browser task's call reads: what its checkpoint keeps, with its older steps folded to a line each in fixed blocks (`foldedSteps`). A fold reads the same of a
   * result cut or whole, so a task carried on from its checkpoint reads what it read before.
   */
  #read<M extends AgentMessage>(messages: readonly M[]): M[] {
    return foldedSteps(this.#kept(messages));
  }

  /** A task's notes as it nears its last steps, unless a mode does without them. */
  /** Summarises a long task's older steps, unless the task read or wrote a sensitive fact. */
  #compactionFor(runId: string): { readonly compaction?: RunCompaction } {
    const host = this.#host;
    const summarise = host.summarise?.(runId);
    if (summarise === undefined) {
      return {};
    }
    const mark = host.compactAt?.();
    const { compactAtChars, keepChars } = seriesFit(mark);
    // In a small room the task's note keeps to a quarter of the mark: its summary an eighth (every heading kept, `summaryWithin`), its notebook an eighth.
    const noteTokens = this.#roomFor().room === undefined ? {} : { noteTokens: Math.floor(Math.min(mark ?? COMPACT_AT_TOKENS, COMPACT_AT_TOKENS) / 4) };
    return {
      compaction: { summarise, allowed: () => host.sensitiveWork?.(runId) === false, now: () => host.now(), atChars: compactAtChars, keepChars, ...noteTokens },
    };
  }

  /** The target the person's own words set: the words that started the task, when the starting turn's watch card is open (`NewRun.watchCard`). */
  #targetOf(running: Running): ReturnType<typeof watchTarget> {
    const own = running.checkpoint.startWords;
    return own !== undefined && running.checkpoint.watchCard === true ? watchTarget(own) : undefined;
  }

  /** What a browser task's agent has beyond a task's: what its calls read and save, and the page watch's stall guard. */
  #browserRun(): Pick<AgentRunOptions<C>, "transformContext" | "toldPages" | "savedMessages" | "stallSkip"> {
    return {
      // What a call reads is `#read`: what the checkpoint keeps (`#kept`), its older steps folded.
      transformContext: async (messages) => this.#read(messages),
      // A page told by its changes is read so after the cuts, and only while the page it rests on is read (`toldPages`).
      toldPages: true as const,
      savedMessages: (messages) => this.#kept(messages),
      // The page watch counts a browser run's page cycles, so the stall guard leaves its browser commands out.
      stallSkip: (command) => /^(sylo\s+)?browser(\s|$)/.test(command),
    };
  }

  /** A run's mail as the model reads it, each of the person's own messages with their reaction on it, if they set one. */
  async #inputs(mail: readonly RunMail[], photos?: Live["givenPhotos"]): Promise<RunInput[]> {
    const seqs = mail.flatMap((letter) => (letter.from === "person" && letter.seq !== undefined ? [letter.seq] : []));
    const reader = this.#host.reactions;
    const set = seqs.length === 0 || reader === undefined ? [] : await reader.between(Math.min(...seqs), Math.max(...seqs));
    return mail.map((letter) => withPhotos(asInput(letter, set), photos?.get(letter.id)));
  }

  /** Writes the run's newest checkpoint, one write at a time, so the last one written is the newest. */
  /** `only`: a write of a task's own to its checkpoint in the middle of something that may end it (a move): never made once that run is gone or ending. */
  #write(running: Running, only?: Live): Promise<void> {
    const write = running.writing.then(() => {
      if (only !== undefined && (this.#live.get(running.runId) !== only || this.#settling.has(running.runId) || running.stopped === true)) {
        return undefined;
      }
      return this.#putCheckpoint(running.runId, running.checkpoint);
    });
    running.writing = write.catch(() => undefined);
    return write;
  }

  /** Writes a run's checkpoint. Its parked marks (`Live.parked`) are let go first and its count of writes moves on, so no drive goes on marks read before it. */
  #putCheckpoint(runId: string, checkpoint: RunCheckpoint): Promise<void> {
    const live = this.#live.get(runId);
    if (live !== undefined) {
      live.parked = undefined;
      live.written = (live.written ?? 0) + 1;
    }
    return this.#host.checkpoints.put(runCheckpointKey(runId), encodeRunCheckpoint(checkpoint));
  }

  /**
   * Keeps the marks of `checkpoint` as what the parked run waits on, unless its checkpoint was written since `written` counted its writes. An end or an opened
   * browser is never kept so: `#open` reads those from the checkpoint itself.
   */
  #parkAs(live: Live, written: number, checkpoint: RunCheckpoint): void {
    if ((live.written ?? 0) === written && this.#live.get(live.run.runId) === live && checkpoint.end === undefined && checkpoint.open === undefined) {
      live.parked = parkMarksOf(checkpoint);
    }
  }

  /**
   * Whether a run whose checkpoint holds `marks` has nothing to go on with `mail`: the person holds its browser and none of their words came (rule 341), or
   * it is paused with no mail and no device it waits for has connected. The one reading of it, for `#open` and `#hasWork`.
   */
  #parks(runId: string, marks: ParkMarks, mail: readonly RunMail[]): boolean {
    if (marks.control === true) {
      return !mail.some((letter) => letter.from !== "outcome");
    }
    return marks.paused === true && mail.length === 0 && !this.#hostReady(runId, marks);
  }

  /**
   * Where a run's reply goes. A task they asked for reports to the conversation: what it writes is kept for the turn that tells them, and none of it
   * is sent (rule 82), a restart's partial reply kept in front. Any other run's messages reach the person, each delta naming the run (the client
   * protocol, rule 172).
   */
  #replyTarget(live: Live, running: Running, partial: readonly string[] | undefined, runsOn?: readonly (string | null)[]): ReplyTarget {
    const target = this.#namedReplyTarget(live, running, partial, runsOn);
    const { runId } = live.run;
    // The one place the task's reply is made, for a streamed delta and a finished message alike: a task that signed in never names the account in it.
    return {
      send: (frame) => target.send({ ...frame, text: this.#plain(runId, frame.text) }),
      commit: (message, how) => target.commit({ ...message, text: this.#plain(runId, message.text) }, how),
      newMessageId: () => target.newMessageId(),
    };
  }

  /**
   * The words of a task that opened a sign-in request, with what names the person's account said as "your account": the ids the host keeps, and any other
   * email address that the person did not write in this run's own words. As they are for any other task. `kept` is the run's checkpoint, for a run its end
   * no longer lists as running.
   */
  #plain(runId: string, text: string, kept?: RunCheckpoint): string {
    const live = this.#live.get(runId);
    const ids = this.#host.accountIds?.(runId, live === undefined ? [] : [live.run.title, live.run.brief ?? "", this.#ownWords(live, kept)]);
    if (ids === undefined) {
      return text;
    }
    // Only their own words keep an address: the brief when their turn wrote it, what they typed since and the answers they typed, never an option they tapped.
    const own = [
      this.#ownWords(live, kept),
      ...(live?.said?.words ?? []),
      ...(live?.said?.exchanges ?? []).filter((each) => !each.viaOption).map((each) => each.answer),
    ];
    return withoutAccount(text, ids, { addresses: true, keep: own });
  }

  /** The run with its title said as `#plain` says it, the live run too, so every line of its end and its record read the washed one. */
  #endTitled(run: Run): Run {
    const washed = runTitle(this.#plain(run.runId, run.title));
    if (washed === run.title || washed === NEUTRAL_TITLE) {
      return run;
    }
    const live = this.#live.get(run.runId);
    if (live !== undefined) {
      live.run = { ...live.run, title: washed };
      // the screens hold the title they were sent as the run started: they are told the washed one before the end (capability `run_title`)
      this.#sayUpdate(live, false, washed);
    }
    return { ...run, title: washed };
  }

  /** The title the run has when the words of a task marked as signing in would change it, else none: a title made before the mark names whom it did not yet know to hide. */
  #unwashedTitle(live: Live): string | undefined {
    return this.#plain(live.run.runId, live.run.title) === live.run.title ? undefined : live.run.title;
  }

  /**
   * The title a task is given as it starts, before any `Live` holds it: said as `#plain` says every word of the task, for a task whose own words already mark it
   * (the host's mode may mark a task by the words that ask it to sign in). A task a sign-in request marks later has its title washed at its next step.
   */
  #titleWithoutAccount(
    runId: string,
    title: string,
    brief: string | undefined,
    start: { readonly ownBrief: boolean; readonly startWords: string | undefined },
  ): string {
    const ids = this.#host.accountIds?.(runId, [title, brief ?? ""]);
    // an address in the person's own words stays, as in `#plain`: the brief, when their own turn wrote it
    const keep = start.ownBrief ? [start.startWords ?? brief ?? ""] : [];
    return ids === undefined ? title : runTitle(withoutAccount(title, ids, { addresses: true, keep }));
  }

  #namedReplyTarget(live: Live, running: Running, partial: readonly string[] | undefined, runsOn?: readonly (string | null)[]): ReplyTarget {
    const host = this.#host;
    const { runId } = live.run;
    if (reportsBack(live, this.#quiet)) {
      const report: string[] = [];
      // A message that goes on from one a full frame ended is one message of the reply with it: joined where it was cut, never at a new paragraph. A restart's
      // partial reply is joined the same way, from the joins its run saved beside it.
      const gather = (text: string, space: string | undefined) => {
        if (space !== undefined && report.length > 0) {
          report[report.length - 1] = `${report[report.length - 1]}${space}${text}`;
        } else {
          report.push(text);
        }
      };
      for (const [at, text] of (partial ?? []).entries()) {
        gather(text, runsOn?.[at] ?? undefined);
      }
      running.report = report;
      return {
        send: () => undefined,
        commit: async (message, how) => {
          running.reply ??= message.text;
          running.listed ||= holdsAnyPicks(message.text);
          gather(message.text, how?.runsOn);
          await this.#wroteStep(live, message.text);
        },
        newMessageId: () => host.newId(),
      };
    }
    return {
      send: (frame) => host.send(inThread(live.run, { ...frame, runId })),
      commit: async (message) => {
        running.reply ??= message.text;
        running.listed ||= holdsAnyPicks(message.text);
        const quote = await this.#lateAsk(live);
        await this.#speak(
          inThread(live.run, { ...message, ...(quote === undefined ? {} : { text: withQuote(quote, message.text) }), runId }),
          live.run,
          live.startedBy,
        );
      },
      newMessageId: () => host.newId(),
    };
  }

  /**
   * A task that reports to the conversation ends with no message of its own when it finished (rule 82): what it wrote is its reply, committed in its chat as
   * the task ends (`linesOf`), the rest of the reply that started it. An ending that did not finish keeps its own fixed line in the task's chat (I1). A stop by the
   * conversation or by an erasure says nothing, whatever the task had written. A restart reads the end this made back, so it says the same once.
   */
  #asReport(run: Run, end: RunEnd, stop?: StopCause): RunEnd {
    const live = this.#live.get(run.runId);
    if (live === undefined || !reportsBack(live, this.#quiet)) {
      return end;
    }
    if (stop === "conversation" || stop === "erased") {
      const { report: _unsaid, ...silent } = end;
      return { ...silent, report: { text: "" } };
    }
    // An ending with a line of its own keeps it, committed with the run's end and never left to a later model turn (I1): the conversation is told what the
    // run wrote, if it wrote anything, and may add its own words after.
    if (end.notice !== undefined) {
      const { report, ...own } = end;
      // The conversation could not speak for a day's or a week's limit, or a model that cannot be reached, either: it is told nothing then.
      return report === undefined || report.text.trim() === "" || speaksForItself(end.notice) ? own : { ...own, report: { text: report.text } };
    }
    return { ...end, report: { text: end.report?.text ?? "" } };
  }

  /** A run's end as it is told, as `#asReport` and `#withClosing` say. */
  #endOf(run: Run, given: RunEnd, stop: StopCause | undefined): RunEnd {
    return this.#withClosing(run, this.#asReport(run, given, stop), stop);
  }

  /**
   * The end with the one closing line it owes, if any (`closingOf`), kept with it so a restart says that line once under its id. An end read back from its
   * checkpoint already holds its decision: it is never taken again, whatever stopped the run.
   */
  #withClosing(run: Run, end: RunEnd, stop: StopCause | undefined): RunEnd {
    if (end.closing !== undefined) {
      return end;
    }
    const live = this.#live.get(run.runId);
    const cause = closingOf(end, live !== undefined && reportsBack(live, this.#quiet), stop);
    return cause === undefined ? end : { ...end, closing: { cause, id: closingId(run.runId) } };
  }

  /** The agent returned: it yielded to the next slice, paused to wait on the person, or the run ends. */
  async #close(running: Running, returned: AgentRunResult, head?: Head): Promise<void> {
    this.#running.delete(running.runId);
    await running.writing;
    const live = this.#live.get(running.runId);
    if (live === undefined) {
      return;
    }
    const result = closedAs(running, returned);
    if (running.checkpoint.open !== undefined && running.checkpoint.open.opened !== true) {
      await this.#handedOver(running, live, result);
      return;
    }
    if (result.outcome === "yielded") {
      this.#yielded.add(running.runId);
      if (this.#host.driveNext === undefined) {
        this.#host.driveAt(this.#host.now());
      } else {
        this.#host.driveNext();
      }
      return;
    }
    if (result.outcome === "paused") {
      await this.#paused(running, live);
      return;
    }
    const { ended, notice, stop } = endedBy(
      running,
      result,
      this.#host.dayLimited?.() === true,
      this.#host.weekLimited?.() === true,
      this.#quiet,
      this.#checkIn,
    );
    // What a helper found, as one line (rule 634), kept with its end so a restart sends it too: the head its end was written (`#headOf`), else the first sentence of the first message it wrote.
    // A browser task keeps its one line too: its words sit in the chat, which a device that never loaded them (a task far down Done) can't read, and a
    // task listed has its account however far back the chat is.
    const found = endingOf(ended) === "done" && keepsSummary(live.run) ? foundHead(head, running.reply) : {};
    const unmet = this.#unmetOf(running, live, ended);
    await this.#settle(
      live.run,
      running.checkpoint,
      {
        result: ended,
        ...noticeEnd(notice, ended, () => this.#host.newId()),
        ...found,
        ...(unmet?.row === undefined ? {} : { summary: unmet.row }),
        // Washed once more as one text: an address the writer cut at a full frame was washed in two halves (`#replyTarget`), and is whole only here.
        ...(running.report === undefined
          ? {}
          : {
              report: { text: this.#plain(live.run.runId, [...(unmet === undefined ? [] : [unmet.line]), ...running.report].join("\n\n"), running.checkpoint) },
            }),
      },
      stop,
    );
  }

  /**
   * Lab: the host's line for a task that ends done and reports back when its last sign-in did not end signed in (`RunsHost.signInUnmet`), an app draft it left open
   * (`openAppDrafts`) or an app ask that installed no app (`appAskUnmet`), and the same line as the task row's one line (so a row never reads "Signed in" over a report that
   * opens with "Not signed in", or "Done" over a page that is not the app). None otherwise.
   */
  #unmetOf(running: Running, live: Live, ended: AgentRunResult): { readonly line: string; readonly row?: string } | undefined {
    const done = endingOf(ended) === "done" && running.report !== undefined;
    const drafts = done ? (this.#host.openAppDrafts?.(running.runId) ?? []) : [];
    const asked = done && drafts.length === 0 && this.#host.appAskUnmet?.(running.runId) === true;
    const line = [
      ...(done ? [this.#host.signInUnmet?.(running.runId)] : []),
      ...(drafts.length === 0 ? [] : [draftUnmetLine(drafts)]),
      ...(asked ? [appAskUnmetLine()] : []),
    ]
      .filter((part) => part !== undefined)
      .join("\n");
    if (line === "") {
      return undefined;
    }
    const row = keepsSummary(live.run) ? summaryOf(line) : undefined;
    return { line, ...(row === undefined ? {} : { row }) };
  }

  /** Whether a run's own end may be written by code: it reports to the conversation, was not stopped or caught standing, met no model problem, and has not been closed in this process. */
  #mayClose(running: Running, live: Live, result: AgentRunResult): boolean {
    return (
      result.problem === undefined &&
      running.stopped !== true &&
      running.stuck === undefined &&
      !this.#checkIn &&
      reportsBack(live, this.#quiet) &&
      !this.#closedOnce.has(running.runId)
    );
  }

  /**
   * A run that failed with what it read in hand ends with that, not with the "got stuck" line : one closing call with no tools writes the
   * answer from its brief, the person's steers and the newest of what it read (`run-closing.ts`), and it is the run's result, said once as any result is. Only a run
   * that failed with no model problem and no day or week limit, that was not stopped or caught standing, reports to the conversation and has a result that read
   * something. At most one call per run in this process; a call that fails, runs out of its time or says nothing leaves the end as it was, with its notice.
   */
  async #closingAnswer(running: Running, result: AgentRunResult): Promise<AgentRunResult> {
    const live = this.#live.get(running.runId);
    const messages = running.checkpoint.run?.messages;
    const limited = result.limited !== undefined || this.#host.dayLimited?.() === true || this.#host.weekLimited?.() === true;
    if (live === undefined || messages === undefined || limited || !this.#mayClose(running, live, result)) {
      return result;
    }
    if (result.outcome !== "failed" || result.answered || !hasFindings(messages)) {
      return result;
    }
    this.#closedOnce.add(running.runId);
    const streamFn = this.#host.model({ browser: live.run.browser === true, runId: running.runId });
    running.closing = new AbortController();
    const text = streamFn === undefined ? undefined : await askClosing(streamFn, messages, { now: this.#host.now(), signal: running.closing.signal });
    running.closing = undefined;
    if (text === undefined || running.stopped === true) {
      return result;
    }
    const spoken = closingWords(text, running.met === true);
    running.reply ??= spoken;
    running.report = [...(running.report ?? []), spoken];
    await this.#wroteStep(live, spoken);
    return { ...result, outcome: "done", answered: true };
  }

  /**
   * The head a done task's end is written (rules 634 and 874): one call of the host's background model over the task's closing words, whose answer is
   * checked by `checkTaskHead` against the words it was made from (so it brings no number or link of its own) and washed of the person's account ids as the
   * words themselves were. Nothing when the task does not end done with words to read, when the host has no writer, or when the call fails, runs out of
   * `HEAD_MS`, is refused or is over its cap: the end then keeps the first sentence of what the task wrote. Called once, before the end is settled, so the end
   * kept in the checkpoint holds it and a restart says the same head without a second call.
   */
  async #headOf(running: Running, result: AgentRunResult): Promise<Head | undefined> {
    const host = this.#host;
    const live = this.#live.get(running.runId);
    const words = running.report?.join("\n\n") ?? running.reply;
    // The same cases `endedBy` ends done, read before the lock: a head asked for an end that turns out otherwise is simply not used.
    const mayBeDone = result.outcome === "done" && running.stopped !== true && (running.stuck === undefined || result.answered);
    if (host.writeHead === undefined || live === undefined || !mayBeDone || !keepsSummary(live.run) || words === undefined || words.trim() === "") {
      return undefined;
    }
    const startedAt = host.now();
    const report = (outcome: HeadReport["outcome"], more = false): void => {
      try {
        host.headWritten?.({ outcome, ms: Math.max(0, host.now() - startedAt), more });
      } catch {
        // A log's failure holds nothing.
      }
    };
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => {
        resolve("late");
        stop.abort();
      }, HEAD_MS);
    });
    try {
      // What the writer reads, and what its answer is held to, is the washed text of the title and the brief as it is of the words.
      const reads: HeadView = {
        runId: running.runId,
        title: this.#plain(running.runId, live.run.title),
        brief: this.#plain(running.runId, running.checkpoint.brief),
        words,
      };
      // An answer that is none, refused or failed is asked for once more inside the same `HEAD_MS`; one that ran out of it is not.
      let tried = await this.#headTry(host, reads, words, stop.signal, late);
      if ("reason" in tried && tried.reason !== "timeout") {
        tried = await this.#headTry(host, reads, words, stop.signal, late);
      }
      if ("reason" in tried) {
        report(`fallback:${tried.reason}`);
        return undefined;
      }
      report("written", tried.head.debrief !== undefined);
      return tried.head;
    } catch {
      report("fallback:error");
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /** One ask of the head writer and the check of its answer: the washed head, or why there is none (`timeout` when `late` came first). */
  async #headTry(
    host: RunsHost<C>,
    reads: HeadView,
    words: string,
    signal: AbortSignal,
    late: Promise<"late">,
  ): Promise<{ readonly head: Head } | { readonly reason: string }> {
    try {
      const asked = Promise.resolve(host.writeHead?.(reads, signal));
      asked.catch(() => undefined);
      const written = await Promise.race([asked, late]);
      if (written === "late") {
        return { reason: "timeout" };
      }
      if (written?.line === undefined) {
        return { reason: "none" };
      }
      const checked = checkTaskHead(
        { line: written.line, ...(written.more === undefined ? {} : { more: written.more }) },
        { allowed: [reads.title, reads.brief, words, uiMessagePlainText(words)], linkable: [reads.title, reads.brief] },
      );
      if (!checked.ok) {
        return { reason: checked.reason };
      }
      // The words the model read were already washed of the person's account ids; its own are washed again, so neither text ever names them.
      const line = washedLine(this.#plain(reads.runId, checked.line));
      if (line === "") {
        return { reason: "empty" };
      }
      // Washing can lengthen a text (an id becomes "your account"), so an account the end could no longer hold is left out, never kept.
      const washed = checked.more === undefined ? "" : washedLine(this.#plain(reads.runId, checked.more));
      const more = washed !== "" && debriefSchema.safeParse(washed).success ? washed : "";
      return { head: { line, ...(more === "" ? {} : { debrief: more }) } };
    } catch {
      return { reason: "error" };
    }
  }

  /** The run paused after a step: to wait on the person, who may hold its browser, or on a device. */
  async #paused(running: Running, live: Live): Promise<void> {
    running.checkpoint = { ...running.checkpoint, paused: true };
    const written = live.written ?? 0;
    await this.#write(running);
    // What it waits on is what was just written: no drive opens its checkpoint again until something changes it (`#parks`).
    this.#parkAs(live, written + 1, running.checkpoint);
    // A hand-over met in this step is said in the chat when the task waits on a card and asked nothing in words; a Vault request that may
    // answer by itself is said only once the sign-in says the person must act (rule 342).
    const due = live.needLine;
    live.needLine = undefined;
    const waitsOn = running.checkpoint.asked;
    if (due !== undefined && waitsOn !== undefined && (due.firm || this.#signinWait(running.runId) !== "vault")) {
      this.#sayNeed(live, due.need);
    }
    if (live.run.browser === true && (running.checkpoint.asked !== undefined || running.checkpoint.control === true)) {
      this.#host.browser?.waiting(running.runId, this.#othersWorking(running.runId));
      // A question, a card, a hand-over or their holding the browser lets the next browser task go: none of them takes a slot (rule 82).
      await this.#nextBrowserTask();
    }
    // Mail that came while it was asking resumes it at once, as does a device it waits for that connected meanwhile; else its wait's end does.
    if ((await this.#host.mail.pending(running.runId)).length > 0 || this.#hostReady(running.runId, running.checkpoint)) {
      this.#host.driveAt(this.#host.now());
    } else if (running.checkpoint.hostWait !== undefined) {
      this.#host.driveAt(running.checkpoint.hostWait);
    }
  }

  /**
   * Ends a run: its end is written first, then what it says, then its mail goes back or away, then the run ends for every device, and its
   * checkpoint goes last. A restart anywhere in between comes back here and says the line once, under the id its end chose. A run with a line
   * to say returns undefined at once: the line is committed with the runs' lock let go (the lock order, `#exclusively`), and the rest of its end
   * takes the lock again after it. Until then the run is `#settling`, and ending it again does nothing.
   */
  async #settle(unwashed: Run, checkpoint: RunCheckpoint | undefined, given: RunEnd, stop?: StopCause): Promise<Run | undefined> {
    const host = this.#host;
    if (this.#settling.has(unwashed.runId)) {
      return undefined;
    }
    // The title is washed once more as the run ends: a sign-in may have marked the task after its title was made and before any step showed it again, and the end
    // notice, the report's line and the Tasks list read the title from here on.
    const run = this.#endTitled(unwashed);
    const end = this.#endOf(run, given, stop);
    const saved = checkpoint ?? { runId: run.runId, brief: "", startedAt: run.startedAt, stalls: 0 };
    // A browser that ended without opening is told so to the command waiting on it; one that opened already was.
    this.#opened(run.runId, { outcome: "failed" });
    // An ended run is never carried on, so its end is kept without its messages, as a turn's is: it always fits, even for a run that failed
    // for a save too large to keep.
    const { run: _run, ...kept } = saved;
    await this.#putCheckpoint(run.runId, { ...kept, end });
    const lines = linesOf(run, end, this.#host.settings?.()?.language);
    const [first] = lines;
    if (first === undefined) {
      return this.#finishEnd(run, checkpoint, saved, end);
    }
    for (const line of lines) {
      host.send(inThread(run, { type: "delta", messageId: line.id, text: line.text, runId: run.runId }));
    }
    const live = this.#live.get(run.runId);
    const settled = settledOf(run, end, lines, host.now());
    this.#settling.set(run.runId, settled);
    if (settled.said !== undefined) {
      this.#endedSaid.set(run.runId, settled.said);
    }
    // A line that could not be committed is not lost: the run stays unfinished with its end kept, and the next drive says it again under the same id
    // (the store keeps one message per id), so a reply is told once however many tries it takes.
    let uncommitted = false;
    const ending = (async () => {
      const quote = live === undefined ? undefined : await this.#lateAsk(live);
      for (const { id, text, reply } of lines) {
        // The late ask is quoted on the first line only, and each line is kept under its own id: a restart says each once. A reply that names its turn is
        // drawn in the reply that started it and needs no quote of the ask.
        const quoted = id === first.id && quote !== undefined && !(reply === true && run.turn !== undefined);
        await this.#speak(
          inThread(run, { from: "sylo", messageId: id, text: quoted ? withQuote(quote, text) : text, runId: run.runId }),
          run,
          live?.startedBy,
          run.turn,
          run.opener,
        );
      }
    })()
      .catch((error: unknown) => {
        uncommitted = true;
        host.failed?.(error);
      })
      .then(() => {
        if (uncommitted) {
          this.#driveLater(host.now() + REPLY_RETRY_MS);
          return undefined;
        }
        return this.#exclusively("finish-end", () => this.#finishEnd(this.#live.get(run.runId)?.run ?? run, checkpoint, saved, end));
      })
      .then(
        () => undefined,
        (error: unknown) => host.failed?.(error),
      )
      .finally(() => {
        this.#settling.delete(run.runId);
        this.#ending.delete(ending);
      });
    this.#ending.add(ending);
    return undefined;
  }

  /**
   * Ends a run's mail: the person's own messages it never took go back to the queue for the turns, and the words the conversation passed on to it
   * (a steer) that it never read are said to the person in a line of the thread, so they are never lost behind a "passed on". The line is
   * committed apart from the caller and the runs' lock (the lock order, `#exclusively`).
   */
  async #returnMail(run: Run): Promise<void> {
    const host = this.#host;
    const { queued, relayed: unread } = await host.mail.release(run.runId);
    if (queued.length > 0) {
      host.requeued();
    }
    if (unread.length === 0) {
      return;
    }
    const words = unread.map((letter) => Array.from(oneLine(letter.text)).slice(0, MAX_UNREAD_WORDS).join("")).join(" / ");
    const text = `"${run.title}" ended before it read what you added: "${words}". Tell me again if it still matters.`;
    host.unread?.({ words: unread.length });
    this.#commit(inThread(run, { from: "sylo", messageId: host.newId(), text, runId: run.runId }), run.turn, run.opener).catch((error: unknown) =>
      host.failed?.(error),
    );
  }

  /**
   * A task's record of what it cost moves after its end only by a booking for it (`AccountSpend.record` tells it, as it books): the span of the box's seconds a task's last act leaves
   * (`taskLeft`, during its end) and a call still in flight when it was stopped book after the record was made. Queued, never awaited by the booking, and taken under the runs' lock, so
   * it is ordered after an end in progress; it recomputes the cost from the row and keeps the run only when that differs, so a repeat or a reorder cannot drift it.
   */
  costMoved(runId: string): void {
    if (this.#host.spentOn === undefined || this.#host.sparksOf === undefined) {
      return;
    }
    const live = this.#live.get(runId);
    if (live !== undefined) {
      // A helper still working: its next update says what its row is now, as the end will (`#spent` keeps one every 10 s).
      this.#spent(live, costOf(this.#host, runId, 0));
      return;
    }
    this.#exclusively("reprice", () => this.#reprice(runId)).catch((error: unknown) => this.#host.failed?.(error));
  }

  async #reprice(runId: string): Promise<void> {
    const host = this.#host;
    if (this.#live.has(runId)) {
      return;
    }
    const run = await host.runs.get(runId);
    // Only a task that ended, and whose end made a cost of it (a record, or a helper's Sparks).
    if (run === undefined || run.endedAt === undefined || (run.record === undefined && run.sparks === undefined)) {
      return;
    }
    const sparks = costOf(host, runId, 0);
    if (sparks === undefined) {
      return;
    }
    const helper = isHelper(run) && sparks > 0 ? { sparks } : {};
    const moved: Run = {
      ...run,
      ...(run.record === undefined ? {} : { record: { ...run.record, sparks } }),
      ...helper,
    };
    if (moved.record?.sparks === run.record?.sparks && moved.sparks === run.sparks) {
      return;
    }
    await host.runs.put(moved);
    this.#ended = this.#ended.map((ended) => (ended.runId === runId ? moved : ended));
  }

  /**
   * The rest of a run's end, once what it says is committed (`#settle`). What must be durable comes first and the run's end is told the moment its
   * record says so: the conversation's report of it, the record, then `run_end` and the change of presence. Everything after (mail, a question it left, the box,
   * the next task) is best-effort and each step stands alone, so one that is slow or throws never holds back or loses the end for the person (rule 82).
   * A failure before the record is written throws: the end's checkpoint stays, and the next drive says this end again.
   */
  async #finishEnd(run: Run, checkpoint: RunCheckpoint | undefined, saved: RunCheckpoint, end: RunEnd): Promise<Run> {
    const host = this.#host;
    const key = runCheckpointKey(run.runId);
    const outcome = endingOf(end.result);
    const endedAt = host.now();
    const { progress: _, external: __, browser: ___, steps, ...rest } = run;
    // It keeps its brief and its steps, the step still going closed with the run, for what the run did to be read afterwards (rule 322).
    const closed = (steps ?? []).map(
      (step): RunStep => (step.state === "running" ? { ...step, state: outcome === "done" ? "done" : "failed", at: endedAt } : step),
    );
    // what the task kept for the person (rule 634): any outcome, through the one function that makes it, so what is stored and sent always validates
    // What the task cost is its row as it stands (`costOf`), made once for the end's frame and for its record.
    const sparks = costOf(host, run.runId, end.result.usage.costUsd);
    const found = { ...foundMembers(run, end, outcome, sparks), ...keptTaskEnd(saved.finish) };
    const ended: Run = {
      ...rest,
      status: outcome,
      endedAt,
      ...(closed.length === 0 ? {} : { steps: closed }),
      ...found,
      ...recordMember(end.result, closed, sparks),
      ...browsedMembers(run, this.#live.get(run.runId)?.visited),
    };
    await host.runs.put(ended);
    const heldAtEnd = this.#personHas(run.runId);
    this.#live.delete(run.runId);
    this.#launchFailed.delete(run.runId);
    this.#launchesKept.delete(run.runId);
    this.#launchedHere.delete(run.runId);
    // (an outcome the run ended without reading is not kept)
    this.#lateOutcome.delete(run.runId);
    this.#lateLetter.delete(run.runId);
    // A booking that came while the record was being written was told to the live run alone: say it to the record now (a repeat of the same figure puts nothing).
    if (costOf(host, run.runId, end.result.usage.costUsd) !== sparks) {
      this.costMoved(run.runId);
    }
    this.#watches.delete(run.runId);
    if (run.external !== undefined) {
      this.#endedExternal.add(run.runId);
    }
    this.#keepEnded(ended);
    // The step still going ends with the run, before it (client protocol, rule 280): done if the run is, else failed.
    for (const step of steps ?? []) {
      if (step.state === "running") {
        host.send(stepFrame(run.runId, { ...step, state: outcome === "done" ? "done" : "failed", at: endedAt }));
      }
    }
    host.send({
      type: "run_end",
      runId: run.runId,
      outcome,
      at: endedAt,
      ...endReasonOf(end),
      ...found,
    });
    host.changed();
    // The rest is best-effort.
    await this.#bestEffort(() => this.#returnMail(run));
    if (run.browser === true) {
      await this.#bestEffort(() => this.#browserEnded(run.runId, saved.open !== undefined, heldAtEnd, run.thread));
    }
    // Words a steer posted while the run was ending, after its mail went back, are returned too.
    await this.#bestEffort(() => this.#returnMail(run));
    await this.#bestEffort(() => host.checkpoints.delete(key));
    await this.#bestEffort(() => host.checkpoints.delete(runLaunchesKey(run.runId)));
    await this.#bestEffort(() => host.traced?.(run.runId, messagesOf(checkpoint)));
    await this.#bestEffort(() =>
      host.ended?.(
        {
          ...end.result,
          ended: outcome,
          durationMs: endedAt - run.startedAt,
          notice: end.notice,
          ...(end.closing === undefined ? {} : { closing: end.closing.cause }),
          ...(run.external === undefined ? {} : { external: true as const }),
          ...(run.cleanStart === true ? { cleanStart: true as const } : {}),
          ...reasonOf(end),
        },
        run.runId,
        saved.startedBy,
      ),
    );
    // Its end is kept and sent: the place it held goes to the task that waited longest, and an error there is not this task's.
    await this.#promoteWaiting();
    return ended;
  }

  /** Runs one step of a run's end after the run has ended for the person: an error is reported and the next step goes on. */
  async #bestEffort(step: () => unknown): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.#host.failed?.(error);
    }
  }

  /** An alarm for a clock (`RunsHost.driveLater`): it comes by itself, and the alarm running now does not wait for it. */
  #driveLater(at: number): void {
    (this.#host.driveLater ?? this.#host.driveAt).call(this.#host, at);
  }

  /**
   * The lines whose time is up: a chat with a message of your Sylo's own (a turn's, not a task's) since the task ended has been told, and the line is not
   * said; one without gets the fixed line under the id of the task's closing line, so it is said once, restart or not. Either way the clock stops, and the
   * presence is read again so a chat held at "Writing..." by a turn that never wrote is let go.
   */
  async #tellDue(): Promise<void> {
    const host = this.#host;
    for (const owed of await this.#told.due(host.now())) {
      try {
        const id = closingId(owed.runId);
        const told =
          (await host.transcript.byId(id)) !== undefined ||
          (await host.transcript.heads(owed.after, TOLD_LOOKBACK)).some((head) => head.from === "sylo" && head.run !== true && head.thread === owed.thread);
        if (!told) {
          await this.#commit({
            from: "sylo",
            messageId: id,
            text: owed.line,
            runId: owed.runId,
            ...(owed.thread === undefined ? {} : { thread: owed.thread }),
          });
        }
        await this.#told.settle(owed.runId);
        host.changed();
      } catch (error) {
        host.failed?.(error);
        // Tried again later, never at once: a line that cannot be written (no keys to write with, a failing store) must not keep the alarm busy.
        await this.#told.retry(owed.runId, host.now() + TOLD_RETRY_MS).catch((failure: unknown) => host.failed?.(failure));
      }
    }
    const next = await this.#told.next();
    if (next !== undefined) {
      this.#driveLater(next);
    }
  }

  /** Keeps a run that ended among the recent ones, for a peek at what just finished. */
  #keepEnded(ended: Run): void {
    this.#ended = [...this.#ended, ended].slice(-MAX_RECENT);
    for (const id of this.#endedSaid.keys()) {
      if (!this.#ended.some((run) => run.runId === id) && !this.#live.has(id)) {
        this.#endedSaid.delete(id);
      }
    }
    for (const id of this.#endedCarried.keys()) {
      if (!this.#ended.some((run) => run.runId === id) && !this.#live.has(id)) {
        this.#endedCarried.delete(id);
      }
    }
    for (const id of this.#endedExternal) {
      if (!this.#ended.some((run) => run.runId === id)) {
        this.#endedExternal.delete(id);
      }
    }
  }

  /** A browser task ended: an opened browser's box parks at once, unless another browser task waits for it (the commands spec, rule 101). */
  async #browserEnded(runId: string, opened: boolean, held: boolean, thread: string | undefined): Promise<void> {
    const waits = this.#boxWanted || [...this.#live.values()].some((live) => live.run.browser === true);
    this.#host.browser?.ended(runId, opened && !waits && !this.#boxGoing, this.#othersWorking(runId), held, thread);
    await this.#nextBrowserTask();
    // The box was told it is idle, but a task still waits on the person in it, with a slot (a hand-over, a card, their hands) or without one
    // (a question): its wait's tail holds the box, unless another task works there.
    const tasks = [...this.#live.values()].filter((live) => live.run.browser === true && live.queued !== true);
    const waiting = tasks.find((live) => !this.#works(live));
    if (waiting !== undefined && !tasks.some((live) => this.#works(live))) {
      this.#host.browser?.waiting(waiting.run.runId);
    }
  }

  /**
   * A place among the tasks that go at once is free (a task ended or was stopped, or the person's number rose): the oldest tasks waiting for one go now, in
   * the order they were started (rule 82). A browser task that goes then waits for the browser as it would have, if every window is taken. A task that
   * has waited too long (`ROOM_WAIT_MAX_MS`) ends as not started first, and one already ending is left to its end.
   */
  async #nextRoomTask(): Promise<void> {
    await this.#endStaleWaiters();
    while (this.#going() < this.#maxRuns()) {
      const next = [...this.#live.values()]
        .filter((live) => live.roomWait === true && !this.#settling.has(live.run.runId))
        .sort((one, other) => one.run.startedAt - other.run.startedAt)[0];
      if (next === undefined) {
        return;
      }
      await this.#goesNow(next);
    }
  }

  /** `#nextRoomTask` where an error is no one's end to lose: it is reported, and the next slice tries again. */
  async #promoteWaiting(): Promise<void> {
    await this.#nextRoomTask().catch((error: unknown) => this.#host.failed?.(error));
  }

  /** A task that waited for a place goes: it holds one from now, and waits for the browser instead if it needs one and every window is taken. */
  async #goesNow(next: Live): Promise<void> {
    const { runId } = next.run;
    next.roomWait = false;
    const needsBrowser = next.run.browser === true && next.place !== "chrome";
    next.queued = needsBrowser && this.#browserFull();
    if (needsBrowser && !next.queued) {
      this.#lendBrowser();
    }
    // The run goes first, then its checkpoint: a crash between leaves a task that still waits after a restart, never one that goes past the places.
    next.run = { ...next.run, status: next.queued === true ? "waiting" : "running" };
    await this.#host.runs.put(next.run);
    const saved = await this.#checkpoint(runId);
    if (saved !== undefined) {
      const { roomWait: _, ...rest } = saved;
      await this.#putCheckpoint(runId, rest);
    }
    this.#host.send(this.#updateFrame(next, false));
    this.#host.driveAt(this.#host.now());
  }

  /** A task that has waited for a place for a day is not started: it ends with a line to the person, and does not launch on a start's words long after. */
  async #endStaleWaiters(): Promise<void> {
    const now = this.#host.now();
    for (const live of [...this.#live.values()]) {
      if (live.roomWait === true && !this.#settling.has(live.run.runId) && now - live.run.startedAt >= ROOM_WAIT_MAX_MS) {
        const checkpoint = await this.#checkpoint(live.run.runId);
        await this.#settle(live.run, checkpoint, {
          result: resultOf(checkpoint, "failed", "not_started"),
          notice: "not_started",
          noticeId: this.#host.newId(),
        });
      }
    }
  }

  /** How many browser tasks have a slot of your own browser now (rule 82): a task asked for in their Chrome takes none, as it works beside them. */
  #browsing(): number {
    return [...this.#live.values()].filter((live) => this.#takesPlace(live)).length;
  }

  /**
   * Whether a task has a slot of your own browser: it holds a browser, not beside them in their Chrome, and it doesn't wait on the person (a hand-over,
   * their hands, a card). What `#browsing` counts, and what closing one can free. One waiting on them keeps its window (`#windows`) but no slot, and counts
   * again from the moment they answer. A browser opened for them (rule 100) is no task waiting on them: it keeps its slot.
   */
  #takesPlace(live: Live): boolean {
    return this.#holdsBrowser(live) && (live.open === true || !waitsOnPerson(live, undefined)) && !this.#needsCloudPlace(live);
  }

  /** A browser task that is going or waiting on the person, not Queued for the browser and not winding down after a stop. */
  #active(live: Live): boolean {
    return live.run.browser === true && live.queued !== true && !this.#stopping(live);
  }

  /** How many windows the cloud browser holds now: every task there, whatever it waits on, so a question or a card keeps its page. */
  #windows(): number {
    return [...this.#live.values()].filter((live) => this.#active(live) && !this.#needsCloudPlace(live)).length;
  }

  /** The most windows the box holds: twice the slots, which bounds the box's memory though a task waiting on the person takes no slot (rule 82). */
  #windowsMax(): number {
    return this.#browserSlots() * 2;
  }

  /** A run that was stopped and is winding down: it holds nothing against a new one (rule 82). */
  // Bounded: a run whose command ignores its abort counts again after the grace, so stop and start in turn never go past the limits for longer.
  #stopping(live: Live): boolean {
    const running = this.#running.get(live.run.runId);
    return running?.stopped === true && this.#host.now() - (running.stoppedAt ?? 0) < STOP_GRACE_MS;
  }

  /**
   * Whether a browser task other than `runId` works in the box now: it has a slot and waits on nobody, working in this slice or between two.
   * One that waits on the person (a hand-over, a card, their hands) keeps its window but no slot, and keeps the box for them: not busy.
   */
  #othersWorking(runId: string): boolean {
    return [...this.#live.values()].some((live) => live.run.runId !== runId && this.#works(live));
  }

  #works(live: Live): boolean {
    return this.#holdsBrowser(live) && (this.#running.has(live.run.runId) || live.run.status === "running");
  }

  /** Whether a task asking for a window waits (rule 82): every slot is taken, or the box holds the most windows its memory carries. */
  #browserFull(): boolean {
    return this.#browsing() >= this.#browserSlots() || this.#windows() >= this.#windowsMax();
  }

  /** A slot of the browser is free, its task ended or waits on the person: the oldest browser tasks waiting for one go now (rule 82). */
  async #nextBrowserTask(): Promise<void> {
    while (!this.#browserFull()) {
      const next = [...this.#live.values()].find((live) => live.run.browser === true && live.queued === true && live.roomWait !== true);
      if (next === undefined) {
        return;
      }
      this.#lendBrowser();
      next.queued = false;
      const placed = this.#placeWaiters.get(next.run.runId);
      if (placed !== undefined) {
        // A task in their Chrome that waited for a place of your own browser: it holds one from now (before anything else can take it), and goes on.
        this.#placeWaiters.delete(next.run.runId);
        next.cloudWait = false;
        next.cloudReserved = true;
        next.run = { ...next.run, status: "running" };
        await this.#host.runs.put(next.run);
        this.#host.send(this.#updateFrame(next, false));
        placed.free();
        continue;
      }
      // A task that paused on a question and queued again has browsed already: its sites keep their place among the steps it wrote.
      next.run = { ...next.run, status: "running", ...(next.visited === undefined && next.run.browserAt === undefined ? { browserAt: this.#host.now() } : {}) };
      await this.#host.runs.put(next.run);
      if (next.open === true && next.opened !== true) {
        await this.#moment(next, OPENING_LABEL);
      }
      this.#host.send(this.#updateFrame(next, false));
      this.#host.driveAt(this.#host.now());
    }
  }

  /**
   * The quote that makes a run's first message a reply to the message that asked for the work, when the person has written since: a page or an
   * answer that lands after their next question would otherwise read as that question's. None for a message that follows its ask directly, for a
   * run no message of the person's started, and for every message after the first.
   */
  async #lateAsk(live: Live): Promise<string | undefined> {
    const { startedBy } = live;
    if (live.quoted === true || startedBy === undefined) {
      return undefined;
    }
    live.quoted = true;
    try {
      const { transcript } = this.#host;
      const heads = await transcript.heads(startedBy, LATE_LOOKBACK);
      if (!heads.some((head) => head.from === "person" && head.thread === live.run.thread && head.seq > startedBy)) {
        return undefined;
      }
      const asked = (await transcript.bySeqs([startedBy]))[0];
      const quote = asked?.from === "person" && asked.thread === live.run.thread ? quoteOf(recordedWords(asked)) : "";
      return quote === "" ? undefined : quote;
    } catch (error) {
      this.#host.failed?.(error);
      return undefined;
    }
  }

  /**
   * Commits a message and sends it. A run's message names the turn that started the run (client protocol, rule 172): `turn`, or else the live run's own.
   * The store keeps the message as it always did; the edge keeps the name beside it.
   */
  async #commit(message: SyloMessage, turn?: string, opener?: string): Promise<Committed<SyloMessage>> {
    const host = this.#host;
    let committed: Committed<SyloMessage> | undefined;
    const named = turn ?? (message.runId === undefined ? undefined : this.#live.get(message.runId)?.run.turn);
    const opened = opener ?? (message.runId === undefined ? undefined : this.#live.get(message.runId)?.run.opener);
    await host.serialize(async () => {
      const stored = await host.transcript.commit(message, host.now());
      host.offered?.(stored.message);
      host.send({ type: "message", ...stored.message, ...(named === undefined ? {} : { turn: named }), ...(opened === undefined ? {} : { opener: opened }) });
      committed = stored.message;
      host.committed?.(stored.message);
    });
    if (committed === undefined) {
      throw new Error("the message wasn't committed");
    }
    return committed;
  }

  /**
   * A task's own words to the person (its reply, its closing line) through the ask ledger's gate: said only when the person's message that started it is not another
   * actor's (`ask-ledger.ts`: the task the plan handed it to, or the turn that started this task and its follow-ups). Cards, questions and progress lines that the person
   * must answer or sees as the task's state are not gated: they go through `#commit`.
   */
  async #speak(message: SyloMessage, run: Run, startedBy: number | undefined, turn?: string, opener?: string): Promise<void> {
    const speech = {
      answers: startedBy === undefined ? [] : [startedBy],
      by: { run: run.runId, ...(run.turn === undefined ? {} : { turn: run.turn }) },
      kind: "answer",
      messageId: message.messageId,
    } as const;
    const verdict = await mayCommit(this.#host.checkpoints, speech);
    if (!verdict.ok) {
      this.#host.askDropped?.({ kind: speech.kind, why: verdict.why });
      return;
    }
    await this.#commit(message, turn, opener);
  }

  async #checkpoint(runId: string, run: Run | undefined = this.#live.get(runId)?.run): Promise<RunCheckpoint | undefined> {
    const stored = await this.#host.checkpoints.get(runCheckpointKey(runId));
    return ofRun(stored === undefined ? undefined : decodeRunCheckpoint(stored), run);
  }

  /**
   * The refusal of words for a run that takes none now: not known, or ended (`endedRefusal`). A run whose end is being said is ended here too, with what it
   * says, and so is one whose end was written before a restart and is not said yet. Only a task of this chat has its words repeated.
   */
  async #notGoing(runId: string): Promise<CommandError> {
    const ending = await this.#endWritten(runId);
    if (ending !== undefined) {
      return ending;
    }
    const stored = await this.#host.runs.get(runId);
    if (stored === undefined) {
      return notFound();
    }
    return endedRefusal(endedStatus(stored.status), this.#mine(stored) ? await this.#saidAfter(runId) : undefined);
  }

  /** The refusal for a run still among the live ones whose end is written: being said now (`#settling`), or kept from before a restart. Undefined for one that goes. */
  async #endWritten(runId: string): Promise<CommandError | undefined> {
    const live = this.#live.get(runId);
    if (live === undefined) {
      return undefined;
    }
    const mine = this.#mine(live.run);
    const settled = this.#settling.get(runId);
    if (settled !== undefined) {
      return endedRefusal(settled.outcome, mine ? settled.said : undefined);
    }
    const end = (await this.#checkpoint(runId))?.end;
    if (end === undefined) {
      return undefined;
    }
    return endedRefusal(
      endingOf(end.result),
      mine ? settledOf(live.run, end, linesOf(live.run, end, this.#host.settings?.()?.language), this.#host.now()).said : undefined,
    );
  }

  /** The first words a run that ended said in its chat, read back: its reply, else its closing line. Undefined when neither is kept or can be read. */
  async #saidAfter(runId: string): Promise<string | undefined> {
    for (const id of [replyId(runId), closingId(runId)]) {
      const kept = await this.#host.transcript.byId(id).catch(() => undefined);
      const said = kept?.from === "sylo" ? firstWords(kept.text) : undefined;
      if (said !== undefined) {
        return said;
      }
    }
    return undefined;
  }
}

/**
 * Whether words passed on start with the person's name ("Jack only wants ..."), in any language: matched by the name as a word alone and in
 * its own case, so "will you check", or "max budget", for a Will or a Max is no line about them.
 */
export function aboutThem(text: string, name: string | undefined): boolean {
  const who = name?.normalize("NFC").trim();
  if (who === undefined || Array.from(who).length < 2) {
    return false;
  }
  const escaped = who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*(?:\\p{P}\\s*)?${escaped}(?![\\p{L}\\p{M}\\p{N}])`, "u").test(text.normalize("NFC"));
}

/** What a task is refused when it starts, steers, cancels or peeks at a task. */
function cannotStartTasks(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "A task can't start, steer, cancel or peek at tasks; only the conversation can.",
    hint: TASK_IS_THE_ASK,
  });
}

/**
 * What a task reads when it tries to start a task: it is the task its conversation started for the ask, so there is nothing to start and nothing to tell them
 * went wrong. Their words may say "start a task" (the task reads them as they wrote them); that was done, and the job is the rest.
 */
export const TASK_IS_THE_ASK =
  "You are the task they asked for, and it is already running. Do the job yourself and end with the answer. Never tell them a task could not start, and do not try again.";

/** A turn that has read outside content may not choose which of their browsers a task works in (the commands spec, rule 140). */
function namedByOutside(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "Only their own words, with nothing else read in this turn, choose which of their browsers a task works in.",
    hint: "Start it with --in chrome, or tell them to ask again in a message of their own.",
  });
}

/**
 * What a piece of mail a task takes adds to the person's request (the commands spec, rule 85): their own message, with the question it
 * answers when the task had asked one; what your Sylo passed on from their own turn; nothing for anything else.
 */
function requestOf(live: Live, letter: RunMail): string | undefined {
  if (letter.from === "person") {
    const question = live.question;
    live.question = undefined;
    return question === undefined ? letter.text : `They were asked: ${question}\nThey answered: ${letter.text}`;
  }
  return letter.from === "relay" && live.ownRelays?.has(letter.id) === true ? letter.text : undefined;
}

/** Whether a run reports to the conversation (rule 82): a task they asked for, not a routine's run, an import or a browser opened for them. */
function reportsBack(live: Live, quiet: boolean): boolean {
  return !quiet && live.run.external === undefined && live.open !== true;
}

/** The notices the conversation could not say better: the day's or the week's limit, or a model that cannot be reached. */
function speaksForItself(notice: Notice): boolean {
  return notice === "day_limit" || notice === "sparks_out" || notice.startsWith("model_");
}

/** A count an option gives as a number, or as a function of the moment (a plan's), or by default. */
function countOf(option: number | (() => number) | undefined, fallback: number): () => number {
  const value = option ?? fallback;
  return typeof value === "number" ? () => value : value;
}

/** The record of a task that starts: running, or waiting when it queues. */
function startedRun(
  request: SourcedRun,
  at: {
    readonly runId: string;
    readonly now: number;
    readonly title: string;
    readonly thread: string | undefined;
    readonly queued: boolean;
    readonly browser: boolean;
  },
): Run {
  return {
    runId: at.runId,
    kind: "working",
    status: at.queued ? "waiting" : "running",
    startedAt: at.now,
    title: at.title,
    // only an emoji the wire takes: the start frame is resent on every sync, and one it refuses would break each of them
    ...emojiOf(request.emoji),
    // An opened browser has no brief until the person's note gives it one (the commands spec, rule 100).
    ...(request.open === undefined ? { brief: briefOf(request.brief) } : {}),
    ...(at.thread === undefined ? {} : { thread: at.thread }),
    source: request.source,
    ...(request.turn === undefined ? {} : { turn: request.turn }),
    ...(request.opener === undefined ? {} : { opener: request.opener }),
    ...(request.pageId === undefined ? {} : { page: request.pageId }),
    ...(request.cleanStart === true ? { cleanStart: true as const } : {}),
    ...(at.browser ? { browser: at.browser } : {}),
  };
}

/** What a task that starts is in memory: its marks, who started it, and whether it waits (for the browser, or for a place among the tasks that go at once). */
function startedLive(
  run: Run,
  request: SourcedRun,
  at: {
    readonly owners: boolean;
    readonly ownBrief: boolean;
    readonly startedBy: number | undefined;
    readonly queued: boolean;
    readonly wait: boolean;
    /** The intake plan's mark: a task started while its commands run is the plan's, which the turn model's start for the same message finds (`#alreadyStarted`). */
    readonly intake?: IntakeMark | undefined;
  },
): Live {
  return {
    run,
    asked: undefined,
    hostWait: undefined,
    asking: false,
    ...marksOf(request, at.owners, at.ownBrief),
    ...(request.given === undefined ? {} : { given: request.given }),
    ...(isCodeJobBrief(request.given?.brief ?? request.brief) ? { codeJob: true as const } : {}),
    ...(at.startedBy === undefined ? {} : { startedBy: at.startedBy }),
    ...(at.queued ? { queued: at.queued } : {}),
    ...(at.wait ? { roomWait: true } : {}),
    ...(request.open === undefined ? {} : { open: true }),
    ...(at.intake?.executing === true ? { intake: { left: at.intake.left } } : {}),
  };
}

function marksOf(
  request: SourcedRun,
  owners: boolean,
  ownBrief: boolean,
): { readonly readsSensitive?: true; readonly ownBrief?: true; readonly place?: "chrome"; readonly on?: string; readonly skill?: FollowedRef } {
  return {
    ...(request.skill === undefined ? {} : { skill: { id: request.skill.id, hash: request.skill.hash } }),
    ...(owners ? { readsSensitive: true as const } : {}),
    ...(owners && ownBrief ? { ownBrief: true as const } : {}),
    ...(request.place === "chrome" ? { place: "chrome" as const, ...(request.on === undefined ? {} : { on: request.on }) } : {}),
  };
}

/**
 * Whether a task is in their Chrome now: asked for there, and neither turned away from it (`missedChrome`) nor waiting for a place of your browser
 * to leave it (`cloudWait`). The one test the prompt's list, a steer's and a peek's answer, and `prefersChrome` all share, so they cannot drift.
 */
function inChromeNow(live: Live): boolean {
  return live.place === "chrome" && live.missedChrome !== true && live.cloudWait !== true;
}

/**
 * Where a browser task works, as the prompt's list, a steer's answer and a peek say it: in their Chrome while it is there (with the name of the browser they
 * asked for, when they named one), else in your browser: a task asked for in their Chrome that went to yours, or never had their Chrome, is in yours. A
 * browser opened for the person is named the same way, in whichever browser it opened. Nothing for a task that is no browser's.
 */
function browserOf(live: Live): Pick<PromptTask, "browser" | "on"> {
  if (live.run.browser !== true) {
    return {};
  }
  return inChromeNow(live) ? { browser: "chrome", ...(live.on === undefined ? {} : { on: live.on }) } : { browser: "cloud" };
}

/**
 * A browser task's place where their Chrome is the only browser (rule 214): their Chrome, whatever `--in` said; `--in cloud` names no browser of
 * theirs, so the one they chose or the only one connected. Elsewhere the request as it came.
 */
function placedInChrome(run: SourcedRun): SourcedRun {
  if (run.browser !== true && run.open === undefined) {
    return run;
  }
  const { on, place: _place, ...rest } = run;
  return { ...rest, place: "chrome", ...(on === undefined ? {} : { on }) };
}

/** A browser task their own turn did not start, where their Chrome is the only browser there is (the commands spec, rule 217). */
export function outsideAtHome(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "Only a task they asked for in their own words may use their Chrome.",
    hint: "Your Sylo lives on their computer and has no browser of its own: tell them, and ask them to start it in a message of their own.",
  });
}

/** What a start asked for in their Chrome answers when that Chrome lost its link: one fixed line, never a model's wording. */
export const CHROME_LOST_LINE = "Your Chrome lost its link to Sylo. Reconnect it from the Sylo menu on your Mac, or say 'use your browser'.";

function chromeLost(): CommandError {
  return new CommandError({
    code: "unavailable",
    message: CHROME_LOST_LINE,
    hint: "Nothing started. Say that line to them as it is, in one short message, and start nothing in Sylo's own browser (--in cloud) unless they say to use it.",
  });
}

/** What finished looks like for a task the intake plan starts from the person's own words: none for any other start. */
function planDoneOf(ownBrief: boolean, intake: IntakeMark | undefined): string | undefined {
  return ownBrief && intake?.executing === true ? intake.done : undefined;
}

/** A new run's checkpoint: an opened browser's holds no brief until the person's note, and the page it opens (the commands spec, rule 100). */
function firstCheckpoint(
  runId: string,
  request: SourcedRun,
  now: number,
  owners: boolean,
  startedBy?: number,
  ownBrief = false,
  historyTo?: number,
  startWords?: string,
  done?: string,
  appAsk = false,
): RunCheckpoint {
  const open = openOf(request);
  return {
    runId,
    brief: open === undefined ? request.brief : "",
    startedAt: now,
    stalls: 0,
    ...(historyTo === undefined ? {} : { historyTo }),
    ...marksOf(request, owners, ownBrief),
    ...barredMark(request),
    ...(startedBy === undefined ? {} : { startedBy }),
    ...(open === undefined && ownBrief && startWords !== undefined ? { startWords } : {}),
    ...(open === undefined && ownBrief && done !== undefined && done !== "" ? { done } : {}),
    ...(appAsk ? { appAsk: true as const } : {}),
    ...(open === undefined ? {} : { open }),
  };
}

/** The closing line of a task whose target was already met: its watch card is withdrawn, so no earlier word of a card or a sign-off stands (set by code, never by the model). */
export const WATCH_MET_LINE = "The target is already met, so there is nothing to watch.";

/** What the closing call's words become: a run whose starting turn's watch card was withdrawn for a met target ends with code's own line, as the run's last reply does. */
export function closingWords(text: string, met: boolean): string {
  return met ? `${text}${text.trim() === "" ? "" : "\n\n"}${WATCH_MET_LINE}` : text;
}

/** The checkpoint member of a task whose person wants the link to each thing (`NewRun.links`). */
function linksMark(source: { readonly links?: true }): Pick<RunCheckpoint, "links"> {
  return source.links === true ? { links: true as const } : {};
}

/** The checkpoint member of a task started with pictures of the person's (`NewRun.pictures`). */
function picturesMark(source: { readonly pictures?: readonly string[] }): Pick<RunCheckpoint, "pictures"> {
  return source.pictures === undefined ? {} : { pictures: source.pictures };
}

/** The checkpoint member of a task whose starting turn had the watch's card open (`NewRun.watchCard`). */
function watchMark(request: { readonly watchCard?: true }): Pick<RunCheckpoint, "watchCard"> {
  return request.watchCard === true ? { watchCard: true as const } : {};
}

/** The bar a task starts with, as a checkpoint member: the newest `MOST_KEPT` of the acts the starting run was barred from; none where there are none. */
function barredMark(request: { readonly barred?: readonly string[] | undefined }): Pick<RunCheckpoint, "barred"> {
  return request.barred === undefined || request.barred.length === 0 ? {} : { barred: request.barred.slice(-MOST_KEPT) };
}

/** The `barred` option of a task's run: the acts it is barred from, where there are any. */
function launchBar(checkpoint: RunCheckpoint): Pick<AgentRunOptions<never>, "barred"> {
  const barred = barOfCheckpoint(checkpoint);
  return barred.length === 0 ? {} : { barred };
}

/** Every act a run is barred from, as its checkpoint says it: what it was started with, and what the run it carries on was barred from. Each once. */
function barOfCheckpoint(checkpoint: RunCheckpoint): readonly string[] {
  return [...new Set([...(checkpoint.barred ?? []), ...(checkpoint.run?.barred ?? [])])].slice(-MOST_KEPT);
}

/** The page a new opened browser opens, or none for a blank tab; undefined for any other run. */
function openOf(request: SourcedRun): OpenBrowser | undefined {
  if (request.open === undefined) {
    return undefined;
  }
  return request.open.url === undefined ? {} : { url: request.open.url };
}

/**
 * What a start keeps of the turn that called it. A task a Hub app's call starts is the app's, whichever turn called the tool: its brief is the app's own text,
 * written before the call's answer could be marked as outside words, so it is never the person's own request, reads none of their sensitive facts as them and is
 * given no message of theirs as its start (the apps spec, rule 19). Any other keeps the turn's: whether it is the person's own, with the brief theirs only when
 * nothing from outside was read (the commands spec, rule 85), and the message it answers, read now since the turn may take newer ones before the run keeps a fact.
 */
function startMarks(
  starter: {
    readonly ownersTurn?: () => boolean;
    readonly readOutside?: () => boolean;
    readonly carriesOutside?: () => boolean;
    readonly answering?: () => number | undefined;
  },
  source: WorkSource | undefined,
): { readonly owners: boolean; readonly ownBrief: boolean; readonly startedBy: number | undefined; readonly outside: boolean } {
  // Whether the turn that starts it read outside content or has it in view: the brief is the person's own only when it did not.
  const seen = starter.readOutside?.() === true || starter.carriesOutside?.() === true;
  // What it writes of the task (its title) is data unless the start proves otherwise: a starter that can say it read nothing from outside and has none in view,
  // and a title that is not a Hub app's. A starter that says neither (a routine's, or one added later) proves nothing, so its task's title is marked (fail-closed).
  const outside = !(starter.readOutside?.() === false && starter.carriesOutside?.() === false) || ofHubApp(source);
  if (ofHubApp(source)) {
    return { owners: false, ownBrief: false, startedBy: undefined, outside };
  }
  const owners = starter.ownersTurn?.() === true;
  const ownBrief = owners && !seen;
  return { owners, ownBrief, startedBy: starter.answering?.(), outside };
}

/** Whether a source is a Hub app's call: the one the apps spec keeps apart from the person (rule 19). */
function ofHubApp(source: WorkSource | undefined): boolean {
  return source?.by === "app" && isHubApp(source.app);
}

/**
 * A checkpoint as the run it belongs to reads it. A task a Hub app's call started is the app's and never the person's: none of the marks that make a run theirs
 * (their live turn, their brief, their words, the message their turn answered, the window of their chat it was to read) are read from a record, whenever it was saved,
 * so a task saved before the app's tasks were kept apart cannot carry them past a restart (the apps spec, rule 19).
 */
function ofRun(checkpoint: RunCheckpoint | undefined, run: Run | undefined): RunCheckpoint | undefined {
  if (checkpoint === undefined || !ofHubApp(run?.source)) {
    return checkpoint;
  }
  const { readsSensitive: _persons, ownBrief: _brief, appAsk: _ask, startWords: _words, done: _done, startedBy: _asked, historyTo: _chat, ...app } = checkpoint;
  return app;
}

/** The marks of a task asked for in their Chrome that its checkpoint kept: that it went to your own browser, and that it is held in their Chrome. */
function chromeMarks(checkpoint: RunCheckpoint | undefined): { missedChrome?: true; chromeHeld?: true; chromeHeldAt?: number } {
  if (checkpoint?.place !== "chrome") {
    return {};
  }
  return {
    ...(checkpoint.missedChrome === true ? { missedChrome: true as const } : {}),
    ...(checkpoint.chromeHeld === true ? { chromeHeld: true as const } : {}),
    ...(checkpoint.chromeHeld === true && checkpoint.chromeHeldAt !== undefined ? { chromeHeldAt: checkpoint.chromeHeldAt } : {}),
  };
}

/** The marks of a run its person's own turn started (their brief, and the app decision made at its start) that its checkpoint kept. */
function ownMarksOf(checkpoint: RunCheckpoint | undefined): { readonly ownBrief?: true; readonly appAsk?: true } {
  return {
    ...(checkpoint?.ownBrief === true ? { ownBrief: true as const } : {}),
    ...(checkpoint?.appAsk === true ? { appAsk: true as const } : {}),
  };
}

/** A run that hasn't ended as a restart reads it back: its question, its wait on a device, and its marks as its checkpoint keeps them. */
function liveOf(run: Run, checkpoint: RunCheckpoint | undefined, queued: boolean, now: number): Live {
  return {
    run,
    asked: checkpoint?.asked,
    hostWait: checkpoint?.hostWait,
    asking: false,
    ...(checkpoint?.readsSensitive === true ? { readsSensitive: true as const } : {}),
    ...ownMarksOf(checkpoint),
    ...(checkpoint?.skill === undefined ? {} : { skill: checkpoint.skill }),
    ...(checkpoint?.place === "chrome" ? { place: "chrome" as const, ...(checkpoint.on === undefined ? {} : { on: checkpoint.on }) } : {}),
    ...chromeMarks(checkpoint),
    ...(checkpoint?.startedBy === undefined ? {} : { startedBy: checkpoint.startedBy }),
    ...(queued || checkpoint?.roomWait === true ? { queued: true } : {}),
    ...(checkpoint?.roomWait === true ? { roomWait: true } : {}),
    ...(checkpoint?.handover === true ? { handover: true } : {}),
    ...(checkpoint?.control === true ? { control: true } : {}),
    ...(checkpoint?.control === true && checkpoint.heldBy !== undefined ? { heldBy: checkpoint.heldBy } : {}),
    ...handOverOf(checkpoint, now),
    ...openedOf(checkpoint, now),
  };
}

/**
 * What a restart reads back of an opened browser. A restart ends every view, so one nobody held counts as unwatched from then, if not from
 * before (the commands spec, rule 101).
 */
function openedOf(checkpoint: RunCheckpoint | undefined, now: number): Pick<Live, "open" | "opened" | "idleFrom"> {
  const open = checkpoint?.open;
  if (open === undefined) {
    return {};
  }
  const idle = open.opened === true && checkpoint?.control !== true;
  return { open: true, opened: open.opened === true, idleFrom: idle ? (open.idleFrom ?? now) : undefined };
}

const NO_USAGE: RunUsage = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });

/** The person takes the browser: a hand-over the task asked for ends (it was taken), anything else is a take they began themselves, which no page move ends. */
function takenBy(live: Live, by: string | undefined): void {
  live.control = true;
  live.heldBy = by;
  live.handedOver = live.handover === true || live.handedOver === true;
  if (!live.handedOver) {
    live.handAt = undefined;
  }
  live.handover = false;
}

/** The checkpoint of a run the person holds, with whether the hold is the hand-over the task asked for (a restart must not turn it into a take they began). */
function heldCheckpoint(base: RunCheckpoint, live: Live): RunCheckpoint {
  return {
    ...base,
    control: true,
    ...(live.heldBy === undefined ? {} : { heldBy: live.heldBy }),
    ...(live.handedOver === true ? { handedOver: true as const } : {}),
  };
}

/** The hold a launch finds in the run's checkpoint, onto its live state; a hand-over found standing after a restart is watched from now. */
function restoreHold(live: Live, checkpoint: RunCheckpoint, now: number): void {
  live.handover = checkpoint.handover === true;
  live.control = checkpoint.control === true;
  live.heldBy = checkpoint.control === true ? checkpoint.heldBy : undefined;
  live.handedOver = checkpoint.control === true && checkpoint.handedOver === true;
  live.handAt = restoredHandAt(live, now);
}

/** When a hand-over the task asked for, found standing after a restart (still asked, or taken and held), counts from: its time if it had one, else now. None for a run that asked for none. */
function restoredHandAt(live: Pick<Live, "handover" | "handedOver" | "handAt">, now: number): number | undefined {
  return live.handover === true || live.handedOver === true ? (live.handAt ?? now) : live.handAt;
}

/** What a restart reads back of a hand-over: the hold that is one the task asked for, and the time it counts from. */
function handOverOf(checkpoint: RunCheckpoint | undefined, now: number): Pick<Live, "handedOver" | "handAt"> {
  const handedOver = checkpoint?.control === true && checkpoint.handedOver === true;
  const handAt = restoredHandAt({ handover: checkpoint?.handover === true, handedOver, handAt: undefined }, now);
  return { ...(handedOver ? { handedOver: true } : {}), ...(handAt === undefined ? {} : { handAt }) };
}

/**
 * The line a hand-over says in the chat when the task's own words asked nothing (rule 342): one whole instruction in your Sylo's voice. The site by its
 * host (never a word a page wrote), what it wants, where the person does it, and that the task carries on by itself once they have. A sign-in a Vault
 * request answers is approved on their phone or computer, where the request opens (rule 824); a code the site texted them, or one no inbox held, is typed
 * in the chat, where your Sylo takes it before any run reads it; one only they can finish at the page, and any other step, is done through Take control on the
 * task's card, and handed back. When their own words gave a password, it adds once that your Sylo types none itself.
 */
export function needsYouText(need: HandNeed | undefined, site: string | undefined, wait: SigninWait | undefined, gavePassword = false): string {
  const at = site === undefined ? "This page" : site.replace(/^www\./, "");
  const own = gavePassword ? " I don't type passwords myself." : "";
  if (wait === "texted" || wait === "missing_code") {
    return `${site === undefined ? "The site" : at} sent you a code. Type it here and I'll carry on.${own}`;
  }
  if (wait === "vault") {
    return need === "signin"
      ? `${at} wants you to sign in. Approve it on your phone or computer, and I'll carry on from there.${own}`
      : `${at} needs your OK. Answer it on the card, and I'll carry on from there.${own}`;
  }
  return need === "signin"
    ? `${at} wants you to sign in. Tap Take control on the card, sign in, then hand it back and I'll pick up from there.${own}`
    : `${at} needs you for a moment. Tap Take control on the card, then hand it back and I'll pick up from there.${own}`;
}

/**
 * Whether the person's own words to a task gave a password, as "password hunter22" or "my password is hunter22" do: a word for one, then a word that
 * is no plain English after it ("password reset", "the password field" give none). Cheap and lenient: a wrong yes adds only the line's one true sentence.
 */
export function givesPassword(text: string): boolean {
  return PASSWORD_GIVEN.test(text);
}

/** Whether a task's starting words, when they are the person's own (its brief where their turn kept no words of its own), gave a password. */
function startGavePassword(live: Live, saved: RunCheckpoint): boolean {
  return live.ownBrief === true && givesPassword(saved.startWords ?? saved.brief);
}

const PASSWORD_GIVEN =
  /\b(?:password|passcode|passwd|pwd)\b(?:\s+is\s+|\s*[:=]\s*|\s+)["'`]?(?!(?:a|an|and|at|box|but|field|for|from|here|in|is|it|manager|of|on|or|page|please|reset|so|the|then|to|with|you|your)\b)[^\s"'`]{3,}/iu;

/**
 * What the person reads when a page they were asked to take over has not changed in all the time they had: where it stands, what they have to do, and that the task
 * stops if it stays so. A code is typed in the chat, a Vault request approved on their phone or computer, anything else finished at the page.
 */
export function handoverAgainText(site: string | undefined, wait?: SigninWait): string {
  if (wait === "texted" || wait === "missing_code") {
    return `Still waiting for the code ${site === undefined ? "the site" : site.replace(/^www\./, "")} sent you: type it here, or tell me to stop. If it doesn't come, I'll stop this.`;
  }
  const at = site === undefined ? "the page" : site;
  if (wait === "vault") {
    return `Still waiting on you at ${at}: approve it on your phone or computer, or tell me to stop. If it stays as it is, I'll stop this.`;
  }
  return `Still waiting on you at ${at}: finish it there, or tell me to stop. If it stays as it is, I'll stop this.`;
}

/**
 * The checkpoint a run launches with: one more stall, the question it waited on unless mail answers it or steers it past it (a run cut off
 * mid-step after asking still pauses once that step ends), a hand-over only while that question waits (rule 342), and the person's hold on
 * its browser only while no mail came (rule 343).
 */
/** What a restarted task carries beyond its brief: the person's own browser it was asked to open in (with the name they gave it) and the end fields it has kept. */
function keptPlace(saved: RunCheckpoint): Pick<RunCheckpoint, "place" | "on" | "missedChrome" | "chromeHeld" | "chromeHeldAt" | "finish"> {
  const finish = saved.finish === undefined ? {} : { finish: saved.finish };
  if (saved.place !== "chrome") {
    return finish;
  }
  return {
    place: "chrome",
    ...(saved.on === undefined ? {} : { on: saved.on }),
    ...(saved.missedChrome === true ? { missedChrome: true as const } : {}),
    ...(saved.chromeHeld === true ? { chromeHeld: true as const, ...(saved.chromeHeldAt === undefined ? {} : { chromeHeldAt: saved.chromeHeldAt }) } : {}),
    ...finish,
  };
}

/** The person's hold a launch keeps when no mail answers it: that it is held, by which screen, and whether it is the hand-over the task asked for. */
function keptHold(saved: RunCheckpoint): Pick<RunCheckpoint, "control" | "heldBy" | "handedOver"> {
  if (saved.control !== true) {
    return {};
  }
  return {
    control: true,
    ...(saved.heldBy === undefined ? {} : { heldBy: saved.heldBy }),
    ...(saved.handedOver === true ? { handedOver: true as const } : {}),
  };
}

function launchedCheckpoint(saved: RunCheckpoint, mail: readonly RunMail[]): RunCheckpoint {
  const asked = mail.length === 0 ? saved.asked : undefined;
  return {
    runId: saved.runId,
    brief: saved.brief,
    startedAt: saved.startedAt,
    stalls: saved.stalls + 1,
    ...(asked === undefined ? {} : { asked }),
    ...(saved.boxMs === undefined ? {} : { boxMs: saved.boxMs }),
    ...(saved.historyTo === undefined ? {} : { historyTo: saved.historyTo }),
    ...(saved.readsSensitive === true ? { readsSensitive: true as const } : {}),
    ...(saved.ownBrief === true ? { ownBrief: true as const } : {}),
    ...(saved.appAsk === true ? { appAsk: true as const } : {}),
    ...(saved.startWords === undefined ? {} : { startWords: saved.startWords }),
    ...(saved.done === undefined ? {} : { done: saved.done }),
    ...(saved.skill === undefined ? {} : { skill: saved.skill }),
    ...barredMark(saved),
    ...watchMark(saved),
    ...linksMark(saved),
    ...picturesMark(saved),
    ...keptPlace(saved),
    ...(saved.startedBy === undefined ? {} : { startedBy: saved.startedBy }),
    ...(asked !== undefined && saved.handover === true ? { handover: true } : {}),
    ...(mail.length === 0 ? keptHold(saved) : {}),
    ...(saved.run === undefined ? {} : { run: saved.run }),
  };
}

/** How long after a line of a run's end could not be committed the run's end tries again. */
const REPLY_RETRY_MS = 10_000;

/**
 * The id a task's reply is committed under: the run's own, so any path that says it twice lands on one message (the store keeps one per id). A reply longer
 * than a message goes on under `reply-<id>-2` and so on (`replyParts`), each committed after the one before it.
 */
export function replyId(runId: string, part = 1): string {
  return part === 1 ? `reply-${runId}` : `reply-${runId}-${part}`;
}

/**
 * What a run's end says in its chat, in order (`#settle`): its notice, or else its closing line; then, for a task that reports to the conversation (rule 82), its
 * reply, the words it wrote with no command, as the rest of the reply that started it. A task that failed having written nothing and said no notice of its own is
 * told by `toldLine`. Each is committed under its own id. None when the end says nothing.
 */
function linesOf(run: Run, end: RunEnd, language: string | undefined): readonly EndLine[] {
  const reply = replyOf(run, end, language);
  const line = lineOf(run, end, language);
  return [...(line === undefined ? [] : [line]), ...reply];
}

/** One message a run's end says: the id it is committed under and its words, and whether it is the run's reply. */
interface EndLine {
  readonly id: string;
  readonly text: string;
  readonly reply?: true;
}

/**
 * A task's reply, whole: one message when it fits, else its parts in order (`replyParts`), the first under `reply-<id>` and the rest under
 * `reply-<id>-2` and on. None when the end tells no reply.
 */
function replyOf(run: Run, end: RunEnd, language: string | undefined): readonly EndLine[] {
  const { report } = end;
  const ending = endingOf(end.result);
  if (report === undefined || !reportTold(end, ending)) {
    return [];
  }
  const parts =
    report.text.trim() === ""
      ? [toldLine(run.title, ending, report, language)]
      : replyParts(report.text, noticeWordsFor(language)?.tooLong ?? REPLY_TOO_LONG_TEXT);
  return parts.map((text, index) => ({ id: index === 0 ? replyId(run.runId) : replyId(run.runId, index + 1), text, reply: true as const }));
}

/**
 * The one line a run's end says before the rest of it (`#settle`): its notice, or else its closing line, under the id its end chose. None when it says nothing.
 */
function lineOf(run: Run, end: RunEnd, language: string | undefined): EndLine | undefined {
  const words = noticeWordsFor(language);
  if (end.notice !== undefined && end.noticeId !== undefined) {
    return { id: end.noticeId, text: end.wrote === true ? (words?.writtenUp ?? WRITTEN_UP_TEXT) : (words?.run ?? RUN_NOTICES)[end.notice](run.title) };
  }
  return end.closing === undefined ? undefined : { id: end.closing.id, text: (words?.closing ?? CLOSING_LINES)[end.closing.cause](run.title) };
}

/** Why a run ended, as its `run_end` says it, when it says (the client protocol, rule 507). */
function reasonOf(end: RunEnd): { readonly reason?: RunEndReason } {
  return end.reason === undefined ? {} : { reason: end.reason };
}

/**
 * Why a run ended, as its live `run_end` says it: its own reason (rule 507), else the account's limit its notice says stopped it, so the task's card says what the chat says
 * (capability `run_end_limit`; the lowering takes it off for a connection without it).
 */
function endReasonOf(end: RunEnd): { readonly reason?: NonNullable<RunEndFrame["reason"]> } {
  if (end.reason !== undefined) {
    return { reason: end.reason };
  }
  return end.notice === "sparks_out" || end.notice === "day_limit" ? { reason: end.notice } : {};
}

/** A run ended from outside its agent: stopped while it waited, or given up. */
function resultOf(checkpoint: RunCheckpoint | undefined, outcome: "stopped" | "failed", failure?: RunFailure): AgentRunResult {
  const run = checkpoint?.run;
  return {
    outcome,
    steps: run?.steps ?? 0,
    toolCalls: run?.toolCalls ?? 0,
    messages: run?.committed ?? 0,
    answered: false,
    usage: run?.usage ?? NO_USAGE,
    ...(outcome === "failed" && failure !== undefined ? { failure } : {}),
  };
}

/** How a run ended for the person: stopped by them, done once it sent its findings, or failed. */
function endingOf(result: AgentRunResult): RunEndFrame["outcome"] {
  if (result.outcome === "stopped") {
    return "stopped";
  }
  return result.answered ? "done" : "failed";
}

/** The site a notice may name: a plain host name, as the browser's own address gives it; never a word a page wrote. */
function hostWord(site: string | undefined): string | undefined {
  return site !== undefined && /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i.test(site) ? site : undefined;
}

/** The line a run the watch stopped leaves: it waited on the person for a step only they could take, stood still, or stood on a check. */
function stuckNotice(why: Stuck | "waited"): Notice {
  if (why === "waited") {
    return "no_answer";
  }
  return why === "stalled" ? "stalled" : "stuck";
}

/** Whether a run waits on the person now: a card, a hand-over, a sign-in or their hands. */
function waitsOnPerson(live: Live, checkpoint: RunCheckpoint | undefined): boolean {
  return live.handover === true || live.control === true || live.asked?.card !== undefined || checkpoint?.handover === true || checkpoint?.control === true;
}

/**
 * What a run's close goes on with. A stop (`#stopNow`) or the watch's stop (`#stuckStop`) that came after the agent had returned, while the close waited for
 * the runs' lock, was told the task stopped: a yield or a pause then ends as if stopped in its step, never going on to the next slice, waiting again or staying
 * handed over.
 */
function closedAs(running: Running, returned: AgentRunResult): AgentRunResult {
  const late = (running.stopped === true || running.stuck !== undefined) && (returned.outcome === "yielded" || returned.outcome === "paused");
  return late ? { ...returned, outcome: "stopped" } : returned;
}

/**
 * How a run the agent returned from ends: stopped if the person stopped it; failed, saying it couldn't get past a page, if the watch did and
 * it hadn't answered; else as it returned.
 */
function endedBy(
  running: Running,
  result: AgentRunResult,
  dayLimited: boolean,
  weekLimited: boolean,
  quiet: boolean,
  checkIn: boolean,
): { ended: AgentRunResult; notice: Notice | undefined; stop?: StopCause } {
  if (running.stopped === true) {
    return { ended: { ...result, outcome: "stopped" }, notice: undefined, ...(running.stopCause === undefined ? {} : { stop: running.stopCause }) };
  }
  if (running.stuck !== undefined && !result.answered) {
    return { ended: { ...result, outcome: "failed", failure: `stuck:${running.stuck}` }, notice: stuckNotice(running.stuck) };
  }
  // A quiet run that finished having said nothing chose to (rule 212): saying nothing was its answer, so it ends done, with no line to notify by.
  if (quiet && result.outcome === "done" && !result.answered) {
    return { ended: { ...result, answered: true }, notice: undefined };
  }
  // The check-in that fails (a provider down, a mail account that will not answer) says nothing in the chat: it is not a routine the person made.
  return { ended: result, notice: checkIn ? undefined : noticeFor(result, dayLimited, weekLimited) };
}

/** What a quiet run's model is told with its task (rule 212); nothing for any other run. */
function quietNote(quiet: boolean): string | undefined {
  return quiet ? QUIET_RUN_NOTE : undefined;
}

/** A quiet run's reply that says nothing (".", "Nothing to say") is no message, as a silent turn's is (the client protocol, rule 128). */
function quietReplies(quiet: boolean, checkIn: boolean, keeps: boolean): { readonly dropsNonReplies?: () => boolean; readonly holdsReplies?: () => boolean } {
  if (!quiet) {
    return {};
  }
  if (keeps) {
    return checkIn ? { holdsReplies: () => true } : {};
  }
  return checkIn ? { dropsNonReplies: () => true, holdsReplies: () => true } : { dropsNonReplies: () => true };
}

/** A run that ended without its findings says so in one line, unless the person stopped it. */
function noticeFor(result: AgentRunResult, dayLimited: boolean, weekLimited: boolean): Notice | undefined {
  if (result.outcome === "stopped" || result.answered) {
    return undefined;
  }
  const limit = limitNotice(result, dayLimited, weekLimited);
  if (limit !== undefined) {
    return limit;
  }
  if (result.outcome === "failed" && result.problem !== undefined) {
    return `model_${result.problem}`;
  }
  return result.outcome === "step_cap" || result.outcome === "cost_ceiling" ? "out_of_room" : "lost_thread";
}

/**
 * Mail as the run's model reads it: the person's own words as they wrote them, an approval card's outcome exactly as the commands spec writes
 * it, as a command's result, and what the conversation passed on, marked as that.
 */
function asInput(mail: RunMail, reactions: readonly SetReaction[] = []): RunInput {
  if (mail.from === "outcome") {
    return { seq: mail.id, text: mail.text, at: mail.at, kind: "outcome" };
  }
  const text = mail.from === "relay" ? `From your conversation with them: ${mail.text}` : mail.text;
  const theirs = mail.from === "person" ? reactions.find((reaction) => reaction.from === "person" && reaction.seq === mail.seq) : undefined;
  return { seq: mail.id, text: theirs === undefined ? text : `${text}\n\n${ownReactionNote(theirs.emoji)}`, at: mail.at };
}

/** What a working task reads, and its steps show, when a second start of its message brings photos. */
const PHOTOS_GIVEN = "Photos for this task.";

/** The message that shows a task the photos it was given, after its `chat`; one a steer brought is in the run's own saved messages already. */
function givenPictures(saved: RunCheckpoint, chat: readonly Message[]): Message[] {
  return handedPictures(saved.pictures, [...chat, ...(saved.run?.messages ?? [])], saved.startedAt);
}

/** `input` with the photos its mail brings, each named by its id for the commands that take one. */
function withPhotos(input: RunInput, photos: readonly string[] | undefined): RunInput {
  return photos === undefined ? input : { ...input, text: `${input.text}\n\n${photoIds(photos)}`, pictures: photos };
}

/**
 * A lab page job's instructions name the page it owns, on every launch: the line is the task's alone and is not in its brief, which the person reads. It never makes a page of a
 * picture: a picture asked for alone is shown as the picture, and a page written for it beside it is one nobody asked for.
 */
function pageLine(page: string | undefined): string | undefined {
  return page === undefined
    ? undefined
    : `Your page is #${page}: write the page they asked for there with sylo doc write --doc ${page}; a picture or a clip alone is no page.`;
}

/** A run's `run_start` as the sync tells it: with the progress and brief it has by now, for a connection that takes them. */
function startFrame(run: Run, modern: boolean): RunStartFrame {
  return {
    type: "run_start",
    runId: run.runId,
    title: run.title,
    at: run.startedAt,
    ...(run.thread === undefined ? {} : { thread: run.thread }),
    ...(modern && run.progress !== undefined ? { progress: run.progress } : {}),
    ...(modern && run.brief !== undefined ? { brief: run.brief } : {}),
    ...(modern && run.external === "import" ? { kind: run.external } : {}),
    ...(modern && run.browser === true ? { kind: "browser" as const } : {}),
    ...(modern && run.parentRunId !== undefined ? { parent: run.parentRunId } : {}),
    ...(run.emoji === undefined ? {} : { emoji: run.emoji }),
    ...(run.source === undefined ? {} : { source: run.source }),
    ...startedIn(run),
  };
}

/** What a `run_start` names of where the run began: the turn, the message that opened its reply and, for a page job, its page. */
function startedIn(run: Run): Pick<RunStartFrame, "turn" | "opener" | "page"> {
  return {
    ...(run.turn === undefined ? {} : { turn: run.turn }),
    ...(run.opener === undefined ? {} : { opener: run.opener }),
    ...(run.page === undefined ? {} : { page: run.page }),
  };
}

/** What the record of an ended browser task adds (rules 637 and 638): that it browsed, and the sites its page reached; nothing for any other run. */
function browsedMembers(run: Run, visited: readonly string[] | undefined): Pick<Run, "browsed" | "sites"> {
  return {
    ...(run.browser === true ? { browsed: true as const } : {}),
    ...(visited === undefined || visited.length === 0 ? {} : { sites: visited }),
  };
}

/** The site a browser task's updates name while its page has one (the client protocol, rule 504): a host name, or nothing. */
function siteOf(live: { readonly site?: string | undefined }): { readonly site?: string } {
  return live.site !== undefined && isSiteName(live.site) ? { site: live.site } : {};
}

/** What a browser task's updates say of the site it's on. */
export function siteLabel(host: string): string {
  return fitLabel(`On ${host}`, MAX_STEP_LABEL);
}

function stepFrame(runId: string, step: RunStep): RunStepFrame {
  return {
    type: "run_step",
    runId,
    stepId: step.stepId,
    state: step.state,
    label: step.label,
    at: step.at,
    ...(step.kind === undefined ? {} : { kind: step.kind }),
    ...(step.site === undefined ? {} : { site: step.site }),
    ...(step.detail === undefined ? {} : { detail: step.detail }),
    ...(step.words === undefined ? {} : { words: step.words }),
    ...(step.call === undefined ? {} : { call: step.call }),
    ...(step.result === undefined ? {} : { result: step.result }),
  };
}

/** A helper's end keeps its one line, and so does a browser task's. */
function keepsSummary(run: Run): boolean {
  return isHelper(run) || run.browser === true;
}

/** Whether a run is a helper your Sylo started in the background: no import, and no browser task, whose frames stay as they were. */
function isHelper(run: Run): boolean {
  return run.browser !== true && run.external === undefined;
}

/** What a helper waiting on the person asks, word for word and cut at what a frame holds (rule 633); nothing for a card or another run. */
function questionMember(live: Live): { readonly question?: string } {
  // A question that went to the conversation is the task's words to your Sylo, never shown to the person as the task's own (rule 221).
  const text = live.asked?.card === undefined ? live.asked?.text : undefined;
  return text === undefined || text === "" || !isHelper(live.run) ? {} : { question: Array.from(washedLine(text)).slice(0, MAX_QUESTION).join("") };
}

/** The Sparks a helper last said it had used (rule 634), when it has used any. */
function sparksMember(live: Live): { readonly sparks?: number } {
  return live.sparks === undefined || live.sparks <= 0 || !isHelper(live.run) ? {} : { sparks: live.sparks };
}

/** What a helper's end adds (rules 633 and 634): one line of what it found once it finished, and the Sparks it used. Nothing for any other run. */
function foundMembers(
  run: Run,
  end: RunEnd,
  outcome: RunEndFrame["outcome"],
  sparks: number | undefined,
): { readonly summary?: string; readonly debrief?: string; readonly sparks?: number } {
  if (run.browser === true) {
    // a browser task keeps its one line of what it found and nothing else of a helper's (no sparks); one that failed keeps the first sentence of
    // what it told the person of it (its notice), which a device that never loaded the chat's words can't read: a row read back after a restart says it as it did
    if (outcome === "failed" && end.notice !== undefined) {
      return summaryMember(noticeSummary(end.notice, run.title));
    }
    return outcome === "done" ? { ...summaryMember(end.summary), ...debriefMember(end.debrief) } : {};
  }
  if (!isHelper(run)) {
    return {};
  }
  return {
    ...(outcome === "done" && end.summary !== undefined ? { summary: end.summary } : {}),
    ...(outcome === "done" ? debriefMember(end.debrief) : {}),
    ...(sparks !== undefined && sparks > 0 ? { sparks } : {}),
  };
}

/** The host's judge of two acts, called as the work of the task `runId` when the host says how (`RunsHost.inRun`), so what it books is the task's. */
function sameActOf(host: Pick<RunsHost<unknown>, "sameAct" | "inRun">, runId: string): SameAct | undefined {
  const judge = host.sameAct;
  if (judge === undefined || host.inRun === undefined) {
    return judge;
  }
  const inRun = host.inRun.bind(host);
  return (first, second, signal) => inRun(runId, () => judge(first, second, signal));
}

/**
 * What a task's cost is, in Sparks: the one function every frame and its record go through. Where the host keeps a row it is the task's row (`RunsHost.spentOn`), everything booked
 * for it, so the live `run_update`, the end's `run_end`, `run_detail` and the record are one number; a task nothing was booked for costs nothing. Where the host keeps no row it is the cost of the task's own model calls and fees, as ever. None when the host has no Sparks.
 */
export function costOf(host: Pick<RunsHost<unknown>, "sparksOf" | "spentOn">, runId: string, modelUsd: number): number | undefined {
  if (host.sparksOf === undefined) {
    return undefined;
  }
  return host.sparksOf(host.spentOn !== undefined ? (host.spentOn(runId) ?? 0) : modelUsd);
}

/**
 * What a task took, kept with its ended run (client protocol, rule 322, capability `task_record`): counts alone, made here and nowhere else from the result the
 * account's `run.end` line is made from (`logRun`), so the two cannot disagree. Nothing for a run that made no model call (an import, a phone call), and nothing that
 * `taskRecordSchema` would refuse. Its `sparks` are `costOf` the task, everything booked for it; the `run.end` line keeps the cost of the model calls alone.
 */
export function recordMember(result: AgentRunResult, steps: readonly RunStep[], sparks: number | undefined): { readonly record?: TaskRecord } {
  const made = taskRecordSchema.safeParse({
    calls: result.steps,
    steps: steps.filter((step) => step.kind !== "steer" && step.kind !== "told" && step.kind !== "wrote").length,
    input: result.usage.input,
    cached: result.usage.cacheRead,
    output: result.usage.output,
    sparks: sparks ?? 0,
  });
  return made.success ? { record: made.data } : {};
}

/** The first sentence of a notice with the title in it: the sentence ends where the notice's own words end, not at a full stop inside the title. */
function noticeSummary(notice: Notice, title: string): string | undefined {
  const mark = "\u0001";
  const first = RUN_NOTICES[notice](mark).split(/(?<=[.!?])\s/u)[0] ?? "";
  return capSummary(oneLine(first.replace(mark, title)));
}

function summaryMember(summary: string | undefined): { readonly summary?: string } {
  return summary === undefined ? {} : { summary };
}

/** What a done task's end keeps of what it found: the head written for it, else the first sentence of the first message it wrote (rule 634). */
function foundHead(head: Head | undefined, reply: string | undefined): { readonly summary?: string; readonly debrief?: string } {
  const summary = head?.line ?? (reply === undefined ? undefined : summaryOf(reply));
  return { ...(summary === undefined ? {} : { summary }), ...(head?.debrief === undefined ? {} : { debrief: head.debrief }) };
}

function debriefMember(debrief: string | undefined): { readonly debrief?: string } {
  return debrief === undefined ? {} : { debrief };
}

/** The first sentence of what a helper found, whole and in one line (rule 634: a server never cuts a summary); nothing for words with none. */
export function summaryOf(text: string): string | undefined {
  // a laid-out block (`sylo-ui`) is read as its plain words, as every screen reads it: its fence is never the line
  const line =
    uiMessagePlainText(text)
      .split("\n")
      .map((each) => oneLine(each).replace(/^[#>*\-\s]+/u, ""))
      .find((each) => each !== "") ?? "";
  return capSummary(line.split(/(?<=[.!?])\s/u)[0] ?? "");
}

/**
 * A summary line as the frames carry it: the words alone, never cut (rule 634). One over the protocol's bound is left out, as the frames leave it, because the
 * codec refuses it and a checkpoint that held it could not be read back; nothing for an empty one.
 */
function capSummary(line: string): string | undefined {
  const washed = washedLine(line);
  return washed === "" || Array.from(washed).length > MAX_RUN_SUMMARY ? undefined : washed;
}

/**
 * A run starts the step `label`: the steps it held with the one running closed done, and the new one last; the steps that changed, in order.
 * The step it is already on, by the same label, changes nothing.
 */
function advance(
  before: readonly RunStep[],
  label: string,
  at: number,
  words?: Pick<StepWords, "kind" | "site" | "detail" | "call">,
): { readonly steps: RunStep[]; readonly changed: RunStep[] } {
  // A steer or told line written while the step ran may follow it: that step is still the one running.
  const running = before.findLast((step) => !isWords(step) && !isMoment(step));
  if (running?.state === "running" && running.label === label) {
    return { steps: [...before], changed: [] };
  }
  const changed: RunStep[] = [];
  const steps = before.map((step): RunStep => {
    if (step.state !== "running") {
      return step;
    }
    const done: RunStep = { ...step, state: "done", at };
    changed.push(done);
    return done;
  });
  const started: RunStep = {
    stepId: nextStepId(before),
    state: "running",
    label,
    at,
    ...(words === undefined ? {} : { kind: words.kind }),
    ...(words?.site === undefined ? {} : { site: words.site }),
    ...(words?.detail === undefined ? {} : { detail: words.detail }),
    ...(words?.call === undefined ? {} : { call: words.call }),
  };
  return { steps: [...steps, started], changed: [...changed, started] };
}

/** The id of a run's next step: one past the highest held, so a step the cap dropped is never named again. A moment's id begins with `m`. */
function nextStepId(steps: readonly RunStep[], prefix: "s" | "m" | "w" = "s"): string {
  const highest = steps.reduce((most, step) => Math.max(most, Number(step.stepId.slice(1)) || 0), 0);
  return `${prefix}${highest + 1}`;
}

/** Whether `step` is words rather than something the run did: what reached it (`steer`, `told`) or a message it wrote (`wrote`, rule 849). */
function isWords(step: RunStep): boolean {
  return step.kind === "steer" || step.kind === "told" || step.kind === "wrote";
}

/** The step the run shows the person it is on now, as `advance` finds it: never words that reached it or a moment of a browser task. */
function runningStep(run: Run): RunStep | undefined {
  const last = (run.steps ?? []).findLast((step) => !isWords(step) && !isMoment(step));
  return last?.state === "running" ? last : undefined;
}

/** Whether `step` is a moment of a browser task, written beside the step it works on (`#moment`): never the step that is running. */
function isMoment(step: RunStep): boolean {
  return /^m\d+$/.test(step.stepId);
}

/** What a waiting run waits for when it is not the person's words, for the list of tasks going: a question of theirs is words, so it has none. */
function waitsForOf(live: Live): { readonly waitsFor: "tap" | "mac" | "you" } | Record<string, never> {
  if (live.run.status !== "waiting" || live.queued === true) {
    return {};
  }
  if (live.asked !== undefined) {
    return live.asked.card === undefined ? {} : { waitsFor: "tap" };
  }
  if (live.asking) {
    return { waitsFor: "tap" };
  }
  return live.hostWait === undefined ? {} : { waitsFor: "mac" };
}

/**
 * What a ledger adds to a task in the prompt: when it started and, only if the brief is the person's own, the brief. A task that read or carried
 * outside content keeps to its title there, so words from outside never reach the conversation's prompt through it.
 */
function ledgerOf(live: Live): { readonly startedAt: number; readonly brief?: string } {
  const brief = live.ownBrief === true ? live.run.brief : undefined;
  return { startedAt: live.run.startedAt, ...(brief === undefined ? {} : { brief }) };
}

/** What the run last did, for the list of tasks going: its newest step that is not words that reached it. */
function lastStep(run: Run): { readonly step: string } | Record<string, never> {
  const step = run.steps?.findLast((each) => !isWords(each) && !isMoment(each));
  return step === undefined ? {} : { step: step.label };
}

/** What a browser task says as it starts, when it says anything: that it waits for the browser, or that an opened one is opening. */
function startLabel(queued: boolean, opening: boolean): string | undefined {
  if (queued) {
    return WAITING_FOR_BROWSER_LABEL;
  }
  return opening ? OPENING_LABEL : undefined;
}

/** The words of a browser task's step when a refused page made its command go on in their Chrome (the commands spec, rule 140). */
const WENT_ON_LABEL = "Went on in your Chrome";
const CHROME_MISS_LABELS: Readonly<Record<ChromeMiss, string>> = Object.freeze({
  not_connected: "Your Chrome isn't connected",
  several: "Several of your browsers are on, none chosen",
  other_browser: "Your other browser is busy",
});

/** The words of a browser task's step for a page it reached: the same the app words a site it saw. */
function openedLabel(site: string): string {
  return `Opened ${site}`;
}

/** The words of a browser task's hand-over ask, as the app words the one it saw: an opened browser or a task asking for the person's hands, and where. */
function askedLabel(live: Live): string {
  const where = siteOf(live).site === undefined ? "" : ` on ${live.site}`;
  return `${live.open === true ? "Opened your browser" : "Asked you to take control"}${where}`;
}

/** `value` in the run's side thread, if it has one. */
function inThread<T extends object>(run: Run, value: T): T & { readonly thread?: string } {
  return run.thread === undefined ? value : { ...value, thread: run.thread };
}

/**
 * A run that hasn't ended as a peek shows it: the question it waits on, the step it shows the person it is on and how far along it says it is, and whether
 * it waits for the browser or is a browser opened for the person.
 */
function liveView(live: Live, steps: number, slots: number, site?: string): RunView {
  const shown = view(live.run, steps, live.asked?.card === undefined ? live.asked?.text : undefined);
  const now = runningStep(live.run)?.label;
  return {
    ...shown,
    ...(now === undefined ? {} : { now }),
    // An external run opens at 0 and a call's seldom moves it, so 0 is no percent, as the sync reads it.
    ...(live.run.progress === undefined || live.run.progress <= 0 ? {} : { progress: live.run.progress }),
    ...(site === undefined ? {} : { site }),
    ...(live.queued === true ? { queued: true as const, slots, ...(live.roomWait === true ? { waitsForRoom: true as const } : {}) } : {}),
    ...(live.open === true ? { open: true as const } : {}),
    ...browserOf(live),
  };
}

/**
 * The site a task going works on, as an origin (`RunView.site`): where its brief starts it or the first https address the brief names, else the site its page
 * is on now. Read from the whole brief the checkpoint holds, which the run's own shortened brief may have cut.
 */
function workSite(brief: string | undefined, onNow: string | undefined): string | undefined {
  return (brief === undefined ? undefined : briefSite(brief)) ?? (onNow !== undefined && isSiteName(onNow) ? pageOrigin(`https://${onNow}`) : undefined);
}

/** What a `--long` start tells the model: a device was asked for the task's own key, or none could be. */
function awayOf(asked: boolean): "asked" | "alone" {
  return asked ? "asked" : "alone";
}

function view(run: Run, steps: number | undefined, question: string | undefined): RunView {
  return {
    id: run.runId,
    title: run.title,
    status: run.status,
    startedAt: run.startedAt,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    ...(steps === undefined ? {} : { steps }),
    ...(question === undefined ? {} : { question }),
  };
}

/** A steer for a task of another chat: its answers go there, so nothing was passed on. */
function elsewhereSteer(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "That task runs for another chat, so its answers go there. Start one for this chat, cancel that one, or answer it in that chat.",
  });
}

const ALL_CHATS = Symbol("all chats");

/** A task of another chat as the prompt's list gets it: that it exists, and nothing it says. */
const ELSEWHERE_TASK: PromptTask = Object.freeze({ id: "", title: "", waiting: false, elsewhere: true });

function notFound(): CommandError {
  return new CommandError({ code: "not_found", message: "No task has that id.", hint: "sylo task peek lists the tasks going." });
}

/** A run whose end is written and whose line is being said (`Runs.#settling`): how it ended, when, and the first words of what it says in its chat. */
interface Settled {
  readonly outcome: RunEndFrame["outcome"];
  readonly endedAt: number;
  readonly said?: string;
}

/** How a run that is settling ended, from the end it wrote and the lines it says: its reply's first words, else its notice's or closing line's. */
function settledOf(_run: Run, end: RunEnd, lines: readonly EndLine[], at: number): Settled {
  const reply = lines.find((line) => line.reply === true) ?? lines[0];
  const said = reply === undefined ? undefined : firstWords(reply.text);
  return { outcome: endingOf(end.result), endedAt: at, ...(said === undefined ? {} : { said }) };
}

/** The names of the acts a run carried out (`AgentRunResult.acts`), each once in the order first made: `<namespace> <action>`, none of the words they were made with. */
function actionsOf(acts: readonly string[] | undefined): readonly string[] {
  return [...new Set((acts ?? []).flatMap((each) => decodeAct(each)?.action ?? []))];
}

/** The first line of what a task said, on one line and cut to `MAX_SAID`: what an answer about the ended task repeats. Undefined for nothing to say. */
function firstWords(text: string): string | undefined {
  const line = text
    .split(/\r\n?|\n/u)
    .map(oneLine)
    .find((each) => each !== "");
  return line === undefined ? undefined : cutWords(line, MAX_SAID);
}

/** Whether a run's status is an end, and which. */
function endedStatus(status: Run["status"]): RunEndFrame["outcome"] | undefined {
  return status === "done" || status === "failed" || status === "stopped" ? status : undefined;
}

/** A run that is settling as every reader of the turn's sees it: ended as it is ending, with what it said. */
function settledView(run: Run, settled: Settled): RunView {
  return { ...view({ ...run, status: settled.outcome, endedAt: settled.endedAt }, undefined, undefined), ...saidOf(settled.said) };
}

function saidOf(said: string | undefined): { readonly said?: string } {
  return said === undefined ? {} : { said };
}

/**
 * The refusal of words passed on to a task that has ended, or whose end is being said (the commands spec, rule 82): how it ended and, for a task of this chat,
 * the first words of its reply, which is already in the chat. Nothing reached it, so the turn must not tell the person it switched; new details are a new task.
 */
/** The most of a task's reply the refusal of a steer or answer to it quotes, in its hint: an error's hint holds at most 500 characters on one line. */
const ENDED_SAID_MOST = 300;

/**
 * The refusal of words for a task that has ended: a short message, and its reply, on one line and cut to fit, in the hint. A reply quoted in the message
 * (200 characters at most, no line break) broke the error format, so the model read `internal_error` for a plain "it had ended" (the local bench, 2026-11-23).
 */
export function endedRefusal(outcome: RunEndFrame["outcome"] | undefined, said: string | undefined): CommandError {
  const how = outcome === undefined ? "" : ` (${ENDED_WORDS[outcome]})`;
  const line = said === undefined ? "" : oneLine(said);
  const quoted = Array.from(line).length > ENDED_SAID_MOST ? `${Array.from(line).slice(0, ENDED_SAID_MOST).join("").trimEnd()}…` : line;
  return new CommandError({
    code: "task_ended",
    message: `That task already ended${how}. Nothing was passed on.`,
    hint: `${quoted === "" ? "" : `Its reply is in the chat: "${quoted}". `}To change it, start a new task with the new details.`,
  });
}

/** Whether work came from the person in the chat (`{ app: "chat", by: "person" }`), the one start `Runs.#startedBefore` holds and the one task it holds it for. */
function personInChat(source: WorkSource | undefined): boolean {
  return source?.app === "chat" && source.by === "person";
}

/** The kind a run's calls name to the model layer (`CallKind`): a browser task's `browser`, any other's `task`. */
function runCallKind(browser: boolean): CallKind {
  return browser ? "browser" : "task";
}

/**
 * Whether a run is a hard task, for the deeper thinking a mode may give one (`RunsOptions.hardThinking`): a task the person's own chat message started, which
 * the conversation handed on as work too long for its own turn (research to do, files to go through, a plan to work out). Never a browser task (its steps are
 * many and small, at the browser's own level), a chat turn moved to the background (it goes on as the turn it was), work the host does itself, or a task a
 * routine, a Hub app, a greeting or your Sylo's own work started. Every input is fixed for the run's life, so a run thinks alike at every step. No model call
 * decides it.
 */
export function hardTask(run: Pick<Run, "source" | "external" | "browser">): boolean {
  return personInChat(run.source) && run.external === undefined && run.browser !== true;
}

/** A question that goes to the person in words, with the answers it offers listed under it, in no language of its own. */
function withOptions(question: string, options: readonly string[] | undefined): string {
  const text = question.trim();
  return options === undefined || text === "" ? question : [text, ...options.map((option) => `- ${option}`)].join("\n");
}

/** Whether every answer is a button: one line of at most `MAX_BUTTON` code points once cleaned, as `withButtons` cleans it. */
function fitsButtons(options: readonly string[]): boolean {
  return options.every((option) => {
    const label = buttonLabel(option);
    return label !== "" && Array.from(label).length <= MAX_BUTTON;
  });
}

function buttonLabel(option: string): string {
  return option
    .replace(/["\\`]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The most code points of a button's words in a task's question: what a tap sends is its label, so it stays a short line. */
const MAX_BUTTON = 80;

/**
 * A question with the answers it offers as one row of buttons under its words, in the same message (`chipsText`; a tap on one sends its label). A label is cleaned to a
 * line that cannot end its string; when any answer cannot be a button the question lists them as bullet lines, so none is ever left out.
 */
function withButtons(question: string, options: readonly string[] | undefined): string {
  const text = question.trim();
  const labels: string[] = [];
  for (const option of options ?? []) {
    const label = buttonLabel(option);
    if (label === "" || Array.from(label).length > MAX_BUTTON) {
      return withOptions(question, options);
    }
    if (!labels.some((each) => each.toLowerCase() === label.toLowerCase())) {
      labels.push(label);
    }
  }
  return text === "" || labels.length === 0 ? withOptions(question, options) : `${text}\n\n${chipsText(labels.map((label) => ({ kind: "reply", label })))}`;
}

/**
 * A run's title for the label: its words alone. Cleaning is presentation and never a reason a run fails, so a title the wash leaves nothing of (a routine the
 * person named with a picture) is shown as written on one line, and one with nothing at all as the neutral `Task`.
 */
function runTitle(raw: string): string {
  const line = oneLine(raw);
  const washed = plainTitle(line);
  const shown = washed === "" ? line : washed;
  return shown === "" ? NEUTRAL_TITLE : Array.from(shown).slice(0, MAX_TITLE).join("");
}

/**
 * A label a screen draws, as the words alone (`plainTitle`: no emoji, Markdown mark or stray symbol), on one line. Never a reason a run fails: when nothing of
 * it is a word it stays as written.
 */
export function washedLine(text: string): string {
  const line = oneLine(text);
  return plainTitle(line) || line;
}

/** A message kept whole for a step (rule 849): its paragraphs and tabs stay, any other control character and mark that shows nothing go, and it is closed with `…` when cut at `max` (the frame counts UTF-16 units). */
function cutWords(text: string, max: number): string {
  const clean = text
    .replace(HIDDEN_CHARS, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, " ")
    .toWellFormed()
    .trim();
  if (clean.length <= max) {
    return clean;
  }
  const room = clean.slice(0, max - 1);
  const whole = /[\uD800-\uDBFF]$/u.test(room) ? room.slice(0, -1) : room;
  return `${whole.trimEnd()}…`;
}

function oneLine(text: string): string {
  return text
    .replace(HIDDEN_CHARS, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

// Marks that draw nothing and can reorder or hide what is around them, as the person's name is held to (`HIDDEN`), here in every place.
const HIDDEN_CHARS = /(?![\u200C\u200D])\p{Cf}|\p{Zl}|\p{Zp}/gu;

/** The emoji a start frame may carry: one the wire takes, else none. */
function emojiOf(emoji: string | undefined): { readonly emoji?: string } {
  return emoji === undefined || !isTaskEmoji(emoji) ? {} : { emoji };
}

/** A run's brief for the person's screens: its lines kept, but for control characters and the marks above. */
function briefOf(text: string): string {
  return Array.from(
    text
      .replace(HIDDEN_CHARS, "")
      .replace(/[^\P{Cc}\n\t]/gu, "")
      .trim(),
  )
    .slice(0, MAX_BRIEF)
    .join("");
}

/** pi's messages of a run as it last saved them, for its trace; none before it first saved. */
function messagesOf(checkpoint: RunCheckpoint | undefined): readonly Message[] {
  return checkpoint?.run?.messages ?? [];
}

/** What `call` gives within `ms`, or undefined after it: the call is told to stop then, and nothing it gives later is read. */
async function withDeadline<T>(call: (signal: AbortSignal) => Promise<T | undefined>, ms: number): Promise<T | undefined> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      stop.abort();
    }, ms);
  });
  try {
    return await Promise.race([call(stop.signal).catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A start without its browser when `plain`: the same task, with no place to work in. */
function plainWhen(plain: boolean, request: SourcedRun): SourcedRun {
  if (!plain) {
    return request;
  }
  const { browser: _browser, place: _place, on: _on, ...rest } = request;
  return rest;
}

/** The kind of work a start is, as the namer and its fallback read it. */
function namingKind(request: NewRun): NamingAsk["kind"] {
  if (request.browser === true) {
    return "browser";
  }
  return request.page === true ? "page" : "work";
}

const draftNames = (ids: readonly string[]): string => ids.map((id) => `"${id}"`).join(", ");

/** The code-written line a task that ends done with an app draft still open starts its final message with. */
function draftUnmetLine(ids: readonly string[]): string {
  return `Not installed yet: the app ${draftNames(ids)} is only a draft. Run sylo bundle check, then install, before it counts as made.`;
}

/** The code-written line a task that ends done without the app it was asked for starts its final message with. */
function appAskUnmetLine(): string {
  return "Not installed yet: this asked for an app, and no app was installed. A page or a document is not the app. Run sylo bundle draft, then check and install, before it counts as made.";
}
