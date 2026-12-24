// The `sylo` tool as pi runs it, and the guard every tool schema passes before pi hands it to the model: plain JSON Schema only, since
// providers' tool calling breaks on composition, literals and tuples (docs/specs/commands/v1.md, rule 33).
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { type CommandGate, UNCONFIRMED_ERROR } from "@sylo/cli/autonomy";
import type { CommandLine, ExecuteContext, Outcome } from "@sylo/cli/command-line";
import type { OfferDesk, PageNoted } from "@sylo/cli/context";
import type { ActionDefinition } from "@sylo/cli/definition";
import { checkFlagSchema, type FlagSchemaErrorCode } from "@sylo/cli/flag-schema";
import { readFlags } from "@sylo/cli/flags";
import { inTheWay } from "@sylo/cli/mac-in-the-way";
import type { WindowForm } from "@sylo/cli/mac-window";
import { formatError } from "@sylo/cli/output";
import type { PageForm } from "@sylo/cli/page-diff";
import { tokenize } from "@sylo/cli/parse";
import type { ManualsRead } from "@sylo/cli/run";
import { commandOfCall, executeTool, SYLO_TOOL } from "@sylo/cli/tool";
import { type ComputerWord, forComputer } from "@sylo/protocol/client/frames";
import { type Act, actOf, encodeAct, pressOf, targetOf } from "./act.ts";
import type { ActsMade } from "./acts-made.ts";
import { type BlockerClass, blockerOfCode } from "./failure-outcome.ts";
import { rerunsAfterRestart } from "./ledger-reads.ts";
import { SameFailures } from "./same-failure.ts";
import { SLACK_APP_READ, SLACK_REFUSAL, type SlackClass, type SlackTurn, slackClassOf, slackKnowsNamespace, slackMayRun } from "./slack-tier.ts";
import { type CommandWatch, type GenericVoice, genericStep, hubAppStep, keepsCall, type StepEnd } from "./steps.ts";

/**
 * What a command spends outside the model's own replies, in USD: a web search's fee. A host adds to it from inside a handler, and the run
 * takes what's there into its usage, so its cost ceiling and its reported cost count it.
 */
export interface SpendMeter {
  add(costUsd: number): void;
  /** What was added since the last take, which is then zero. */
  take(): number;
}

/** A meter that sums what it's given. */
export function spendMeter(): SpendMeter {
  let held = 0;
  return {
    add: (costUsd) => {
      held += Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
    },
    take: () => {
      const taken = held;
      held = 0;
      return taken;
    },
  };
}

/** A run's tool with a meter of its own: `make` builds the tool around the meter, and the tool carries it to the run. */
export function metered<C>(make: (spend: SpendMeter) => SyloTool<C>): SyloTool<C> {
  const spend = spendMeter();
  return { ...make(spend), spend };
}

/** The command line a run's `sylo` tool answers with, and the host's services its handlers get. */
export interface SyloTool<C> {
  readonly commandLine: CommandLine<C>;
  readonly ctx: C;
  /** Hears of a handler's unexpected failure, which the model sees only as `internal_error`, and of a `watch` that throws, as the action `step`. */
  readonly onInternalError?: (error: unknown, action: string) => void;
  /** Hears how each command the model called ended, content-free, for your Sylo's record (client protocol, rule 168). */
  readonly report?: (report: CommandReport) => void;
  /**
   * The person's autonomy level at the gate, which the command line asks about every action before its handler (commands spec, rules 72 to
   * 75). Absent, every action runs as at `proactive`.
   */
  readonly gate?: CommandGate;
  /** Where the handlers' own spend is counted, when the host's context reports one: the run adds it to its cost. */
  readonly spend?: SpendMeter;
  /** The steps a task shows for a command with no words of its own speak to the person (`genericStep`'s `you` voice). Set by a loop mode that says so and by nothing else. */
  readonly stepVoice?: GenericVoice;
  /**
   * The run's count of each command's refusals in a row (`ToolExtras.refusedMost`), when it outlives one launch of the run: a task is launched again and again, and a command
   * it was refused is no less shut for that. Absent: kept for this launch alone.
   */
  readonly refusals?: Map<string, number>;
}

/**
 * Content-free: how one command the model called ended. `ran`: its action ran; `help`: it printed a manual or an index; `error`: its action
 * ended with the commands spec's error `code`; `refused`: the command line refused it with `code` before any action ran (a syntax error, an
 * unknown name, a manual unread, a flag); `card`: its action opened a card.
 */
export interface CommandReport {
  /** `<namespace> <action>` when the command named one. */
  readonly action: string | undefined;
  /** A namespace of the catalogue's, when the command named it and an action it doesn't have: where a guessed action was guessed. */
  readonly namespace?: string;
  /** What a refused call typed up to the word that failed (`Outcome.attempted`): name-shaped words only, never a value. */
  readonly attempted?: string;
  readonly outcome: "ran" | "help" | "error" | "refused" | "card";
  readonly code?: string;
  /** The kind of card it opened. */
  readonly card?: "approval" | "routine";
  /** It asked to be shown to the person on its card first (`Outcome.shownFirst`: mail send's --edit), however it ended. Content-free. */
  readonly shownFirst?: true;
  readonly durationMs: number;
}

/** Content-free: what a call ran, for counts and logs. */
export interface SyloToolDetails {
  readonly action: string | undefined;
  readonly error: string | undefined;
  /** It only printed a manual or the index, the manual rule's refusal included, and ran nothing. */
  readonly manual: boolean;
  /**
   * An action that does something (`write` or `consequential`) ran and succeeded, an approval or a routine card it opened included: what lets
   * a reply say something was done, started or sent. A read, a refusal and an error didn't.
   */
  readonly acted: boolean;
  /**
   * The call's handler ran an acting action, or a ledger replay says one may have (`interrupted`), whatever its error: it may have taken effect
   * ("may or may not have been saved", a restart's cut-off, a failure after a partial write). What a turn that failed asks before it puts its
   * messages back, since the next turn would do it again. Absent from a result saved before this existed: then `acted` stands.
   */
  readonly touched?: boolean;
  /**
   * What the call did was open a card for the person to tap (an approval, or a routine to sign), so nothing of it has happened yet: a turn that
   * ran only such calls has started no work, whatever else its reply says it is doing.
   */
  readonly card: boolean;
  /** Where the page the result holds is, and the changes that may stand for it (the commands spec, rule 255): read by `toldPages`, in a mode that tells changes. */
  readonly page?: PageForm;
  /** The Mac window the result shows, as its command said (lab's `mac-state`, rule 258): read by `latestWindowsOnly` alone. */
  readonly window?: WindowForm;
  /** The class the error's code stands for when it is the tool failing (`blockerOfCode`): what lab's failure outcome reads, never the words of the error. */
  readonly blocker?: BlockerClass;
  /** The pages a web search listed or a read or the browser opened, as the command put them (`Call.sources`): what code names under the reply. Addresses and titles only. */
  readonly pages?: readonly PageNoted[];
}

/**
 * A durable run's record of its commands, by idempotency key, so a run resumed after a restart never runs a command twice: a call whose key
 * has an outcome gets that outcome again, and one that started and never finished isn't run again, since it may already have taken effect.
 * A read that does nothing a second run would repeat (`rerunsAfterRestart`) is recorded only with its outcome: one a restart cut off is run again.
 */
export interface CommandLedger {
  /** The key naming a call: its run, its step and its place in the model's reply, the same when a resumed run replays that reply. */
  key(toolCallId: string): string;
  /**
   * The outcome recorded under `key`; `interrupted` when the call started and never finished; `unconfirmed` when it was cut off while it
   * waited on the person's yes, before anything of it ran; undefined when it never started.
   */
  recorded(key: string): Outcome | "interrupted" | "unconfirmed" | undefined;
  /** Records that the call is about to run; resolves once that's durable. */
  started(key: string): Promise<void>;
  /** Records that the call waits on the person's yes and nothing of it has run (commands spec, rule 73); resolves once that's durable. */
  asking?(key: string): Promise<void>;
  finished(key: string, outcome: Outcome): Promise<void>;
}

const INTERRUPTED: Outcome = Object.freeze({
  text: formatError({
    code: "interrupted",
    message: "A restart cut this command off, so it may or may not have run.",
    hint: "Check whether it took effect before running it again.",
  }),
  error: "interrupted",
  action: undefined,
  // It started, and may have taken effect.
  ran: true,
});

const UNCONFIRMED: Outcome = Object.freeze({
  text: formatError(UNCONFIRMED_ERROR),
  error: UNCONFIRMED_ERROR.code,
  // Nothing of it ran (no `ran`): it waited on the person's yes, and the card went with the restart.
  action: undefined,
});

/**
 * How long one call may hold a run the person is waiting on. Past `holdMs`, or `steerAfterMs` into a call once a message of theirs has steered
 * the run, the call answers that it carries on by itself and the run goes on: the command keeps running, and what it does on their device (a
 * Vault or payment confirmation) still waits for them there. Nothing a command waits on ever holds the conversation.
 */
