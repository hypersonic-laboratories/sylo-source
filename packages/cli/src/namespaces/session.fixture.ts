// One run of the whole catalogue against the fake context, as the model would drive it: each call through the sylo tool, one manual set.
import type { CustomPort } from "@sylo/protocol/connectors/custom-port";
import { CommandLine } from "../command-line.ts";
import type {
  Approvals,
  BackgroundRuns,
  Browser,
  ChromeWindows,
  Connectors,
  Forgetting,
  JournalBook,
  MemorySearch,
  Outbound,
  ReminderBook,
  RemoteSessions,
  SyloContext,
  TaskPages,
  TodoBook,
  VaultRequests,
  WebSearch,
  WorkLedger,
} from "../context.ts";
import { ManualsRead } from "../run.ts";
import type { Skills } from "../skills.ts";
import { type FakeContext, type FakeContextOptions, fakeContext } from "../testing.ts";
import { executeTool } from "../tool.ts";
import { syloNamespaces } from "./catalog.ts";

/** Tuesday 6 October 2026, 12:00 UTC. */
export const NOW = Date.UTC(2026, 9, 6, 12, 0, 0);

export const COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, sandbox: true }));
/** The same with `sylo ledger`: what a mode that keeps the work ledger gets. */
export const LEDGER_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, ledger: true }));
/** The same with `sylo memory`: what an account with core memory gets. */
export const MEMORY_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, coreMemory: true }));
/** The same with `sylo skill made` and the actions beside it: what an account with learned skills gets. */
export const LEARNED_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, learnedSkills: true }));
/** The same with `sylo chat threads` and `read`: what a mode whose main chat coordinates its side chats gets. */
export const CHATS_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, ledger: true, chats: true }));
/** The same with the repeatable `sylo note search --query` and `--topic`: what a mode with the recall checks gets. */
export const RECALL_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, sandbox: true, recallChecks: true }));
/** The same with `sylo mac`: what a person who has linked a Mac gets. */
export const MAC_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, hands: true, sandbox: true }));
/** The largest of all: with `sylo mac` and the namespace of every addable app, as for a person who has linked a Mac and added Remote. */
export const APPS_COMMAND_LINE: CommandLine<SyloContext> = CommandLine.build(
  syloNamespaces({ testActions: true, hands: true, apps: ["remote"], sandbox: true }),
);

export interface Session extends FakeContext {
  /**
   * What the model sees for one command line, without the manual a refusal carries after its error (commands spec, rule 37): the page is the
   * same in every refusal and is tested once, with `runWhole`.
   */
  run(command: string): Promise<string>;
  /** What the model sees for one command line, a refusal's manual included. */
  runWhole(command: string): Promise<string>;
  /** Failures the model saw only as `internal_error`. */
  readonly internal: readonly unknown[];
  /** The manuals the session has read and the Connect cards it owes (`owed()`). */
  readonly manuals: ManualsRead;
}

export interface SessionOptions extends FakeContextOptions {
  readonly approvals?: Approvals;
  readonly search?: WebSearch;
  readonly connectors?: Connectors;
  /** Search of the notes and earlier chats by meaning; none when absent, and `sylo note search` then goes by the notes' words. */
  readonly memory?: MemorySearch;
  /** The work ledger `sylo ledger` reads and writes; none when absent, and the command says it is not open. */
  readonly ledger?: WorkLedger;
  /** `COMMAND_LINE` when absent. */
  readonly commandLine?: CommandLine<SyloContext>;
  /** Requests to the person's devices to change their vault or level; none when absent, and `sylo vault` is refused. */
  readonly vault?: VaultRequests;
  /** The titled items of the person's to-do list; none when absent, and `sylo todo` says it is not open. */
  readonly todos?: TodoBook;
  /** The person's reminders; none when absent, and `sylo remind` says they are not open. */
  readonly reminders?: ReminderBook;
  /** The task's browser; none when absent. */
  readonly browser?: Browser;
  /** Sylo's windows in the person's Chrome; none when absent, and `sylo task windows` says no Chrome is connected. */
  readonly chromeWindows?: ChromeWindows;
  /** The page a browser task last read, for `sylo task look`; none when absent. */
  readonly taskPages?: TaskPages;
  /** The person's coding sessions; none when absent, and `sylo remote` says they can't be reached. */
  readonly remote?: RemoteSessions;
  /** The Hub's skills; none when absent, and `sylo skill` says they can't be reached. */
  readonly skills?: Skills;
  /** The background runs; a host without any when absent, and a run's question is refused. */
  readonly runs?: BackgroundRuns;
  /** The person's Journal; none when absent, and `sylo journal` says it is not open. */
  readonly journal?: JournalBook;
  readonly outsideRead?: () => void;
  /** The person's custom connectors; none when absent, and `sylo app add` says they are not available. */
  readonly custom?: CustomPort;
  readonly outbound?: Outbound;
  /** What `sylo note forget` asks of the host; none when absent, as outside a turn of the conversation, and the command is refused. */
  readonly forgetting?: Forgetting;
  /** The live coding sessions' folders a loop mode keeps files out of; none when absent (the default mode). */
  readonly sessionFolders?: () => readonly string[];
  /** Lab's notes before a connect card: the person's own messages the work answers; none when absent (the default mode). */
  readonly notesBeforeConnect?: () => Promise<readonly string[]>;
  /** Core memory as `sylo memory` reaches it; none when absent, and the command says it is not offered. */
  readonly coreMemory?: NonNullable<SyloContext["coreMemory"]>;
  readonly learned?: NonNullable<SyloContext["learned"]>;
}

