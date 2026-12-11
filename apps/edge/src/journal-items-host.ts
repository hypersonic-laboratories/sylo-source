// What the Journal's item desk and its parts share (client protocol, rules 1046 to 1050): the host the object gives them, the marks they keep between
// passes (ids, numbers and times, never a word), the day's room for model calls, and how a change is told.
import type { ShownItem } from "@sylo/loop/journal-items";
import type { JournalItem, JournalItemStore } from "@sylo/loop/journal-items-store";
import { coveringPeriods, type PeriodRef } from "@sylo/loop/journal-periods";
import type { TranscriptStore } from "@sylo/loop/store";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { JournalChangedFrame } from "@sylo/protocol/client/journal-items";
import { isHubApp, type WorkSource } from "@sylo/protocol/client/work-source";
import type { EdgeRunStore } from "./ended-runs.ts";
import type { HeldImport } from "./import-brought.ts";
import type { Log } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import type { RestsToTest } from "./outside-met.ts";
import type { PassBudget } from "./pass-budget.ts";

/** The most calls and dollars of one local day that unit passes may use. A day of the backtest cost about a cent and a half. */
export const ITEM_CALLS_A_DAY = 80;
export const ITEM_USD_A_DAY = 0.1;
/** The most calls and dollars of one local day that day passes, merges and summaries may use between them. */
export const ROLL_CALLS_A_DAY = 24;
export const ROLL_USD_A_DAY = 0.1;
/** The most times one unit or period is tried in a local day after a call that gave no usable answer (a day owed a pass is tried on `MAX_OWED_DAYS` days). */
export const TRIES_A_DAY = 3;
/**
 * What a call of the day pass is booked at when it is asked for before it has a price (the room to start a pass, and a call lost in a reset): measured 2026-11-05
 * on the production route, a pass over one piece cost 0.018 to 0.037 dollars and each call of a three-call day 0.025 to 0.044.
 */
export const ROLL_CALL_USD = 0.03;
/**
 * The deadlines of the Journal's own model calls, over the background route's: the route's total (`DEFAULT_LIMITS.totalMs`), named here so the Journal keeps its
 * own if the route's is ever lowered. A day's pass streams 11k to 14k tokens, and a call cut before it ends gave no answer on exactly the busy days the pass is for.
 * Fifteen minutes is what an object is held for a call in flight; the route's pace and silence limits are left as they are, so a slow endpoint is
 * still given up on and the call tried on another.
 */
export const JOURNAL_CALL_LIMITS = Object.freeze({ totalMs: 900_000 });