export interface CallHold {
  readonly holdMs: number;
  readonly steerAfterMs: number;
  /**
   * With `holdMs`: the most a call may hold the run from now, read when the call is held, in ms (a duration, so the host's clock and this one are never mixed). A turn
   * with a deadline (`MessageTurnWay.questionTurns`) gives what is left of it, so no call holds the reply past it.
   */
  readonly capMs?: () => number;
  /**
   * The commands of the conversation released and still running: a command asked for again while its first is among them answers
   * `still_running` and is not run twice, and a stop of the conversation withdraws them (`InFlightCommands`).
   */
  readonly inflight: InFlightCommands;
  /** Hears each time the run is handed a message of the person's; returns what stops the hearing. */
  readonly steered: (listener: () => void) => () => void;
  /**
   * How long a `sylo mac` command may hold the run, when that is less than `holdMs`: a command that works on the person's Mac can wait on a question
   * on their screen (an Ask of Sylo's, or one of macOS's own) for minutes, which the conversation never waits out. Past it the call answers that it is
   * still running on their Mac and the run goes on.
   */
  readonly macHoldMs?: number;
  /**
   * How long a command that makes a picture or a clip (`sylo image make`, `sylo video make`) may hold the run, when that is more than `holdMs`: the picture is
   * the answer, about 20 to 25 seconds to draw and about a minute for a clip, so a turn let go of at `holdMs` wrote a "still drawing it" message and the picture
   * came after it as another. A message of theirs still lets the run go on at `steerAfterMs`, and `capMs` still bounds it.
   */
  readonly makeHoldMs?: number;
  /** The word for the person's computers, for what a `sylo mac` command's still running and ended words say; a Mac's when absent. */
  readonly computer?: () => ComputerWord;
  /**
   * How long a command that only reads (a `read` action of the catalogue) may hold the run, when that is less than `holdMs`: a search or a page that
   * is slow is let go of at once and its result comes back to the run, where an action that goes out or changes something is waited on up to `holdMs`.
   * Setting it also keeps commands by what they do: a repeat of such an action is matched on the action alone, in whatever words, and a worker is
   * not started while one runs or its result is unread (`HANDED_OFF_AGAIN_TEXT`), as a worker is a run of its own the repeat check cannot see into.
   */
  readonly readHoldMs?: number;
  /**
   * With `holdMs`: actions that go out or change something are told apart (as `readHoldMs` does), and a worker is not started while one runs from a
   * released call or its result is unread (`HANDED_OFF_AGAIN_TEXT`), without holding reads any shorter or matching repeats by their action.
   */
  readonly guardsWorker?: true;
  /** What a call the run goes on without answers, in place of `STILL_RUNNING_TEXT`, where a loop mode words it its own way. */
  readonly stillRunning?: string;
  /**
   * Hears how a command the run went on without ended, when it does: the conversation is told, so its result is not lost with the
   * turn. Not called for a command a stop of the conversation withdrew.
   */
  readonly late?: ((late: LateCommand, read: () => void) => void) | undefined;
  /**
   * Hears that a command the run went on without is running, by its action (`sylo mac notes-add`: never its arguments), and returns what
   * to call when the conversation has read how it ended, or it was withdrawn. A restart in between loses the result; what this keeps tells it then.
   * `reads` is true when the command's catalogue gate is `read` (it only looked something up), which a mode that keeps a late read quiet needs to know.
   */
  readonly detached?: ((action: string, reads?: true) => () => void) | undefined;
}

/** How a command that a turn went on without ended: the command as the model wrote it, and what it came to, in the words the model reads. */
export interface LateCommand {
  readonly command: string;
  /** Its result, or its error with the hint. */
  readonly text: string;
  /** It ended without an error. */
  readonly ok: boolean;
  /** The action, as `<namespace> <action>`, when it ran and did something: what the turn that is told may truly say was done. */
  readonly acted?: string;
  /** Its catalogue gate is `read`: it only looked something up (the gate, never the words of the command). */
  readonly reads?: true;
  /** How long it ran, from when the call began. */
  readonly ranMs: number;
  /** Where it was running when the turn left it: the person's Mac when absent, one of their devices (a `sylo vault` request), their Sylo's own computer (a job), or the background (any other command). */
  readonly on?: "device" | "computer" | "background";
  /** With `on` absent, the person's computer when it isn't a Mac: the word the told text names it by. */
  readonly computer?: "PC" | "computer";
}

/**
 * What a run adds to its `sylo` tool: `ledger` makes its calls idempotent, `watch` hears of each one that runs an action, and `hold` bounds how
 * long one call may hold the run. Whatever `hold` says, a stop of the run ends the wait on a call at once, even one whose handler never looks at
 * its signal: pi waits on every call it makes, so a call that never ends would otherwise hold the run, and every message after it, for good.
 */
export interface ToolExtras {
  readonly ledger?: CommandLedger | undefined;
  readonly watch?: CommandWatch | undefined;
  readonly hold?: CallHold | undefined;
  /**
   * When the run is stopped, as distinct from its slice being cut: with it, only a stop ends the wait on a call. A slice cut aborts the call's
   * signal too, but a call is then awaited to its end, so its outcome is in the ledger when the next slice replays it and the command is not
   * run twice. Without it, the wait ends on any abort of the signal.
   */
  readonly stop?: StopWatch | undefined;
  /**
   * The acts the turn this run carries on went on without, which the run must not make again (`ActsMade`): the tool refuses an act that repeats one of them before its handler runs.
   */
  readonly acts?: ActsMade | undefined;
  /**
   * The tier of a turn that came from Slack (`slack-tier.ts`): while `tier()` names one, a command is admitted only if its `<namespace> <action>` has a class that tier
   * may run (`never` nowhere, `dm` in a DM, `channel` in both) and a command with no class is refused, before its handler, its ledger entry or its step, with fixed words
   * that echo nothing of it. A manual (`help`, `--help`) is read in any tier. `tier()` is undefined for a turn that did not come from Slack, and absent extras change nothing.
   * Every call of the run reaches this check.
   */
  readonly slack?: SlackBar | undefined;
  /**
   * A command (`<namespace> <action>`) the run is refused this many times in a row, for a reason that is the run's own to bear and not the call's (`CLOSED_REFUSALS`: it is
   * not open to this work, or its share is spent, or the person's Drive is full), is not run again: each later call of it, in the same reply or a later one, is answered at once that it is closed here.
   * Checked when a call is admitted, in the order the model asked for the calls, so the calls of one reply see the refusals of the ones before them. A success of that
   * command ends the count. None when absent.
   */
  readonly refusedMost?: number | undefined;
  /**
   * The most `sylo web` commands (search, read) of the run that may end in an error, of any kind, before every later one is answered at once that web work is closed: a run
   * that keeps reading pages that will not load spends its budget on nothing, and the model is told to answer with what it has. Counted over the run, kept in
   * `ToolDef.refusals` where the run outlives a launch. None when absent.
   */
  readonly webErrorsMost?: number | undefined;
  /**
   * The most `sylo mac` commands of the run, in a row, that the person's own use of their Mac turned away (their mouse or keyboard in use, a window covered: `inTheWay`). After that many every
   * later `sylo mac` command that is not a look is answered at once that the Mac is closed to this work, and the model is told to say it needs the Mac for a minute and finish. A
   * mac command that works ends the count. Counted over the run, kept in `ToolDef.refusals`. None when absent.
   */
  readonly macInTheWayMost?: number | undefined;
  /**
   * True where the run can start a task (a chat turn): once their Mac is closed to it, work on a website goes on in a browser task, which needs no Mac, and only an app
   * or a file on the Mac is left to the person (`MAC_CLOSED_STARTS_HINT`). Absent, a task's, which starts none (`MAC_CLOSED_HINT`).
   */
  readonly macClosedStarts?: boolean | undefined;
  /** True where the run has `sylo browser` itself (a lab task): a website goes on there (`MAC_CLOSED_BROWSES_HINT`). */
  readonly macClosedBrowses?: boolean | undefined;
}

/** What a run reads once their Mac is closed to it (`ToolExtras.macInTheWayMost`). */
export const MAC_CLOSED_HINT =
  "Run no more Mac commands that act. Stop here and tell the person plainly that you need their Mac for a minute, and what you will do once they step away; do not keep trying.";
/** The same for a run that has `sylo browser` (`ToolExtras.macClosedBrowses`): a website goes on there, which works in their Chrome first (rule 268) or your own and needs no Mac. */
export const MAC_CLOSED_BROWSES_HINT =
  "Run no more Mac commands that act. If this is work on a website, go on now with sylo browser, which needs no Mac and works in their Chrome first. Only for an app or a file on their Mac, stop here and tell the person plainly that you need their Mac for a minute, and what you will do once they step away; do not keep trying.";
/** The same for a run that can start a task (`ToolExtras.macClosedStarts`): it goes on in a browser, which works in their Chrome first (rule 268) or your own. */
export const MAC_CLOSED_STARTS_HINT =
  "Run no more Mac commands that act. If this is work on a website, go on now in a browser task, which needs no Mac and works in their Chrome first: sylo task start --browser. Only for an app or a file on their Mac, stop here and tell the person plainly that you need their Mac for a minute, and what you will do once they step away; do not keep trying.";

/** What a run reads once their Mac is closed to it, by what the run can do: start a task, or use `sylo browser` itself. */
function macClosedHint(starts: boolean, browses: boolean): string {
  if (starts) {
    return MAC_CLOSED_STARTS_HINT;
  }
  return browses ? MAC_CLOSED_BROWSES_HINT : MAC_CLOSED_HINT;
}

/** Where the count of a run's `sylo mac` commands turned away by the person's own use is kept (`ToolExtras.macInTheWayMost`). */
const MAC_IN_THE_WAY_KEY = "mac (in the way)";
/** The `sylo mac` actions that only look, which a Mac in the person's use may still answer. */
const MAC_LOOKS: ReadonlySet<string> = new Set(["look", "status"]);

/** Where the count of a run's failed web commands is kept (`ToolExtras.webErrorsMost`): beside the refusals, under a name no command has. */
const WEB_ERRORS_KEY = "web (errors)";

/** The errors a command is refused with when it is shut to this work and nothing the run can do opens it (`ToolExtras.refusedMost`). */
const CLOSED_REFUSALS: ReadonlySet<string> = new Set(["unavailable", "not_allowed", "limit_reached", "drive_full"]);

/** What holds a Slack turn to its tier: asked at every call, so what changes while the turn runs is read live. */
export interface SlackBar {
  tier(): SlackTurn | undefined;
  /** A command was refused for its class (content-free). */
  readonly refused?: () => void;
}

/** When a run is stopped. */
export interface StopWatch {
  stopped(): boolean;
  /** Hears the stop, once; returns what stops the hearing. */
  onStop(listener: () => void): () => void;
}

/** What a call answers once it has held the run too long, or the person wrote while it ran, with `hint` for what to do: it carries on by itself. */
export function stillRunningText(hint: string): string {
  return formatError({ code: "still_running", message: "This command hasn't finished yet. It carries on by itself, and its result isn't known here.", hint });
}

