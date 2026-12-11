/**
 * The journal's shapes: what your Sylo did, as entries (a kind, what it was about, when) grouped by the person's own day. The app writes
 * the words from the kind (words.ts), so an entry carries facts and no sentence.
 */
import type { TaskKept, TaskRecord } from "@sylo/protocol/client/frames";
import type { RunStep as WireStep } from "@sylo/protocol/client/session";
import type { WorkSource } from "@sylo/protocol/client/work-source";

export const JOURNAL_KINDS = [
  "memory.recalled",
  "memory.missed",
  "memory.added",
  "memory.edited",
  "memory.deleted",
  "task.created",
  "task.started",
  "task.finished",
  "task.failed",
  "task.stopped",
  "task.completed",
  "routine.fired",
  "routine.skipped",
  "connector.connected",
  "connector.disconnected",
  "connector.sent",
  "connector.event",
  "connector.purchase",
  "connector.deleted",
  "connector.shared",
  "approval.given",
  "approval.declined",
  "approval.expired",
] as const;

export type JournalKind = (typeof JOURNAL_KINDS)[number];

/** What an entry was about: short strings shown as text and never read as instructions. */
export type JournalParams = {
  title?: string;
  subject?: string;
  topic?: string;
  query?: string;
  n?: number;
  provider?: string;
  outcome?: string;
  reason?: string;
  to?: string;
  what?: string;
  who?: string;
  merchant?: string;
  amount?: string;
  when?: string;
  act?: string;
};

export type JournalEntry = {
  id: string;
  /** ms */
  at: number;
  /** The person's own day, "2026-10-16", fixed when it was written. */
  day: string;
  kind: JournalKind;
  /** Where the row leads: the run, routine, note, approval card or thread it is about. */
  ref?: { run?: string; routine?: string; note?: number; card?: string; todo?: string; thread?: string };
  /** The facts a gathered row stands for (journal/group.ts), as many as the run named: worked out on this device, never sent. */
  notes?: readonly number[];
  p?: JournalParams;
};

/** A day as the list holds it: its counts and summary always, its entries once they were asked for. */
export type JournalDay = { day: string; count: number; notable: number; summary?: string; summaryAt?: number; entries?: JournalEntry[] };

/** Seven days a page: Today with its entries, the rest as a summary and a count. */
export type JournalPage = { days: JournalDay[]; more: boolean };
export type DayEntries = { entries: JournalEntry[]; more: boolean };

/** Why a read of the journal didn't come back, in the words the screen needs: all of them leave the journal as it was, and all but `unsupported` may pass. */
export type JournalWhy =
  /** This device isn't connected. */
  | "offline"
  /** Your Sylo is sealed and holds no keys yet. */
  | "locked"
  /** Your Sylo turned the read down for now. */
  | "busy"
  /** There is no such day or run. */
  | "unknown"
  /** Your Sylo can't read its journal now. */
  | "unavailable"
  /** The Sylo this device reached is older than the journal. */
  | "unsupported";

/** A read of the journal that came to nothing, with why. */
export class JournalRefusal extends Error {
  readonly why: JournalWhy;
  constructor(why: JournalWhy) {
    super(`journal read refused: ${why}`);
    this.name = "JournalRefusal";
    this.why = why;
  }
}

/** The reason a failed read gave, or `unavailable` for any other failure. */
export function whyOf(error: unknown): JournalWhy {
  return error instanceof JournalRefusal ? error.why : "unavailable";
}

/** One step of a run: what it was doing, and how that stands. */
export type RunStep = {
  id: string;
  state: "running" | "done" | "failed";
  label: string;
  at: number;
  kind?: WireStep["kind"];
  site?: WireStep["site"];
  /** The step's second line (client protocol, rule 849). */
  detail?: WireStep["detail"];
  /** For words that reached the run, the whole of them when the label cut them (client protocol, rules 790 and 849). */
  words?: WireStep["words"];
  /** What the step was given and what came back (client protocol, rule 849). */
  call?: WireStep["call"];
  result?: WireStep["result"];
};

/** What a run did, as a run sheet shows it. */
export type RunDetail = {
  runId: string;
  title: string;
  kind?: "task" | "import";
  /** The emoji your Sylo picked for it (client protocol, rule 692). */
  emoji?: string;
  /** Where it came from (client protocol, rule 1029); absent reads as the conversation. */
  source?: WorkSource;
  brief?: string;
  steps: RunStep[];
  /** The run keeps steps older than the oldest here: ask again with that step's id (client protocol, rule 849). */
  earlier?: true;
  outcome?: "done" | "failed" | "stopped";
  startedAt: number;
  endedAt?: number;
  /** The side chat it belongs to; absent for the main chat (client protocol, rule 633). */
  thread?: string;
  /** The task a helper works for, and what it found and cost (rules 633 and 634). */
  parent?: string;
  /** The turn that started it (client protocol, rule 172). */
  turn?: string;
  /** The message that opened the reply it was started in (client protocol, rule 172, `reply_opener`). */
  opener?: string;
  /** The tasks it started for itself (rule 634), at most eight. */
  helpers?: string[];
  summary?: string;
  /** Its own first-person account of what happened (rule 874). */
  debrief?: string;
  sparks?: number;
  /** What it took, as counts (client protocol, rule 322, capability `task_record`); only an ended task that made a model call has one. */
  record?: TaskRecord;
  /** The files it kept that the person still has (capability `task_kept`); only an ended task that kept some has it. */
  kept?: TaskKept;
};

/** What the screen hears while it is open: entries and summaries as they are written, and the connection's sync. */
export type LiveHandlers = {
  entry: (entry: JournalEntry) => void;
  summary: (day: string, summary: string, at: number) => void;
  /** Your Sylo said its journal's counts on a connection: its own day, and a cue to read what was missed while away. */
  synced: (today: string) => void;
};

/** Where the journal comes from: the live frames, or the sample day-by-day story. */
export type JournalSource = {
  /** The newest seven days, or the seven before `before` (a day, "2026-10-09"). Rejects with a `JournalRefusal`. */
  list: (before?: string) => Promise<JournalPage>;
  /** A day's entries, newest first, 100 at a time (`before`: the oldest entry id of the page before). Rejects with a `JournalRefusal`. */
  day: (day: string, before?: string) => Promise<DayEntries>;
  /** What a run did: its latest steps, or with `before`, a step it holds, the steps just older than that one. Rejects with a `JournalRefusal`. */
  run: (runId: string, before?: string) => Promise<RunDetail>;
  /** The person's own day as the connection last said it, where it has; else the device's. */
  today?: () => string | undefined;
  /** Entries and summaries as they are written. Returns what stops listening. */
  live: (on: LiveHandlers) => () => void;
};