export interface ItemsHost {
  readonly items: JournalItemStore;
  readonly transcript: Pick<TranscriptStore, "latest" | "between" | "bySeqs">;
  readonly runs: Pick<EdgeRunStore, "get" | "ended" | "endedBetween" | "unfinished">;
  /** A side thread's title, when it has one. */
  readonly threadTitle: (thread: string) => Promise<string | undefined>;
  /** Where the desk's marks are kept: ids, numbers and times, nothing else. */
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly now: () => number;
  /** The person's local day at a time (rule 313). */
  readonly dayOf: (at: number) => Promise<string>;
  /** The person's local time, `YYYY-MM-DD HH:MM`. */
  readonly when: (at: number) => Promise<string>;
  /** Whether the `core` key is held: no pass starts without it. */
  readonly ready: () => boolean;
  /** The imports whose lines follow the state (`importsMoved`): a source as it stands, with the status it stores. Absent where no import is read. */
  readonly imports?: {
    readonly source: (id: string) => Promise<HeldImport | undefined>;
  };
  /** Whether a turn is working now; nothing starts then. */
  readonly turning?: () => boolean;
  /** Unused since the night pass: nothing falls due before the keys go. Removed from `sylo.ts` with its next slot (journal-items-night-sylo.patch). */
  readonly keysHeldMs?: () => number;
  /** Unused since the night pass: the desk holds no keys for a write. Removed from `sylo.ts` with its next slot. */
  readonly recheck?: () => void;
  /** The budget of the pass now going (or a fresh one for a pass begun outside the alarm). Absent where none is counted. */
  readonly budget?: () => PassBudget;
  /** Whether other work is due and a pass going gives way to it. */
  readonly yielding?: () => boolean;
  /**
   * Whether a reader shown lines resting on `rests` would be marked as having read outside content, by the strictest reader's test (a task's, `restsOutside`).
   * The day's pass is partitioned by it, and a host that cannot answer (keys or a record missing, a throw) answers true. Required: no code decides on its own
   * whether journal words are clean.
   */
  readonly outsideOf: (rests: RestsToTest) => boolean;
  /**
   * The object's one order of changes. The Journal takes it for the reads and the writes of a pass and never for a model call: a call made inside it holds
   * back the person's next message.
   */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The model a call goes to, or undefined where none is configured. */
  readonly model: () => LabelModel | undefined;
  /** Whether the words a model writes keep what the person said (a locker code), as lab does: only token-shaped strings are cut. Absent, everything key-shaped is. */
  readonly keepsCodes?: () => boolean;
  readonly broadcast: (frame: ServerFrame) => void;
  /** Asks for the object's alarm at that time. */
  readonly wakeAt: (at: number) => void;
  /** Something was written: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Items were written or changed: the memory index takes them in (the numbers after the leading `i`). */
  readonly indexed?: (seqs: readonly number[]) => void;
  /** Summaries were made or made again: the memory index takes them in as it does items. */
  readonly periodsMade?: (periods: readonly PeriodRef[]) => void;
  readonly failed: (error: unknown) => void;
  readonly keepAlive?: (work: Promise<unknown>) => void;
  readonly log?: Log;
}

/** A unit of work whose record is not in this object (a Remote session's, an app's call), handed over by the seam that ends it. */
export interface ProvidedUnit {
  readonly source: WorkSource;
  /** What the person asked and what came of it, in turn order. */
  readonly turns: readonly { readonly at: number; readonly person: string; readonly work?: readonly string[]; readonly reply?: string }[];
  /** The project or folder it was about. */
  readonly label?: string;
}

/** The sequence number an item's id says. */
export function seqOf(id: string): number {
  return Number(id.slice(1));
}

/** An item as the model is shown it. */
export function shown(item: JournalItem): ShownItem {
  return { id: item.id, app: item.label, ask: item.ask, done: item.done, state: item.state, n: item.n };
}

/**
 * Whether an item is a Hub app's: its source names an app of the Hub. What an app wrote is outside words, so a model that writes Sylo's own items is never shown
 * one and never answers with its id (apps write and never steer, apps spec rule 18): only the calls that make a summary, whose words are read as outside, see them.
 */
export function fromHubApp(item: JournalItem): boolean {
  return item.source !== undefined && isHubApp(item.source.app);
}

/** Tells every connection the days and periods that changed (rule 1049): dates and kinds, no word, so it goes with or without keys. */
export function told(host: Pick<ItemsHost, "broadcast">, days: readonly string[], periods: readonly PeriodRef[]): void {
  const frame: JournalChangedFrame = {
    type: "journal_changed",
    days: [...new Set(days)].slice(0, 8),
    periods: periods.flatMap((ref) => (ref.kind === "day" ? [] : [{ kind: ref.kind, key: ref.key }])).slice(0, 8),
  };
  if (frame.days.length > 0 || frame.periods.length > 0) {
    host.broadcast(frame);
  }
}

/** Items were written on `days`: the outbox and the memory index are told, and the devices with the days and the periods above them. */
export function wrote(host: Pick<ItemsHost, "broadcast" | "changed" | "indexed">, days: readonly string[], seqs: readonly number[]): void {
  if (seqs.length === 0 && days.length === 0) {
    return;
  }
  host.changed();
  host.indexed?.(seqs);
  const periods = new Map<string, PeriodRef>();
  for (const day of days) {
    for (const ref of coveringPeriods(day)) {
      periods.set(`${ref.kind}:${ref.key}`, ref);
    }
  }
  told(host, days, [...periods.values()]);
}