export const STILL_RUNNING_TEXT = stillRunningText(
  "Answer the person now: say it's still going and you will tell them how it ends, and for a Vault or payment check, that they finish it on their device. Do not run it again.",
);

/**
 * What a `sylo mac` call answers when the turn goes on without it: the Mac has not answered, and the person may not have either. Its result comes back
 * to the conversation when it ends.
 */
export const STILL_ON_MAC_TEXT = formatError({
  code: "still_running",
  message: "This is still running on their Mac and hasn't finished: it may be waiting for them there. Whether it happened is not known yet.",
  hint: "Tell the person it is waiting on their Mac and has not happened yet. Its result comes back here when it ends. Do not run it again, and do not say it is done.",
});

/** What a call answers when the same command is still running from a call the turn went on without: it is not run a second time. */
export const STILL_RUNNING_AGAIN_TEXT = formatError({
  code: "still_running",
  message: "This is the same command as one still running from the call before, so it was NOT run again: nothing new was started, booked or paid.",
  hint: "Tell the person plainly that this second one was not made, that the first is still going, and to ask again once the first is done. Never say both are on their way.",
});

/** What a `sylo mac` command answers while a `sylo mac do` a turn went on without still runs: it is not run, so it never presses between that batch's steps. */
export const MAC_DO_RUNNING_TEXT = formatError({
  code: "still_running",
  message: "A sylo mac do is still running on their Mac, so this was NOT run: it would act between that do's steps.",
  hint: "Wait for that do's result, which comes back here when it ends, then look at the window and go on. Tell the person it is still going if they ask.",
});

/**
 * What a window command of lab's `sylo mac` (`mac-state`) answers when the turn goes on before its own bound ran out: it is still looking at the window or waiting for
 * what was asked, not waiting on the person. Past its own bound it is told as any `sylo mac` command is (`STILL_ON_MAC_TEXT`).
 */
export const STILL_LOOKING_TEXT = formatError({
  code: "still_running",
  message:
    "This is still working in their Mac's window (acting, then looking at it, or waiting for what was asked), and hasn't finished yet. It may also be waiting for them to answer on their Mac.",
  hint: "Its result, with the window, comes back here when it ends. Do not run it again, and run no other sylo mac command in that window until it does.",
});

/** What a call the turn goes on without answers: a window command let go of before its own bound ran out is still at work; past it, as any command on their Mac. */
function releasedText(
  kept: Keeping,
  startedAt: number,
  told: "mac" | "vault" | "background" | undefined,
  computer: ComputerWord,
  hold: CallHold | undefined,
): string {
  if (told === "mac" && kept.ownMs !== undefined && Date.now() - startedAt < kept.ownMs) {
    return STILL_LOOKING_TEXT;
  }
  return told === "mac" ? forComputer(STILL_ON_MAC_TEXT, computer) : (hold?.stillRunning ?? STILL_RUNNING_TEXT);
}

/** The answer to a `sylo mac` command while a `sylo mac do` the turn went on without still runs (`MAC_DO_RUNNING_TEXT`); undefined otherwise. */
function doRunning(hold: CallHold | undefined, command: string | undefined): AgentToolResult<SyloToolDetails> | undefined {
  return hold !== undefined && onTheMac(command) && hold.inflight.macDoRunning() ? stillRunning(MAC_DO_RUNNING_TEXT) : undefined;
}

/** Whether a line, as `lineOf` keeps it, is a `sylo mac do`. */
function isMacDo(line: string): boolean {
  return line.startsWith("sylo mac do ") || line === "sylo mac do";
}

/** What a call answers when the same command ended on their Mac but no turn has read its result yet: it is not run a second time. */
export const ENDED_AGAIN_TEXT = formatError({
  code: "still_running",
  message: "This is the same command as one that has just ended on their Mac, so it was NOT run again. Its result is on its way to the conversation.",
  hint: "Do not run it again. Its result comes here as the result of a command that was still running: read what it came to, and tell the person that.",
});

/** What a call answers when the same Vault request ended but no turn has read how yet: it is not made a second time. */
export const ENDED_AGAIN_VAULT_TEXT = formatError({
  code: "still_running",
  message: "This is the same request as one that has just ended on their device, so it was NOT made again. How it ended is on its way to the conversation.",
  hint: "Do not make it again. How it ended comes here as the result of a command that was still running: read it, and tell the person that.",
});

/** What a call answers when the same command ended in the background but no turn has read its result yet: it is not run a second time. */
export const ENDED_AGAIN_BACKGROUND_TEXT = formatError({
  code: "still_running",
  message: "This is the same command as one that has just ended, so it was NOT run again. Its result is on its way to the conversation.",
  hint: "Do not run it again. Its result comes here as the result of a command that was still running: read what it came to, and tell the person that.",
});

/**
 * What a call answers when another action of the same kind, for the same target or one that cannot be told from it, is still running from a call the
 * turn went on without, and its words are not the first's: it is not made, and nothing in the answer says it was.
 */
export function alikeRunningText(action: string): string {
  return formatError({
    code: "still_running",
    message: `Another sylo ${action} for the same thing is still going, so this one was NOT made: nothing new was sent, started, booked or paid.`,
    hint: "Tell the person this one was not made and the first is still going. If it is a different one, make it once the first is done. Never say it is done.",
  });
}

/**
 * What a call answers when another action of the same kind, for the same target or one that cannot be told from it, has just ended but no turn has
 * read how, and its words are not the first's: it is not made, and the first's result is not this call's.
 */
export function alikeEndedText(action: string): string {
  return formatError({
    code: "still_running",
    message: `Another sylo ${action} for the same thing has just ended, so this one was NOT made: nothing new was sent, started, booked or paid.`,
    hint: "Its result comes here as a command that was still running. Tell the person only what that first one came to, never that this one is done. If it is a different one, make it after.",
  });
}

/**
 * What a call answers when a worker is asked for while an action that goes out or changes something (a `consequential` one) is still running
 * from a call the turn went on without, or has ended and no turn has read how: the worker would be that job done a second time, and a worker is
 * a run of its own, which `InFlightCommands` cannot see inside. Nothing is lost: the action's result comes back, and the worker starts then.
 */
export const HANDED_OFF_AGAIN_TEXT = formatError({
  code: "still_running",
  message:
    "An action is still going from the call before (or its result has not been read yet), so this worker was NOT started: it could do that job a second time.",
  hint: "Do not give that job to a worker. Say it is still going; its result comes back to you. For any other ask, start its worker once that result is in.",
});

/**
 * What a call answers when its effect (the same action to the same place) was already made by the chat turn this job carries on: it is not run,
 * whatever the model was told, since a second one is a second send or payment.
 */
export function alreadyMadeText(action: string): string {
  return formatError({
    code: "already_made",
    message: `A sylo ${action} for the same thing was already made before this one, by the chat turn this run carries on, so this one was NOT made: nothing new was sent, booked, paid or started.`,
    hint: "Count the first as done, or its card as the person's to answer in the chat. If they want another, say so in your reply and they can ask for it again. Never say this one was made.",
  });
}

/** The answer to a repeat of a command that ended, its result not read yet. */
function endedAgain(command: string | undefined, computer: ComputerWord): string {
  if (inNamespace(command, "vault")) {
    return ENDED_AGAIN_VAULT_TEXT;
  }
  return onTheMac(command) ? forComputer(ENDED_AGAIN_TEXT, computer) : ENDED_AGAIN_BACKGROUND_TEXT;
}

/** The longest a released command is taken for running, even when its handler never ends: a Vault request waits five minutes, so twice that. */
export const INFLIGHT_MAX_MS = 10 * 60_000;

/** A line as the catalogue reads it, whitespace made one space. */
function lineOf(canonical: string): string {
  return canonical.trim().replace(/\s+/gu, " ");
}

type ActionOf<C> = CommandLine<C>["catalog"]["actions"][number];

/**
 * A command by what it is, for telling the same one asked for twice: its effect. An action that goes out or changes something (a `consequential`
 * one: a send, an invite, a payment, an app's action) is its action and what it is done to (`targetOf`), `sylo mail send @ who|email|ana@example.com`: said
 * again in other words, with another subject or a changed flag, it is the same send, and two of them are two mails; to someone else it is another
 * effect. Any other command is the line as the catalogue reads it: a second search in other words is a second search.
 */
function commandKey<C>(commandLine: CommandLine<C> | undefined, canonical: string): string {
  const named = commandLine === undefined ? undefined : namedLine(commandLine, canonical);
  if (named?.definition.gate !== "consequential") {
    return lineOf(canonical);
  }
  const target = targetOf(named.definition, named.rest);
  return `sylo ${named.definition.namespace} ${named.definition.action}${target === undefined ? "" : ` @ ${target}`}`;
}

/** The catalogue's action a line would run, and not its manual (`--help`), with the words after it. */
function namedLine<C>(commandLine: CommandLine<C>, canonical: string): { readonly definition: ActionOf<C>; readonly rest: readonly string[] } | undefined {
  const tokens = tokenize(canonical);
  const [program, namespace, action, ...rest] = tokens.ok ? tokens.words : [];
  if (program !== "sylo" || rest.includes("--help")) {
    return undefined;
  }
  const definition = commandLine.catalog.actions.find((each) => each.namespace === namespace && each.action === action);
  return definition === undefined ? undefined : { definition, rest };
}

/** The catalogue's action a line would run, and not its manual (`--help`). */
function namedAction<C>(commandLine: CommandLine<C>, canonical: string): ActionOf<C> | undefined {
  return namedLine(commandLine, canonical)?.definition;
}

/**
 * Whether a call only reads: its command's action is one the catalogue gates as `read`. A send, a booking, a write, a manual's line, a line the catalogue
 * cannot name and arguments that are no command are not.
 */
export function readsOnlyCall<C>(commandLine: CommandLine<C>, args: unknown): boolean {
  const command = commandOfCall(args);
  return command !== undefined && namedAction(commandLine, commandLine.canonical(command))?.gate === "read";
}