/** The custom connectors a test handed in, and none when it did not. */
function customOf(options: SessionOptions): Pick<Partial<SyloContext>, "custom"> {
  return options.custom === undefined ? {} : { custom: options.custom };
}

/** The parts of the context a test handed in, and none it did not. */
function given(options: SessionOptions): Partial<SyloContext> {
  const { memory, vault, todos, ledger, reminders, browser, chromeWindows, remote, skills, runs, journal, outsideRead, outbound, forgetting, sessionFolders } =
    options;
  return {
    ...(sessionFolders === undefined ? {} : { sessionFolders }),
    ...(forgetting === undefined ? {} : { forgetting }),
    ...(memory === undefined ? {} : { memory }),
    ...(vault === undefined ? {} : { vault }),
    ...(todos === undefined ? {} : { todos }),
    ...(ledger === undefined ? {} : { ledger }),
    ...(reminders === undefined ? {} : { reminders }),
    ...(browser === undefined ? {} : { browser }),
    ...(chromeWindows === undefined ? {} : { chromeWindows }),
    ...(remote === undefined ? {} : { remote }),
    ...(skills === undefined ? {} : { skills }),
    ...(runs === undefined ? {} : { runs }),
    ...(journal === undefined ? {} : { journal }),
    ...(outsideRead === undefined ? {} : { outsideRead }),
    ...(outbound === undefined ? {} : { outbound }),
  };
}

export function session(options: SessionOptions = {}): Session {
  const fake = fakeContext({ now: NOW, ...options });
  const ctx: SyloContext = {
    ...fake.ctx,
    approvals: options.approvals ?? fake.ctx.approvals,
    search: options.search ?? fake.ctx.search,
    connectors: options.connectors ?? fake.ctx.connectors,
    ...given(options),
    ...customOf(options),
    ...(options.coreMemory === undefined ? {} : { coreMemory: options.coreMemory }),
    ...(options.taskPages === undefined ? {} : { taskPages: options.taskPages }),
    ...(options.learned === undefined ? {} : { learned: options.learned }),
    ...(options.notesBeforeConnect === undefined ? {} : { notesBeforeConnect: options.notesBeforeConnect }),
  };
  const manuals = new ManualsRead();
  const signal = new AbortController().signal;
  const internal: unknown[] = [];
  const onInternalError = (error: unknown): void => {
    internal.push(error);
  };
  return {
    ...fake,
    ctx,
    internal,
    manuals,
    run: async (command) => {
      const outcome = await executeTool(options.commandLine ?? COMMAND_LINE, { command }, { manuals, ctx, signal, onInternalError });
      // The error and its hint are one paragraph; a manual or a list of actions follows after a blank line.
      return outcome.manual === true && outcome.error !== undefined && outcome.error !== "help_required" ? (outcome.text.split("\n\n")[0] ?? "") : outcome.text;
    },
    runWhole: async (command) => (await executeTool(options.commandLine ?? COMMAND_LINE, { command }, { manuals, ctx, signal, onInternalError })).text,
  };
}
