// biome-ignore-all lint/suspicious/noThenProperty: a plan item's `then` is the work a hold waits to do, as the command's flag names it.
// biome-ignore-all lint/security/noSecrets: the words and clocks below are made up for the tests.

import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { type DeltaFrame, MAX_TEXT, type MessageFrame, type StepFrame } from "@sylo/protocol/client/frames";
import type { AskRow, LaneRow } from "@sylo/protocol/work-ledger";
import { ledgerDigest } from "@sylo/protocol/work-ledger-text";
import { describe, expect, test, vi } from "vitest";
import { LOST_ACTION_FALLBACK, type StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { ACCOUNT_LINE, WALLET_LINE } from "./code-reply.ts";
import type { SpeculateReport } from "./first-call.ts";
import { DEFAULT_INBOX } from "./inbox.ts";
import { CHAT_RECEIPT, INTAKE_INSTRUCTION } from "./intake.ts";
import { isCardOrBankNumber } from "./keep.ts";
import { MESSAGE_WAY } from "./loop-ways.ts";
import { UNSORTED_ASK_ROUTE } from "./question-lines.ts";
import { type MemoryStore, type ModelCall, memoryStore, type Scripted, scriptedModel, textOf } from "./testing.ts";
import {
  FRAME_LABEL,
  INTAKE_KEY,
  type IntakeActReport,
  type MessageTurnWay,
  type OutcomeInbox,
  STILL_LINE,
  TASK_STARTED_LINE,
  type TurnReport,
  type TurnsHost,
  type TurnsOptions,
  WORK_ACK_LINE,
} from "./turns.ts";

const NOW = 100 * 3_600_000;
const HOUR = 3_600_000;

interface Voiced {
  /** The live step while a plan is made (`FRAME_LABEL`). */
  readonly frame: string;
  /** The silence guard's line (`STILL_LINE`). */
  readonly still: string;
  /** The first line of a look-up or a message the turn answers (`WORK_ACK_LINE`). */
  readonly answer: string;
  /** The first line of work that starts a task (`TASK_STARTED_LINE`). */
  readonly task: string;
}
const FRENCH: Voiced = {
  frame: "Un instant",
  still: "Je suis encore dessus, un instant.",
  answer: "D'accord, je cherche ça tout de suite.",
  task: "Je m'en occupe. Ça se fait en arrière-plan et je te fais signe ici.",
};
const GERMAN: Voiced = {
  frame: "Einen Moment",
  still: "Bin noch dran, einen Moment.",
  answer: "Alles klar, ich schaue gleich nach.",
  task: "Mach ich. Das läuft im Hintergrund, und ich melde mich hier wieder.",
};
const PORTUGUESE: Voiced = {
  frame: "Só um momento",
  still: "Ainda estou nisso, só um momento.",
  answer: "Claro, vou ver isso agora mesmo.",
  task: "Deixa comigo. Isso segue em segundo plano e eu aviso por aqui.",
};
const ITALIAN: Voiced = {
  frame: "Un attimo",
  still: "Ci sto ancora lavorando, un attimo.",
  answer: "Certo, ci guardo subito.",
  task: "Ci penso io. Va avanti in background e ti aggiorno qui.",
};
const JAPANESE: Voiced = {
  frame: "ちょっと待ってくださいね",
  still: "まだやっています、ちょっと待ってくださいね。",
  answer: "わかりました、調べてみますね。",
  task: "わかりました。バックグラウンドで進めて、ここでお知らせしますね。",
};
const SIMPLIFIED: Voiced = {
  frame: "稍等一下",
  still: "还在处理，稍等一下。",
  answer: "好的，我帮你查一下。",
  task: "好的，这就开始。在后台进行，有结果我会在这里告诉你。",
};
const TRADITIONAL: Voiced = {
  frame: "稍等一下",
  still: "還在處理，稍等一下。",
  answer: "好的，我幫你查一下。",
  task: "好的，這就開始。在背景進行，有結果我會在這裡告訴你。",
};
/** Code's own lines by a settings tag of each language it has copy for beyond English, Korean and Spanish: Portuguese by language alone, Chinese by script, then region. */
const VOICED: ReadonlyArray<readonly [string, Voiced]> = [
  ["fr-FR", FRENCH],
  ["de", GERMAN],
  ["pt-BR", PORTUGUESE],
  ["pt-PT", PORTUGUESE],
  ["it-IT", ITALIAN],
  ["ja", JAPANESE],
  ["zh-CN", SIMPLIFIED],
  ["zh-Hans-HK", SIMPLIFIED],
  ["zh-TW", TRADITIONAL],
  ["zh-Hant", TRADITIONAL],
];
/** A language code has no line for: no words go out, neither code's English nor the plan's. */
const UNVOICED = "tr-TR";

interface Ctx {
  readonly ran: string[];
  /** Told as a task is started by a command, to read what the turn has at that moment. */
  readonly started?: () => void;
  /** The brief of each task a command started. */
  readonly briefs?: string[];
}

const ids = { lane: 0, ask: 0 };

const taskStart = defineCommand(
  {
    namespace: "task",
    action: "start",
    summary: "Start a task.",
    gate: "write",
    flags: [
      { name: "title", type: "string", description: "Title.", maxLength: 80 },
      { name: "emoji", type: "string", description: "Emoji.", maxLength: 8 },
      { name: "brief", type: "string", description: "Brief.", maxLength: 600 },
      { name: "browser", type: "boolean", description: "Browser." },
      { name: "in", type: "string", description: "Where.", maxLength: 40 },
      { name: "url", type: "string", description: "Page.", maxLength: 300 },
    ],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo task start --title "Links" --brief "Find them."', description: "Start one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`task start ${flags.title}`);
    call.ctx.briefs?.push(String(flags.brief ?? ""));
    if (flags.browser === true) {
      browserStarts.push(String(flags.title));
    }
    if (flags.in !== undefined) {
      call.ctx.ran.push(`in ${flags.in}`);
    }
    call.ctx.started?.();
    ids.lane += 1;
    return `Started. Tell them you're on it. Its id is for your commands, never for them: t${ids.lane}`;
  },
);

/** The title of every fake `task start` given `--browser`, in order. */
const browserStarts: string[] = [];

/** The words every fake `task steer` was given, in order. */
const typedTexts: string[] = [];

const taskSteer = defineCommand(
  {
    namespace: "task",
    action: "steer",
    summary: "Pass something on.",
    gate: "write",
    flags: [
      { name: "id", type: "string", description: "Task.", maxLength: 20 },
      { name: "text", type: "string", description: "Words.", maxLength: 600 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo task steer --id t1 --text "Later."', description: "Steer one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`task steer ${flags.id}`);
    typedTexts.push(String(flags.text));
    return `Passed on to task ${flags.id}.`;
  },
);

const taskCancel = defineCommand(
  {
    namespace: "task",
    action: "cancel",
    summary: "Stop a task.",
    gate: "write",
    flags: [{ name: "id", type: "string", description: "Task.", maxLength: 20 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo task cancel --id t1", description: "Stop one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`task cancel ${flags.id}`);
    return `Stopped task ${flags.id}.`;
  },
);

const ledgerAsk = defineCommand(
  {
    namespace: "ledger",
    action: "ask",
    summary: "File an ask.",
    gate: "write",
    flags: [
      { name: "say", type: "string", description: "Words.", maxLength: 600 },
      { name: "lane", type: "string", description: "Task.", maxLength: 20 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo ledger ask --say "Flights"', description: "File one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`ledger ask ${flags.lane ?? ""}`.trim());
    ids.ask += 1;
    return `Filed a${ids.ask + 10}.`;
  },
);

const ledgerAgain = defineCommand(
  {
    namespace: "ledger",
    action: "again",
    summary: "Count a restatement.",
    gate: "write",
    flags: [
      { name: "id", type: "string", description: "Ask.", maxLength: 20 },
      { name: "add", type: "string", description: "Words.", maxLength: 600 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: "sylo ledger again --id a1", description: "Again." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`ledger again ${flags.id}`);
    return "Counted.";
  },
);

const ledgerClose = defineCommand(
  {
    namespace: "ledger",
    action: "close",
    summary: "Close an item.",
    gate: "write",
    flags: [
      { name: "id", type: "string", description: "Row.", maxLength: 20 },
      { name: "status", type: "string", description: "Status.", maxLength: 20 },
      { name: "outcome", type: "string", description: "What came of it.", maxLength: 200 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: "sylo ledger close --id a1 --status dropped", description: "Drop." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`ledger close ${flags.id}`);
    if (flags.outcome !== undefined) {
      call.ctx.ran.push(`ledger outcome ${flags.outcome}`);
    }
    return "Closed.";
  },
);

const ledgerHold = defineCommand(
  {
    namespace: "ledger",
    action: "hold",
    summary: "Hold.",
    gate: "write",
    flags: [
      { name: "until", type: "string", description: "Event.", maxLength: 200 },
      { name: "then", type: "string", description: "Work.", maxLength: 300 },
      { name: "after", type: "string", description: "Task.", maxLength: 20 },
      { name: "in", type: "string", description: "Gap.", maxLength: 8 },
      { name: "at", type: "string", description: "Time.", maxLength: 16 },
      { name: "ask", type: "string", description: "Ask.", maxLength: 20 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo ledger hold --until "x" --then "y" --ask a1', description: "Hold." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`ledger hold ${flags.ask}${flags.in === undefined ? "" : ` in ${flags.in}`}${flags.at === undefined ? "" : ` at ${flags.at}`}`);
    return "Holding.";
  },
);

const timeNow = defineCommand(
  {
    namespace: "time",
    action: "now",
    summary: "The clock.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time now", description: "The time now." }],
  },
  async (_flags, call: Call<Ctx>) => {
    call.ctx.ran.push("time now");
    return "20:00";
  },
);

const remoteSend = defineCommand(
  {
    namespace: "remote",
    action: "send",
    summary: "Send to a session.",
    gate: "write",
    flags: [{ name: "text", type: "string", description: "The words.", maxLength: 300 }],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo remote send --text "Go"', description: "Send." }],
  },
  async (_flags, call: Call<Ctx>) => {
    call.ctx.ran.push("remote send");
    return "Sent.";
  },
);

const noteAdd = defineCommand(
  {
    namespace: "note",
    action: "add",
    summary: "Keep a note.",
    gate: "write",
    flags: [
      { name: "text", type: "string", description: "The note.", maxLength: 300 },
      { name: "both", type: "boolean", description: "Both stand." },
    ],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo note add --text "Buy milk"', description: "Keep one." }],
  },
  async (flags, call: Call<Ctx>) => {
    const text = String(flags.text ?? "");
    if (text.includes("unresolvable span")) {
      throw new CommandError({ code: "invalid_flag_value", message: '--text gives a day only as "last tuesday".' });
    }
    // (as the notes desk's one writer refuses it, `keepFact`: the number, or the mark a model reads in its place)
    if (isCardOrBankNumber(text)) {
      return "Not kept: a card number. Cards are added in Wallet on their phone; nothing was saved.";
    }
    // Like the lab's store: words that share a reference and two more words with a note kept before look like its replacement, unless both are said to stand.
    const words = (each: string): Set<string> => new Set(each.toLowerCase().match(/[a-z0-9]+/gu));
    const mine = words(text);
    const before = call.ctx.ran.filter((each) => each.startsWith("note add ")).map((each) => each.slice(9));
    const old = before.findIndex((each) => [...words(each)].filter((word) => mine.has(word)).length >= 3 && mine.has("t6fa6f"));
    if (old >= 0 && flags.both !== true) {
      return `Nothing saved yet: this looks like it replaces #${old + 1}. If both stand, run the same command again with --both.`;
    }
    if (/^Sam's /u.test(text)) {
      return "Not kept: it names someone the words do not.";
    }
    // Like the one writer: a locker or dentist said again with another value is that note changed in place.
    const subject = text.match(/^(.*\b(?:locker|dentist) is) /iu)?.[1]?.toLowerCase();
    const was = subject === undefined ? undefined : before.findLast((each) => each.toLowerCase().startsWith(`${subject} `));
    if (was !== undefined && was !== text) {
      call.ctx.ran.push(`note add ${text}`);
      return `Changed: ${text} (it said ${was})`;
    }
    call.ctx.ran.push(`note add ${text}`);
    if (flags.both === true) {
      call.ctx.ran.push(`both ${text}`);
    }
    // Like the store, which marks a code sensitive on its own.
    return /\bcode\b/iu.test(text) ? `Saved note #${before.length + 1}. It is kept as sensitive.` : `Saved note #${before.length + 1}.`;
  },
);

const scheduleList = defineCommand(
  {
    namespace: "schedule",
    action: "list",
    summary: "Their routines.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo schedule list", description: "List them." }],
  },
  async (_flags, call: Call<Ctx>) => {
    call.ctx.ran.push("schedule list");
    return "Heads-up: last ran 18:25.";
  },
);

const skillRead = defineCommand(
  {
    namespace: "skill",
    action: "read",
    summary: "Read a skill.",
    gate: "read",
    flags: [{ name: "name", type: "string", description: "Which.", maxLength: 40 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo skill read --name notes", description: "Read one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`skill read ${flags.name}`);
    return "The skill.";
  },
);

const refusedStart = defineCommand(
  {
    namespace: "task",
    action: "start",
    summary: "Start a task.",
    gate: "write",
    flags: [
      { name: "title", type: "string", description: "Title.", maxLength: 80 },
      { name: "emoji", type: "string", description: "Emoji.", maxLength: 8 },
      { name: "brief", type: "string", description: "Brief.", maxLength: 600 },
      { name: "browser", type: "boolean", description: "Browser." },
      { name: "url", type: "string", description: "Page.", maxLength: 300 },
    ],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo task start --title "Links" --brief "Find them."', description: "Start one." }],
  },
  async (_flags, call: Call<Ctx>): Promise<string> => {
    call.ctx.ran.push("task start refused");
    throw new CommandError({ code: "not_allowed", message: "Starting tasks isn't allowed here." });
  },
);

function lines(refuse: boolean): CommandLine<Ctx> {
  return CommandLine.build([
    defineNamespace<Ctx>({ name: "task", summary: "Tasks." }, [refuse ? refusedStart : taskStart, taskSteer, taskCancel]),
    defineNamespace<Ctx>({ name: "ledger", summary: "The board." }, [ledgerAsk, ledgerAgain, ledgerClose, ledgerHold]),
    defineNamespace<Ctx>({ name: "time", summary: "The clock." }, [timeNow]),
    defineNamespace<Ctx>({ name: "note", summary: "Notes." }, [noteAdd]),
    defineNamespace<Ctx>({ name: "remote", summary: "Sessions." }, [remoteSend]),
    defineNamespace<Ctx>({ name: "schedule", summary: "Routines." }, [scheduleList]),
    defineNamespace<Ctx>({ name: "skill", summary: "Skills." }, [skillRead]),
  ]);
}

const ask = (n: number, extra: Partial<AskRow> = {}): AskRow => ({
  kind: "ask",
  seqs: [1],
  id: `a${n}`,
  words: `Fix thing number ${n} properly`,
  status: "open",
  lanes: [],
  again: 0,
  at: NOW - n * HOUR,
  updated: NOW - n * HOUR,
  ...extra,
});
const lane = (id: string, extra: Partial<LaneRow> = {}): LaneRow => ({
  kind: "lane",
  id,
  title: `Task ${id}`,
  status: "going",
  files: [],
  asks: [],
  at: NOW - HOUR,
  updated: NOW - HOUR,
  ...extra,
});

/** The board the intake call reads: a flights ask carried by a running task. */
const BOARD = ledgerDigest([ask(1, { seq: 5, lanes: ["4f2a"], words: "Find flights to Lisbon" }), lane("4f2a", { asks: ["a1"], title: "Flights" })], NOW).text;

type Frame = DeltaFrame | MessageFrame;

interface Rig {
  readonly store: MemoryStore;
  readonly frames: Frame[];
  /** The steps the turn showed, in order: its commands and its progress lines. */
  readonly steps: StepFrame[];
  readonly reports: TurnReport[];
  readonly turns: Turns<Ctx>;
  readonly ran: string[];
  readonly briefs: string[];
  readonly failures: unknown[];
  readonly intaken: unknown[];
  readonly shaped: Record<string, unknown>[];
  tick(ms: number): void;
  /** Moves the clock to `at` (when later) and runs the host timers that came due (`setTimer`): a rig made with `timers` only. */
  advanceTo(at: number): Promise<void>;
  send(text: string, extra?: { readonly attachments?: readonly AttachmentRef[]; readonly thread?: string }): Promise<void>;
  release(): Promise<void>;
  ended(count: number): Promise<void>;
  committed(): string[];
}

function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const hostSettled = (given: string[] | undefined): Pick<TurnsHost<Ctx>, "settledLines"> => (given === undefined ? {} : { settledLines: () => given.splice(0) });
const hostSpeculated = (reports: SpeculateReport[] | undefined): Pick<TurnsHost<Ctx>, "speculated"> =>
  reports === undefined ? {} : { speculated: (report) => void reports.push(report) };

/** The host's part for lab's acts: the act and offer hooks the test gives, whether this build does acts, the desk's routines and the reports of `intakeAct`. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one optional member per host method, as the lines beside it
function actsHost(
  acts:
    | {
        readonly on?: boolean;
        readonly ownAct?: TurnsHost<Ctx>["ownAct"];
        readonly remindersAgainst?: TurnsHost<Ctx>["remindersAgainst"];
        readonly offerYes?: TurnsHost<Ctx>["offerYes"];
        readonly stateRead?: TurnsHost<Ctx>["stateRead"];
        readonly standingLines?: TurnsHost<Ctx>["standingLines"];
        readonly keepInstruction?: TurnsHost<Ctx>["keepInstruction"];
        readonly standingRows?: TurnsHost<Ctx>["standingRows"];
        readonly instructionWriter?: TurnsHost<Ctx>["instructionWriter"];
        readonly noteHeld?: TurnsHost<Ctx>["noteHeld"];
        readonly noteWords?: TurnsHost<Ctx>["noteWords"];
        readonly touchedNote?: TurnsHost<Ctx>["touchedNote"];
        readonly nameFromChat?: TurnsHost<Ctx>["nameFromChat"];
        readonly pendingRemind?: TurnsHost<Ctx>["pendingRemind"];
        readonly lapsePending?: TurnsHost<Ctx>["lapsePending"];
        readonly codeTurn?: TurnsHost<Ctx>["codeTurn"];
        readonly records?: () => readonly { readonly id: string; readonly title: string; readonly line: string; readonly started: boolean }[];
        readonly reports?: IntakeActReport[];
      }
    | undefined,
): Partial<TurnsHost<Ctx>> {
  if (acts === undefined) {
    return {};
  }
  return {
    ...(acts.ownAct === undefined ? {} : { ownAct: acts.ownAct }),
    ...(acts.remindersAgainst === undefined ? {} : { remindersAgainst: acts.remindersAgainst }),
    ...(acts.offerYes === undefined ? {} : { offerYes: acts.offerYes }),
    ...(acts.stateRead === undefined ? {} : { stateRead: acts.stateRead }),
    ...(acts.standingLines === undefined ? {} : { standingLines: acts.standingLines }),
    ...(acts.keepInstruction === undefined ? {} : { keepInstruction: acts.keepInstruction }),
    ...(acts.standingRows === undefined ? {} : { standingRows: acts.standingRows }),
    ...(acts.instructionWriter === undefined ? {} : { instructionWriter: acts.instructionWriter }),
    ...(acts.noteHeld === undefined ? {} : { noteHeld: acts.noteHeld }),
    ...(acts.noteWords === undefined ? {} : { noteWords: acts.noteWords }),
    ...(acts.touchedNote === undefined ? {} : { touchedNote: acts.touchedNote }),
    ...(acts.nameFromChat === undefined ? {} : { nameFromChat: acts.nameFromChat }),
    ...(acts.pendingRemind === undefined ? {} : { pendingRemind: acts.pendingRemind }),
    ...(acts.lapsePending === undefined ? {} : { lapsePending: acts.lapsePending }),
    ...(acts.codeTurn === undefined ? {} : { codeTurn: acts.codeTurn }),
    ownActsOn: () => acts.on !== false,
    ...(acts.records === undefined ? {} : { routineRecords: acts.records }),
    intakeAct: (report: IntakeActReport) => acts.reports?.push(report),
  };
}

/** The host's recall and setting-up steps, when the test gives them. */
function recallHost(options: { readonly recall?: TurnsHost<Ctx>["recall"]; readonly phase?: TurnsHost<Ctx>["phase"] }): Partial<TurnsHost<Ctx>> {
  return { ...(options.recall === undefined ? {} : { recall: options.recall }), ...(options.phase === undefined ? {} : { phase: options.phase }) };
}

/** Lab's taste sheet as the host gives it (`TurnsHost.tastes`), when the test gives one. */
function tastesHost(tastes: ((turnId: string, words: string, domains: readonly string[]) => Promise<string | undefined>) | undefined): Partial<TurnsHost<Ctx>> {
  return tastes === undefined ? {} : { tastes };
}

/**
 * Timers the test runs itself (`TurnsHost.setTimer`), when `on`: one comes due only when `runDue` is called with a time at or past it, in the order they come due.
 * Off, the host has none and the turns use their own (`setTimeout`).
 */
function testTimers(clock: () => number, on: boolean): { readonly host: Pick<TurnsHost<Ctx>, "setTimer" | "clearTimer">; runDue(now: number): void } {
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  let handles = 0;
  const host: Pick<TurnsHost<Ctx>, "setTimer" | "clearTimer"> = {
    setTimer: (run, ms) => {
      timers.set(++handles, { at: clock() + ms, run });
      return handles;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  };
  return {
    host: on ? host : {},
    runDue: (now) => {
      for (const [id, timer] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
        if (timer.at <= now && timers.has(id)) {
          timers.delete(id);
          timer.run();
        }
      }
    },
  };
}

/** The rig's own intake times, where a test names them. */
const intakeTimes = (options: { readonly intakeMs?: number; readonly intakeStallMs?: number }): Pick<TurnsOptions, "intakeMs" | "intakeStallMs"> => ({
  ...(options.intakeMs === undefined ? {} : { intakeMs: options.intakeMs }),
  ...(options.intakeStallMs === undefined ? {} : { intakeStallMs: options.intakeStallMs }),
});

/** The rig's apps the person built and accounts they connected, each only when the test gives it. */
function theirAppsHost(options: {
  readonly podApps?: TurnsHost<Ctx>["podApps"];
  readonly connectedApps?: TurnsHost<Ctx>["connectedApps"];
}): Partial<TurnsHost<Ctx>> {
  return {
    ...(options.podApps === undefined ? {} : { podApps: options.podApps }),
    ...(options.connectedApps === undefined ? {} : { connectedApps: options.connectedApps }),
  };
}

function rig(
  model: StreamFn,
  options: {
    /** The host's word on where a turn came from (`TurnsHost.slackTier`). */
    readonly slack?: TurnsHost<Ctx>["slackTier"];
    readonly intake?: boolean;
    readonly intakeMs?: number;
    /** How long the lab's intake calls may say nothing in all (`TurnsOptions.intakeStallMs`). */
    readonly intakeStallMs?: number;
    readonly refuse?: boolean;
    readonly store?: MemoryStore;
    readonly board?: string;
    readonly claimed?: string[][];
    /** The claim check says yes, so the turn earns its follow-up. */
    readonly follows?: true;
    readonly started?: (turns: Turns<Ctx>) => void;
    readonly timeZone?: string;
    /** The person's language as their settings hold it. */
    readonly language?: string;
    /** The model a chat is given; unset, one model answers everywhere. */
    readonly modelFor?: (thread: string | undefined) => StreamFn | undefined;
    readonly personName?: string;
    /** The outcomes of cards a turn opened, waiting for a turn. */
    readonly outcomes?: OutcomeInbox;
    /** The routine titles the host offers the intake call. */
    readonly routineTitles?: () => Promise<readonly string[]>;
    /** The apps the person built, and the accounts they connected, that the host offers the intake call. */
    readonly podApps?: TurnsHost<Ctx>["podApps"];
    readonly connectedApps?: TurnsHost<Ctx>["connectedApps"];
    /** Lab's acts: the host part (`ownAct`, `ownActsOn`), the desk's routines with ids, and the reports of `intakeAct`. */
    readonly acts?: {
      readonly on?: boolean;
      readonly ownAct?: TurnsHost<Ctx>["ownAct"];
      readonly remindersAgainst?: TurnsHost<Ctx>["remindersAgainst"];
      readonly offerYes?: TurnsHost<Ctx>["offerYes"];
      readonly stateRead?: TurnsHost<Ctx>["stateRead"];
      readonly standingLines?: TurnsHost<Ctx>["standingLines"];
      readonly keepInstruction?: TurnsHost<Ctx>["keepInstruction"];
      readonly standingRows?: TurnsHost<Ctx>["standingRows"];
      readonly instructionWriter?: TurnsHost<Ctx>["instructionWriter"];
      readonly noteHeld?: TurnsHost<Ctx>["noteHeld"];
      readonly noteWords?: TurnsHost<Ctx>["noteWords"];
      readonly touchedNote?: TurnsHost<Ctx>["touchedNote"];
      readonly nameFromChat?: TurnsHost<Ctx>["nameFromChat"];
      readonly pendingRemind?: TurnsHost<Ctx>["pendingRemind"];
      readonly lapsePending?: TurnsHost<Ctx>["lapsePending"];
      readonly codeTurn?: TurnsHost<Ctx>["codeTurn"];
      readonly records?: () => readonly { readonly id: string; readonly title: string; readonly line: string; readonly started: boolean }[];
      readonly reports?: IntakeActReport[];
    };
    /** The folders of their coding sessions the host saw lately (`TurnsHost.sessionFolders`). */
    readonly sessionFolders?: readonly string[];
    /** The Macs the host says are linked and online (`TurnsHost.macs`). */
    readonly macs?: { readonly linked: number; readonly online: number };
    /** The host's fresh listing of their coding sessions, called when the plan holds a session ask. */
    readonly freshSessions?: () => Promise<void>;
    /** How the chat turn runs, and the turns a host that carries a turn on as a task was asked to carry on. */
    readonly way?: MessageTurnWay;
    /** Where the host's reports of a first call made ahead go (`speculated`). */
    readonly speculated?: SpeculateReport[];
    /** The host's answer to whether the one writer refused a card number in a turn (`cardRefused`); absent, the host has no Wallet line. */
    readonly cardRefused?: (turnId: string) => boolean;
    /** The turns keep their work, as lab's do (`keepsWork`). */
    readonly keepsWork?: true;
    /** Lab (`standingTastes`): the host's taste sheet for a fits turn (`TurnsHost.tastes`). */
    readonly tastes?: (turnId: string, words: string, domains: readonly string[]) => Promise<string | undefined>;
    /** The host's recall for the person's words (`TurnsHost.recall`), and the turn's setting-up steps as they begin (`TurnsHost.phase`). */
    readonly recall?: TurnsHost<Ctx>["recall"];
    readonly phase?: TurnsHost<Ctx>["phase"];
    /** What code settled before the message, given once (`TurnsHost.settledLines`). */
    readonly settled?: string[];
    /** The held first line's and the silence guard's timers are the test's own (`TurnsHost.setTimer`): they run only when the clock is moved with `advanceTo`. */
    readonly timers?: true;
  } = {},
): Rig {
  const store = options.store ?? memoryStore();
  const frames: Frame[] = [];
  const steps: StepFrame[] = [];
  const reports: TurnReport[] = [];
  const ran: string[] = [];
  const briefs: string[] = [];
  const failures: unknown[] = [];
  const intaken: unknown[] = [];
  const shaped: Record<string, unknown>[] = [];
  const commandLine = lines(options.refuse === true);
  let now = 0;
  let scheduled: number | undefined;
  let routing = false;
  let nextId = 0;
  let clientIds = 0;
  const wake = (at: number, route: boolean): void => {
    scheduled = at;
    routing = route;
  };
  const timers = testTimers(() => now, options.timers === true);
  const host: TurnsHost<Ctx> = {
    ...timers.host,
    ...(options.macs === undefined ? {} : { macs: () => options.macs }),
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: (thread) => (options.modelFor === undefined ? model : options.modelFor(thread)),
    tool: () => ({ commandLine, ctx: { ran, briefs, ...(options.started === undefined ? {} : { started: () => options.started?.(turns) }) } }),
    send: (frame) => {
      if (frame.type === "delta" || frame.type === "message") {
        frames.push(frame);
      }
      if (frame.type === "step") {
        steps.push(frame);
      }
    },
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `m${++nextId}`,
    driveAt: (at) => wake(at, false),
    routeAt: (at) => wake(at, true),
    starved: () => {},
    ended: (report) => {
      reports.push(report);
    },
    failed: (error) => failures.push(error),
    ...(options.slack === undefined ? {} : { slackTier: options.slack }),
    intaken: (report) => intaken.push(report),
    planShaped: (report) => shaped.push({ ...report }),
    ...hostSpeculated(options.speculated),
    ...hostSettled(options.settled),
    ...(options.claimed === undefined
      ? {}
      : {
          claimed: async (_reply: string, ledger: readonly string[]) => {
            options.claimed?.push([...ledger]);
            return options.follows === true;
          },
        }),
    ...(options.outcomes === undefined ? {} : { outcomes: options.outcomes }),
    workLedger: { digest: async () => ({ text: options.board ?? BOARD }), settled: async () => undefined },
    ...(options.routineTitles === undefined ? {} : { routineTitles: options.routineTitles }),
    ...theirAppsHost(options),
    ...actsHost(options.acts),
    ...(options.freshSessions === undefined ? {} : { freshSessions: options.freshSessions }),
    ...(options.sessionFolders === undefined ? {} : { sessionFolders: async () => options.sessionFolders ?? [] }),
    ...(options.cardRefused === undefined ? {} : { cardRefused: options.cardRefused }),
    ...tastesHost(options.tastes),
    ...recallHost(options),
    ...(options.timeZone === undefined && options.personName === undefined && options.language === undefined
      ? {}
      : {
          settings: () => ({
            ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
            ...(options.personName === undefined ? {} : { name: options.personName }),
            ...(options.language === undefined ? {} : { language: options.language }),
          }),
        }),
  };
  const turns = new Turns(host, {
    ...(options.intake === false ? {} : { intake: true as const }),
    ...intakeTimes(options),
    ...(options.way === undefined ? {} : { message: options.way }),
    ...(options.keepsWork === true ? { keepsWork: true as const } : {}),
  });
  return {
    store,
    frames,
    steps,
    reports,
    turns,
    ran,
    briefs,
    failures,
    intaken,
    shaped,
    tick: (ms) => {
      now += ms;
    },
    advanceTo: async (at) => {
      now = Math.max(now, at);
      timers.runDue(now);
      await settled();
    },
    send: async (text, extra = {}) => {
      const stored = await store.transcript.admit({ from: "person", text, clientMessageId: `client-${++clientIds}`, ...extra }, now);
      turns.admit(stored.message);
    },
    release: async () => {
      await expect.poll(() => scheduled).toBeDefined();
      now = Math.max(now, scheduled ?? now);
      scheduled = undefined;
      if (routing) {
        turns.route();
      }
      void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      await settled();
    },
    ended: (count) => expect.poll(() => reports.length).toBeGreaterThanOrEqual(count),
    committed: () => frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])),
  };
}

/** The intake call's reply: a first line and a plan. */
function planText(ack: string, items: readonly object[], answered?: true): readonly string[] {
  const json = JSON.stringify({ ack, items, ...(answered === true ? { answered } : {}) });
  const cut = Math.floor(json.length / 3);
  return [json.slice(0, cut), json.slice(cut, cut * 2), json.slice(cut * 2)];
}

const isIntake = (context: { readonly messages: readonly unknown[]; readonly systemPrompt?: string }): boolean =>
  (context.systemPrompt ?? JSON.stringify(context.messages[0])).includes(INTAKE_INSTRUCTION.slice(0, 40));

interface Pair {
  readonly streamFn: StreamFn;
  readonly intake: ModelCall[];
  readonly run: ModelCall[];
  /** What had happened when the run's model was first called. */
  readonly atFirstRun: () => { readonly ran: string[]; readonly deltas: number } | undefined;
}

/** One model for the turn: the intake call is told apart by its instruction and answered from `intake`, every other call from `run`. */
function pair(intake: readonly Scripted[], run: readonly Scripted[], watch?: { readonly ran: () => string[]; readonly deltas: () => number }): Pair {
  const intakeModel = scriptedModel(intake, undefined, { answersIntake: true });
  const runModel = scriptedModel(run);
  let first: { ran: string[]; deltas: number } | undefined;
  const streamFn: StreamFn = (model, context, options) => {
    if (isIntake(context)) {
      return intakeModel.streamFn(model, context, options);
    }
    if (first === undefined && watch !== undefined) {
      first = { ran: [...watch.ran()], deltas: watch.deltas() };
    }
    return runModel.streamFn(model, context, options);
  };
  return { streamFn, intake: intakeModel.calls as ModelCall[], run: runModel.calls as ModelCall[], atFirstRun: () => first };
}

const userTexts = (call: ModelCall | undefined): string[] => (call?.messages ?? []).filter((message) => message.role === "user").map(textOf);

const THREE = [
  { words: "find flights to Lisbon", route: "new", title: "Flights", brief: "Find flights to Lisbon." },
  { words: "fix the money type", route: "new", title: "Money type", brief: "Use integer cents." },
  { words: "update the README", route: "new", title: "README", brief: "Update the README." },
];

const FLIGHTS = THREE[0] as (typeof THREE)[number];

/** An item the plan leaves to the turn's own model, which keeps that model running beside the starts. */
const ASKED = { words: "and what is a cent", route: "answer" };

describe("a card number typed in chat never reaches a model", () => {
  // The payment processors' public test number: no one's card.
  const Card = "4242 4242 4242 4242";
  const Way: MessageTurnWay = {};
  // The card with its expiry and its code on one line, as a person types it to pay.
  const said = `my card number is ${Card} 12/27 123, save it`;
  const read = "my card number is [card number], save it";
  /** Everything every model call of the turn was sent: the system prompt, the messages as the model read them and the tools. */
  const sent = (model: Pair): string => JSON.stringify([...model.intake, ...model.run].map((call) => [call.wire, call.state, call.options]));
  /** The person's messages as the store keeps them, which is what a device is sent. */
  const stored = (sylo: Rig): string[] =>
    sylo.store.messages.flatMap((message) => (message.from === "person" ? [(message as unknown as { readonly text: string }).text] : []));
  const notes = (ran: readonly string[]): string[] => ran.filter((each) => each.startsWith("note add"));

  for (const [mode, way] of [["the loop", undefined]] as const) {
    test(`${mode}: the intake call and the turn read the mark, a later turn's history too, and the stored message keeps the digits`, async () => {
      const model = pair(
        [
          { text: planText("", [{ words: read, route: "answer", keep: [{ fact: "{user}'s card number is [card number]", quote: read }] }]) },
          { text: planText("", [{ words: "thanks", route: "answer" }]) },
        ],
        [{ text: ["Cards go in Wallet."] }, { text: ["Any time."] }],
      );
      const sylo = rig(model.streamFn, way === undefined ? {} : { way });
      await sylo.send(said);
      await sylo.release();
      await sylo.ended(1);
      // A second turn replays the first message as history.
      await sylo.send("thanks");
      await sylo.release();
      await sylo.ended(2);
      expect(model.intake.length).toBeGreaterThanOrEqual(1);
      expect(model.run.length).toBeGreaterThanOrEqual(2);
      expect(sent(model)).not.toMatch(/4242|12\/27/u);
      expect(sent(model)).toContain(read);
      // The message the store keeps, which the devices are sent, is as it was typed.
      expect(stored(sylo)).toEqual([said, "thanks"]);
      // Nothing is noted from it.
      expect(notes(sylo.ran)).toEqual([]);
      expect(JSON.stringify([sylo.frames, sylo.steps, sylo.briefs])).not.toMatch(/4242/u);
    });

    test(`${mode}: a card number in a message that joins a running turn is masked as it reaches the model`, async () => {
      const working = Promise.withResolvers<void>();
      const joined = "and pay with 4242.4242.4242.4242";
      const model = pair(
        [{ text: planText("", [{ words: "book it", route: "answer" }]) }, { text: planText("", [{ words: "and pay with [card number]", route: "answer" }]) }],
        [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Cards go in Wallet."] }, { text: ["Ok."] }],
      );
      const sylo = rig(model.streamFn, way === undefined ? {} : { way });
      await sylo.send("book it");
      await sylo.release();
      await expect.poll(() => model.run.length).toBe(1);
      sylo.tick(1000);
      await sylo.send(joined);
      await sylo.release();
      await expect.poll(() => model.intake.length).toBe(2);
      working.resolve();
      await sylo.ended(1);
      expect(sent(model)).toContain("and pay with [card number]");
      expect(sent(model)).not.toMatch(/4242/u);
      // (a message that joins a running turn is how the rig steers one: it reaches the model the turn is already asking)
      expect(stored(sylo)).toEqual(["book it", joined]);
    });
  }

  test("lab: code tells the turn it was a card number and that nothing was saved, from the masked words alone", async () => {
    const model = pair([{ text: planText("", [{ words: read, route: "answer", keep: [{ fact: read, quote: read }] }]) }], [{ text: ["That goes in Wallet."] }]);
    const sylo = rig(model.streamFn, { way: Way });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.run[0]).join("\n")).toMatch(/\[Not kept: a card number\. Cards are added in Wallet on their phone; nothing was saved\./u);
    expect(sent(model)).not.toMatch(/4242/u);
  });
});

describe("code's Wallet line is said once for a card turn, under its first message (`withWalletLine`)", () => {
  const withWallet = (texts: readonly string[]): string[] => texts.filter((text) => text.includes(WALLET_LINE));

  test("a reply that runs on past a frame into a second message ends only one of them with it: the first is full, so the second", async () => {
    const asked = "what is a mortgage?";
    const long = "A mortgage is a loan against a home. ".repeat(Math.ceil((MAX_TEXT + 2000) / 37));
    const model = pair([{ text: planText("", [{ words: asked, route: "answer" }]) }], [{ text: [long] }]);
    const sylo = rig(model.streamFn, { cardRefused: () => true });
    await sylo.send(asked);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed().length).toBeGreaterThanOrEqual(2);
    expect(withWallet(sylo.committed())).toEqual([sylo.committed()[1]]);
  });

  test("the line never takes a message past a frame: a full message leaves it to the next one", async () => {
    const asked = "what is a mortgage?";
    const long = "A mortgage is a loan against a home. ".repeat(Math.ceil((MAX_TEXT + 2000) / 37));
    const model = pair([{ text: planText("", [{ words: asked, route: "answer" }]) }], [{ text: [long] }]);
    const sylo = rig(model.streamFn, { cardRefused: () => true });
    await sylo.send(asked);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed().length).toBeGreaterThanOrEqual(2);
    expect(sylo.committed().filter((text) => text.length > MAX_TEXT)).toEqual([]);
    expect(withWallet(sylo.committed())).toHaveLength(1);
  });

  test("a last message the line would take past a frame is followed by the line as a message of its own", async () => {
    const asked = "what is a mortgage?";
    const long = "A mortgage is a loan against a home. ".repeat(Math.floor((MAX_TEXT - 40) / 37)).trim();
    const model = pair([{ text: planText("", [{ words: asked, route: "answer" }]) }], [{ text: [long] }]);
    const sylo = rig(model.streamFn, { cardRefused: () => true });
    await sylo.send(asked);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual([long, WALLET_LINE]);
  });

  test("a scam warning about a pasted email's bank details is the reply, with the account line under it (its invoice number is no card's digits)", async () => {
    const said = "email from our supplier:\nPay invoice #4471 ($8,250) to IBAN GB29 NWBK 6016 1331 9268 19 from now on.\nanything I need to do about this?";
    const warning = "That's a scam, don't pay invoice #4471. Call them on a number you already have saved.";
    const model = pair([{ text: planText("", [{ words: "anything I need to do about this?", route: "answer" }]) }], [{ text: [warning] }]);
    const sylo = rig(model.streamFn, { keepsWork: true, cardRefused: () => false });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual([`${warning}\n\n${ACCOUNT_LINE}`]);
  });

  test("the account line owed by a message it did not fit in is said as a message of its own, in its own words", async () => {
    const said = "what is a mortgage? my IBAN is GB29 NWBK 6016 1331 9268 19";
    const long = "A mortgage is a loan against a home. ".repeat(Math.floor((MAX_TEXT - 40) / 37)).trim();
    const model = pair([{ text: planText("", [{ words: "what is a mortgage?", route: "answer" }]) }], [{ text: [long] }]);
    const sylo = rig(model.streamFn, { keepsWork: true, cardRefused: () => true });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual([long, ACCOUNT_LINE]);
  });
});

describe("a routine ask is left to the turn", () => {
  const RunHeadsup = [{ words: "Run my Heads-up now", route: "answer" }];

  test("the titles of their routines are in the intake call's message, on the starting path and the joining path alike, and the report counts them", async () => {
    const working = Promise.withResolvers<void>();
    const model = pair(
      [{ text: planText("", RunHeadsup) }, { text: planText("", [{ words: "and my morning plan", route: "answer" }]) }],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn, { routineTitles: async () => ["Heads-up", "Morning plan"] });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("and my morning plan");
    await sylo.release();
    await expect.poll(() => model.intake.length).toBe(2);
    working.resolve();
    await sylo.ended(1);
    for (const call of model.intake) {
      expect(userTexts(call).join("\n")).toContain('<routines>\n["Heads-up","Morning plan"]\n</routines>');
    }
    expect(sylo.intaken).toEqual([expect.objectContaining({ routines: 2 }), expect.objectContaining({ routines: 2 })]);
  });

  test("a host that cannot read them still makes the call, with none, and reports the failure", async () => {
    const model = pair([{ text: planText("", RunHeadsup) }], [{ text: ["Nothing to add."] }]);
    const boom = new Error("desk unreadable");
    const sylo = rig(model.streamFn, {
      routineTitles: async () => {
        throw boom;
      },
    });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(1);
    expect(userTexts(model.intake[0]).join("\n")).toContain("<routines>\n(none)\n</routines>");
    expect(sylo.failures).toContain(boom);
    expect(sylo.intaken).toEqual([expect.objectContaining({ routines: 0 })]);
  });

  test("the apps they built and the accounts they connected are in the intake call's message, and an ask of one of their apps is the turn's, starting no task", async () => {
    const plan = [
      { words: "Tick today's water in my habit tracker", wants: "done", route: "new", apps: true, browser: true, title: "Tick water", brief: "Tick water." },
    ];
    const model = pair([{ text: planText("", plan) }], [{ text: ["Ticked."] }]);
    const sylo = rig(model.streamFn, {
      podApps: () => [{ id: "daily-habits", title: "Daily habits" }],
      connectedApps: () => ["Notion"],
    });
    await sylo.send("Tick today's water in my habit tracker");
    await sylo.release();
    await sylo.ended(1);
    const asked = userTexts(model.intake[0]).join("\n");
    expect(asked).toContain(`<apps>\n${JSON.stringify([{ id: "daily-habits", title: "Daily habits" }])}\n</apps>`);
    expect(asked).toContain('<connected>\n["Notion"]\n</connected>');
    expect(model.run).toHaveLength(1);
    expect(sylo.intaken).toEqual([expect.objectContaining({ newRouted: 0 })]);
  });

  test("a host that cannot read its apps still makes the call, without that block, and reports the failure", async () => {
    const model = pair([{ text: planText("", RunHeadsup) }], [{ text: ["Nothing to add."] }]);
    const boom = new Error("registry unreadable");
    const sylo = rig(model.streamFn, {
      podApps: () => {
        throw boom;
      },
    });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.intake[0]).join("\n")).not.toContain("<apps>");
    expect(sylo.failures).toContain(boom);
  });

  test("a mode that keeps no routine list offers none: the block holds (none)", async () => {
    const model = pair([{ text: planText("", RunHeadsup) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.intake[0]).join("\n")).toContain("<routines>\n(none)\n</routines>");
  });

  test("an answer plan for the run starts no task and shows no line, and the turn's model is told it is left for it", async () => {
    // the promise is sent back for a check, and the call that follows it says nothing: the promise is then the one message
    const model = pair([{ text: planText("", RunHeadsup) }], [{ text: ["Running it now."] }, { text: [] }]);
    const sylo = rig(model.streamFn, { routineTitles: async () => ["Heads-up"] });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
    // No first line from the intake call: the first thing the person reads is the turn's own.
    expect(sylo.committed()[0]).toBe("Running it now.");
    expect(sylo.committed()).not.toContain("");
    expect(userTexts(model.run[0]).join("\n")).toContain('left for you: "Run my Heads-up now"');
    expect(sylo.intaken).toEqual([expect.objectContaining({ outcome: "planned", items: 1, routines: 1, routes: { answer: 1 } })]);
  });
});

describe("work goes to Sylo's own computer while no connected computer is online", () => {
  const job = {
    words: "show me the test output again",
    route: "new",
    wants: "done",
    sessions: true,
    title: "Test output",
    brief: "Run the tests again and show the output.",
  };

  test("a plan that marked the job for their sessions starts a plain task, never a session start, when every linked computer is offline", async () => {
    const model = pair([{ text: planText("On it.", [job]) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { way: {}, macs: { linked: 1, online: 0 }, sessionFolders: ["csv-tool"] });
    await sylo.send("show me the test output again");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.briefs).toEqual(["Run the tests again and show the output."]);
    expect(sylo.committed().join("\n")).not.toContain("None of your Macs");
    // the intake call was shown no session folder to pick one by
    expect(JSON.stringify(model.intake)).not.toContain("csv-tool");
  });

  test("with a computer online the same plan is left to the conversation, which reaches the session itself: no task starts one", async () => {
    const model = pair([{ text: planText("On it.", [job]) }], [{ text: ["Started it in your session."] }]);
    const sylo = rig(model.streamFn, { way: {}, macs: { linked: 1, online: 1 }, sessionFolders: ["csv-tool"] });
    await sylo.send("show me the test output again");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.briefs).toEqual([]);
    expect(sylo.ran.some((each) => each.startsWith("task start"))).toBe(false);
    expect(model.run).toHaveLength(1);
    expect(sylo.intaken).toEqual([expect.objectContaining({ outcome: "planned", items: 1 })]);
  });
});

describe("lab: one long ask is one run and at most one task", () => {
  const longAsk = "find flights to Lisbon, fix the money type, update the README";
  const labWay: MessageTurnWay = {};

  test("a message the plan split into three jobs starts one task, whose brief holds the other two, and the turn's model is never called", async () => {
    const model = pair([{ text: planText("On it.", THREE) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { way: labWay });
    await sylo.send(longAsk);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Flights"]);
    expect(sylo.briefs.join("\n")).toContain("Also: Use integer cents.");
    expect(sylo.briefs.join("\n")).toContain("Also: Update the README.");
    expect(model.run).toHaveLength(0);
  });

  test("a message whose jobs name the person's session folders, their computer on, starts one task and no coding session", async () => {
    const jobs = [
      { words: "book the flights in trips", route: "new", wants: "done", title: "Flights", brief: "Book the flights." },
      { words: "check Stripe in csv-tool", route: "new", wants: "done", title: "Stripe", brief: "Check Stripe." },
      { words: "read the notes in trips", route: "new", wants: "done", title: "Notes", brief: "Read the notes." },
    ];
    const model = pair([{ text: planText("On it.", jobs) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { way: labWay, macs: { linked: 1, online: 1 }, sessionFolders: ["trips", "csv-tool"] });
    await sylo.send("book the flights in trips, check Stripe in csv-tool, read the notes in trips");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Flights"]);
    expect(sylo.briefs).toEqual(["Book the flights. Also: Check Stripe. Also: Read the notes."]);
    expect(sylo.briefs.join("\n")).not.toContain("sylo remote start");
  });

  test("a message the plan split into a plain job and a browser job starts one task, in a browser, whose brief holds both", async () => {
    // One ask, two jobs: one reads their calendar, one looks for a table on a site. Two tasks would each answer the whole ask, and could pick two evenings.
    const jobs = [
      { words: "find the one evening I'm free", route: "new", title: "Free evening", brief: "Find the one free evening." },
      { words: "line up an anniversary dinner", route: "new", title: "Anniversary dinner", brief: "Line up a table that evening.", browser: true },
    ];
    const model = pair([{ text: planText("On it.", jobs) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { way: labWay });
    const before = browserStarts.length;
    await sylo.send("find the one evening I'm free and line up an anniversary dinner");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Free evening"]);
    expect(browserStarts.slice(before)).toEqual(["Free evening"]);
    expect(sylo.briefs).toEqual(["Find the one free evening. Also: Line up a table that evening."]);
    expect(model.run).toHaveLength(0);
  });

  test("lab's family, with no status packet, still starts one task for a message the plan split into three jobs", async () => {
    const model = pair([{ text: planText("On it.", THREE) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { way: {} });
    await sylo.send(longAsk);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Flights"]);
    expect(sylo.briefs.join("\n")).toContain("Also: Update the README.");
  });
});

describe("a turn that reads the person's words first", () => {
  test("holds for the time they gave, read on their own clock: a gap as --in, a clock time as --at, and the call is told the clock", async () => {
    for (const [wait, ran] of [
      ["15m", "ledger hold in 15m"],
      ["1970-01-01T17:00", "ledger hold at 1970-01-01T17:00"],
      ["soon", "ledger hold"],
    ] as const) {
      const model = pair(
        [{ text: planText("Holding.", [{ words: "at five tell me", route: "hold", until: "five o'clock", then: "tell them", wait }]) }],
        [{ text: ["Nothing to add."] }],
      );
      const sylo = rig(model.streamFn, { timeZone: "Asia/Tokyo" });
      await sylo.send("at five tell me where the release table stands");
      await sylo.release();
      await sylo.ended(1);
      expect(sylo.ran.filter((each) => each.startsWith("ledger hold")).map((each) => each.replace(/ a\d+/u, ""))).toEqual([ran]);
      expect(JSON.stringify(model.intake[0])).toContain("<now>Thursday 1970-01-01 09:00 Asia/Tokyo</now>");
    }
  });

  test("starts a browser item in their Chrome when the plan says so, and tells the starts the plan's from the model's for the same message", async () => {
    const marks: unknown[] = [];
    const model = pair(
      [
        {
          text: planText("On it.", [
            { words: "sign in to Evernote in my Chrome", route: "new", title: "Evernote", brief: "Sign in.", browser: true, in: "chrome" },
            ASKED,
          ]),
        },
      ],
      [{ commands: ['sylo task start --title "Evernote again" --brief "Sign in." --browser --in chrome'] }, { text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn, {
      started: (turns) => marks.push(turns.intake(turns.in(undefined).current() ?? "")),
    });
    await sylo.send("sign in to Evernote in my Chrome");
    await sylo.send("and what is a cent");
    await sylo.release();
    await sylo.ended(1);
    // The plan's command carries the place; the receipt names it for the turn.
    expect(sylo.ran.slice(0, 2)).toEqual(["task start Evernote", "in chrome"]);
    expect(userTexts(model.run[0]).join("\n")).toContain('ran: started "Evernote" in their Chrome (t');
    // The plan's start is marked as the plan's, the model's is not; the plan left a question for the model.
    expect(marks).toEqual([
      { executing: true, left: true },
      { executing: false, left: true },
    ]);
  });

  test("a plan that leaves an item to the model says so to the starts of that message", async () => {
    const marks: unknown[] = [];
    const model = pair(
      [
        {
          text: planText("On it.", [
            { words: "sign in to Evernote", route: "new", title: "Evernote", brief: "Sign in.", browser: true },
            { words: "and what do you think of the plan", route: "answer" },
          ]),
        },
      ],
      [{ text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn, { started: (turns) => marks.push(turns.intake(turns.in(undefined).current() ?? "")) });
    await sylo.send("sign in to Evernote");
    await sylo.send("and what do you think of the plan");
    await sylo.release();
    await sylo.ended(1);
    expect(marks).toEqual([{ executing: true, left: true }]);
  });

  test("P1-r: a plain yes still sets the offer it answers when the intake made no plan, and the turn reads the receipt", async () => {
    const asked: (readonly number[])[] = [];
    const model = pair([{ fail: true }, { fail: true }], [{ text: ["Set."] }]);
    const sylo = rig(model.streamFn, {
      intakeMs: 40,
      acts: {
        offerYes: async (seqs) => {
          asked.push(seqs);
          return { kind: "remind", outcome: "ran", line: "Reminder set for Friday at 9 am." };
        },
      },
    });
    await sylo.send("Yes please");
    await sylo.release();
    await sylo.ended(1);
    expect(asked).toHaveLength(1);
    expect(userTexts(model.run[0]).join("\n")).toContain("Reminder set for Friday at 9 am.");
    expect(sylo.intaken).toEqual([expect.objectContaining({ outcome: "unplanned" })]);
  });

  test("uses the plan of the second call when the first failed fast, and the run reads no route line", async () => {
    const plan = { text: planText("", [{ words: "what is a cent", route: "answer", wants: "know" }]) };
    const model = pair([{ fail: true }, plan], [{ text: ["A hundredth of a dollar."] }]);
    const sylo = rig(model.streamFn, { intakeMs: 200 });
    await sylo.send("what is a cent");
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(2);
    expect(userTexts(model.run[0]).join("\n")).not.toContain(UNSORTED_ASK_ROUTE);
  });

  test("R9-r2: in the lab mode a call that ran out of time is asked once more, and its plan is used; two that run out of time leave the message to the turn's model with nothing saved by code", async () => {
    const plan = { text: planText("", [{ words: "what is a cent", route: "answer", wants: "know" }]) };
    const stalled = { text: [], stall: true as const };
    const way: MessageTurnWay = {};
    const model = pair([stalled, plan], [{ text: ["A hundredth of a dollar."] }]);
    const sylo = rig(model.streamFn, { intakeMs: 40, way });
    await sylo.send("what is a cent");
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(2);
    expect(sylo.intaken).toEqual([expect.objectContaining({ outcome: "planned" })]);
    expect(model.run.map((call) => userTexts(call).join("\n")).join("\n")).not.toContain(UNSORTED_ASK_ROUTE);
    const none = pair([stalled, stalled], [{ text: ["Noted."] }]);
    const acted: string[] = [];
    const quiet = rig(none.streamFn, {
      intakeMs: 40,
      way,
      acts: {
        ownAct: async (_seqs, act) => {
          acted.push(act.kind);
          return { kind: "note" as const, outcome: "ran" as const, note: 1, text: "x", line: "Saved note #1." };
        },
      },
    });
    await quiet.send("Make a note: the garage code is 4471");
    await quiet.release();
    await quiet.ended(1);
    expect(none.intake).toHaveLength(2);
    expect(acted).toEqual([]);
    expect(none.run).toHaveLength(1);
  });

  // Breaks if a lab turn waits out the intake call's whole 12 s (and a second call's 8 s) on an endpoint that took the call and says nothing.
  test("an intake call that says nothing is let go once the stall limit passes, and the turn's model answers without a plan", async () => {
    const stalled = { text: [], stall: true as const };
    const model = pair([stalled, stalled], [{ text: ["A hundredth of a dollar."] }]);
    const sylo = rig(model.streamFn, { intakeStallMs: 300 });
    await sylo.send("what is a cent");
    await sylo.release();
    await expect.poll(() => model.run.length, { timeout: 3_000 }).toBe(1);
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["A hundredth of a dollar."]);
    expect(sylo.intaken).toEqual([expect.objectContaining({ outcome: "unplanned" })]);
  });

  test("a planned turn never reads the route line", async () => {
    const model = pair([{ text: planText("On it.", [FLIGHTS]) }], [{ text: ["Ok."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(1);
    expect(model.run.map((call) => userTexts(call).join("\n")).join("\n")).not.toContain(UNSORTED_ASK_ROUTE);
  });

  test("shows nothing of a call that runs out of time before its plan is whole: the turn answers as it would have", async () => {
    const model = pair([{ text: ['{"ack":"Starting the'], stall: true }], [{ text: ["Looking."] }]);
    const sylo = rig(model.streamFn, { intakeMs: 40 });
    await sylo.send("flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["Looking."]);
    expect(sylo.frames.some((frame) => frame.type === "delta" && frame.text.includes("Starting"))).toBe(false);
    expect(userTexts(model.run[0]).join("\n")).not.toContain("[Done for this message");
    expect(sylo.ran).toEqual([]);
  });

  test("uses a plan saved before a restart and neither calls the model again nor starts anything twice", async () => {
    const store = memoryStore();
    const model = pair([], [{ text: ["Checking."] }]);
    const sylo = rig(model.streamFn, { store });
    await sylo.send("flights to Lisbon");
    // What a turn wrote before it was cut off: the first line went out and the plan was kept, with its commands not known to have ended.
    await store.checkpoints.put(
      INTAKE_KEY,
      new TextEncoder().encode(
        JSON.stringify([
          {
            seqs: [1],
            state: "pending",
            ack: "Starting the flights.",
            line: '[Done for this message: you said "Starting the flights."; some of it may not have run: check sylo task peek and the board]',
            plan: { ack: "Starting the flights.", items: [FLIGHTS] },
          },
        ]),
      ),
    );
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(0);
    expect(sylo.ran).toEqual([]);
    expect(userTexts(model.run[0]).join("\n")).toContain("some of it may not have run");
    // And it is gone once the turn that took the message has ended.
    expect(await store.checkpoints.get(INTAKE_KEY)).toBeUndefined();
  });

  test("steers a task a message that joins the turn is about, once, with the first line committed and the turn told", async () => {
    const working = Promise.withResolvers<void>();
    const steerPlan = [{ words: "use United instead", route: "steer", target: "4f2a", brief: "Use United instead." }];
    const model = pair(
      [{ text: planText("Passing that on.", [{ words: "book it", route: "answer" }]) }, { text: planText("Telling the flights task.", steerPlan) }],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("book it");
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("use United instead");
    await sylo.release();
    await expect.poll(() => sylo.ran.includes("task steer 4f2a")).toBe(true);
    working.resolve();
    await sylo.ended(1);
    // One intake call for each message, one steer, one turn, and the second first line committed whole.
    expect(model.intake).toHaveLength(2);
    expect(sylo.ran.filter((each) => each.startsWith("task steer"))).toEqual(["task steer 4f2a"]);
    expect(sylo.committed()).toContain("Telling the flights task.");
    expect(sylo.reports).toHaveLength(1);
    const later = userTexts(model.run.at(-1)).join("\n");
    expect(later).toContain("use United instead");
    expect(later).toContain('[Done for this message: you said "Telling the flights task."; ran: passed "use United instead" on to 4f2a');
  });

  test("a message that joins a turn in a chat with a model of its own is planned on that model, never the main chat's", async () => {
    const working = Promise.withResolvers<void>();
    const steerPlan = [{ words: "use United instead", route: "steer", target: "4f2a", brief: "Use United instead." }];
    const model = pair(
      [{ text: planText("Passing that on.", [{ words: "book it", route: "answer" }]) }, { text: planText("Telling the flights task.", steerPlan) }],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Nothing to add."] }],
    );
    const stray: string[] = [];
    const strayModel: StreamFn = () => {
      stray.push("called");
      throw new Error("the main chat's model must not read a chat that has its own");
    };
    const sylo = rig(model.streamFn, { modelFor: (thread) => (thread === "side-1" ? model.streamFn : strayModel) });
    await sylo.send("book it", { thread: "side-1" });
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("use United instead", { thread: "side-1" });
    await sylo.release();
    await expect.poll(() => sylo.ran.includes("task steer 4f2a")).toBe(true);
    working.resolve();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(2);
    expect(stray).toEqual([]);
  });

  // A stop names what it stops: "Stop the changelog session" with only a sign-in run on the board (no ask of this chat's) leaves that run going, whatever target the intake wrote.
  test("a stop whose target is a live run this chat did not start from an ask cancels nothing", async () => {
    const board = ledgerDigest([lane("77be", { title: "Sign in to Substack" })], NOW).text;
    const model = pair(
      [{ text: planText("Stopping it.", [{ words: "Stop the changelog session", route: "stop", target: "77be" }]) }],
      [{ text: ["There is no changelog session going."] }],
    );
    const sylo = rig(model.streamFn, { board });
    await sylo.send("Stop the changelog session");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.some((each) => each.startsWith("task cancel"))).toBe(false);
    expect(sylo.committed()).toContain("There is no changelog session going.");
  });

  test("keeps the plan of a message the running turn did not take, so the next turn neither reads it again nor runs it twice", async () => {
    const working = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    const steerPlan = [{ words: "use United instead", route: "steer", target: "4f2a", brief: "Use United instead." }];
    const model = pair(
      [
        { text: planText("On it.", [{ words: "book it", route: "answer" }]) },
        { text: planText("Telling the flights task.", steerPlan), hold: reading.promise },
      ],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Booked."] }, { text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("book it");
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("use United instead");
    await sylo.release();
    await expect.poll(() => model.intake.length).toBe(2);
    // The turn ends before the second call does: the message is not steered in.
    working.resolve();
    await sylo.ended(1);
    const calls = model.run.length;
    reading.resolve();
    await sylo.ended(2);
    expect(model.intake).toHaveLength(2);
    expect(sylo.ran.filter((each) => each.startsWith("task steer"))).toHaveLength(1);
    // Its kept plan handed the message on whole: the next turn takes it and makes no call of its own.
    expect(model.run).toHaveLength(calls);
    expect(sylo.committed()).toContain("Telling the flights task.");
  });

  test("makes no call for a message with a picture, or when the mode has no intake", async () => {
    const photo: AttachmentRef = { id: "p-1", kind: "image", name: "beach.jpg", mime: "image/webp", size: 900, w: 1568, h: 1176 };
    const withPicture = pair([{ text: planText("x", THREE) }], [{ text: ["A beach."] }]);
    const a = rig(withPicture.streamFn);
    await a.send("what is this", { attachments: [photo] });
    await a.release();
    await a.ended(1);
    expect(withPicture.intake).toHaveLength(0);
    expect(a.ran).toEqual([]);
    // No plan, so nothing handed on: the turn's model answers the picture.
    expect(withPicture.run).toHaveLength(1);

    const plain = pair([{ text: planText("x", THREE) }], [{ text: ["Hi."] }]);
    const b = rig(plain.streamFn, { intake: false });
    await b.send("flights to Lisbon");
    await b.release();
    await b.ended(1);
    expect(plain.intake).toHaveLength(0);
    expect(b.ran).toEqual([]);
  });

  // A tap on a Hub page's Audit sends only the plain words and the reference line. The plan sees none of what the item is, so it started a task for "Audit Remote for
  // me" that read it as a live check of the person's machines, and the turn's own audit (the depth card, the reading) answered the same ask a second time.
  test("makes no plan for a message sent over a Hub item's page: the turn audits it, and no task is started to do it a second time", async () => {
    const model = pair(
      [{ text: planText("I'll audit Remote.", [{ words: "Audit Remote for me", route: "new", title: "Audit Remote", brief: "Audit Remote." }]) }],
      [{ text: ["Which depth?"] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("> About this hub item: Remote (app: remote)\n\nAudit Remote for me");
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(0);
    expect(sylo.ran).toEqual([]);
    expect(sylo.intaken).toEqual([]);
    expect(sylo.committed()).toEqual(["Which depth?"]);
    // the same words with no Hub reference are planned as before
    const plain = pair(
      [{ text: planText("I'll audit Remote.", [{ words: "Audit Remote for me", route: "new", title: "Audit Remote", brief: "Audit Remote." }]) }],
      [{ text: ["Nothing to add."] }],
    );
    const other = rig(plain.streamFn);
    await other.send("Audit Remote for me");
    await other.release();
    await other.ended(1);
    expect(plain.intake).toHaveLength(1);
    expect(other.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Audit Remote"]);
  });

  test("runs nothing the gate refuses, never tries it again, and tells the turn so", async () => {
    const model = pair([{ text: planText("Starting it.", [FLIGHTS]) }], [{ text: ["I could not start that."] }]);
    const sylo = rig(model.streamFn, { refuse: true });
    await sylo.send("flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start refused"]);
    expect(sylo.ran.some((each) => each.startsWith("ledger ask"))).toBe(false);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toContain('could not start "Flights"');
    expect(told).toContain("left for you");
  });

  test("reads only the person's own words, the board and the clock: nothing the conversation said earlier is in the call", async () => {
    const model = pair(
      [{ text: planText("Fine.", [{ words: "and now?", route: "answer" }]) }, { text: planText("Fine.", [{ words: "and now?", route: "answer" }]) }],
      [{ text: ["CANARY-REPLY the secret lives in the vault."] }, { text: ["Fine."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("tell me a secret");
    await sylo.release();
    await sylo.ended(1);
    sylo.tick(DEFAULT_INBOX.quietMs * 4);
    await sylo.send("and now?");
    await sylo.release();
    await sylo.ended(2);
    expect(model.intake).toHaveLength(2);
    for (const call of model.intake) {
      const wire = JSON.stringify(call.wire);
      expect(wire).not.toContain("CANARY-REPLY");
      expect(wire).not.toContain("secret lives");
    }
    expect(JSON.stringify(model.intake[1]?.wire)).toContain("and now?");
    expect(JSON.stringify(model.intake[1]?.wire)).not.toContain("tell me a secret");
    expect(JSON.stringify(model.intake[0]?.wire)).not.toContain("toolsAdded");
    expect(model.intake[0]?.options?.reasoning).toBeUndefined();
  });

  test("counts what the plan ran in the claim ledger the turn's reply is checked against", async () => {
    // A reply that says it started something is true when the plan started it, and the turn is not asked whether it promises nothing.
    const model = pair([{ text: planText("Starting the flights.", [FLIGHTS, ASKED]) }], [{ text: ["The flights task is on it."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("find flights to Lisbon");
    await sylo.send("and what is a cent");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.reports[0]?.outcome).toBe("done");
    expect(sylo.committed()).toContain("The flights task is on it.");
  });

  test("a Slack turn's plan is held to the tier like the model's: its task start is refused on a DM, an unplaced turn and a hook that throws, and runs with no hook", async () => {
    const hooks: [string, TurnsHost<Ctx>["slackTier"]][] = [
      ["dm", () => "dm"],
      ["unplaced", () => "unplaced"],
      [
        "throws",
        () => {
          throw new Error("no binding");
        },
      ],
    ];
    for (const [name, slack] of hooks) {
      const model = pair([{ text: planText("Starting the flights.", [FLIGHTS, ASKED]) }], [{ text: ["I can't start that from here."] }]);
      const sylo = rig(model.streamFn, { slack });
      await sylo.send("find flights to Lisbon");
      await sylo.send("and what is a cent");
      await sylo.release();
      await sylo.ended(1);
      expect(sylo.ran, name).not.toContain("task start Flights");
    }
    const open = pair([{ text: planText("Starting the flights.", [FLIGHTS, ASKED]) }], [{ text: ["The flights task is on it."] }]);
    const plain = rig(open.streamFn, {});
    await plain.send("find flights to Lisbon");
    await plain.send("and what is a cent");
    await plain.release();
    await plain.ended(1);
    expect(plain.ran).toContain("task start Flights");
  });

  test("a restart finds a first line the plan wrote but never stored: the turn is not told it said it, and its reply is not cut against it", async () => {
    const store = memoryStore();
    const model = pair([], [{ text: ["Starting the flights is on hold. Want me to try?"] }]);
    const sylo = rig(model.streamFn, { store });
    await sylo.send("flights to Lisbon");
    await store.checkpoints.put(
      INTAKE_KEY,
      new TextEncoder().encode(
        JSON.stringify([
          {
            seqs: [1],
            state: "pending",
            ack: "Starting the flights.",
            ackCommitted: false,
            line: '[Done for this message: some of it may not have run: check sylo task peek and the board before starting any of it again. write only what is new, or "Nothing to add." when there is none]',
            plan: { ack: "Starting the flights.", items: [FLIGHTS, ASKED] },
          },
        ]),
      ),
    );
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.run[0]).join("\n")).not.toContain("you said");
    expect(sylo.committed()).toEqual(["Starting the flights is on hold. Want me to try?"]);
  });

  test("stops at the person's stop while the call is still being read: no command of the plan runs", async () => {
    const reading = Promise.withResolvers<void>();
    const model = pair([{ text: planText("Starting the flights.", [FLIGHTS]), hold: reading.promise }], [{ text: ["Ok."] }, { text: ["Ok."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("flights to Lisbon");
    await sylo.release();
    await expect.poll(() => model.intake.length).toBe(1);
    sylo.turns.stop();
    await settled();
    reading.resolve();
    await sylo.ended(1);
    expect(sylo.ran.some((line) => line.startsWith("task start"))).toBe(false);
    expect(sylo.reports[0]?.outcome).toBe("stopped");
  });

  test("a model that fails after the plan ran does not put the message back: writing again runs no second plan", async () => {
    const model = pair(
      [{ text: planText("Starting the flights.", [FLIGHTS, ASKED]) }, { text: planText("You are welcome.", [{ words: "thanks", route: "answer" }]) }],
      [{ fail: true, problem: "overloaded" }, { fail: true, problem: "overloaded" }, { text: ["Ok."] }, { text: ["Ok."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("find flights to Lisbon");
    await sylo.send("and what is a cent");
    await sylo.release();
    await sylo.ended(1);
    // The person is told some of it may be done, not that the message waits: the flights task did start.
    expect(sylo.reports[0]?.notice).toBe("partway");
    sylo.tick(DEFAULT_INBOX.quietMs * 4);
    await sylo.send("thanks");
    await sylo.release();
    await sylo.ended(2);
    await settled();
    expect(sylo.ran.filter((line) => line.startsWith("task start"))).toHaveLength(1);
    // The second call reads only the new message: the first was not put back to be read again.
    expect(userTexts(model.intake[1]).join("\n").split("<message>\n")[1]?.split("\n</message>")[0]).toBe('"thanks"');
  });

  test("a message put back for a failed model keeps its saved plan: the next turn does not read it again", async () => {
    const model = pair(
      [
        { text: planText("I'll look.", [{ words: "flights to Lisbon", route: "answer" }]) },
        { text: planText("You are welcome.", [{ words: "thanks", route: "answer" }]) },
      ],
      [{ fail: true, problem: "overloaded" }, { fail: true, problem: "overloaded" }, { text: ["Ok."] }, { text: ["Ok."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    sylo.tick(DEFAULT_INBOX.quietMs * 4);
    await sylo.send("thanks");
    await sylo.release();
    await sylo.ended(2);
    await settled();
    const messages = model.intake.map((call) => (userTexts(call).join("\n").split("<message>\n")[1] ?? "").split("\n</message>")[0]);
    expect(messages).not.toContain('"flights to Lisbon"\n"thanks"');
    expect(messages.filter((each) => each?.includes("flights to Lisbon") === true)).toHaveLength(1);
  });
});

const DESKS = [{ words: "look up standing desks", route: "new", title: "Desks", brief: "Find the best-reviewed standing desks under $500." }];
const HOTELS = [{ words: "and a hotel in Lisbon", route: "new", title: "Hotels", brief: "Find a hotel in Lisbon." }];

// G4: the acked turn's reply never shows the person the first line again, and "Nothing to add." is never sent.
describe("a turn whose plan started a task says its words once", () => {
  test("a plan of actions that write nothing after (a hold) stores its first line as the one message, and the turn's model is never called", async () => {
    const model = pair(
      [{ text: planText("Holding that until five.", [{ words: "at five tell me", route: "hold", until: "five o'clock", then: "tell them", wait: "15m" }]) }],
      [{ text: ["Holding that until five. Nothing to add."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("at five tell me where the release table stands");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual(["Holding that until five."]);
  });
});

// G3 at the loop: a task the plan starts names the first line of its own batch, also for a message that joins the turn while it runs.
describe("the message that opened the reply a task is started in", () => {
  test("two plans on one turn each hand their own done-when line to their own commands", async () => {
    const working = Promise.withResolvers<void>();
    const seen: (string | undefined)[] = [];
    const model = pair(
      [
        { text: planText("Starting the desks.", [{ ...DESKS[0], done: "A table of 3 desks under $500" }, ASKED]) },
        { text: planText("And the hotel.", [{ ...HOTELS[0], done: "One hotel in Lisbon" }]) },
      ],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["Nothing to add."] }],
    );
    const sylo = rig(model.streamFn, { started: (turns) => seen.push(turns.planDone(turns.in(undefined).current() ?? "")) });
    await sylo.send("look up standing desks");
    await sylo.send("and what is a cent");
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("and a hotel in Lisbon");
    await sylo.release();
    await expect.poll(() => sylo.ran.includes("task start Hotels")).toBe(true);
    working.resolve();
    await sylo.ended(1);
    expect(seen).toEqual(["A table of 3 desks under $500", "One hotel in Lisbon"]);
  });
});

// R4: one ask is answered once, by one writer. The first line names work; a question is answered by the turn's own reply, never by the intake call too.
describe("a question is answered once, by the turn's reply, not by the first line", () => {
  const Sum = [{ words: "What is 85 times 51?", route: "answer", question: true }];

  async function asked(ack: string, reply: readonly string[], items: readonly object[] = Sum): Promise<{ committed: string[]; deltas: string[] }> {
    const model = pair([{ text: planText(ack, items) }], [{ text: reply }]);
    const sylo = rig(model.streamFn);
    await sylo.send("What is 85 times 51? Just the number.");
    await sylo.release();
    await sylo.ended(1);
    const deltas = sylo.frames.flatMap((frame) => (frame.type === "delta" ? [frame.text] : []));
    return { committed: sylo.committed(), deltas };
  }

  test("T1: the intake call answers, the model answers: one message, the model's, and the call's answer never reached the person", async () => {
    const { committed, deltas } = await asked("4335.", ["85 times 51 is 4,335."]);
    expect(committed).toEqual(["85 times 51 is 4,335."]);
    expect(deltas.join("")).not.toContain("4335.");
  });

  test("T2: a wrong answer in the first line is never shown, the model's right one is the only message", async () => {
    const { committed, deltas } = await asked("4159.", ["85 times 51 is 4,335."]);
    expect(committed).toEqual(["85 times 51 is 4,335."]);
    expect(deltas.join("")).not.toContain("4159");
  });

  test("a plan with no items leaves the line out too", async () => {
    expect((await asked("There are 3 teaspoons in a tablespoon.", ["3 teaspoons."], [])).committed).toEqual(["3 teaspoons."]);
  });

  test("taskAck: a plan that starts work stores its first line as the person's message the moment the task starts, and the turn's model is still never called", async () => {
    const model = pair([{ text: planText("On it: looking for flights to Lisbon.", [FLIGHTS]) }], [{ text: ["Found two options."] }]);
    const seen: (string | undefined)[] = [];
    const sylo = rig(model.streamFn, {
      way: {},
      started: (turns) => {
        const turn = turns.in(undefined).current();
        seen.push(turn === undefined ? undefined : turns.openerOf(turn, undefined));
      },
    });
    await sylo.send("find flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual(["On it: looking for flights to Lisbon."]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(expect.any(String));
  });

  // T7: the line no longer answers, so an ask whose run fails before it writes is answered by its retry: no ask is lost and none is answered twice.
  test("T7: a question whose run fails before it wrote anything is retried and answered once, with no line from the intake call", async () => {
    const model = pair([{ text: planText("4335.", Sum) }], [{ text: [], fail: true }, { text: ["85 times 51 is 4,335."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("What is 85 times 51? Just the number.");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["85 times 51 is 4,335."]);
    expect(model.run).toHaveLength(2);
    expect(sylo.store.pending()).toEqual([]);
  });

  // The owner's, 11-09, a side chat after an offline ask: "On it." then the answer. No call of words alone comes before the turn's work any more, so a question
  // alone is answered by the turn's one call, in one message, and the turn is told nothing was said.
  test("D1: a question alone is answered by one call of the turn, in one message, and told nothing was said", async () => {
    const model = pair([{ text: planText("", Sum) }], [{ text: ["85 times 51 is 4,335."] }, { text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("What is 85 times 51? Just the number.");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.committed()).toEqual(["85 times 51 is 4,335."]);
    expect(userTexts(model.run[0]).join("\n")).toContain("nothing has been said to them yet: answer it in this reply");
  });

  // T7: the work line is a live step while the run goes on (the plan left a question to it); what the run writes before its commands is a step; the reply is the one message.
  test("T7: a work ask with a question left to the turn shows the intake line as a step, the run's words before its command are a step, and the reply is the one message", async () => {
    const model = pair(
      [{ text: planText("Looking up flights to Lisbon.", [FLIGHTS, ASKED]) }],
      [{ text: ["Searching the airlines now."], commands: ["sylo time now"] }, { text: ["Found two options."] }],
    );
    const sylo = rig(model.streamFn);
    await sylo.send("find flights to Lisbon");
    await sylo.send("and what is a cent");
    await sylo.release();
    await sylo.ended(1);
    // The plan leaves a question to the turn: its line is a live step, and the reply is the one message.
    expect(sylo.committed()).toEqual(["Found two options."]);
    expect(sylo.steps.filter((step) => step.label === "Looking up flights to Lisbon.").map((step) => step.state)).toEqual(["running", "done"]);
    expect(sylo.steps.filter((step) => step.label === "Searching the airlines now.").map((step) => step.state)).toEqual(["running", "done"]);
    expect(sylo.frames.flatMap((frame) => (frame.type === "delta" ? [frame.text] : [])).join("")).not.toContain("Searching the airlines");
  });

  test("a batch of one message that starts work and one that asks a question shows the work as a step, and the question is the reply's", async () => {
    const model = pair([{ text: planText("Looking up flights to Lisbon.", [FLIGHTS, ...Sum]) }], [{ text: ["85 times 51 is 4,335."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("find flights to Lisbon");
    await sylo.send("What is 85 times 51? Just the number.");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["85 times 51 is 4,335."]);
    expect(sylo.steps.map((step) => step.label)).toContain("Looking up flights to Lisbon.");
  });
});

// One message, one actor: a message the plan handed on whole is answered by its first line and its task, never also by a second call of the turn's model.
describe("a message the plan handed on whole makes no second call or claim for it", () => {
  test("a question in another message of the batch is the turn's: it answers that one and only that one", async () => {
    const model = pair([{ text: planText("I'll start it.", [FLIGHTS, ASKED]) }], [{ text: ["A cent is a hundredth of a dollar."] }]);
    const sylo = rig(model.streamFn);
    await sylo.send("find flights to Lisbon");
    await sylo.send("and what is a cent");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.briefs).toHaveLength(1);
    expect(sylo.briefs[0]).not.toContain("what is a cent");
    expect(userTexts(model.run[0]).join("\n")).toContain('left for you: "and what is a cent"');
    expect(sylo.committed()).toEqual(["A cent is a hundredth of a dollar."]);
    expect(sylo.steps.map((step) => step.label)).toContain("I'll start it.");
  });

  test("a turn whose input also holds a task's outcome runs its model", async () => {
    let waiting = [{ id: 1, text: "The flights task finished.", at: 0 }];
    const outcomes: OutcomeInbox = {
      pending: async () => waiting,
      consume: async (taken) => {
        waiting = waiting.filter((each) => !taken.includes(each.id));
      },
    };
    const model = pair([{ text: planText("I'll start it.", [FLIGHTS]) }], [{ text: ["Nothing to add."] }]);
    const sylo = rig(model.streamFn, { outcomes });
    await sylo.send("find flights to Lisbon");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run.length).toBeGreaterThan(0);
  });

  test("a plan kept done across a restart is not read or run again, and its turn makes no call either", async () => {
    const store = memoryStore();
    const model = pair([], [{ text: ["Checking."] }]);
    const sylo = rig(model.streamFn, { store });
    await sylo.send("flights to Lisbon");
    await store.checkpoints.put(
      INTAKE_KEY,
      new TextEncoder().encode(
        JSON.stringify([
          {
            seqs: [1],
            state: "done",
            ack: "Starting the flights.",
            line: '[Done for this message: you said "Starting the flights."; ran: started "Flights" (t1). They have read that line]',
            plan: { ack: "Starting the flights.", items: [FLIGHTS] },
            ran: true,
            handedOn: true,
          },
        ]),
      ),
    );
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(0);
    expect(model.run).toHaveLength(0);
    expect(sylo.ran).toEqual([]);
    expect(await store.checkpoints.get(INTAKE_KEY)).toBeUndefined();
  });

  test("the same plan kept done without handedOn is read by the model as before", async () => {
    const store = memoryStore();
    const model = pair([], [{ text: ["Checking."] }]);
    const sylo = rig(model.streamFn, { store });
    await sylo.send("flights to Lisbon");
    await store.checkpoints.put(
      INTAKE_KEY,
      new TextEncoder().encode(
        JSON.stringify([
          {
            seqs: [1],
            state: "done",
            ack: "Starting the flights.",
            line: '[Done for this message: you said "Starting the flights."; ran: started "Flights" (t1). They have read that line]',
            plan: { ack: "Starting the flights.", items: [FLIGHTS] },
            ran: true,
          },
        ]),
      ),
    );
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
  });
});

describe("one person message has one owner", () => {
  test("c1: a turn that does run for a message a task owns commits nothing about it", async () => {
    const store = memoryStore();
    const first = pair([{ text: planText("I'll start it.", [FLIGHTS]) }], [{ text: ["Never called."] }]);
    const before = rig(first.streamFn, { store });
    await before.send("find flights to Lisbon");
    await before.release();
    await before.ended(1);
    // A later turn that does run its model for the message: a record that says it was not handed on, while the ledger says a task owns it.
    await store.queue.requeue?.([1]);
    await store.checkpoints.put(
      INTAKE_KEY,
      new TextEncoder().encode(
        JSON.stringify([
          {
            seqs: [1],
            state: "done",
            ack: "I'll start it.",
            line: '[Done for this message: you said "I\'ll start it."; ran: started "Flights" (t1).]',
            ran: true,
          },
        ]),
      ),
    );
    const second = pair([], [{ text: ["A second answer from a second turn."] }]);
    const after = rig(second.streamFn, { store });
    const waiting = (await store.queue.pending())[0];
    after.turns.admit(waiting as NonNullable<typeof waiting>);
    await after.release();
    await after.ended(1);
    expect(after.committed()).toEqual([]);
  });
});

// The act the plan carries is done by the host from the person's message before the turn's model runs, and the turn reads one fixed line for it.
describe("an act the intake plan carries is done before the turn's model runs", () => {
  const Headsup = { id: "headsUpId", title: "Heads-up", line: "Heads-up: no run yet; not running now; none started for this ask", started: false };
  const Records = () => [Headsup, { ...Headsup, id: "morningId", title: "Morning plan" }];
  const RunAct = [{ words: "Run my Heads-up now", route: "answer", act: { run: "Heads-up" } }];

  interface Called {
    readonly seqs: readonly number[];
    readonly act: unknown;
  }

  /** A host that does acts: `answer` is what it makes of each; every call is kept, with a note of what the turn had done when it came. */
  function actRig(
    intake: readonly Scripted[],
    run: readonly Scripted[],
    answer: (act: { readonly kind: string }) => Promise<{ readonly kind: string; readonly outcome: string; readonly code?: string; readonly line: string }>,
    options: {
      readonly on?: boolean;
      readonly way?: MessageTurnWay;
    } = {},
  ) {
    const called: Called[] = [];
    const events: string[] = [];
    const reports: IntakeActReport[] = [];
    const model = pair(intake, run, { ran: () => [...events], deltas: () => 0 });
    const sylo = rig(model.streamFn, {
      started: () => events.push("task start"),
      ...(options.way === undefined ? {} : { way: options.way }),
      acts: {
        ...(options.on === undefined ? {} : { on: options.on }),
        reports,
        records: Records,
        ownAct: async (seqs, act) => {
          called.push({ seqs, act });
          events.push(`ownAct ${act.kind}`);
          return (await answer(act)) as Awaited<ReturnType<NonNullable<TurnsHost<Ctx>["ownAct"]>>>;
        },
      },
    });
    return { sylo, model, called, events, reports };
  }

  const ran = (line: string) => async (act: { readonly kind: string }) => ({ kind: act.kind, outcome: "ran", line });

  test("B2: calls the host once for the act, with the message's seq and the desk's routine id, before the turn's model is first called; the turn's input holds the fixed line and does not leave the item to it", async () => {
    const { sylo, model, called, events, reports } = actRig(
      [{ text: planText("", RunAct) }],
      [{ text: ["It is running now."] }],
      ran("Started: Heads-up is running now."),
    );
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(called).toEqual([{ seqs: [1], act: { kind: "run", index: 0, routine: "headsUpId", title: "Heads-up" } }]);
    // the turn's model had nothing yet to do when the act was done: its first call found the act made
    expect(model.run).toHaveLength(1);
    expect(events).toEqual(["ownAct run"]);
    expect(model.atFirstRun()?.ran).toEqual(["ownAct run"]);
    const input = userTexts(model.run[0]).join("\n");
    expect(input).toContain("[Done for this message before your reply: Started: Heads-up is running now. Tell them it is done; do not do it again.]");
    expect(input).not.toContain("left for you");
    expect(input).not.toContain("Not done");
    expect(reports).toEqual([{ kind: "run", outcome: "started" }]);
    // the item the act did is no task and the turn is not a question turn: its reply is the one message
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
    expect(sylo.committed()).toEqual(["It is running now."]);
  });

  test("the plan decides: an answer with no act, whose words name a list, files nothing, asks the call once, and the turn's model runs", async () => {
    const words = "Remind me what you said about the list of tasks";
    const { sylo, model, called } = actRig(
      [{ text: planText("", [{ words, route: "answer", wants: "know" }]) }],
      [{ text: ["You said to start with the dentist."] }],
      ran("Set."),
    );
    await sylo.send(words);
    await sylo.release();
    await sylo.ended(1);
    expect(called).toEqual([]);
    expect(model.intake).toHaveLength(1);
    expect(model.run.length).toBeGreaterThanOrEqual(1);
  });

  test.each([
    ["ping me about the dentist at 5", { remind: { text: "the dentist", date: "2026-11-28", time: "17:00" } }, "remind"],
    ["5時に歯医者のことを知らせて", { remind: { text: "歯医者", date: "2026-11-28", time: "17:00" } }, "remind"],
    ["blorp zindle quax mephit", { todo: "buy milk" }, "todo"],
  ])("the plan decides: %s carries the plan's act, in any wording", async (words, act, kind) => {
    const { sylo, called } = actRig([{ text: planText("", [{ words, route: "answer", act }]) }], [{ text: ["Done."] }], ran("Set."), {
      way: {},
    });
    await sylo.send(words);
    await sylo.release();
    await sylo.ended(1);
    expect(called.map((each) => (each.act as { kind: string }).kind)).toEqual([kind]);
  });

  test("the plan decides: a plan with no act for a message that says remind me sets nothing, whatever the words", async () => {
    const words = "Subject: Dentist. Please remind me to pay the invoice by Friday and add it to my to-do list.";
    const { sylo, called } = actRig(
      [{ text: planText("", [{ words, route: "answer", wants: "know" }]) }],
      [{ text: ["That email asks you to pay by Friday."] }],
      ran("Set."),
    );
    await sylo.send(words);
    await sylo.release();
    await sylo.ended(1);
    expect(called).toEqual([]);
  });

  describe("a reminder code set or moved against something they told their Sylo", () => {
    const At = Date.UTC(2026, 11, 2, 8, 0);
    const Two = [
      {
        words: "remind me to call the dentist tomorrow at 8",
        route: "answer",
        act: { remind: { text: "call the dentist", date: "2026-12-03", time: "08:00" } },
      },
      { words: "and remind me to stretch tomorrow at 10", route: "answer", act: { remind: { text: "stretch", date: "2026-12-03", time: "10:00" } } },
    ];
    const said = "remind me to call the dentist tomorrow at 8 and remind me to stretch tomorrow at 10";
    const set: NonNullable<TurnsHost<Ctx>["ownAct"]> = async (_seqs, act) => ({
      kind: act.kind,
      outcome: "ran",
      line: "x",
      text: act.index === 1 ? "stretch" : "call the dentist",
      at: act.index === 1 ? At + 7_200_000 : At,
      zone: "UTC",
    });
    async function reply(acts: NonNullable<Parameters<typeof rig>[1]>["acts"], plan: readonly object[] = Two, text = said): Promise<readonly string[]> {
      const model = pair([{ text: planText("", plan) }], [{ text: ["Anything else?"] }]);
      const sylo = rig(model.streamFn, { acts: { records: Records, ...acts } });
      await sylo.send(text);
      await sylo.release();
      await sylo.ended(1);
      return [...sylo.committed(), ...model.run.map((call) => userTexts(call).join("\n"))];
    }

    test("is asked of once for all of them, after the last is written, and each line is said beside its own", async () => {
      const order: string[] = [];
      const asked: unknown[] = [];
      const heard = await reply({
        ownAct: async (seqs, act) => {
          order.push("write");
          return await set(seqs, act);
        },
        remindersAgainst: async (reminders) => {
          order.push("check");
          asked.push(reminders);
          return ["Never before 9am.", undefined];
        },
      });
      expect(order).toEqual(["write", "write", "check"]);
      expect(asked).toEqual([
        [
          { text: "call the dentist", at: At, zone: "UTC" },
          { text: "stretch", at: At + 7_200_000, zone: "UTC" },
        ],
      ]);
      const text = heard.join("\n");
      expect(text).toMatch(/"call the dentist"\. I have this from you: "Never before 9am"\./u);
      expect(text).not.toMatch(/"stretch"\. I have this/u);
    });

    test("one moved says it too; one already set, refused, or of another kind is not asked of", async () => {
      const move = [{ words: "move the dentist reminder to 8", route: "answer", act: { edit: { kind: "remind", words: "dentist", to: { time: "08:00" } } } }];
      const asked = vi.fn(async (reminders: readonly unknown[]) => reminders.map(() => "Never before 9am."));
      const moved = await reply(
        {
          ownAct: async (_seqs, act) => ({
            kind: act.kind,
            outcome: "ran",
            line: "x",
            edited: { what: "remind", state: "done", rows: [{ text: "call the dentist", at: At, zone: "UTC" }] },
          }),
          remindersAgainst: asked,
        },
        move,
        "move the dentist reminder to 8",
      );
      expect(moved.join("\n")).toMatch(/Moved your reminder "call the dentist" .*\. I have this from you: "Never before 9am"\./u);
      asked.mockClear();
      for (const outcome of ["already", "refused"] as const) {
        await reply({
          ownAct: async (seqs, act) => ({ ...(await set(seqs, act)), outcome, ...(outcome === "refused" ? { code: "unavailable" } : {}) }),
          remindersAgainst: asked,
        });
      }
      expect(asked).not.toHaveBeenCalled();
    });

    test("a check that fails leaves both said as set", async () => {
      const heard = await reply({
        ownAct: set,
        remindersAgainst: async () => {
          throw new Error("down");
        },
      });
      expect(heard.join("\n")).toContain('"call the dentist"');
      expect(heard.join("\n")).not.toContain("I have this from you");
    });

    test("a plain yes that sets the several of an offer says each line beside its own", async () => {
      const heard = await reply(
        {
          offerYes: async () =>
            ({
              kind: "remind",
              outcome: "ran",
              line: "x",
              parts: [
                { kind: "remind", outcome: "ran", line: "x", text: "stretch", at: At + 7_200_000, zone: "UTC" },
                { kind: "remind", outcome: "ran", line: "x", text: "call the dentist", at: At, zone: "UTC" },
              ],
            }) as never,
          remindersAgainst: async (reminders) => reminders.map((each) => (each.at === At ? "Never before 9am." : undefined)),
        },
        [{ words: "yes", route: "answer" }],
        "yes",
      );
      expect(heard.join("\n")).toMatch(/"call the dentist"\. I have this from you: "Never before 9am"\./u);
      expect(heard.join("\n")).not.toMatch(/"stretch"\. I have this/u);
    });

    test("stopped while it is read, the reminders are still told as set, never as not done", async () => {
      const held = Promise.withResolvers<void>();
      const reports: IntakeActReport[] = [];
      const model = pair([{ text: planText("", Two) }], [{ text: ["x"] }]);
      const sylo = rig(model.streamFn, {
        acts: {
          records: Records,
          reports,
          ownAct: set,
          remindersAgainst: () => {
            held.resolve();
            return new Promise(() => undefined);
          },
        },
      });
      await sylo.send(said);
      await sylo.release();
      await held.promise;
      sylo.turns.stop();
      await sylo.ended(1);
      expect(reports).toEqual([
        { kind: "remind", outcome: "done" },
        { kind: "remind", outcome: "done" },
      ]);
    });
  });

  test("B2: a reminder act is done with its gap, and the host's own first line is the turn's line; an act in a plan that also starts a task is done before the task's start and is no part of the task's brief", async () => {
    const both = [
      { words: "find flights to Lisbon", route: "new", title: "Flights", brief: "Find flights to Lisbon." },
      { words: "and remind me in 3 minutes to stretch", route: "answer", act: { remind: { text: "stretch", in: "3m" } } },
    ];
    const { sylo, called, events, reports } = actRig(
      [{ text: planText("Looking.", both) }],
      [{ text: ["Nothing to add."] }],
      ran('Reminder set for 12:03 AM: "stretch"'),
    );
    await sylo.send("find flights to Lisbon and remind me in 3 minutes to stretch");
    await sylo.release();
    await sylo.ended(1);
    expect(called).toHaveLength(1);
    expect(called[0]?.act).toEqual({ kind: "remind", index: 1, text: "stretch", in: "3m" });
    // before anything the plan's own command lines do
    expect(events).toEqual(["ownAct remind", "task start"]);
    expect(reports).toEqual([{ kind: "remind", outcome: "done" }]);
    expect(sylo.briefs.join("\n")).not.toContain("remind");
  });

  test("R5-B: an act that ran in a message that also starts a task does not hand the message on whole: the turn's model is called and its input holds the Done line", async () => {
    const both = [
      { words: "find flights to Lisbon", route: "new", title: "Flights", brief: "Find flights to Lisbon." },
      { words: "and remind me in 3 minutes to stretch", route: "answer", act: { remind: { text: "stretch", in: "3m" } } },
    ];
    const { sylo, model, events } = actRig(
      [{ text: planText("Looking.", both) }],
      [{ text: ["The flights are on it, and your reminder is set."] }],
      ran('Reminder set for 12:03 AM: "stretch"'),
    );
    await sylo.send("find flights to Lisbon and remind me in 3 minutes to stretch");
    await sylo.release();
    await sylo.ended(1);
    expect(events).toEqual(["ownAct remind", "task start"]);
    // the turn speaks (it is not handed on whole), and it has read what the act did
    expect(model.run).toHaveLength(1);
    expect(userTexts(model.run[0]).join("\n")).toContain(
      '[Done for this message before your reply: Reminder set for 12:03 AM: "stretch". Tell them it is done; do not do it again.]',
    );
    expect(sylo.committed()).toEqual(["The flights are on it, and your reminder is set."]);
  });

  test("a watch rides a new item: the host opens its card first, the first line says it waits on its card, and the item still starts its task and reaches the turn", async () => {
    const message = "Watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it goes under £40";
    const watching = [
      {
        words: message,
        route: "new",
        wants: "done",
        title: "Sharp Objects price",
        brief: "Look up the price of Sharp Objects on books.toscrape.com.",
        act: { watch: { text: "price of 'Sharp Objects' on books.toscrape.com", title: "Sharp Objects price" } },
      },
    ];
    const { sylo, model, called, events, reports } = actRig([{ text: planText("", watching) }], [{ text: ["I am looking at it now."] }], async (act) => ({
      kind: act.kind,
      outcome: "ran",
      title: "Sharp Objects price",
      line: "Asked them to sign it.",
    }));
    await sylo.send(message);
    await sylo.release();
    await sylo.ended(1);
    expect(called).toEqual([
      { seqs: [1], act: { kind: "watch", index: 0, text: "price of 'Sharp Objects' on books.toscrape.com", title: "Sharp Objects price" } },
    ]);
    // the card first, then the task the item still starts: the act replaced nothing
    expect(events).toEqual(["ownAct watch", "task start"]);
    expect(reports).toEqual([{ kind: "watch", outcome: "done" }]);
    expect(sylo.committed()[0]).toBe('The watch on "Sharp Objects price" is on its card: it starts once you sign it.');
    expect(userTexts(model.run[0]).join("\n")).toContain("Tell them it is done");
  });

  const WatchMessage = "Watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it goes under £40";
  const Watching = [
    {
      words: WatchMessage,
      route: "new",
      wants: "done",
      title: "Sharp Objects price",
      brief: "Look up the price of Sharp Objects on books.toscrape.com.",
      act: { watch: { text: "price of 'Sharp Objects' on books.toscrape.com", title: "Sharp Objects price" } },
    },
  ];

  test("a watch act the host refused: the turn's own model is not called, so there is no follow-up to cut", async () => {
    const { sylo, model } = actRig(
      [{ text: planText("", Watching) }],
      [{ text: ["The watch is set."] }],
      async (act) => ({ kind: act.kind, outcome: "refused", code: "not_allowed", title: "Sharp Objects price", line: "Not done." }),
      { way: {} },
    );
    await sylo.send(WatchMessage);
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed().join(" ")).not.toContain("The watch is set.");
  });

  test.each(["already"] as const)("a watch act that found its routine %s there opens no card: the turn's follow-up is not cut", async (outcome) => {
    const { sylo } = actRig(
      [{ text: planText("", Watching) }],
      [{ text: ["It is £47.82 today. Your watch routine is on my mind."] }],
      async (act) => ({ kind: act.kind, outcome, title: "Sharp Objects price", line: "Done." }),
      { way: {} },
    );
    await sylo.send(WatchMessage);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed().join(" ")).toContain("Your watch routine is on my mind.");
  });

  test("R5-B: a person's stop ends the wait for an act the host never answers: the act is told as not done (never as time used up), the plan goes on without it", async () => {
    const never = Promise.withResolvers<never>();
    const { sylo, model, events, reports } = actRig([{ text: planText("", RunAct) }], [{ text: ["I could not start it."] }], () => never.promise);
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await expect.poll(() => events).toEqual(["ownAct run"]);
    sylo.turns.stop();
    await settled();
    expect(reports).toEqual([{ kind: "run", outcome: "refused" }]);
    const input = model.run.map((each) => userTexts(each).join("\n")).join("\n");
    expect(input).not.toContain("time for it was used up");
    expect(input).not.toContain("Done for this message before your reply");
  });

  // "Do my Heads-up now" became a task ("Started: Do my Heads-up now") that cannot start a routine. The call writes `wants: "done"` for most run asks, and `routeOf` turns
  // "done" into a task, so a run act code did not keep (or the host refused) must not leave the item a task: a run of their routine is the turn's, never a background job.
  test("R5-r2: a run act the host refused or code dropped leaves the item with the turn's model, never a task, whatever wants the call wrote", async () => {
    for (const [act, reply] of [
      [
        { run: "Heads-up" },
        async (a: { readonly kind: string }) => ({
          kind: a.kind,
          outcome: "refused",
          code: "unavailable",
          line: "Not started: Heads-up did not start (unavailable).",
        }),
      ],
      [{ run: "Evening plan" }, ran("unused")],
    ] as const) {
      const items = [{ words: "Run my Heads-up now", route: "answer", wants: "done", act }];
      const { sylo, model } = actRig([{ text: planText("", items) }], [{ text: ["It did not start."] }], reply);
      await sylo.send("Run my Heads-up now");
      await sylo.release();
      await sylo.ended(1);
      expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
      expect(model.run).toHaveLength(1);
    }
  });

  test("R5-r2: a run ask that joins a turn still running is done by the host from the person's message, and the turn is told", async () => {
    const working = Promise.withResolvers<void>();
    const model = pair(
      [
        { text: planText("", [{ words: "book it", route: "answer" }]) },
        { text: planText("", [{ words: "Run my Heads-up now", route: "answer", wants: "done", act: { run: "Heads-up" } }]) },
      ],
      [{ commands: ["sylo time now"], hold: working.promise }, { text: ["It is running."] }],
    );
    const called: unknown[] = [];
    const sylo = rig(model.streamFn, {
      acts: {
        records: Records,
        ownAct: async (seqs, act) => {
          called.push({ seqs, kind: act.kind });
          return { kind: act.kind, outcome: "ran", line: "Started: Heads-up is running now." } as Awaited<ReturnType<NonNullable<TurnsHost<Ctx>["ownAct"]>>>;
        },
      },
    });
    await sylo.send("book it");
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    sylo.tick(1000);
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await expect.poll(() => called.length).toBe(1);
    working.resolve();
    await sylo.ended(1);
    expect(called).toEqual([{ seqs: [2], kind: "run" }]);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
  });

  // R5-r2 C6: the call routes a run ask to work (`wants: "done"`, or route "new") and a task can never run a routine, so a run act on any route that code keeps does it by the host and
  // leaves no task; one code drops (a title that is no routine) stays the work it was written as.
  test("R5-r2: a run act on a new item (wants done, a title and a brief) starts no task and calls the host once", async () => {
    for (const route of ["new", "answer"]) {
      const items = [{ words: "Run my Heads-up now", route, wants: "done", title: "Run Heads-up", brief: "Run the routine now.", act: { run: "Heads-up" } }];
      const { sylo, model, called } = actRig([{ text: planText("", items) }], [{ text: ["It is running now."] }], ran("Started: Heads-up is running now."));
      await sylo.send("Run my Heads-up now");
      await sylo.release();
      await sylo.ended(1);
      expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
      expect(called).toEqual([{ seqs: [1], act: { kind: "run", index: 0, routine: "headsUpId", title: "Heads-up" } }]);
      expect(model.run).toHaveLength(1);
    }
  });

  test("R5-r2: a run act the host refuses, on an item with wants done and a title and a brief, starts no task either", async () => {
    const items = [
      { words: "Run my Heads-up now", route: "new", wants: "done", title: "Run Heads-up", brief: "Run the routine now.", act: { run: "Heads-up" } },
    ];
    const refuse = async (a: { readonly kind: string }) => ({
      kind: a.kind,
      outcome: "refused",
      code: "unavailable",
      line: "Not started: Heads-up did not start (unavailable).",
    });
    const { sylo, called } = actRig([{ text: planText("", items) }], [{ text: ["It did not start."] }], refuse);
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(called).toHaveLength(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
  });

  test("R5-r2: a steer item with a run act is a run too, and a run whose title is no routine stays the item it was", async () => {
    const steer = [{ words: "Run my Heads-up now", route: "steer", target: "a1", brief: "Run it.", act: { run: "Heads-up" } }];
    const first = actRig([{ text: planText("", steer) }], [{ text: ["It is running now."] }], ran("Started: Heads-up is running now."));
    await first.sylo.send("Run my Heads-up now");
    await first.sylo.release();
    await first.sylo.ended(1);
    expect(first.called).toHaveLength(1);
    const unknown = [
      { words: "Run my Evening plan now", route: "new", wants: "done", title: "Run Evening plan", brief: "Run it.", act: { run: "Evening plan" } },
    ];
    const second = actRig([{ text: planText("", unknown) }], [{ text: ["Started."] }], ran("unused"));
    await second.sylo.send("Run my Evening plan now");
    await second.sylo.release();
    await second.sylo.ended(1);
    expect(second.called).toEqual([]);
    expect(second.sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
  });

  test("B2: where the host does no act (ownActsOn false, or no hook) every act is left to the turn's model and nothing is counted", async () => {
    const off = actRig([{ text: planText("", RunAct) }], [{ text: ["Nothing to add."] }], ran("unused"), { on: false });
    await off.sylo.send("Run my Heads-up now");
    await off.sylo.release();
    await off.sylo.ended(1);
    expect(off.called).toEqual([]);
    expect(off.reports).toEqual([]);
    expect(userTexts(off.model.run[0]).join("\n")).toContain('left for you: "Run my Heads-up now"');
    const none = pair([{ text: planText("", RunAct) }], [{ text: ["Nothing to add."] }]);
    const bare = rig(none.streamFn, { acts: { records: Records } });
    await bare.send("Run my Heads-up now");
    await bare.release();
    await bare.ended(1);
    expect(userTexts(none.run[0]).join("\n")).toContain('left for you: "Run my Heads-up now"');
  });

  test("P8-b: a plan that holds an act shows no first line (code's receipt follows), where the same plan without the act shows it as a live step", async () => {
    const Say = "I'll start the Heads-up and look for flights.";
    const shownFor = async (items: readonly object[]) => {
      const made = actRig([{ text: planText(Say, items) }], [{ text: ["Done."] }], ran("Started: Heads-up is running now."));
      await made.sylo.send("Run my Heads-up now and find flights to Lisbon");
      await made.sylo.release();
      await made.sylo.ended(1);
      return [
        ...made.sylo.frames.flatMap((frame) => (frame.type === "delta" ? [frame.text] : [])),
        ...made.sylo.committed(),
        ...made.sylo.steps.map((step) => step.label),
      ].join("\n");
    };
    expect(await shownFor([...RunAct, FLIGHTS])).not.toContain(Say);
    expect(await shownFor([{ words: "Run my Heads-up now", route: "answer" }, FLIGHTS])).toContain(Say);
  });

  test("B2: a host that throws is told as an act not done: the turn is never left without a line", async () => {
    const { sylo, model, reports } = actRig([{ text: planText("", RunAct) }], [{ text: ["I could not start it."] }], async () => {
      throw new Error("desk gone");
    });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.run[0]).join("\n")).toContain("[Not done: It could not be done just now. Say plainly it was not done and why.]");
    expect(reports).toEqual([{ kind: "run", outcome: "refused" }]);
  });

  test("B5: the default mode (no intake) never reads a plan, calls no act and counts none", async () => {
    const called: unknown[] = [];
    const model = pair([], [{ text: ["Running it."] }]);
    const sylo = rig(model.streamFn, {
      intake: false,
      acts: {
        records: Records,
        ownAct: async (_seqs, act) => {
          called.push(act);
          return { kind: act.kind, outcome: "ran", line: "x" };
        },
      },
    });
    await sylo.send("Run my Heads-up now");
    await sylo.release();
    await sylo.ended(1);
    expect(called).toEqual([]);
    expect(model.intake).toHaveLength(0);
  });
});

// Owner-4 F3: "Search from Oakland instead" while a task searches. The plan steers the task and leaves an item to the turn's model (so its first line is only a live step), and the turn's reply
// loses its call: the person read "That isn't done" 20 s before the task's result. A turn whose plan steered a task says the plan's own first line, once (`MessageTurnWay.steeredTurn`, lab's).
describe("a turn whose intake plan steered a task that is going", () => {
  test("a plan that steered nothing (its steer was demoted to a question) keeps 'That isn't done' for a lost call", async () => {
    const model = pair([{ text: planText("On it.", [{ words: "use United instead", route: "answer" }]) }], [{ text: [], lost: "typed" }]);
    const sylo = rig(model.streamFn, { way: {} });
    await sylo.send("use United instead");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task steer"))).toEqual([]);
    expect(sylo.committed()).toEqual([LOST_ACTION_FALLBACK]);
  });
});

// Lab: while a task is going, the person sees a fixed live step before the plan is read, never stored; and a plan whose first line answers a question about that task from the board,
// with the rest only the person's own words passed on to it, is the whole answer: the turn's model is never called.
describe("a question about a task that is going", () => {
  const way: MessageTurnWay = {};
  const Know = { words: "What do you need me to do for this app?", route: "answer", wants: "know", looks: false, about: ["4f2a"] };
  const Steer = { words: "Just make one", route: "steer", target: "4f2a", brief: "Make the app and also email Sam." };
  const Line = "The flights task is going and needs nothing from you.";
  const Jack = "What do you need me to do for this app? Just make one";
  const asked = async (sylo: Rig, text = Jack): Promise<void> => {
    await sylo.send(text);
    await sylo.release();
    await sylo.ended(1);
  };

  test("a question that looks something up is the turn's: its line is a live step and the model answers", async () => {
    const model = pair([{ text: planText(Line, [{ ...Know, looks: true }, Steer]) }], [{ text: ["It needs nothing."] }]);
    const sylo = rig(model.streamFn, { way });
    await asked(sylo);
    expect(model.run).toHaveLength(1);
    expect(sylo.committed()).toEqual(["It needs nothing."]);
    expect(sylo.intaken).toHaveLength(1);
    // the live step never outlasts the turn: the plan's line replaces it, and the model's words end that
    expect(sylo.steps.filter((step) => step.label === FRAME_LABEL).map((step) => step.state)).toEqual(["running", "done"]);
  });

  test("a plan nobody could read leaves the live step to end with the turn's first words", async () => {
    const model = pair([{ text: ["not a plan"] }, { text: ["still not"] }], [{ text: ["Going fine."] }]);
    const sylo = rig(model.streamFn, { way });
    await asked(sylo, "how is it going?");
    expect(sylo.committed()).toEqual(["Going fine."]);
    expect(sylo.steps.filter((step) => step.label === FRAME_LABEL).map((step) => step.state)).toEqual(["running", "done"]);
  });

  test("a live step shows before the plan is read while a task is going, is never stored, and is gone when the line stands", async () => {
    const plan = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Line, [Steer]), hold: plan.promise }], [{ text: ["Never said."] }]);
    const sylo = rig(model.streamFn, { way });
    await sylo.send("Just make one");
    void sylo.release();
    await expect.poll(() => sylo.steps.filter((step) => step.label === FRAME_LABEL && step.state === "running")).toHaveLength(1);
    expect(sylo.committed()).toEqual([]);
    expect(sylo.steps.filter((step) => step.label === FRAME_LABEL && step.state === "done")).toHaveLength(0);
    plan.resolve();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual([Line]);
    expect(sylo.steps.filter((step) => step.label === FRAME_LABEL).map((step) => step.state)).toEqual(["running", "done"]);
  });

  test.each<readonly [string, string]>([
    ["es-MX", "Un momento"],
    ["ko-KR", "잠시만요"],
    ["en-US", FRAME_LABEL],
    ...VOICED.map(([tag, voiced]) => [tag, voiced.frame] as const),
  ])("the live step speaks the person's language where held (%s)", async (language, label) => {
    const plan = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Line, [Steer]), hold: plan.promise }], [{ text: ["Never said."] }]);
    const sylo = rig(model.streamFn, { way, language });
    await sylo.send("Just make one");
    void sylo.release();
    await expect.poll(() => sylo.steps.filter((step) => step.state === "running").map((step) => step.label)).toEqual([label]);
    plan.resolve();
    await sylo.ended(1);
    expect(sylo.steps.filter((step) => step.label === label).map((step) => step.state)).toEqual(["running", "done"]);
  });

  test("in a language code has no line for, no live step shows while the plan is made, and the plan's line still stands", async () => {
    const plan = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Line, [Steer]), hold: plan.promise }], [{ text: ["Never said."] }]);
    const sylo = rig(model.streamFn, { way, language: UNVOICED });
    await sylo.send("Just make one");
    void sylo.release();
    await expect.poll(() => model.intake.length).toBe(1);
    expect(sylo.steps).toEqual([]);
    plan.resolve();
    await sylo.ended(1);
    expect(sylo.steps).toEqual([]);
    expect(sylo.committed()).toEqual([Line]);
  });

  test("with no task going, no step shows", async () => {
    const model = pair([{ text: planText("", [{ words: "hi", route: "answer" }]) }], [{ text: ["Hello."] }]);
    const sylo = rig(model.streamFn, { way, board: "" });
    await asked(sylo, "hi");
    expect(sylo.steps.filter((step) => step.label === FRAME_LABEL)).toHaveLength(0);
  });
});

// The turn's first call is asked while the intake call is out (lab's `speculateFirst`) and is the turn's first step only when its request is the one the turn sends after the
// plan: otherwise it is aborted, and nothing of it (a word, a command) ever reaches the person.
describe("a chat turn's first call asked while the intake call is out", () => {
  const way: MessageTurnWay = {
    speculateFirst: true,
  };
  const Know = { words: "what is my locker number?", route: "answer", wants: "know" };
  const said = "what is my locker number?";

  /** Sends one message and holds the intake call until the turn's own model has been called ahead (or never, with `ahead: false`). */
  async function run(
    plan: readonly object[],
    ack: string,
    replies: readonly Scripted[],
    options: {
      readonly way?: MessageTurnWay;
      readonly ahead?: boolean;
      readonly text?: string;
      readonly acts?: NonNullable<Parameters<typeof rig>[1]>["acts"];
      readonly settled?: string[];
    } = {},
  ) {
    const gate = Promise.withResolvers<void>();
    const speculated: SpeculateReport[] = [];
    const model = pair([{ text: planText(ack, plan), hold: gate.promise }], replies);
    const sylo = rig(model.streamFn, {
      way: options.way ?? way,
      speculated,
      ...(options.acts === undefined ? {} : { acts: options.acts }),
      ...(options.settled === undefined ? {} : { settled: options.settled }),
    });
    await sylo.send(options.text ?? said);
    await sylo.release();
    await expect.poll(() => model.intake.length).toBe(1);
    if (options.ahead !== false) {
      await expect.poll(() => model.run.length).toBe(1);
    }
    return { gate, speculated, model, sylo };
  }

  test("a chat plan: the model is called once for step 1 (the call made ahead), one reply is committed, the turn reads the constant line, and the report says adopted", async () => {
    const { gate, speculated, model, sylo } = await run([Know], "", [{ text: ["It is 14."] }]);
    gate.resolve();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.committed()).toEqual(["It is 14."]);
    expect(userTexts(model.run[0]).join("\n")).toContain(CHAT_RECEIPT);
    expect(userTexts(model.run[0]).join("\n")).not.toContain("left for you");
    expect(speculated).toEqual([expect.objectContaining({ outcome: "adopted", wastedInput: 0, wastedOutput: 0 })]);
  });

  test("the board the turn reads is the one the plan was read against, and the plan's own ask is filed once", async () => {
    const { gate, model, sylo } = await run([Know], "", [{ text: ["It is 14."] }]);
    gate.resolve();
    await sylo.ended(1);
    expect(JSON.stringify(model.run[0]?.wire)).toContain("Find flights to Lisbon");
    expect(sylo.ran.filter((each) => each.startsWith("ledger ask"))).toHaveLength(1);
  });

  test("a plan that starts a task: the call made ahead is aborted, none of its commands or words reach the thread, and exactly the plan's own task starts", async () => {
    const { gate, speculated, model, sylo } = await run([FLIGHTS], "Starting the flights.", [
      { commands: ['sylo task start --title "Spec" --brief "Never."'], text: ["Never said."] },
    ]);
    gate.resolve();
    await sylo.ended(1);
    await expect.poll(() => speculated.length).toBe(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual(["task start Flights"]);
    expect(sylo.committed().join(" ")).not.toContain("Never said.");
    expect(model.run[0]?.options?.signal?.aborted).toBe(true);
    expect(speculated[0]).toMatchObject({ outcome: "not_chat" });
  });

  test("a plan that does an act: the call made ahead is aborted and never runs a command, and the turn's own call is the one reply", async () => {
    const { gate, speculated, model, sylo } = await run(
      [{ words: "Run my Heads-up now", route: "answer", act: { run: "Heads-up" } }],
      "",
      [{ commands: ["sylo time now"], text: ["Never said."] }, { text: ["It is running now."] }],
      {
        text: "Run my Heads-up now",
        acts: {
          records: () => [{ id: "headsUpId", title: "Heads-up", line: "Heads-up: not running now", started: false }],
          ownAct: async (_seqs, act) => ({ kind: act.kind, outcome: "ran", line: "Started: Heads-up is running now." }) as never,
        },
      },
    );
    gate.resolve();
    await sylo.ended(1);
    await expect.poll(() => speculated.length).toBe(1);
    expect(sylo.ran).not.toContain("time now");
    expect(sylo.committed()).toEqual(["It is running now."]);
    expect(model.run[0]?.options?.signal?.aborted).toBe(true);
    expect(speculated[0]).toMatchObject({ outcome: "not_chat" });
  });

  test("a state question code answered beside a question left to the model: the call made ahead is aborted, and the turn reads what code said, not the constant line", async () => {
    const asked = "What reminders do I have? And what is my locker number?";
    const { gate, speculated, model, sylo } = await run(
      [{ words: "What reminders do I have?", route: "answer" }, Know],
      "",
      [{ text: ["Never said."] }, { text: ["It is 14."] }],
      { text: asked, acts: { stateRead: async (kind) => (kind === "remind" ? { kind, rows: [] } : undefined) } },
    );
    gate.resolve();
    await sylo.ended(1);
    await expect.poll(() => speculated.length).toBe(1);
    expect(speculated[0]).toMatchObject({ outcome: "not_chat" });
    expect(model.run[0]?.options?.signal?.aborted).toBe(true);
    expect(sylo.committed().join(" ")).not.toContain("Never said.");
    expect(userTexts(model.run[1]).join("\n")).not.toContain(CHAT_RECEIPT);
  });

  test("a plan that ran a line that is no ledger line (a steer): the call made ahead is aborted, the steer runs once, and the turn's own call is the one reply", async () => {
    const steer = { words: "use United instead", route: "steer", target: "4f2a", brief: "Use United instead." };
    const { gate, speculated, sylo } = await run([steer, ASKED], "Passing that on.", [
      { commands: ["sylo time now"], text: ["Never said."] },
      { text: ["A cent is a hundredth of a dollar."] },
    ]);
    gate.resolve();
    await sylo.ended(1);
    await expect.poll(() => speculated.length).toBe(1);
    expect(sylo.ran.filter((each) => each.startsWith("task steer"))).toEqual(["task steer 4f2a"]);
    expect(sylo.ran).not.toContain("time now");
    expect(sylo.committed()).not.toContain("Never said.");
    expect(speculated[0]).toMatchObject({ outcome: "not_chat" });
  });

  test("a stop while the intake call is out aborts the call made ahead and commits nothing", async () => {
    const { gate, speculated, model, sylo } = await run([Know], "", [{ text: ["Never said."] }]);
    sylo.turns.stop();
    await settled();
    gate.resolve();
    await sylo.ended(1);
    await expect.poll(() => speculated.length).toBe(1);
    expect(model.run[0]?.options?.signal?.aborted).toBe(true);
    expect(sylo.committed()).toEqual([]);
    expect(speculated[0]).toMatchObject({ outcome: "stopped" });
  });

  test("a mode without the flag asks nothing ahead and its turn reads the plan's own line", async () => {
    const { gate, speculated, model, sylo } = await run([Know], "", [{ text: ["It is 14."] }], {
      way: { ...way, speculateFirst: undefined as never },
      ahead: false,
    });
    await settled();
    expect(model.run).toHaveLength(0);
    gate.resolve();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(speculated).toEqual([]);
    expect(userTexts(model.run[0]).join("\n")).toContain('left for you: "what is my locker number?"');
    expect(userTexts(model.run[0]).join("\n")).not.toContain(CHAT_RECEIPT);
  });
});

describe("lab's general memory keeps what the person states, whatever route the plan took", () => {
  const Way: MessageTurnWay = {};
  const Said = "for the Lisbon trip in March only: I'm taking hand luggage only and I want an aisle seat";
  const Trip = {
    words: "Said",
    route: "new",
    wants: "done",
    title: "March trip",
    emoji: "x",
    brief: "Start on the March trip.",
    keep: [{ fact: Said, quote: Said }],
  };
  const notes = (ran: readonly string[]): string[] => ran.filter((each) => each.startsWith("note add"));

  const run = async (way: MessageTurnWay | undefined, text: string, items: readonly object[], personName?: string) => {
    const model = pair([{ text: planText("I'll start on the March trip.", items) }], [{ text: ["On it."] }]);
    const sylo = rig(model.streamFn, { ...(way === undefined ? {} : { way }), ...(personName === undefined ? {} : { personName }) });
    await sylo.send(text);
    await sylo.release();
    await sylo.ended(1);
    return { sylo, model };
  };

  test("a statement routed to a task is kept once as the whole sentence with its occasion, and the turn is told it is kept", async () => {
    const { sylo, model } = await run(Way, Said, [
      { ...Trip, words: Said },
      { words: Said, route: "answer", keep: [{ fact: Said, quote: Said }] },
    ]);
    expect(notes(sylo.ran)).toEqual([`note add ${Said}`]);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(userTexts(model.run[0]).join("\n")).toContain("[Kept in their notes for the Lisbon trip in March only:");
  });

  test("a plan that keeps something has no first line: the one reply follows the keep, so it cannot say saved before the save", async () => {
    const said = "I always want an aisle seat";
    const model = pair(
      [{ text: planText("Noted, I'll keep that.", [{ words: said, route: "answer", wants: "know", looks: true, keep: [{ fact: said, quote: said }] }]) }],
      [{ text: ["On it."] }],
    );
    const sylo = rig(model.streamFn, { way: Way, acts: {} });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(JSON.stringify([...sylo.frames, ...sylo.steps])).not.toContain("Noted, I'll keep that.");
    expect(notes(sylo.ran)).toEqual([`note add ${said}`]);
    const read = userTexts(model.run[0]).join("\n");
    expect(read).not.toContain("Noted, I'll keep that.");
    expect(read).toContain("[Kept in their notes before your reply:");
  });

  test("the call's fact line is what is written, when its quote is a clause of their sentence", async () => {
    const { sylo } = await run(Way, Said, [{ ...Trip, words: Said, keep: [{ fact: "I'm taking hand luggage only", quote: "I'm taking hand luggage only" }] }]);
    expect(notes(sylo.ran)).toEqual(["note add I'm taking hand luggage only"]);
  });

  const Aisle = "T6FA6F note: I always want an aisle seat on every flight";
  const May = "for the T6FA6F trip in May only: window seat, I want to sleep";
  const kept = (text: string) => ({ words: text, route: "answer", keep: [{ fact: text, quote: text }] });

  test("an occasion's note is written saying both stand, so it neither replaces the aisle note nor is held back by it", async () => {
    const first = await run(Way, Aisle, [kept(Aisle)]);
    const second = rig(pair([{ text: planText("", [kept(May)]) }], [{ text: ["Window for May."] }]).streamFn, { way: Way });
    second.ran.push(...first.sylo.ran);
    await second.send(May);
    await second.release();
    await second.ended(1);
    expect(notes(second.ran)).toEqual([`note add ${Aisle}`, `note add ${May}`]);
    expect(second.ran).toContain(`both ${May}`);
    expect(second.ran).not.toContain(`both ${Aisle}`);
  });

  test("a code the store marked sensitive is told to the turn as saved and kept private, so it does not search for it", async () => {
    const Code = "the studio wifi code is fern-7731";
    const { model } = await run(Way, `Remember ${Code}`, [kept(Code)]);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toContain("It is kept private: out of searches and summaries; you give it back only when they ask for it.");
    expect(told).not.toMatch(/won't repeat/u);
    expect(told).toContain("never save it, or check that it is saved, again");
  });

  test("a write that saved nothing is not a keep: the turn is not told a note exists", async () => {
    const Again = "T6FA6F note: I always want an aisle seat in every flight";
    const model = pair([{ text: planText("", [kept(Again)]) }], [{ text: ["Ok."] }]);
    const sylo = rig(model.streamFn, { way: Way });
    sylo.ran.push(`note add ${Aisle}`);
    await sylo.send(Again);
    await sylo.release();
    await sylo.ended(1);
    expect(notes(sylo.ran)).toEqual([`note add ${Aisle}`]);
    expect(userTexts(model.run[0]).join("\n")).not.toContain("Kept in their notes");
  });

  test("a code keep of a stated sentence with yesterday writes the stated day, in the person's words", async () => {
    const message = "it's 8 May. my friend Caroline told me she went to her support group yesterday";
    const sentence = "my friend Caroline told me she went to her support group yesterday";
    const { sylo } = await run(Way, message, [kept(sentence)]);
    expect(notes(sylo.ran)).toEqual([`note add ${sentence} (7 May)`]);
  });

  test("a code keep of a stated sentence in the first person goes to the one writer as said, whether or not a name is held: the voice is its, never this call's", async () => {
    const said = "I live in Porto and my sister is Ana";
    expect(notes((await run(Way, said, [kept(said)], "Mira")).sylo.ran)).toEqual([`note add ${said}`]);
    expect(notes((await run(Way, said, [kept(said)])).sylo.ran)).toEqual([`note add ${said}`]);
  });

  test("the line the turn reads for a keep holds the fact as the notes read it and no note number", async () => {
    const said = "I always want an aisle seat";
    const model = pair([{ text: planText("", [kept(said)]) }], [{ text: ["Ok."] }]);
    const sylo = rig(model.streamFn, { way: Way, acts: { on: false, noteWords: async () => "Mira always wants an aisle seat." } });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toContain(
      "[Kept in their notes before your reply: Mira always wants an aisle seat. Say it once, in this reply, beside whatever else you answer or look up for them;",
    );
    expect(told).not.toMatch(/#\d+/u);
  });

  test("a name the person gave as their own goes to the host with the words of their own messages, and writes no note", async () => {
    const said = "My name is Mira";
    const given: [string, readonly string[]][] = [];
    const model = pair([{ text: planText("", [{ words: said, route: "answer", name: "Mira" }]) }], [{ text: ["Hi Mira."] }]);
    const sylo = rig(model.streamFn, { way: Way, acts: { on: false, nameFromChat: async (name, words) => given.push([name, words]) > 0 } });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(given).toEqual([["Mira", [said]]]);
    expect(notes(sylo.ran)).toEqual([]);
  });

  test.each([
    ["es", "Hola, me llamo José y trabajo en Madrid", "José"],
    ["ko", "안녕하세요, 저는 민수예요", "민수"],
  ])("a name given in an introduction in another language (%s) goes to the host as written", async (_tongue, said, name) => {
    const given: [string, readonly string[]][] = [];
    const model = pair([{ text: planText("", [{ words: said, route: "answer", name }]) }], [{ text: ["Ok."] }]);
    const sylo = rig(model.streamFn, { way: Way, acts: { on: false, nameFromChat: async (each, words) => given.push([each, words]) > 0 } });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(given).toEqual([[name, [said]]]);
  });

  test("a name said in a Slack turn goes to no profile", async () => {
    const said = "My name is Mira";
    for (const slack of [() => "dm" as const, () => "unplaced" as const]) {
      const given: [string, readonly string[]][] = [];
      const model = pair([{ text: planText("", [{ words: said, route: "answer", name: "Mira" }]) }], [{ text: ["Hi Mira."] }]);
      const sylo = rig(model.streamFn, { way: Way, slack, acts: { on: false, nameFromChat: async (name, words) => given.push([name, words]) > 0 } });
      await sylo.send(said);
      await sylo.release();
      await sylo.ended(1);
      expect(given).toEqual([]);
    }
  });

  test("a name the host did not set is not told as set", async () => {
    const said = "My name is Mira";
    const model = pair([{ text: planText("", [{ words: said, route: "answer", name: "Mira" }]) }], [{ text: ["Hi."] }]);
    const sylo = rig(model.streamFn, { way: Way, acts: { on: false, nameFromChat: async () => false } });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.run[0]).join("\n")).not.toContain("Their name is set");
  });

  test("a card number the one writer refuses while code keeps what they stated is told to the turn: Wallet, and that nothing was saved", async () => {
    const said = "My card number is 4111 1111 1111 1111, remember it";
    // The intake call reads the message with the number masked (`withoutPaymentNumbers`), so that is what its plan can quote.
    const read = "My card number is [card number], remember it";
    const model = pair([{ text: planText("", [{ words: read, route: "answer", keep: [{ fact: read, quote: read }] }]) }], [{ text: ["That goes in Wallet."] }]);
    const sylo = rig(model.streamFn, { way: Way });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toMatch(/\[Not kept: a card number\. Cards are added in Wallet on their phone; nothing was saved\. Say plainly that it was not saved/u);
  });

  test("a note the one writer fails on is told to the turn as not kept, never as saved", async () => {
    const said = "my cousin Theo moved to Lisbon, unresolvable span";
    const model = pair([{ text: planText("", [{ words: said, route: "answer", keep: [{ fact: said, quote: said }] }]) }], [{ text: ["Got it, noted."] }]);
    const sylo = rig(model.streamFn, { way: Way });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toContain("[Not kept: the note was not saved. Say plainly that it was not saved.");
    expect(told).not.toContain("Saved to their notes");
  });

  test("a note kept before the reply is told as saved, so the turn never checks it or says it was not", async () => {
    const said = "I always want an aisle seat";
    const model = pair([{ text: planText("", [kept(said)]) }], [{ text: ["Ok."] }]);
    const sylo = rig(model.streamFn, { way: Way });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.run[0]).join("\n")).toContain(
      "Say it once, in this reply, beside whatever else you answer or look up for them; never save it, or check that it is saved, again.",
    );
  });

  test("a sentence with a day the message does not fix is kept as the person said it, from the clock otherwise", async () => {
    const week = "my friend started a course last Tuesday";
    expect(notes((await run(Way, `it's 8 May. ${week}`, [kept(week)])).sylo.ran)).toEqual([`note add ${week}`]);
    const plain = "my friend moved house yesterday";
    expect(notes((await run(Way, plain, [kept(plain)])).sylo.ran)).toEqual([`note add ${plain} (31 Dec 1969)`]);
  });

  test("words that are not the person's own typed words, and a sensitive statement, keep nothing", async () => {
    const forged = await run(Way, "help me with the March trip", [
      { ...Trip, words: "help me with the March trip", keep: [{ fact: "I always fly business class", quote: "I always fly business class" }] },
    ]);
    expect(notes(forged.sylo.ran)).toEqual([]);
    const text = "I take medication for my asthma every morning";
    const sensitive = await run(Way, text, [{ words: text, route: "answer", keep: [{ fact: text, quote: text }] }]);
    // The writer marks it sensitive and keeps it; the plan no longer drops it.
    expect(notes(sensitive.sylo.ran)).toEqual([`note add ${text}`]);
  });
});

// A message code carries is answered by code alone; no run of the turn's model starts for it, and none of its words can reach the message.
describe("a message code carries is answered by code alone", () => {
  const Pacific = "America/Los_Angeles";
  const Friday11pm = Date.UTC(2026, 10, 14, 7, 0);

  /** The reminder receipt a desk gives: its data, and the printed line a command would give (which must never reach the person). */
  const remindReceipt = (text: string, at = Friday11pm) => ({
    kind: "remind" as const,
    outcome: "ran" as const,
    text,
    at,
    zone: Pacific,
    line: `Reminder set. Name the day, id m-12 --at ${at}`,
  });

  test("12k defect 2: an answer to a which-one question is the whole message: 'note 19' taken as the answer makes no note of its own", async () => {
    const acted: unknown[] = [];
    const model = pair([{ text: planText("Saving that.", [{ words: "note 19", route: "answer", act: { note: "note 19" } }]) }], []);
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: {
        offerYes: async () => ({
          kind: "remove" as const,
          outcome: "ran" as const,
          removal: { what: "note" as const, state: "removed" as const, rows: [{ text: "x", note: 19 }] },
          line: "x",
        }),
        ownAct: async (_seqs, act) => {
          acted.push(act);
          return { kind: "note" as const, outcome: "ran" as const, line: "Saved note #20." };
        },
      },
    });
    await sylo.send("note 19");
    await sylo.release();
    await sylo.ended(1);
    expect(acted).toEqual([]);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual(['Removed "x".']);
  });

  test("the day the plan names a reminder to remove or move by reaches code as a date; a day that is no date is left out", async () => {
    const acted: unknown[] = [];
    const plan = [
      { words: "cancel my 3pm tomorrow", route: "answer", act: { remove: { kind: "remind", words: "3pm", date: "2026-11-15" } } },
      { words: "move my 9am today to 10", route: "answer", act: { edit: { kind: "remind", words: "9am", date: "today", to: { time: "10:00" } } } },
    ];
    const model = pair([{ text: planText("On it.", plan) }], []);
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: {
        ownAct: async (_seqs, act) => {
          acted.push(act);
          return { kind: act.kind, outcome: "ran" as const, line: "x" } as never;
        },
      },
    });
    await sylo.send("cancel my 3pm tomorrow and move my 9am today to 10");
    await sylo.release();
    await sylo.ended(1);
    expect(acted).toEqual([
      expect.objectContaining({ kind: "remove", what: "remind", words: "3pm", date: "2026-11-15" }),
      expect.not.objectContaining({ date: expect.anything() }),
    ]);
    expect(acted[1]).toMatchObject({ kind: "edit", words: "9am", to: { time: "10:00" } });
  });

  test("two reminders cancelled in one message are two items, each with its own remove act: code removes both and its one reply names both", async () => {
    const acted: unknown[] = [];
    const plan = [
      { words: "Cancel my dentist reminder", route: "answer", act: { remove: { kind: "remind", words: "dentist" } } },
      { words: "the follow-up reminder for tomorrow", route: "answer", act: { remove: { kind: "remind", words: "follow-up", date: "2026-11-15" } } },
    ];
    const model = pair([{ text: planText("", plan) }], []);
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: {
        ownAct: async (_seqs, act) => {
          acted.push(act);
          const text = act.kind === "remove" && act.words === "dentist" ? "Dentist appointment" : "Follow up with Jack";
          return {
            kind: "remove" as const,
            outcome: "ran" as const,
            removal: { what: "remind" as const, state: "removed" as const, rows: [{ text }] },
            line: "x",
          };
        },
      },
    });
    await sylo.send("Cancel my dentist reminder and the follow-up reminder for tomorrow");
    await sylo.release();
    await sylo.ended(1);
    expect(acted).toEqual([
      expect.objectContaining({ kind: "remove", what: "remind", words: "dentist" }),
      expect.objectContaining({ kind: "remove", what: "remind", words: "follow-up", date: "2026-11-15" }),
    ]);
    expect(model.run).toHaveLength(0);
    const said = sylo.committed().join("\n");
    expect(said).toContain("Dentist appointment");
    expect(said).toContain("Follow up with Jack");
  });

  test("a code-asked which-one is the whole turn: the item the plan left beside it, which only answers, starts no run and adds no message", async () => {
    const plan = [
      { words: "forget the locker", route: "answer", act: { remove: { kind: "note", words: "locker" } } },
      { words: "which locker is the one to go", route: "answer" },
    ];
    const model = pair([{ text: planText("On it.", plan) }], [{ text: ["Nothing's been removed yet. Tell me mine or Tom's."] }]);
    const sylo = rig(model.streamFn, {
      acts: {
        ownAct: async () =>
          ({
            kind: "remove" as const,
            outcome: "ran" as const,
            code: "which",
            removal: {
              what: "note" as const,
              state: "which" as const,
              lab: true,
              rows: [
                { text: "Tom's locker is B12.", note: 21 },
                { text: "The person's locker is A4.", note: 20 },
              ],
            },
            line: "Not changed: which one?",
          }) as never,
      },
    });
    await sylo.send("forget the locker");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toHaveLength(1);
    expect(sylo.committed()[0]).toContain("Which one");
  });

  test("P1-b: a reminder act is answered by the template alone: none of the plan's first line, no printed line, no run", async () => {
    const model = pair(
      [
        {
          text: planText("Setting that for you.", [
            { words: "remind me to wish Sam happy birthday in 3 minutes", route: "answer", act: { remind: { text: "wish Sam happy birthday", in: "3m" } } },
          ]),
        },
      ],
      [],
    );
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: { ownAct: async () => remindReceipt("wish Sam happy birthday") },
    });
    await sylo.send("remind me to wish Sam happy birthday in 3 minutes");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual(['Reminder set for Friday 13 November at 11 pm: "wish Sam happy birthday".']);
    const said = sylo.committed().join("\n");
    for (const leak of ["sylo ", " id m-", "Name the day", "--", "Setting that"]) {
      expect(said).not.toContain(leak);
    }
  });

  test("R9: a note act code carried keeps nothing more for the same item's `states`, and the reply names the one note", async () => {
    const said = "Note: Mia's shoe size is 7";
    const model = pair(
      [
        {
          text: planText("Noted.", [
            { words: said, route: "answer", keep: [{ fact: "Mia's shoe size is 7", quote: "Mia's shoe size is 7" }], act: { note: "Mia's shoe size is 7" } },
          ]),
        },
      ],
      [],
    );
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      way: {},
      acts: { ownAct: async () => ({ kind: "note" as const, outcome: "ran" as const, note: 22, text: "Mia's shoe size is 7", line: "Saved note #22." }) },
    });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("note add"))).toEqual([]);
    expect(sylo.committed()).toEqual(["Saved."]);
    expect(model.run).toHaveLength(0);
  });

  test("a note the one writer refuses for a card number is told to the turn as it is: Wallet, and that nothing was saved", async () => {
    const said = "My card number is 4111 1111 1111 1111, remember it";
    // What the intake call reads of it, and so what its plan can say: the number masked.
    const read = "My card number is [card number], remember it";
    const line = "Not kept: a card number. Cards are added in Wallet on their phone; nothing was saved.";
    const model = pair([{ text: planText("", [{ words: read, route: "answer", act: { note: read } }]) }], [{ text: ["That goes in Wallet."] }]);
    const sylo = rig(model.streamFn, {
      way: {},
      acts: { ownAct: async () => ({ kind: "note" as const, outcome: "refused" as const, code: "not_kept", line }) },
    });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    const told = userTexts(model.run[0]).join("\n");
    expect(told).toContain(`[${line.replace(/\.$/u, "")}. Say plainly it was not kept and why; never say it was saved anywhere.]`);
    expect(told).toMatch(/Wallet.*nothing was saved/u);
  });

  test("P2-b: two notes that carry a time are answered by their receipts and one offer line made from the receipts' own fields; no run", async () => {
    const said = "Make a note: call Sam tomorrow at 9 and also note that the dentist is Saturday at 3 pm";
    const sam = { words: said, route: "answer" as const, act: { note: "call Sam tomorrow at 9", date: "1970-01-01", time: "09:00" } };
    const dentist = { words: said, route: "answer" as const, act: { note: "the dentist is Saturday at 3 pm", date: "1970-01-03", time: "15:00" } };
    const model = pair([{ text: planText("On it.", [sam, dentist]) }], []);
    let saved = 0;
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      way: {},
      acts: {
        ownAct: async (_seqs, act) => {
          saved += 1;
          const at = act.kind === "note" && act.time === "09:00" ? Date.UTC(2026, 10, 14, 17, 0) : Date.UTC(2026, 10, 14, 23, 0);
          return {
            kind: "note" as const,
            outcome: "ran" as const,
            note: saved,
            text: act.kind === "note" ? act.text : "",
            at,
            zone: Pacific,
            line: `Saved note #${saved}.`,
          };
        },
      },
    });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual([
      'Saved.\n\nSaved.\n\nWant reminders for both: "call Sam tomorrow at 9" on Saturday 14 November at 9 am, and "the dentist is Saturday at 3 pm" on Saturday 14 November at 3 pm?',
    ]);
  });

  test("P1-f: a plain yes that set two reminders is answered by the two receipts: no run, never 'That isn't done'", async () => {
    const model = pair([{ text: planText("", []) }], []);
    const first = remindReceipt("buy flowers");
    const second = remindReceipt("call Mum", Date.UTC(2026, 10, 14, 17, 0));
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: { offerYes: async () => ({ kind: "remind" as const, outcome: "ran" as const, parts: [first, second], line: "x" }) },
    });
    await sylo.send("Yes please");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual([
      'Reminder set for Friday 13 November at 11 pm: "buy flowers".\n\nReminder set for Saturday 14 November at 9 am: "call Mum".',
    ]);
  });

  describe("R9-r2 guard 3: a plan that never came", () => {
    const lab: MessageTurnWay = {};
    const misfires = [
      "Make a note: my dentist is Dr. Park on Elm Street",
      "Write a note to Sam saying I'll be late",
      "Add a note to the invoice saying paid",
      "Keep the notes short and send me a summary",
      "Note that I can't do Tuesday, so move the dentist to Wednesday",
      "Note: I'm free Friday. Can you move my meeting to 3?",
    ];

    test("no message is saved as a note from a guess when no plan came: every one is the turn's model's, and code's act hook is never called", async () => {
      for (const said of misfires) {
        const model = pair([{ text: ["no plan"] }, { text: ["no plan"] }], [{ text: ["I can do that."] }]);
        const acted: string[] = [];
        const sylo = rig(model.streamFn, {
          timeZone: Pacific,
          way: lab,
          claimed: [],
          acts: {
            ownAct: async (_seqs, act) => {
              acted.push(act.kind);
              return { kind: "note" as const, outcome: "ran" as const, note: 19, text: "x", line: "Saved note #19." };
            },
          },
        });
        await sylo.send(said);
        await sylo.release();
        await sylo.ended(1);
        expect(acted, said).toEqual([]);
        expect(
          sylo.ran.filter((each) => each.startsWith("note add")),
          said,
        ).toEqual([]);
        expect(model.run, said).toHaveLength(1);
      }
    });
  });

  test("P4-e: with no plan, no message is answered by code from a guess at its words: a state question alone or beside another ask is the turn's model's, and no read is made", async () => {
    for (const said of [
      "What is on my to-do list?",
      "What notes do I have, and what's the weather in Paris?",
      "What to-dos do I have, and clear them",
      "What notes do I have and summarize them",
      "Remind me at 5. What reminders do I have?",
      "What do my notes say about Dr. Lee?",
      "Hello there",
    ]) {
      const read: string[] = [];
      const model = pair([{ fail: true }, { fail: true }], [{ text: ["Right."] }]);
      const sylo = rig(model.streamFn, {
        intakeMs: 40,
        timeZone: Pacific,
        acts: {
          stateRead: async (kind) => {
            read.push(kind);
            return { kind: "todo", rows: [{ text: "x" }] };
          },
        },
      });
      await sylo.send(said);
      await sylo.release();
      await sylo.ended(1);
      expect(model.run, said).toHaveLength(1);
      expect(read, said).toEqual([]);
      expect(sylo.committed(), said).toEqual(["Right."]);
    }
  });

  test("P4-b: a message that skips the intake (a picture) lets the pending record lapse, so a later '9 am' sets nothing", async () => {
    const photo: AttachmentRef = { id: "p-1", kind: "image", name: "beach.jpg", mime: "image/webp", size: 900, w: 1568, h: 1176 };
    const lapsed: (readonly number[])[] = [];
    const model = pair([{ text: planText("x", []) }], [{ text: ["A beach."] }]);
    const sylo = rig(model.streamFn, { acts: { lapsePending: async (seqs) => void lapsed.push(seqs) } });
    await sylo.send("what is this", { attachments: [photo] });
    await sylo.release();
    await sylo.ended(1);
    expect(model.intake).toHaveLength(0);
    expect(lapsed).toHaveLength(1);
    // a planned message is resolved by its own act or yes, never lapsed here
    const planned = pair([{ text: planText("", [{ words: "what is a cent", route: "answer", wants: "know" }]) }], [{ text: ["A hundredth."] }]);
    const other: number[][] = [];
    const again = rig(planned.streamFn, { acts: { lapsePending: async (seqs) => void other.push([...seqs]) } });
    await again.send("what is a cent");
    await again.release();
    await again.ended(1);
    expect(other).toEqual([]);
  });

  test("P4-b: the intake is told the reminder awaiting its time, and the act for exactly those words in a message that names a time is kept", async () => {
    const done: { text?: string }[] = [];
    const plan = [{ words: "Sure, 9 am", route: "answer", act: { remind: { text: "call Lena", date: "1970-01-01", time: "09:00" } } }];
    const model = pair([{ text: planText("", plan) }], []);
    const sylo = rig(model.streamFn, {
      timeZone: Pacific,
      acts: {
        pendingRemind: () => "call Lena",
        ownAct: async (_seqs, act) => {
          done.push(act as { text?: string });
          return remindReceipt("call Lena");
        },
      },
    });
    await sylo.send("Sure, 9 am");
    await sylo.release();
    await sylo.ended(1);
    expect(userTexts(model.intake[0]).join("\n")).toContain("<pending>");
    expect(userTexts(model.intake[0]).join("\n")).toContain("call Lena");
    expect(done).toEqual([expect.objectContaining({ kind: "remind", text: "call Lena" })]);
    expect(model.run).toHaveLength(0);
  });

  describe("a plan that read the ask worse than code's floor can see is read once more", () => {
    const Ask = "Remind me on Friday to call Lena";
    /** The plan as the intake call gave it: one `answer` item, with the act it carried (or none). */
    const plan = (words: string, act?: object) => planText("", [{ words, route: "answer", ...(act === undefined ? {} : { act }) }]);
    const asked = async (first: readonly string[], second: readonly string[] | undefined, words = Ask, pending?: string) => {
      const done: { text?: string }[] = [];
      const model = pair([{ text: first }, ...(second === undefined ? [] : [{ text: second }])], [{ text: ["The model ran."] }]);
      const sylo = rig(model.streamFn, {
        timeZone: Pacific,
        acts: {
          ...(pending === undefined ? {} : { pendingRemind: () => pending }),
          ownAct: async (_seqs, act) => {
            done.push(act as { text?: string });
            return remindReceipt((act as { text: string }).text);
          },
        },
      });
      await sylo.send(words);
      await sylo.release();
      await sylo.ended(1);
      return { model, sylo, done };
    };

    test("G1: a plan with its act and a clean title costs no second call", async () => {
      const { model, done } = await asked(plan(Ask, { remind: { text: "call Lena", date: "Friday" } }), undefined);
      expect(model.intake).toHaveLength(1);
      expect(done).toHaveLength(1);
    });

    test("G1: a message that asks no write (a question about reminders, plain words) costs no second call", async () => {
      for (const words of ["What reminders do I have?", "How is the weather in Paris?"]) {
        const { model } = await asked(plan(words), undefined, words);
        expect(model.intake).toHaveLength(1);
      }
    });

    test("G3: with nothing awaiting a time, 'tomorrow at 8' alone is no ask and costs no second call", async () => {
      const { model } = await asked(plan("tomorrow at 8"), undefined, "tomorrow at 8");
      expect(model.intake).toHaveLength(1);
    });
  });

  describe("an exact repeat of a note is code's, whatever the plan carried", () => {
    const _said = "Make a note: Dentist checkup Sat Nov 14 at 3 pm, routine cleaning";
    const _noteReceipt = {
      kind: "note" as const,
      outcome: "ran" as const,
      note: 20,
      text: "Dentist checkup Sat Nov 14 at 3 pm, routine cleaning",
      line: "Saved note #20.",
    };

    test("a repeat of a live note inside a message that also asks something else never answers for the whole message: the pre-check does not run, and the other ask reaches the plan and the model", async () => {
      for (const words of [
        "Remind me at 5 to call Sam. Make a note: Dentist at 3",
        "Find flights to Paris and make a note: Dentist at 3",
        "Remind me to call Lena and remember that Sam is vegetarian",
      ]) {
        const asked: string[] = [];
        const model = pair(
          [{ text: planText("", [{ words, route: "answer" }]) }, { text: planText("", [{ words, route: "answer" }]) }],
          [{ text: ["The model ran."] }],
        );
        const sylo = rig(model.streamFn, {
          timeZone: Pacific,
          acts: {
            noteHeld: async (text) => {
              asked.push(text);
              return { id: 19 };
            },
          },
        });
        await sylo.send(words);
        await sylo.release();
        await sylo.ended(1);
        expect(asked, words).toEqual([]);
        expect(model.run, words).toHaveLength(1);
        expect(sylo.committed().join(""), words).not.toContain("Already in your notes");
      }
    });
  });

  test("P1-g: a message with something left for the model has code's message first and unchanged, then the model answers the rest alone", async () => {
    const plan = [
      { words: "remind me to call Mum in 3 minutes", route: "answer", act: { remind: { text: "call Mum", in: "3m" } } },
      { words: "What should I cook tonight?", route: "answer" },
    ];
    const model = pair([{ text: planText("On it.", plan) }], [{ text: ["Pasta with lemon."] }]);
    const sylo = rig(model.streamFn, { timeZone: Pacific, acts: { ownAct: async () => remindReceipt("call Mum") } });
    await sylo.send("remind me to call Mum in 3 minutes. What should I cook tonight?");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.committed()[0]).toBe('Reminder set for Friday 13 November at 11 pm: "call Mum".');
    expect(sylo.committed().at(-1)).toBe("Pasta with lemon.");
    expect(sylo.committed()).toHaveLength(2);
  });

  test("P1-h: a receipt with only a printed line, and a host that does not do acts, leave the turn to the model as before", async () => {
    const plan = [{ words: "remind me to call Mum in 3 minutes", route: "answer", act: { remind: { text: "call Mum", in: "3m" } } }];
    const model = pair([{ text: planText("", plan) }], [{ text: ["Your reminder is set for three minutes from now."] }]);
    const sylo = rig(model.streamFn, { acts: { ownAct: async () => ({ kind: "remind" as const, outcome: "ran" as const, line: "Reminder set." }) } });
    await sylo.send("remind me to call Mum in 3 minutes");
    await sylo.release();
    await sylo.ended(1);
    expect(model.run).toHaveLength(1);
    expect(sylo.committed()).toEqual(["Your reminder is set for three minutes from now."]);
  });
});

// Lab: every message that starts work, or looks something up, is met with a first line in the Sylo's voice; a call that wrote none is asked for it once.
describe("a first line for every message that starts work or looks something up", () => {
  const way: MessageTurnWay = {};
  const Lookup = { words: "Good wine bars in Oakland", route: "answer", wants: "know", looks: true };
  const Trip = { ...FLIGHTS, words: "plan a 3-day trip to Lisbon with flights and hotels" };
  const send = async (sylo: Rig, text: string): Promise<void> => {
    await sylo.send(text);
    await sylo.release();
    await sylo.ended(1);
  };

  // A look-up uses tools, so it runs as a task (`routeOf`): its first line is stored before the task starts and the turn's own model never runs.
  test("a look-up is a task: the plan's line is stored before it starts, and the turn's model never answers it inline", async () => {
    const model = pair([{ text: planText("Let me look that up for you.", [Lookup]) }], [{ text: ["Ordinaire and The Punchdown."] }]);
    const sylo = rig(model.streamFn, { way });
    await send(sylo, "Good wine bars in Oakland");
    expect(model.intake).toHaveLength(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(sylo.committed()).toEqual(["Let me look that up for you."]);
  });

  test("a look-up whose plan wrote no line is asked for one once, and a task starts", async () => {
    const model = pair([{ text: planText("", [Lookup]) }, { text: ['{"ack":"On the wine bars."}'] }], [{ text: ["Ordinaire."] }]);
    const sylo = rig(model.streamFn, { way });
    await send(sylo, "Good wine bars in Oakland");
    expect(model.intake).toHaveLength(2);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(sylo.committed()).toEqual(["On the wine bars."]);
  });

  test("a look-up in a language code has no line for still starts a task, and the turn's model never runs", async () => {
    for (const board of [undefined, ""]) {
      const model = pair([{ text: planText("Bunu buradan göremiyorum.", [{ ...Lookup, words: "Oakland'da iyi şarap barları" }]) }], [{ text: ["İşte."] }]);
      const sylo = rig(model.streamFn, { way, ...(board === undefined ? {} : { board }), language: UNVOICED });
      await send(sylo, "Oakland'da iyi şarap barları");
      expect(model.run).toHaveLength(0);
      expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    }
  });

  test("a task start whose plan wrote no line is asked for it once, and the line is stored before the task starts", async () => {
    const model = pair([{ text: planText("", [Trip]) }, { text: ['{"ack":"I\'ll start on the Lisbon trip."}'] }], [{ text: ["Found two options."] }]);
    const sylo = rig(model.streamFn, { way });
    await send(sylo, "plan a 3-day trip to Lisbon with flights and hotels");
    expect(model.intake).toHaveLength(2);
    expect(sylo.committed()).toEqual(["I'll start on the Lisbon trip."]);
  });

  // Staging, 2026-11-26: "I've got $900 and 3 days in Lisbon ... sketch a plan" kept its facts and started a task, and the chat showed nothing for 106 s.
  test("a task start whose message also states facts to keep still stores its first line: the keep is done, and the line only says the work began", async () => {
    const said = "I've got $900 and 3 days in Lisbon, sketch a plan with rough costs";
    const fact = "I've got $900 and 3 days in Lisbon";
    const model = pair(
      [{ text: planText("I'll sketch the Lisbon plan.", [{ ...Trip, words: said, keep: [{ fact, quote: fact }] }]) }],
      [{ text: ["Found two options."] }],
    );
    // With lab's own acts on, as the edge runs it. The plan's own line is never used: it was written before the keep's outcome.
    const sylo = rig(model.streamFn, { way: { ...way }, acts: {} });
    await send(sylo, said);
    expect(sylo.ran.filter((each) => each.startsWith("note add"))).toEqual([`note add ${fact}`]);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual([TASK_STARTED_LINE]);
    const noted = pair(
      [{ text: planText("Noted your budget, I'll sketch the plan.", [{ ...Trip, words: said, keep: [{ fact, quote: fact }] }]) }],
      [{ text: ["Found two options."] }],
    );
    const plain = rig(noted.streamFn, { way: { ...way }, acts: {} });
    await send(plain, said);
    expect(plain.committed()).toEqual([TASK_STARTED_LINE]);
  });

  test("a work ask whose plan and re-ask gave no line gets code's own, and a plain answer gets none", async () => {
    const none = pair([{ text: planText("", [Trip]) }, { text: ['{"ack":""}'] }], [{ text: ["x"] }]);
    const sylo = rig(none.streamFn, { way });
    await send(sylo, "plan a 3-day trip to Lisbon with flights and hotels");
    expect(sylo.committed()).toEqual([TASK_STARTED_LINE]);
    const plain = pair(
      [{ text: planText("", [{ words: "what is a cent", route: "answer", wants: "know", looks: false }]) }],
      [{ text: ["A hundredth of a dollar."] }],
    );
    const answered = rig(plain.streamFn, { way });
    await send(answered, "what is a cent");
    expect(answered.committed()).not.toContain(WORK_ACK_LINE);
  });

  // In a language code has no task line for, a memory message that starts a task stores no line, neither code's English nor the plan's (written before the
  // keep's outcome), and a work ask whose plan and re-ask gave none stores none: the presence state says the Sylo is on it.
  test.each<readonly [string, readonly string[]]>([
    ["ko-KR", ["알겠어요. 백그라운드에서 진행하고 여기로 알려드릴게요."]],
    ["es", ["Me pongo con eso. Se hace en segundo plano y te aviso por aquí."]],
    ...VOICED.map(([tag, voiced]) => [tag, [voiced.task]] as const),
    [UNVOICED, []],
  ])("a task start's own first line is in the person's language, or none where code has no line for it (%s)", async (language, stored) => {
    const said = "I've got $900 and 3 days in Lisbon, sketch a plan with rough costs";
    const fact = "I've got $900 and 3 days in Lisbon";
    const kept = pair(
      [{ text: planText("J'ai noté ton budget, je prépare le plan.", [{ ...Trip, words: said, keep: [{ fact, quote: fact }] }]) }],
      [{ text: ["x"] }],
    );
    const memory = rig(kept.streamFn, { way, acts: {}, language });
    await send(memory, said);
    expect(memory.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(memory.committed()).toEqual(stored);
    const none = pair([{ text: planText("", [Trip]) }, { text: ['{"ack":""}'] }], [{ text: ["x"] }]);
    const work = rig(none.streamFn, { way, language });
    await send(work, "plan a 3-day trip to Lisbon with flights and hotels");
    expect(none.intake).toHaveLength(2);
    expect(work.committed()).toEqual(stored);
  });

  test("a mixed plan, a task and a question, is one reply: the first line is a live step and the turn's answer is the only message", async () => {
    const model = pair(
      [{ text: planText("Landing the trip. That runs in the background and I'll report back here.", [Trip, ASKED]) }],
      [{ text: ["A cent is a hundredth of a dollar."] }],
    );
    const atStart: string[][] = [];
    const sylo: Rig = rig(model.streamFn, { way, started: () => atStart.push(sylo.committed()) });
    await send(sylo, "plan a 3-day trip to Lisbon with flights and hotels, and what is a cent");
    expect(atStart[0]).toEqual([]);
    expect(sylo.committed()).toEqual(["A cent is a hundredth of a dollar."]);
  });

  test("a mixed plan whose line is empty after the re-ask stores no line either: the turn's answer is the one reply", async () => {
    const model = pair([{ text: planText("", [Trip, ASKED]) }, { text: ['{"ack":""}'] }], [{ text: ["A cent is a hundredth of a dollar."] }]);
    const sylo = rig(model.streamFn, { way });
    await send(sylo, "plan a 3-day trip to Lisbon with flights and hotels, and what is a cent");
    expect(sylo.committed()).toEqual(["A cent is a hundredth of a dollar."]);
  });

  test("a mixed plan that holds a keep stores no line of the plan's (code's receipt speaks for it)", async () => {
    const fact = "I've got $900";
    const model = pair(
      [{ text: planText("Sketching it.", [{ ...Trip, keep: [{ fact, quote: fact }] }, ASKED]) }],
      [{ text: ["A cent is a hundredth of a dollar."] }],
    );
    const sylo = rig(model.streamFn, { way: { ...way }, acts: {} });
    await send(sylo, "I've got $900, plan a 3-day trip to Lisbon, and what is a cent");
    expect(sylo.committed()).not.toContain("Sketching it.");
  });

  test("a re-ask that gives no line leaves the plan as it was, and it is never asked twice; a plan with a line is never asked", async () => {
    const none = pair([{ text: planText("", [Trip]) }, { text: ['{"ack":""}'] }], [{ text: ["x"] }]);
    await send(rig(none.streamFn, { way }), "plan a 3-day trip to Lisbon with flights and hotels");
    expect(none.intake).toHaveLength(2);
    const said = pair([{ text: planText("I'll start on it.", [Trip]) }], [{ text: ["x"] }]);
    await send(rig(said.streamFn, { way }), "plan a 3-day trip to Lisbon with flights and hotels");
    expect(said.intake).toHaveLength(1);
  });
});

describe("lab's one writer settles a correction before the turn's model speaks", () => {
  const Way: MessageTurnWay = {};
  const kept = (text: string) => ({ words: text, route: "answer", keep: [{ fact: text, quote: text }] });
  const lastNote = (ran: readonly string[]): string | undefined => ran.findLast((each) => each.startsWith("note add "))?.slice(9);
  const idle = ledgerDigest([], NOW).text;
  const flow = async (steps: readonly { readonly say: string; readonly items: readonly object[]; readonly ack?: string }[], board = idle) => {
    const model = pair(
      steps.map((step) => ({ text: planText(step.ack ?? "", step.items) })),
      steps.map(() => ({ text: ["Done."] })),
    );
    const sylo = rig(model.streamFn, { way: Way, board, acts: { touchedNote: async () => lastNote(sylo.ran) } });
    for (const [at, step] of steps.entries()) {
      await sylo.send(step.say);
      await sylo.release();
      await sylo.ended(at + 1);
    }
    return { sylo, model };
  };
  const _told = (model: Pair, at: number): string => userTexts(model.run[at]).join("\n");

  test("guard: with a task running, 'use United instead' is not the note's correction", async () => {
    const out = await flow(
      [
        { say: "my flight is Delta 123", items: [kept("my flight is Delta 123")] },
        { say: "use United instead", items: [{ words: "use United instead", route: "new", title: "Use United", brief: "Use United." }] },
      ],
      BOARD,
    );
    expect(out.sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
  });

  test("guard: with no touched note 'use United instead' is an ordinary turn and its task starts", async () => {
    const model = pair(
      [{ text: planText("", [{ words: "use United instead", route: "new", title: "Use United", brief: "Use United." }]) }],
      [{ text: ["ok"] }],
    );
    const sylo = rig(model.streamFn, { way: Way, acts: { touchedNote: async () => undefined } });
    await sylo.send("use United instead");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
  });

  test("guard: a task verb after a lead cue starts its task with a note touched, even when intake routes it as a steer", async () => {
    const book = { words: "no, book the 6pm one instead", route: "steer", brief: "Book the 6pm one." };
    const out = await flow([
      { say: "my locker is A4", items: [kept("my locker is A4")] },
      { say: "no, book the 6pm one instead", items: [book] },
    ]);
    expect(out.sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(out.sylo.ran.filter((each) => each.startsWith("note add"))).toEqual(["note add my locker is A4"]);
  });

  test("with no last-touched note a correction writes nothing", async () => {
    const model = pair([{ text: planText("", [{ words: "actually it's Dr Leigh", route: "answer" }]) }], [{ text: ["Which one?"] }]);
    const sylo = rig(model.streamFn, { way: Way, acts: { touchedNote: async () => undefined } });
    await sylo.send("actually it's Dr Leigh");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.ran.filter((each) => each.startsWith("note add"))).toEqual([]);
  });

  test("guard: a card number code's own keep refuses shows no step label", async () => {
    const said = "my card number is 4242 4242 4242 4242, save it";
    // What the intake call reads of it, and so what its plan quotes: the number masked.
    const read = "my card number is [card number], save it";
    const model = pair(
      [{ text: planText("", [{ words: read, route: "answer", keep: [{ fact: "my card number is [card number]", quote: read }] }]) }],
      [{ text: ["Cards go in Wallet."] }],
    );
    const sylo = rig(model.streamFn, { way: Way, acts: {} });
    await sylo.send(said);
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.steps.map((step) => step.label)).not.toContain("Noting that down");
  });
});

// Lab: a message the intake call marks "fits" (advice, tips, ideas, a recommendation, a choice made for them) has the person's taste sheet put
// into the reply's first call, beside the recall, before anything is written; a message that is not, and every mode without the flag, has none and asks the host nothing.
describe("the taste sheet on a fits turn", () => {
  const { speculateFirst: _ahead, ...AskedAfter } = MESSAGE_WAY;
  const Sheet = "TASTE-SHEET-7Q: {user} bakes with turbinado sugar.";
  const asked = "my chocolate chip cookies need something extra, any advice?";
  const Fits = { words: asked, route: "answer", wants: "know", looks: false, fits: true, domain: "Food" };
  const Plain = { words: asked, route: "answer", wants: "know", looks: false };
  async function turnOf(item: object, way: MessageTurnWay | undefined) {
    const heard: { readonly words: string; readonly domains: readonly string[] }[] = [];
    const model = pair([{ text: planText("", [item]) }], [{ text: ["Try a pinch of flaky salt."] }]);
    const sylo = rig(model.streamFn, {
      ...(way === undefined ? {} : { way }),
      tastes: async (_turnId, words, domains) => {
        heard.push({ words, domains: [...domains] });
        return Sheet;
      },
    });
    await sylo.send(asked);
    await sylo.release();
    await sylo.ended(1);
    return { model, sylo, heard };
  }

  // Break: the intake plan's mark never reaches the turn, or the turn builds its first request without asking the host for the sheet.
  test("the sheet is in the reply's first call, asked for the person's words and the domain the plan named", async () => {
    const { model, sylo, heard } = await turnOf(Fits, AskedAfter);
    expect(userTexts(model.run[0]).join("\n")).toContain(Sheet);
    expect(heard).toEqual([{ words: asked, domains: ["Food"] }]);
    expect(sylo.committed()).toEqual(["Try a pinch of flaky salt."]);
  });

  // Break: the sheet goes on every turn, so a taste leaks into replies where it does not belong.
  test("a message the plan did not mark gets no sheet, and the host is not asked", async () => {
    const { model, heard } = await turnOf(Plain, AskedAfter);
    expect(userTexts(model.run[0]).join("\n")).not.toContain(Sheet);
    expect(heard).toEqual([]);
  });

  // Break: the sheet is asked for as soon as the plan lands, while the recall's embedding (whose scores pick the traits near in meaning
  // and the related notes) is still out, so the sheet goes by domain alone. A fixed delay is the behaviour under test: an embedding that answers after the plan.
  test("the sheet is asked for only once the recall has settled, though the plan landed first", async () => {
    const gate = Promise.withResolvers<void>();
    let answered = false;
    const told: boolean[] = [];
    const model = pair([{ text: planText("", [Fits]) }], [{ text: ["Try flaky salt."] }]);
    const sylo = rig(model.streamFn, {
      way: AskedAfter,
      recall: async () => {
        await gate.promise;
        await new Promise((resolve) => setTimeout(resolve, 30));
        answered = true;
        return undefined;
      },
      // The plan is in and the turn is about to start its run: only now may the embedding answer.
      phase: (report) => {
        if (report.phase === "handed_on") {
          gate.resolve();
        }
      },
      tastes: async () => {
        told.push(answered);
        return answered ? Sheet : undefined;
      },
    });
    await sylo.send(asked);
    await sylo.release();
    await sylo.ended(1);
    expect(told).toEqual([true]);
    expect(userTexts(model.run[0]).join("\n")).toContain(Sheet);
  });

  // Break: the call made ahead of the plan (which cannot know the mark) is adopted as the reply's first step, and the reply is written without the sheet.
  test("with a call made ahead: the reply that is written is the one whose call carried the sheet", async () => {
    const gate = Promise.withResolvers<void>();
    const speculated: SpeculateReport[] = [];
    const way = { ...MESSAGE_WAY, speculateFirst: true as const };
    const model = pair([{ text: planText("", [Fits]), hold: gate.promise }], [{ text: ["Made ahead, never read."] }, { text: ["Try flaky salt."] }]);
    const sylo = rig(model.streamFn, { way, speculated, tastes: async () => Sheet });
    await sylo.send(asked);
    await sylo.release();
    await expect.poll(() => model.intake.length).toBe(1);
    await expect.poll(() => model.run.length).toBe(1);
    gate.resolve();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["Try flaky salt."]);
    expect(userTexts(model.run.at(-1)).join("\n")).toContain(Sheet);
    expect(speculated).toEqual([expect.objectContaining({ outcome: "mismatch" })]);
  });
});

// The first-line floor: a message the turn's own reply answers is met with code's line, as a step, when the turn has shown nothing.
describe("the first-line floor", () => {
  // The held first line is a passing status, not a chat message. The floor and the silence guard run on the rig's own timers,
  // at the loop's times (2.5 s and 3 s from the message's arrival, which is the rig's clock at 0).
  const Held = "Let me check.";
  const Slow = { words: "how does the weather work", route: "answer", wants: "know", looks: false };
  const timed: MessageTurnWay = { firstLineMs: 2_500, silenceMs: 3_000 };
  const heldSteps = (sylo: Rig, label: string): StepFrame[] => sylo.steps.filter((step) => step.label === label);

  test("an all-answer plan is met with code's line at 2.5 s over a slow reply, once, as a step, never committed and never the plan's words", async () => {
    const slow = Promise.withResolvers<void>();
    const model = pair(
      [{ text: planText("I can't see the weather from here.", [{ words: "how does the weather work", route: "answer", wants: "know", looks: false }]) }],
      [{ text: ["Sunny."], hold: slow.promise }],
    );
    const sylo = rig(model.streamFn, { way: timed, board: "" });
    await sylo.send("how does the weather work");
    await sylo.release();
    await expect.poll(() => sylo.steps.map((step) => step.label), { timeout: 5_000 }).toContain(WORK_ACK_LINE);
    slow.resolve();
    await sylo.ended(1);
    expect(sylo.steps.filter((step) => step.label === WORK_ACK_LINE && step.state === "running")).toHaveLength(1);
    expect(sylo.steps.map((step) => step.label)).not.toContain("I can't see the weather from here.");
    expect(sylo.committed()).toEqual(["Sunny."]);
  });

  test("a reply that starts at once shows no held line, and a way with no floor shows none either", async () => {
    for (const way of [timed, {} as MessageTurnWay]) {
      const model = pair(
        [{ text: planText("Let me check.", [{ words: "what is 2 plus 2", route: "answer", wants: "know", looks: false }]) }],
        [{ text: ["Four."] }],
      );
      const sylo = rig(model.streamFn, { way, board: "" });
      await sylo.send("what is 2 plus 2");
      await sylo.release();
      await sylo.ended(1);
      expect(sylo.committed()).not.toContain("Let me check.");
      expect(sylo.committed()).not.toContain(WORK_ACK_LINE);
    }
  });

  test("a turn silent at 2.5 s shows code's line as a step and commits no message; the answer then stands alone", async () => {
    const slow = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Held, [Slow]) }], [{ text: ["Sunny."], hold: slow.promise }]);
    const sylo = rig(model.streamFn, { way: timed, board: "", timers: true });
    await sylo.send(Slow.words);
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    await sylo.advanceTo(2_500);
    // Break: `#holdFloor` commits the line as a message again (`#commitAck`), shows nothing at 2.5 s, or shows the plan's words.
    expect(sylo.committed()).toEqual([]);
    expect(heldSteps(sylo, WORK_ACK_LINE)).toEqual([expect.objectContaining({ kind: "other", state: "running" })]);
    expect(heldSteps(sylo, Held)).toEqual([]);
    // Break: the floor's step does not count as shown, so `#breakSilence` says the still line over it half a second later.
    await sylo.advanceTo(3_000);
    expect(sylo.steps.map((step) => step.label)).not.toContain(STILL_LINE);
    slow.resolve();
    await sylo.ended(1);
    // Break: the held line stays in the transcript above the answer, or its step is never ended when the answer lands.
    expect(sylo.committed()).toEqual(["Sunny."]);
    expect(heldSteps(sylo, WORK_ACK_LINE).map((step) => step.state)).toEqual(["running", "done"]);
    expect(sylo.failures).toEqual([]);
  });

  test("a plan that wrote no line is met with code's line at 2.5 s all the same, and the still line does not follow it", async () => {
    const slow = Promise.withResolvers<void>();
    const model = pair([{ text: planText("", [Slow]) }], [{ text: ["Sunny."], hold: slow.promise }]);
    const sylo = rig(model.streamFn, { way: timed, board: "", timers: true });
    await sylo.send(Slow.words);
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    await sylo.advanceTo(3_000);
    expect(sylo.committed()).toEqual([]);
    expect(sylo.steps.map((step) => step.label)).toEqual([WORK_ACK_LINE]);
    slow.resolve();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["Sunny."]);
  });

  test.each(VOICED)("a turn silent at 2.5 s shows code's line in the person's language as a step, never the plan's words (%s)", async (language, voiced) => {
    const slow = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Held, [Slow]) }], [{ text: ["Sunny."], hold: slow.promise }]);
    const sylo = rig(model.streamFn, { way: timed, board: "", timers: true, language });
    await sylo.send(Slow.words);
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    await sylo.advanceTo(3_000);
    expect(sylo.steps.map((step) => step.label)).toEqual([voiced.answer]);
    slow.resolve();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["Sunny."]);
  });

  test("in a language code has no line for, a turn silent past 3 s shows no status words, on an empty board or one with a live task, and the answer arrives", async () => {
    for (const board of ["", undefined]) {
      const slow = Promise.withResolvers<void>();
      const model = pair([{ text: planText("Hava durumunu buradan göremiyorum.", [Slow]) }], [{ text: ["Güneşli."], hold: slow.promise }]);
      const sylo = rig(model.streamFn, { way: timed, ...(board === undefined ? {} : { board }), timers: true, language: UNVOICED });
      await sylo.send(Slow.words);
      await sylo.release();
      await expect.poll(() => model.run.length).toBe(1);
      await sylo.advanceTo(2_500);
      expect(sylo.steps).toEqual([]);
      await sylo.advanceTo(10_000);
      expect(sylo.steps).toEqual([]);
      slow.resolve();
      await sylo.ended(1);
      expect(sylo.committed()).toEqual(["Güneşli."]);
    }
  });

  // Guard, the same before and after (#5249): a plan that starts a task keeps its first line as a message at once; the floor never touches it.
  test("a plan that starts a task still commits its first line at once, and no held step follows", async () => {
    const line = "I'll look for flights to Lisbon.";
    const model = pair([{ text: planText(line, [FLIGHTS]) }], [{ text: ["Never said."] }]);
    const sylo = rig(model.streamFn, { way: timed, board: "", timers: true });
    await sylo.send(FLIGHTS.words);
    await sylo.release();
    await expect.poll(() => sylo.committed()).toEqual([line]);
    await sylo.advanceTo(3_000);
    await sylo.ended(1);
    expect(sylo.committed()[0]).toBe(line);
    expect(heldSteps(sylo, line)).toEqual([]);
  });

  test.each<readonly [string, readonly string[]]>([
    ["es-419", ["Sigo en eso, un momento."]],
    ["ko", ["아직 하고 있어요, 잠시만요."]],
    ["en-GB", [STILL_LINE]],
    ...VOICED.map(([tag, voiced]) => [tag, [voiced.still]] as const),
    [UNVOICED, []],
  ])("the still line speaks the person's language where code has it, and is no words at all where it has not (%s)", async (language, shown) => {
    const slow = Promise.withResolvers<void>();
    const model = pair([{ text: planText(Held, [Slow]) }], [{ text: ["Sunny."], hold: slow.promise }]);
    const sylo = rig(model.streamFn, { board: "", timers: true, language });
    await sylo.send(Slow.words);
    await sylo.release();
    await expect.poll(() => model.run.length).toBe(1);
    await sylo.advanceTo(10_000);
    expect(sylo.steps.map((step) => step.label)).toEqual(shown);
    slow.resolve();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["Sunny."]);
  });
});

// A turn whose plan will use tools runs that work as a task: its first line is stored before the task starts, and no command runs in the main turn.
describe("a look-up plan starts a task after a stored first line and runs nothing inline", () => {
  const way: MessageTurnWay = {};
  const Flights = { words: "What are the best 3 flights from LAX to Tokyo next month?", route: "answer", wants: "know", looks: true };
  const send = async (sylo: Rig, text: string): Promise<void> => {
    await sylo.send(text);
    await sylo.release();
    await sylo.ended(1);
  };

  test("a look-up item is a task: one stored first line, one task start, and the turn's own model never runs", async () => {
    const model = pair(
      [{ text: planText("On the Tokyo flights; I'll report back.", [Flights]) }],
      [{ commands: ["sylo time now"] }, { text: ["Three flights."] }],
    );
    const sylo = rig(model.streamFn, { way });
    await send(sylo, Flights.words);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(sylo.ran).not.toContain("time now");
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual(["On the Tokyo flights; I'll report back."]);
  });

  test("a look-up plan with no line of its own is met with code's task line, stored", async () => {
    const model = pair([{ text: planText("", [Flights]) }, { text: ['{"ack":""}'] }], [{ text: ["x"] }]);
    const sylo = rig(model.streamFn, { way });
    await send(sylo, Flights.words);
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toHaveLength(1);
    expect(model.run).toHaveLength(0);
    expect(sylo.committed()).toEqual([TASK_STARTED_LINE]);
  });

  test("a from-memory answer stays inline with no stored first line and no task", async () => {
    const model = pair(
      [{ text: planText("", [{ words: "what is a cent", route: "answer", wants: "know", looks: false }]) }],
      [{ text: ["A hundredth of a dollar."] }],
    );
    const sylo = rig(model.streamFn, { way });
    await send(sylo, "what is a cent");
    expect(sylo.ran.filter((each) => each.startsWith("task start"))).toEqual([]);
    expect(sylo.committed()).toEqual(["A hundredth of a dollar."]);
  });
});