/** `<namespace> <action>` when the line would run a consequential action of the catalogue, not its manual. */
function actingAction<C>(commandLine: CommandLine<C>, canonical: string): string | undefined {
  const named = namedAction(commandLine, canonical);
  return named?.gate === "consequential" ? `${named.namespace} ${named.action}` : undefined;
}

/**
 * How long a line may hold the run when it only reads, and undefined for any other (`CallHold.readHoldMs`). Only where the conversation hears how it
 * ends (`CallHold.late`): a hold with nowhere to tell would drop the result of a command it let go of sooner.
 */
function readHold<C>(hold: CallHold | undefined, commandLine: CommandLine<C>, line: string | undefined): number | undefined {
  if (hold?.late === undefined || hold.readHoldMs === undefined || line === undefined) {
    return undefined;
  }
  return namedAction(commandLine, line)?.gate === "read" ? Math.min(hold.readHoldMs, hold.holdMs) : undefined;
}

/** How long a line may hold the run when it makes a picture or a clip (`CallHold.makeHoldMs`), and undefined for any other or where the hold sets none. */
function makeHold<C>(hold: CallHold | undefined, commandLine: CommandLine<C>, line: string | undefined): number | undefined {
  if (hold?.makeHoldMs === undefined || line === undefined) {
    return undefined;
  }
  const named = namedAction(commandLine, line);
  const makes = named?.action === "make" && (named.namespace === "image" || named.namespace === "video");
  return makes ? Math.max(hold.makeHoldMs, hold.holdMs) : undefined;
}

/** How a call is kept while it runs (`keeping`). */
interface Keeping {
  /** Its effect among the commands the run went on without; undefined where nothing is kept. */
  readonly key: string | undefined;
  /** The line it was asked as, for telling the very same command from another of the same effect. */
  readonly line: string | undefined;
  /** `<namespace> <action>` when it is an action that goes out or changes something. */
  readonly action: string | undefined;
  readonly byKind: boolean;
  /** Actions that go out are told apart, so a worker is refused while one is in flight. */
  readonly guards: boolean;
  readonly holdMs: number | undefined;
  readonly outbound: boolean;
  /** How long the command runs by its own bound (`CommandLine.holdOf`): let go of before that, it is still at work, not waiting on the person. */
  readonly ownMs: number | undefined;
}

/**
 * How a call is kept while it runs. Its key among the commands the run went on without; how long it may hold the run: a command on the person's Mac
 * is let go of sooner than the rest, since what it waits on is on their screen, not in the conversation, and so is a read where the hold says
 * (`readHoldMs`), so the run never waits out a slow search and its result comes back when it ends; and whether it is an action that goes out.
 */
function keeping<C>(hold: CallHold | undefined, commandLine: CommandLine<C>, command: string | undefined, line: string | undefined): Keeping {
  const byKind = hold?.readHoldMs !== undefined;
  const kept = hold !== undefined && line !== undefined;
  const guards = byKind || hold?.guardsWorker === true;
  const action = guards && line !== undefined ? actingAction(commandLine, line) : undefined;
  return {
    key: kept ? commandKey(byKind ? commandLine : undefined, line) : undefined,
    line: kept ? lineOf(line) : undefined,
    action,
    byKind,
    guards,
    holdMs: macHold(hold, commandLine, command, line) ?? makeHold(hold, commandLine, line) ?? readHold(hold, commandLine, line),
    outbound: action !== undefined,
    ownMs: ownBound(commandLine, command, line),
  };
}

/**
 * The answer to a call that repeats one the turn went on without, or hands its job to a worker: it is not run, and not started. Undefined for
 * any other call. The very same command is answered as that command, still going or ended; another of the same effect (the same action and target
 * in other words, or an action of which no target can be told) is answered as another one that was not made, never as the first's result.
 */
function repeatAnswer<C>(
  hold: CallHold,
  commandLine: CommandLine<C>,
  command: string | undefined,
  kept: Keeping,
): AgentToolResult<SyloToolDetails> | undefined {
  const { inflight } = hold;
  if (kept.guards && handsToWorker(commandLine, command) && inflight.holdsActing()) {
    return stillRunning(HANDED_OFF_AGAIN_TEXT);
  }
  if (onTheMac(command) && inflight.macDoRunning()) {
    return stillRunning(MAC_DO_RUNNING_TEXT);
  }
  const held = kept.key === undefined || kept.line === undefined ? undefined : inflight.find(kept.key, kept.line);
  if (held === undefined) {
    return undefined;
  }
  // The turn went on without this effect and it still runs, or its end is unread: it is not made a second time.
  if (held.same) {
    return stillRunning(held.ended ? endedAgain(command, hold.computer?.() ?? "Mac") : STILL_RUNNING_AGAIN_TEXT);
  }
  const action = kept.action ?? "command";
  return stillRunning(held.ended ? alikeEndedText(action) : alikeRunningText(action));
}

/** Whether a line asks for a worker to do a job (`sylo task start`), not to open a browser for the person (`--open`): by the flag it parses to. */
function handsToWorker<C>(commandLine: CommandLine<C>, command: string | undefined): boolean {
  const named = command === undefined ? undefined : namedLine(commandLine, command);
  if (named === undefined || named.definition.namespace !== "task" || named.definition.action !== "start") {
    return false;
  }
  const read = readFlags(named.definition, named.rest);
  return read.ok && read.values.open !== true;
}

/** One command a conversation's turn released and that has not ended (`InFlightCommands`). */
export interface InFlight {
  readonly key: string;
  readonly line: string;
  readonly since: number;
  readonly call: AbortController;
  readonly acting: boolean;
  /** The act it makes (`encodeAct`), when it goes out or changes something and is not one a job repeats as it goes on; a task that carries the turn on is barred from it. */
  readonly act?: string;
  /** The turn that released it, when the entries are kept per turn (`InFlightCommands.scoped`). */
  readonly owner?: string;
  /** The chat of the turn that released it (the side thread, none for the main chat), when the entries are kept per turn: a chat's stop withdraws its own (`InFlightCommands.withdraw`). */
  readonly chat?: { readonly thread: string | undefined };
  ended: boolean;
  /** It ended with an error: nothing it asked for happened, so it is no act a task that carries the turn on must be barred from. */
  failed?: boolean;
}

/**
 * The commands a conversation's turns released (`CallHold`) that have not ended, each held on its own with the signal of its own call. A turn that went on
 * without a command leaves it running, so a model that asks for it again would run it twice (two prompts on a device, two bookings); a repeat
 * is answered from here instead. Commands of one effect (`commandKey`) are as many entries as were released, so two sends in one reply are two
 * entries, and a stop of the conversation tells every one to withdraw what it asked a device for, as a stop of its own turn would have. An entry goes
 * when its command ends, when the conversation is stopped, or after `INFLIGHT_MAX_MS`, so a handler that never ends blocks no repeat for good.
 */
export class InFlightCommands {
  readonly #held: Set<InFlight>;
  readonly #now: () => number;
  readonly #owner: string | undefined;
  readonly #chat: { readonly thread: string | undefined } | undefined;

  constructor(
    now: () => number = Date.now,
    shared?: { readonly held: Set<InFlight>; readonly owner: string; readonly chat?: { readonly thread: string | undefined } },
  ) {
    this.#now = now;
    this.#held = shared?.held ?? new Set<InFlight>();
    this.#owner = shared?.owner;
    this.#chat = shared?.chat;
  }

  /** The same commands as seen by one turn: what it releases is tagged as its own (`commandsOf`) and as its chat's, and everything else about them is shared. */
  scoped(owner: string, chat?: { readonly thread: string | undefined }): InFlightCommands {
    return new InFlightCommands(this.#now, { held: this.#held, owner, ...(chat === undefined ? {} : { chat }) });
  }

  /** The entries still held, those past `INFLIGHT_MAX_MS` let go of. */
  #live(): InFlight[] {
    const live: InFlight[] = [];
    for (const held of this.#held) {
      if (this.#now() - held.since >= INFLIGHT_MAX_MS) {
        this.#held.delete(held);
      } else {
        live.push(held);
      }
    }
    return live;
  }

  /**
   * The command held for an effect, if any: the very same line when one is held, and else any of that effect, one still running before one that has
   * ended. `ended` is whether it ended with its result unread.
   */
  find(key: string, line: string): { readonly same: boolean; readonly ended: boolean } | undefined {
    const ofKey = this.#live().filter((held) => held.key === key);
    const same = ofKey.find((held) => held.line === line);
    if (same !== undefined) {
      return { same: true, ended: same.ended };
    }
    const other = ofKey.find((held) => !held.ended) ?? ofKey[0];
    return other === undefined ? undefined : { same: false, ended: other.ended };
  }

  /** Holds a released command, apart from every other. */
  add(key: string, line: string, call: AbortController, acting = false, act?: string): InFlight {
    const held: InFlight = {
      key,
      line,
      since: this.#now(),
      call,
      acting,
      ...(act === undefined ? {} : { act }),
      ...(this.#owner === undefined ? {} : { owner: this.#owner }),
      ...(this.#chat === undefined ? {} : { chat: this.#chat }),
      ended: false,
    };
    this.#held.add(held);
    return held;
  }

  /**
   * Whether an action that goes out or changes something is running from a released call, or has ended and no turn has read how.
   */
  holdsActing(): boolean {
    return this.#live().some((held) => held.acting);
  }

  /** Whether a `sylo mac do` a turn went on without is still running: its steps press in a window, and no other command may act on the Mac in between (`MAC_DO_RUNNING_TEXT`). */
  macDoRunning(): boolean {
    return this.#live().some((held) => !held.ended && isMacDo(held.line));
  }

  /**
   * The command ended but no turn has read its result: it still holds its repeat, until `end` (the result is read or dropped). `ok` is whether it ended without an
   * error.
   */
  rest(held: InFlight, ok = true): void {
    held.ended = true;
    held.failed = !ok;
  }

  /** The command ended: its repeat may run again. Only this one's entry goes. */
  end(held: InFlight): void {
    this.#held.delete(held);
  }

  /**
   * The conversation was stopped: every released command is told to stop, and none holds a repeat any more. A stop of one chat (`chat`) withdraws only the commands
   * its turns released, so what another chat's turn asked of a device stays open.
   */
  withdraw(reason: unknown, chat?: { readonly thread: string | undefined }): void {
    const held = [...this.#held].filter((each) => chat === undefined || each.chat === undefined || each.chat.thread === chat.thread);
    for (const each of held) {
      this.#held.delete(each);
    }
    for (const { call } of held) {
      call.abort(reason);
    }
  }

  get size(): number {
    return this.#held.size;
  }
}

/** The most a `sylo mac` command holds a turn the person waits on. */
export const MAC_CALL_HOLD_MS = 3_000;

/**
 * The most a picture or a clip being made holds a turn the person waits on, where the mode gives it (`RunLimits.makeHoldMs`): a picture's own deadline at the edge
 * (`PICTURE_TIMEOUT_MS`, 90 s). A picture takes about 25 s from words and 18 s to change one, a clip about a minute; one that runs longer goes on by itself and comes
 * back to the conversation as any command let go of does.
 */
export const MAKE_CALL_HOLD_MS = 90_000;

const RELEASED: unique symbol = Symbol("released");

/** Whether a command line is a `sylo <namespace>` command. */
function inNamespace(command: string | undefined, namespace: string): boolean {
  if (command === undefined) {
    return false;
  }
  const tokens = tokenize(command);
  return tokens.ok && tokens.words[0] === "sylo" && tokens.words[1] === namespace;
}

/** Whether a command line is a `sylo mac` command: one that works on the person's own Mac. */
function onTheMac(command: string | undefined): boolean {
  return inNamespace(command, "mac");
}

/**
 * Whose end the conversation is told when a turn goes on without it: every command, so a result is never lost with the turn. A command on the person's
 * Mac and a `sylo vault` request are told in their own words; any other as work that went on in the background. Absent wherever the conversation has
 * nowhere to be told (`CallHold.late`).
 */
function toldAs(hold: CallHold | undefined, command: string | undefined): "mac" | "vault" | "background" | undefined {
  if (hold?.late === undefined || command === undefined) {
    return undefined;
  }
  if (onTheMac(command)) {
    return "mac";
  }
  return inNamespace(command, "vault") ? "vault" : "background";
}

/**
 * How long `command` may hold the run when it is a `sylo mac` command, and undefined for any other: its own bound where it gives one (`CommandLine.holdOf`), else
 * `macHoldMs`. Only where the conversation hears how it ends (`CallHold.late`): a hold with nowhere to tell would drop the result of a command it let go of sooner.
 */
function macHold<C>(hold: CallHold | undefined, commandLine: CommandLine<C>, command: string | undefined, line: string | undefined): number | undefined {
  if (hold?.late === undefined || hold.macHoldMs === undefined || !onTheMac(command)) {
    return undefined;
  }
  // A command that bounds its own run (lab's `mac-state`: an action and the looks after it, a wait, a `do`) is held for that run; past it, it is waiting on the person.
  const own = line === undefined ? undefined : commandLine.holdOf(line);
  // Never past the turn's own ceiling (`holdMs`): one that outlasts it goes on as any long command does, and is told as still at work (`STILL_LOOKING_TEXT`).
  return Math.min(own ?? hold.macHoldMs, hold.holdMs);
}

/** How long `line` runs by its own bound when it is a `sylo mac` command that says one (`CommandLine.holdOf`), and undefined for any other. */
function ownBound<C>(commandLine: CommandLine<C>, command: string | undefined, line: string | undefined): number | undefined {
  return line === undefined || !onTheMac(command) ? undefined : commandLine.holdOf(line);
}

/** `ended` that acts on its first call alone: a call left running may end after its step was already shown ending. */
function onlyOnce(ended: StepEnd | undefined): StepEnd | undefined {
  if (ended === undefined) {
    return undefined;
  }
  let done = false;
  return (ok, answer, code) => {
    if (!done) {
      done = true;
      ended(ok, answer, code);
    }
  };
}

/**
 * Waits on `running` until it settles, the run's `signal` aborts (rejected with its reason), or `hold` lets the run go on without it
 * (`RELEASED`). `running`'s own end is always handled, so a call left behind never rejects unheard.
 */
function heldFor<T>(
  running: Promise<T>,
  signal: AbortSignal,
  hold: CallHold | undefined,
  stop: StopWatch | undefined,
  holdMs: number | undefined,
  startedAt: number,
): Promise<T | typeof RELEASED> {
  return new Promise<T | typeof RELEASED>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let soon: ReturnType<typeof setTimeout> | undefined;
    let unhear: (() => void) | undefined;
    let unstop: (() => void) | undefined;
    const end = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(soon);
      unhear?.();
      unstop?.();
      signal.removeEventListener("abort", onAbort);
      return true;
    };
    const onAbort = (): void => {
      if (end()) {
        reject(signal.reason ?? new Error("aborted"));
      }
    };
    const release = (): void => {
      if (end()) {
        resolve(RELEASED);
      }
    };
    running.then(
      (value) => {
        if (end()) {
          resolve(value);
        }
      },
      (error: unknown) => {
        if (end()) {
          reject(error);
        }
      },
    );
    if (stop === undefined) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    } else {
      if (stop.stopped()) {
        onAbort();
        return;
      }
      unstop = stop.onStop(onAbort);
    }
    if (hold !== undefined && !settled) {
      timer = setTimeout(release, Math.max(0, Math.min(startedAt + (holdMs ?? hold.holdMs) - Date.now(), hold.capMs?.() ?? Number.POSITIVE_INFINITY)));
      unhear = hold.steered(() => {
        if (!settled && soon === undefined) {
          soon = setTimeout(release, Math.max(0, startedAt + hold.steerAfterMs - Date.now()));
        }
      });
    }
  });
}

/** Waits on `earlier` until it settles, or rejects with the run's reason when its `signal` aborts. */
function endedOrStopped(earlier: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason ?? new Error("aborted"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    void earlier.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

/** The `sylo` tool for one run. `manuals` is that run's own, so help-before-consequence holds per run. */
export function syloAgentTool<C>(
  tool: SyloTool<C>,
  manuals: ManualsRead,
  { ledger, watch, hold, stop, acts, slack, refusedMost, webErrorsMost, macInTheWayMost, macClosedStarts, macClosedBrowses }: ToolExtras = {},
): AgentTool {
  const { commandLine, ctx, onInternalError, report, gate, stepVoice } = tool;
  // What every call's context carries besides its manuals, services and signal: built once, for each call to take.
  const extras = { ...(onInternalError === undefined ? {} : { onInternalError }), ...(gate === undefined ? {} : { gate }) };
  // What the person sees of a command never stops it running: a watcher that fails is reported, and the command goes ahead.
  const heard = <T>(hear: () => T): T | undefined => {
    try {
      return hear();
    } catch (error) {
      onInternalError?.(error, "step");
      return undefined;
    }
  };
  // The actions that do something, by `<namespace> <action>`: every class but `read`.
  const acting = new Set(commandLine.catalog.actions.filter((each) => each.gate !== "read").map((each) => `${each.namespace} ${each.action}`));
  const acted = (outcome: Outcome): boolean =>
    outcome.ran === true && outcome.error === undefined && outcome.action !== undefined && acting.has(outcome.action) && outcome.offered !== true;
  // A handler that ran and failed may still have changed something; one that only asked for its manual (`help_required`) changed nothing.
  const touched = (outcome: Outcome): boolean =>
    outcome.ran === true && outcome.error !== "help_required" && (outcome.action === undefined || acting.has(outcome.action)) && outcome.offered !== true;
  // The context a call's handler gets, with its offer desk (lab) watched: `marked` says on the outcome that the call made an offer, which is no work done.
  const offerWatch = (context: ExecuteContext<C>): { readonly context: ExecuteContext<C>; readonly marked: (outcome: Outcome) => Outcome } => {
    const desk = (context.ctx as { readonly offers?: OfferDesk } | null)?.offers;
    if (desk === undefined) {
      return { context, marked: (outcome) => outcome };
    }
    let made = false;
    const watched: OfferDesk = {
      make: (draft) => {
        const taken = desk.make(draft);
        made ||= taken;
        return taken;
      },
    };
    // The same context with only its offer desk swapped: every other member is read and written through, so a handler that keeps state on it keeps it on the host's.
    const seen = new Proxy(context.ctx as object, { get: (target, key) => (key === "offers" ? watched : Reflect.get(target, key)) }) as C;
    return { context: { ...context, ctx: seen }, marked: (outcome) => (made ? { ...outcome, offered: true as const } : outcome) };
  };
  // Runs the call: its outcome, or, when the handler ran and the ledger's own save after it threw, an answer that says it may have taken effect.
  // `reruns`: the line runs a read that does nothing a second run would repeat (`rerunsAfterRestart`), which the ledger records only once it has an outcome (`once`).
  const attempt = async (
    standing: CommandLine<C>,
    toolCallId: string,
    params: unknown,
    context: ExecuteContext<C>,
    ended: StepEnd | undefined,
    reruns: boolean,
  ): Promise<{ readonly outcome: Outcome } | { readonly answer: AgentToolResult<SyloToolDetails> }> => {
    let handled: Outcome | undefined;
    try {
      // Whether the call made an offer is read from the offer desk the handler used (`OfferDesk.make` answering true), never from the words of its answer.
      const offering = offerWatch(context);
      if (ledger === undefined) {
        return { outcome: offering.marked(await executeTool(standing, params, offering.context)) };
      }
      const outcome = await once(
        ledger,
        ledger.key(toolCallId),
        async (key) => {
          handled = offering.marked(await executeTool(standing, params, { ...offering.context, key, ...ledgeredGate(gate, ledger, key) }));
          return handled;
        },
        reruns,
      );
      return { outcome };
    } catch (error) {
      heard(() => ended?.(false));
      return { answer: unsaved(error, handled, context.signal.aborted ? undefined : handled && touched(handled)) };
    }
  };
  // The calls of this run's tool that have been asked for and not yet ended or let go, as a promise each that settles when its call does.
  const asked = new Set<Promise<void>>();
  // The failures of this run's calls, to say so when a line fails the same way a third time (`same-failure.ts`).
  const failures = new SameFailures();
  // Each action's refusals in a row, for `ToolExtras.refusedMost`.
  const refusals = tool.refusals ?? new Map<string, number>();
  const webClosed = (line: string | undefined): AgentToolResult<SyloToolDetails> | undefined => {
    if (
      webErrorsMost === undefined ||
      line === undefined ||
      (refusals.get(WEB_ERRORS_KEY) ?? 0) < webErrorsMost ||
      namedAction(commandLine, line)?.namespace !== "web"
    ) {
      return undefined;
    }
    const details: SyloToolDetails = { action: undefined, error: "limit_reached", manual: false, acted: false, touched: false, card: false };
    const text = formatError({
      code: "limit_reached",
      message: `${webErrorsMost} web commands failed in this run, so web work is closed here and this one was NOT run.`,
      hint: "Run no more web commands. Answer with what you have, marking what no page showed, and say plainly which pages would not load.",
    });
    return { content: [{ type: "text", text }], details, isError: true };
  };
  const macClosed = (line: string | undefined): AgentToolResult<SyloToolDetails> | undefined => {
    const named = macInTheWayMost === undefined || line === undefined ? undefined : namedAction(commandLine, line);
    if (
      macInTheWayMost === undefined ||
      named?.namespace !== "mac" ||
      MAC_LOOKS.has(named.action) ||
      (refusals.get(MAC_IN_THE_WAY_KEY) ?? 0) < macInTheWayMost
    ) {
      return undefined;
    }
    const details: SyloToolDetails = { action: undefined, error: "limit_reached", manual: false, acted: false, touched: false, card: false };
    const text = formatError({
      code: "limit_reached",
      message: `The person kept using their Mac for ${macInTheWayMost} commands in a row, so it is closed to this work for now and this one was NOT run.`,
      hint: macClosedHint(macClosedStarts === true, macClosedBrowses === true),
    });
    return { content: [{ type: "text", text }], details, isError: true };
  };
  const closedHere = (line: string | undefined): AgentToolResult<SyloToolDetails> | undefined => {
    const named = refusedMost === undefined || line === undefined ? undefined : namedAction(commandLine, line);
    const action = named === undefined ? undefined : `${named.namespace} ${named.action}`;
    if (refusedMost === undefined || action === undefined || (refusals.get(action) ?? 0) < refusedMost) {
      return undefined;
    }
    const details: SyloToolDetails = { action: undefined, error: "limit_reached", manual: false, acted: false, touched: false, card: false };
    const text = formatError({
      code: "limit_reached",
      message: `sylo ${action} was refused ${refusedMost} times in a row here, so it is closed to this work and was NOT run.`,
      hint: "Do not run it again, in any form. Say plainly what could not be done and, if it matters, how the person can do it themselves.",
    });
    return { content: [{ type: "text", text }], details, isError: true };
  };
  const noteMacRefusal = (outcome: Outcome): void => {
    if (macInTheWayMost === undefined || outcome.action?.startsWith("mac ") !== true || MAC_LOOKS.has(outcome.action.slice(4))) {
      return;
    }
    if (outcome.error !== undefined && inTheWay(outcome.text)) {
      refusals.set(MAC_IN_THE_WAY_KEY, (refusals.get(MAC_IN_THE_WAY_KEY) ?? 0) + 1);
    } else if (outcome.error === undefined && outcome.ran === true) {
      refusals.delete(MAC_IN_THE_WAY_KEY);
    }
  };
  const noteRefusal = (outcome: Outcome): void => {
    // Any error of a web command counts, a badly written line included: the cap is a bound on a run that goes on failing, not a count of pages.
    if (webErrorsMost !== undefined && outcome.action?.startsWith("web ") === true && outcome.error !== undefined && outcome.error !== "help_required") {
      refusals.set(WEB_ERRORS_KEY, (refusals.get(WEB_ERRORS_KEY) ?? 0) + 1);
    }
    noteMacRefusal(outcome);
    if (refusedMost === undefined || outcome.action === undefined || outcome.error === "help_required") {
      return;
    }
    // Only a command that ran and succeeded ends the count: reading its manual is no success of it.
    if (outcome.error !== undefined && CLOSED_REFUSALS.has(outcome.error)) {
      refusals.set(outcome.action, (refusals.get(outcome.action) ?? 0) + 1);
    } else if (outcome.error === undefined && outcome.ran === true) {
      refusals.delete(outcome.action);
    }
  };

  return {
    name: SYLO_TOOL.name,
    label: SYLO_TOOL.name,
    description: SYLO_TOOL.description,
    parameters: SYLO_TOOL.parameters,
    execute: async (toolCallId, params, signal) => {
      // pi passes its run's signal to every call it makes; a call without one couldn't be stopped.
      if (signal === undefined) {
        throw new Error("the sylo tool runs only inside a run");
      }
      // The call's clock runs from here, from when it was asked for: a call that waits its turn is let go by a message of the person's, or by its hold, as one that
      // does not wait is.
      const startedAt = Date.now();
      const command = spelledCommandOf(commandLine, params);
      const line = command === undefined ? undefined : commandLine.canonical(command);
      const kept = keeping(hold, commandLine, command, line);
      const repeated = hold === undefined ? undefined : repeatAnswer(hold, commandLine, command, kept);
      if (repeated !== undefined) {
        return repeated;
      }
      // An act that repeats one the turn this run carries on went on without is refused here, before its handler: the act's own words are no way round it.
      const act = actOfLine(line);
      const { reads, reruns } = readingOf(commandLine, line);
      const own = ownSignal(signal, hold);
      const slot = enter(line, own.signal);
      // The step the person sees begins when the call is admitted, and ends with it.
      let step: StepEnd | undefined;
      const ended: StepEnd = (ok, answer, code) => step?.(ok, answer, code);
      // The call from its admission to its end. A call let go while it waits its turn goes on waiting it, and then runs, as one let go while it runs does.
      const running = (async (): ReturnType<typeof attempt> => {
        try {
          await slot.admitted();
          // One line for the Slack check and the run: the ledger is waited for between them, and an app updated meanwhile would run as what was not checked.
          const standing = commandLine.standing();
          // A `do` the turn went on without may have been let go while this one waited its turn: checked again now, so nothing runs between its steps.
          const barred =
            doRunning(hold, command) ??
            (await barredAct(act, own.signal)) ??
            slackBar(standing, line) ??
            closedHere(line) ??
            webClosed(line) ??
            macClosed(line);
          if (barred !== undefined) {
            return { answer: barred };
          }
          step = stepFor(command, toolCallId);
          // The act is the run's own from here: a turn that earns a follow-up hands it on (`ActsMade.made`), unless the call fails, which did nothing.
          const failed = act === undefined ? undefined : acts?.begin(act);
          const attempted = await attempt(standing, toolCallId, params, { manuals, ctx, signal: own.signal, ...extras }, ended, reruns);
          if ("outcome" in attempted) {
            noteRefusal(attempted.outcome);
            if (attempted.outcome.error !== undefined) {
              failed?.();
            }
            notePress(line, attempted.outcome);
          }
          return attempted;
        } finally {
          slot.leave();
        }
      })();
      const told = toldAs(hold, command);
      let attempted: Awaited<typeof running> | typeof RELEASED;
      try {
        attempted = await waitFor(running, signal, ended, kept.holdMs, startedAt);
      } finally {
        own.leave();
        slot.letGo();
      }
      const done = { command, startedAt, ended };
      if (attempted === RELEASED) {
        return carryOn(running, done, hold?.inflight, kept, own.call, told, act, reads);
      }
      return failures.mark(line, "answer" in attempted ? attempted.answer : answered(attempted.outcome, done));
    },
  };

  // Takes a call's place in the order the model asked for the calls, when it is asked for. `admitted` resolves when every call asked for before it has left
  // (ended or been let go), or at once for a call that consults no mark of the work (`consultsNoMark`; the gate marks the work at the dispatch of a web read);
  // a stop of the call ends the wait. A call let go before it was admitted leaves its place once it is.
  function enter(line: string | undefined, signal: AbortSignal) {
    const before = [...asked];
    let settle = (): void => undefined;
    const mine = new Promise<void>((resolve) => {
      settle = resolve;
    });
    asked.add(mine);
    let admitted = false;
    let letGo = false;
    const leave = (): void => {
      asked.delete(mine);
      settle();
    };
    const waiting = before.length > 0 && !consultsNoMark(line) ? endedOrStopped(Promise.all(before), signal) : undefined;
    return {
      admitted: async (): Promise<void> => {
        await waiting;
        admitted = true;
        if (letGo) {
          leave();
        }
      },
      leave,
      letGo: (): void => {
        letGo = true;
        if (admitted) {
          leave();
        }
      },
    };
  }

  // Whether a line consults no mark of the work, so it need not wait for the calls before it: a read in the `web` or `browser` namespace (it only brings outside
  // content in) and `task ask` (it only speaks to the person, who may be tapping on an earlier call). One that does not parse is not: it waits. These are safe
  // to let by: a web read is marked by `OutsideMet.marking` before its handler runs, so the work is marked whichever way the calls interleave, and a turn's
  // `task ask` records whether its card is clean from the words written before any result of the same step was seen.
  function consultsNoMark(line: string | undefined): boolean {
    const named = line === undefined ? undefined : namedLine(commandLine, line);
    if (named === undefined) {
      return false;
    }
    const { namespace, action, gate: gated } = named.definition;
    return (gated === "read" && (namespace === "web" || namespace === "browser")) || (namespace === "task" && action === "ask");
  }

  // The act a line would make, when it goes out or changes something and is not one a job repeats as it goes on (`actOf`): for the bar, and for the turn's
  // record of what it left running.
  function actOfLine(line: string | undefined): Act | undefined {
    const named = line === undefined ? undefined : namedLine(commandLine, line);
    return named === undefined ? undefined : actOf(named.definition, named.rest);
  }

  // A press or typing in a page or on a screen (`pressOf`) that ran and did not fail, kept by action alone: for the record of what the run ran.
  function notePress(line: string | undefined, outcome: Outcome): void {
    const named = line === undefined ? undefined : namedLine(commandLine, line);
    const press = named === undefined ? undefined : pressOf(named.definition);
    if (press !== undefined && outcome.ran === true && outcome.error === undefined) {
      acts?.press(press);
    }
  }

  // The refusal of a command whose class the Slack turn's tier does not run (`ToolExtras.slack`); nothing for a turn that is not a Slack turn, a manual, or a command the tier may run.
  function slackBar(standing: CommandLine<C>, line: string | undefined): AgentToolResult<SyloToolDetails> | undefined {
    const tier = slack?.tier();
    if (tier === undefined || slackMayRun(slackClassOfLine(standing, line), tier) || readsManualOnly(line, tier)) {
      return undefined;
    }
    heard(() => slack?.refused?.());
    return slackRefusal();
  }

  // The answer to an act that repeats one the turn went on without, in place of running it.
  async function barredAct(act: Act | undefined, signal: AbortSignal): Promise<AgentToolResult<SyloToolDetails> | undefined> {
    return act !== undefined && acts !== undefined && (await acts.refuses(act, signal)) ? alreadyMade(act.action) : undefined;
  }

  // The step the person sees for a command, asked before it runs, as running it is what marks a manual read.
  function stepFor(command: string | undefined, toolCallId: string): StepEnd | undefined {
    const action = command !== undefined && watch !== undefined ? runsAnAction(commandLine, manuals, command) : undefined;
    if (command === undefined || watch === undefined || action === undefined || replaysManual(ledger, toolCallId)) {
      return onlyOnce(undefined);
    }
    // what its own action says of it, for a task to show a step for a command that has no words of its own: its flags read from the line that names the action
    const app = commandLine.hubAppTitle(action.namespace);
    return onlyOnce(
      heard(() =>
        watch(
          command,
          genericStep(action, commandLine.canonical(command), stepVoice),
          app === undefined ? undefined : hubAppStep(app),
          keepsCall(action.namespace, app !== undefined),
        ),
      ),
    );
  }

  // Waits on a call; a stop ends the step the person sees with the call, even one whose handler is still running.
  async function waitFor<T>(
    running: Promise<T>,
    signal: AbortSignal,
    ended: StepEnd | undefined,
    holdMs: number | undefined,
    startedAt: number,
  ): Promise<T | typeof RELEASED> {
    try {
      return await heldFor(running, signal, hold, stop, holdMs, startedAt);
    } catch (error) {
      heard(() => ended?.(false));
      throw error;
    }
  }

  // The result of a call that ended: its step ends and the record hears of it.
  function answered(outcome: Outcome, done: Done): AgentToolResult<SyloToolDetails> {
    heard(() => done.ended?.(outcome.error === undefined, outcome.text, outcome.error));
    heard(() => report?.(reportOf(outcome, Date.now() - done.startedAt, guessedIn(commandLine, done.command, outcome))));
    const blocker: BlockerClass | undefined = blockerOfCode(outcome.error);
    const details: SyloToolDetails = {
      action: outcome.action,
      error: outcome.error,
      manual: readsManual(outcome),
      acted: acted(outcome),
      touched: touched(outcome),
      card: cardOf(outcome) !== undefined,
      ...(outcome.page === undefined || outcome.error !== undefined ? {} : { page: outcome.page }),
      ...(outcome.window === undefined ? {} : { window: outcome.window }),
      ...(blocker === undefined ? {} : { blocker }),
      ...(outcome.error !== undefined || outcome.pages === undefined ? {} : { pages: outcome.pages }),
    };
    const pictures = (outcome.pictures ?? []).map((picture) => ({ type: "image" as const, data: picture.data, mimeType: picture.mimeType }));
    return { content: [{ type: "text", text: outcome.text }, ...pictures], details, isError: outcome.error !== undefined };
  }

  // A call the turn goes on without: it is held among the conversation's commands while it runs, the person sees its step end and the record
  // hears how it ended, when it does.
  function carryOn(
    running: Promise<{ readonly outcome: Outcome } | { readonly answer: AgentToolResult<SyloToolDetails> }>,
    done: Done,
    inflight: InFlightCommands | undefined,
    kept: Keeping,
    call: AbortController,
    told: "mac" | "vault" | "background" | undefined,
    act: Act | undefined,
    reads: boolean,
  ): AgentToolResult<SyloToolDetails> {
    // Held on its own: a released call is one entry, whatever else of its effect is held, so a stop reaches it and its end is its own.
    const held =
      kept.key === undefined || kept.line === undefined
        ? undefined
        : inflight?.add(kept.key, kept.line, call, kept.outbound, act === undefined ? undefined : encodeAct(act));
    // What a command on the Mac or in the background holds beyond its end: its repeat, until the conversation has read how it ended (a repeat before then would be a second
    // write), and a note that survives a restart. Let go once, when the result is read or dropped, or at once for a command with nothing to tell.
    const noted =
      told !== undefined && told !== "vault" && typeof done.command === "string"
        ? heard(() => {
            const action = actionOfCommand(done.command as string);
            return reads ? hold?.detached?.(action, true) : hold?.detached?.(action);
          })
        : undefined;
    let released = false;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      if (held !== undefined) {
        inflight?.end(held);
      }
      if (noted !== undefined) {
        heard(() => noted());
      }
    };
    // A command on the person's computer is said of it as they call it, read once as it is let go.
    const computer = told === "mac" ? (hold?.computer?.() ?? "Mac") : "Mac";
    running.then((late) => {
      const result = "outcome" in late ? answered(late.outcome, done) : late.answer;
      // The conversation is told how a released command ended, unless the person's stop withdrew it: then nothing of it is theirs to hear.
      if (told !== undefined && !call.signal.aborted && typeof done.command === "string" && hold?.late !== undefined) {
        if (held !== undefined) {
          inflight?.rest(held, result.isError !== true);
        }
        const end = lateOf(done.command, result, Date.now() - done.startedAt, told, reads, computer);
        try {
          hold.late(end, release);
        } catch {
          release();
        }
        return;
      }
      release();
    }, release);
    return stillRunning(releasedText(kept, done.startedAt, told, computer, hold));
  }
}

/**
 * A command by its names only, so nothing the person wrote goes with it: a `sylo mac` command by namespace and action (`sylo mac notes-add`), any other
 * by its namespace (`sylo web`), since a namespace with one action takes a bare word as a value. Words stop at the first that is no name.
 */
function actionOfCommand(command: string): string {
  const words = command.trim().split(/\s+/u);
  const names = words.slice(0, onTheMac(command) ? 3 : 2);
  const end = names.findIndex((word) => !/^[a-z][a-z0-9-]{0,31}$/u.test(word));
  return names.slice(0, end < 0 ? names.length : end).join(" ");
}

/** The command line a call's params carry, if they carry one. */
/** The command of a call as the tool reads it: a call that leaves the program's name off (`note add --text "x"`) is the call with it (`CommandLine.spelled`), so every reading of it, and the ledger's, is of the one line. */
function spelledCommandOf<C>(commandLine: CommandLine<C>, params: unknown): string | undefined {
  const written = commandOf(params);
  return written === undefined ? undefined : commandLine.spelled(written);
}

function commandOf(params: unknown): string | undefined {
  const command = typeof params === "object" && params !== null ? Reflect.get(params, "command") : undefined;
  return typeof command === "string" ? command : undefined;
}

/** What a call needs to say how it ended: the command as the model wrote it, when it began, and the step the person sees for it. */
interface Done {
  readonly command: unknown;
  readonly startedAt: number;
  readonly ended: StepEnd | undefined;
}

/** How a released command ended, from its result: the words the model reads, whether it failed, and the action it did when it did one. */
function lateOf(
  command: string,
  result: AgentToolResult<SyloToolDetails>,
  ranMs: number,
  told: "mac" | "vault" | "background",
  reads: boolean,
  computer: ComputerWord,
): LateCommand {
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const { acted, action } = result.details;
  return {
    command,
    text,
    ok: result.isError !== true,
    ...(acted && action !== undefined ? { acted: action } : {}),
    ...(reads ? { reads: true as const } : {}),
    ranMs,
    ...(told === "vault" ? { on: "device" as const } : {}),
    ...(told === "background" ? { on: "background" as const } : {}),
    ...(told === "mac" && computer !== "Mac" ? { computer } : {}),
  };
}

/** What a call answers when its act was made before this job began: it was not run (`alreadyMadeText`). */
function alreadyMade(action: string): AgentToolResult<SyloToolDetails> {
  const details: SyloToolDetails = { action: undefined, error: "already_made", manual: false, acted: false, touched: false, card: false };
  return { content: [{ type: "text", text: alreadyMadeText(action) }], details, isError: true };
}

/** What a call answers when its class is not the Slack turn's to run: fixed words (`SLACK_REFUSAL`), and nothing of the command. */
function slackRefusal(): AgentToolResult<SyloToolDetails> {
  const details: SyloToolDetails = { action: undefined, error: "not_allowed", manual: false, acted: false, touched: false, card: false };
  return { content: [{ type: "text", text: formatError(SLACK_REFUSAL) }], details, isError: true };
}

/** The class of the one command a canonical line names (`sylo <namespace> <action> ...`); undefined for any line that names none, which no tier runs. */
function slackClassOfLine<C>(commandLine: CommandLine<C>, line: string | undefined): SlackClass | undefined {
  const tokens = line === undefined ? undefined : tokenize(line);
  if (tokens === undefined || !tokens.ok) {
    return undefined;
  }
  const [program, namespace, action] = tokens.words;
  if (program !== "sylo" || namespace === undefined || action === undefined) {
    return undefined;
  }
  return slackClassOf(namespace, action) ?? (commandLine.appReads(namespace, action) ? SLACK_APP_READ : undefined);
}

/**
 * Whether a line is a manual and nothing else: `sylo help ...`, `sylo --help`, or a namespace or action with `--help` or no action named. It runs no handler. In a
 * channel (or an unplaced turn) only the manual of a namespace the table knows: the help index and a Hub app's manual name the person's own apps.
 */
function readsManualOnly(line: string | undefined, tier: SlackTurn): boolean {
  const tokens = line === undefined ? undefined : tokenize(line);
  if (tokens === undefined || !tokens.ok) {
    return false;
  }
  const [program, namespace, spoken, ...rest] = tokens.words;
  const manual =
    namespace === undefined || namespace === "help" || namespace === "--help" || spoken === undefined || spoken === "--help" || rest.includes("--help");
  if (program !== "sylo" || !manual) {
    return false;
  }
  if (tier === "dm") {
    return true;
  }
  return slackKnowsNamespace(namespace === "help" ? spoken : namespace);
}

/** What a call answers when the turn goes on without it: nothing it did is known, and it is not an outcome of a command that ran. */
function stillRunning(text: string): AgentToolResult<SyloToolDetails> {
  const details: SyloToolDetails = { action: undefined, error: "still_running", manual: false, acted: false, touched: true, card: false };
  return { content: [{ type: "text", text }], details, isError: true };
}

/**
 * The signal one call's handler is given. With a `hold` it is the call's own, which follows the run's until the run goes on without the call
 * (`leave`): from then on only a stop of the conversation (`InFlightCommands.withdraw`) or the call's end reaches it, not the turn closing.
 * Without one it is the run's.
 */
function ownSignal(signal: AbortSignal, hold: CallHold | undefined): { readonly call: AbortController; readonly signal: AbortSignal; leave(): void } {
  const call = new AbortController();
  if (hold === undefined) {
    return { call, signal, leave: () => undefined };
  }
  const follow = (): void => call.abort(signal.reason);
  if (signal.aborted) {
    follow();
  } else {
    signal.addEventListener("abort", follow, { once: true });
  }
  return { call, signal: call.signal, leave: () => signal.removeEventListener("abort", follow) };
}

/**
 * What a call whose handler ran but whose result could not be saved answers, rather than the throw: pi would give a throw a result with no details,
 * which says nothing of a write that may have taken effect. A call that never ran, or one cut by an abort (the ledger replays it), still throws.
 */
function unsaved(error: unknown, handled: Outcome | undefined, touched: boolean | undefined): AgentToolResult<SyloToolDetails> {
  if (handled === undefined || touched === undefined) {
    throw error;
  }
  const details: SyloToolDetails = { action: handled.action, error: "internal", manual: false, acted: false, touched, card: false };
  return { content: [{ type: "text", text: `${handled.text}\n(The result could not be saved; the command may have taken effect.)` }], details, isError: true };
}

/** How a call ended, from its outcome alone: a card is known by the mark of the handler that opened it (`Outcome.card`), never by its answer's words. */
function reportOf(outcome: Outcome, durationMs: number, namespace: string | undefined): CommandReport {
  const { action, error, ran, attempted } = outcome;
  const shown = outcome.shownFirst === true ? { shownFirst: true as const } : {};
  if (error !== undefined) {
    return {
      action,
      ...(namespace === undefined ? {} : { namespace }),
      ...(attempted === undefined ? {} : { attempted }),
      outcome: ran === true ? "error" : "refused",
      code: error,
      ...shown,
      durationMs,
    };
  }
  const card = cardOf(outcome);
  if (card !== undefined) {
    return { action, outcome: "card", card, ...shown, durationMs };
  }
  return { action, outcome: ran === true ? "ran" : "help", ...shown, durationMs };
}

/**
 * The lookups that find out what an app can do and how to call it: they print a list of tools or one tool's manual from what your Sylo
 * already holds, change nothing and reach nothing of the person's. Like a manual they are not a step of work, so a run that has to look an
 * app up before it acts (`app search`, then `app help`) keeps its steps for the acting. `doc show` is the manual of a page (the commands spec,
 * rule 198), the same for everyone on a build: a turn asked for a page reads it first, and counted, it took one of the front turn's four steps.
 */
const LOOKUPS: ReadonlySet<string> = new Set(["app search", "app help", "doc show"]);

/** Whether a call only printed a manual or the index: help, the manual a consequential action's first call hands over (rule 27), one a refusal carries (rule 37), or an app lookup. */
function readsManual(outcome: Outcome): boolean {
  if (outcome.ran === true) {
    return outcome.error === undefined && outcome.action !== undefined && LOOKUPS.has(outcome.action);
  }
  return outcome.error === undefined || outcome.error === "help_required" || outcome.manual === true;
}

/**
 * The namespace an `unknown_action` named, when it is one of the catalogue's: the catalogue's own name, so a log holds nothing the model
 * typed. `sylo help <namespace> <action>` names it one word later.
 */
function guessedIn<C>(commandLine: CommandLine<C>, command: unknown, outcome: Outcome): string | undefined {
  const tokens = outcome.error === "unknown_action" && typeof command === "string" ? tokenize(command) : undefined;
  const words = tokens?.ok === true ? tokens.words : [];
  const named = words[1] === "help" ? words[2] : words[1];
  return commandLine.catalog.namespaces.find((namespace) => namespace.name === named)?.name;
}

/**
 * The card a call opened: the mark its handler made (`Call.cards`), on an action that ran and succeeded. Its answer's words are never read for it, so a
 * routine's card that says its schedule, or a send's that says it was not sent, is a card, and words that only look like a pending line are not.
 */
function cardOf(outcome: Outcome): CommandReport["card"] {
  return outcome.ran === true && outcome.error === undefined ? outcome.card : undefined;
}

/**
 * The action the command line would run for `command`: none when it names no action this command line offers, asks for a manual, or is a
 * consequential action's first call, which only hands its manual over (the commands spec, rule 27). Only then is it a step.
 */
function runsAnAction<C>(commandLine: CommandLine<C>, manuals: ManualsRead, command: string): ActionDefinition | undefined {
  const tokens = tokenize(commandLine.canonical(command));
  const [program, namespace, action, ...flags] = tokens.ok ? tokens.words : [];
  const named = program === "sylo" ? commandLine.catalog.actions.find((each) => each.namespace === namespace && each.action === action) : undefined;
  if (named === undefined || flags.includes("--help")) {
    return undefined;
  }
  return named.gate !== "consequential" || !commandLine.manualsFirst || manuals.has(named.namespace, named.action) ? named : undefined;
}

/** Whether a resumed run is repeating a call that only handed a manual over: its ledger answers it, and the run has that manual by now. */
function replaysManual(ledger: CommandLedger | undefined, toolCallId: string): boolean {
  const recorded = ledger?.recorded(ledger.key(toolCallId));
  return typeof recorded === "object" && recorded.error === "help_required";
}

/**
 * The run's gate for the call under `key`, telling the ledger when the call waits on the person: then nothing of it has run, and once the
 * gate lets it go the call is recorded as started again, before its handler. A gate that asks nothing, as at proactive, records nothing more.
 */
function ledgeredGate(gate: CommandGate | undefined, ledger: CommandLedger, key: string): { readonly gate?: CommandGate } {
  const marked = ledger.asking;
  if (gate === undefined || marked === undefined) {
    return gate === undefined ? {} : { gate };
  }
  const inner: CommandGate = gate;
  return {
    gate: async (call, signal) => {
      let asked = false;
      const answer = await inner(call, signal, async () => {
        asked = true;
        await marked.call(ledger, key);
      });
      if (asked && answer === undefined) {
        await ledger.started(key);
      }
      return answer;
    },
  };
}

/** Whether a line runs an action of the read gate, and whether a durable run's ledger runs it again after a restart cut it off (`rerunsAfterRestart`). */
function readingOf<C>(commandLine: CommandLine<C>, line: string | undefined): { readonly reads: boolean; readonly reruns: boolean } {
  const named = line === undefined ? undefined : namedAction(commandLine, line);
  return { reads: named?.gate === "read", reruns: named !== undefined && rerunsAfterRestart(commandLine, named) };
}

/**
 * Runs a call at most once per key. A call cut off before its outcome was recorded stays unrun: the model hears it may have taken effect,
 * or, for one cut off while it waited on the person's yes, that it did nothing. A read that does nothing a second run would repeat (`reruns`,
 * `rerunsAfterRestart`) saves no start of its own, each save being a write of the run's whole checkpoint: one a restart cut off is simply run again.
 */
async function once(ledger: CommandLedger, key: string, run: (key: string) => Promise<Outcome>, reruns: boolean): Promise<Outcome> {
  const recorded = ledger.recorded(key);
  if (recorded === "interrupted") {
    return INTERRUPTED;
  }
  if (recorded === "unconfirmed") {
    return UNCONFIRMED;
  }
  if (recorded !== undefined) {
    return recorded;
  }
  if (!reruns) {
    await ledger.started(key);
  }
  const outcome = await run(key);
  // A picture is for the step that took it: the record of the call keeps its words, and a replayed call has no picture to show.
  const { pictures: _, ...words } = outcome;
  await ledger.finished(key, words);
  return outcome;
}

export interface ToolSchemaProblem {
  readonly tool: string;
  readonly code: FlagSchemaErrorCode;
  readonly path: string;
}

/** The first tool whose parameters fail the flag schema check, or undefined when every one passes. */
export function toolSchemaProblem(tools: readonly { readonly name: string; readonly parameters: unknown }[]): ToolSchemaProblem | undefined {
  for (const tool of tools) {
    const checked = checkFlagSchema(tool.parameters);
    if (!checked.ok) {
      return { tool: tool.name, code: checked.code, path: checked.path };
    }
  }
  return undefined;
}

/** A tool schema the model must never see. The run refuses to start rather than send it. */
export class ToolSchemaError extends Error {
  readonly problem: ToolSchemaProblem;

  constructor(problem: ToolSchemaProblem) {
    super(`the ${problem.tool} tool's parameters fail the flag schema check at ${problem.path}: ${problem.code}`);
    this.name = "ToolSchemaError";
    this.problem = problem;
  }
}
