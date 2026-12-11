/**
 * Helpers: what your Sylo has going in the background for ONE chat, in the words a person uses. Pure: the run book (features/things/runs.ts)
 * and what the runs wrote go in, a list of helpers comes out, so it is tested without a screen or a connection.
 *
 *   const { working, finished } = helpersFor(book, written, thread, told);   // thread: null for the main chat, else the side chat's id
 *
 * This is the one adapter between the wire and the helpers surface: no component reads a run's fields. A helper is a run; its title is what
 * your Sylo is doing, first person without the "I'm". What a run says today (client protocol 1.48) is its title, state, latest label, steps,
 * start and end. The members a helper gains with the helpers wire (a question while it waits, one line of what it found, its own
 * helpers) are read through `Extras` once the run book carries them; until then a waiting helper's question is the last thing it wrote in
 * the chat, and a done one's result likewise. No model, tokens or tool counts: a person never sees them here.
 */

import { plural, t } from "@lingui/core/macro";
import type { EndedRun, GoingRun, RunBook, Written, WrittenBy } from "@/features/things/runs";
import { waitsOnPerson } from "../../core/browser/tasks";
import { plainLine } from "../../fx/markdown";
import { runTitle } from "../things/run-title";
import { failedWords } from "./failed-words";
import { endedLine } from "./head-words";

/** What a helper is doing, as the person sees it. */
export type HelperState = "working" | "asking" | "done" | "stopped" | "failed";

/** One line of the log: when, and what, in your Sylo's voice. `you` is something the person told this helper. */
export type LogLine = {
  readonly id: string;
  readonly at: number;
  readonly text: string;
  readonly you?: boolean;
  /** The line it is on right now. */
  readonly now?: boolean;
};

/** What the person told each helper from this device, oldest first. The wire keeps no history of it, so this lasts for this run of the app. */
export type Told = ReadonlyMap<string, readonly { readonly at: number; readonly text: string }[]>;

export const NO_TOLD: Told = new Map();

export type Helper = {
  readonly id: string;
  readonly title: string;
  readonly state: HelperState;
  readonly startedAt: number;
  readonly endedAt?: number;
  /** The line that moves, present tense; for a helper that waits on you, what it needs. */
  readonly doing: string;
  /** When that line last changed. */
  readonly doingAt: number;
  /** How far along, 0 to 100, when the run says so (client protocol, rule 277). */
  readonly progress?: number;
  readonly log: readonly LogLine[];
  /** What it asks, word for word, while it waits on the person. */
  readonly question?: string;
  /** What it brought back, for a finished helper: one line of it, and the words it wrote in the chat. */
  readonly summary?: string;
  readonly result?: string;
  /** A Stop on its way, one that was not sent, or one your Sylo has not confirmed (features/things/runs.ts `StopAsk`). */
  readonly stop: "none" | "asked" | "unsent" | "unconfirmed";
  /** How many helpers of its own it has (the runs that name it as their `parent`); none until the wire says. */
  readonly helpers: number;
};

/**
 * The members of a run that the helpers wire adds. The run book copies them across once it carries them (features/things/runs.ts
 * `going()` and `ended()`); until then none is there and every field reads as absent.
 */
export type Extras = { readonly question?: string; readonly summary?: string; readonly parent?: string; readonly kind?: "task" | "import" | "browser" };

const extrasOf = (run: GoingRun | EndedRun): Extras => run as Extras;

/** A helper of a helper is shown inside the one it works for, never as an item of its own; an import has its own page in Mepedia. */
const listed = (run: GoingRun | EndedRun): boolean => {
  const x = extrasOf(run);
  return x.parent === undefined && x.kind !== "import";
};

/** How many helpers each run has of its own, from their `parent`. */
function ownHelpers(book: RunBook): ReadonlyMap<string, number> {
  const count = new Map<string, number>();
  for (const run of [...book.going, ...book.ended]) {
    const parent = extrasOf(run).parent;
    if (parent !== undefined) count.set(parent, (count.get(parent) ?? 0) + 1);
  }
  return count;
}

/** A log line starts with a capital and has no closing full stop or ellipsis. */
export function sentence(s: string): string {
  const line = plainLine(s)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.…]+$/, "");
  return line === "" ? line : line[0].toUpperCase() + line.slice(1);
}

const started = (): string => t`I started on it`;

function lastBeat(run: GoingRun | EndedRun): number {
  return run.beats.at(-1)?.at ?? run.startedAt;
}

/** The log: the steps it told of, then what the person told it, by time. A helper that has told no step has started, and says so. */
function logOf(run: GoingRun | EndedRun, live: boolean, told: Told): readonly LogLine[] {
  const steps = run.steps ?? [];
  const on = live ? steps.findLastIndex((s) => s.state === "running") : -1;
  const lines: LogLine[] = steps.map((s, i) => ({ id: s.stepId, at: s.at, text: sentence(s.label), ...(i === on ? { now: true } : {}) }));
  if (lines.length === 0) lines.push({ id: "start", at: run.startedAt, text: started() });
  for (const [i, t] of (told.get(run.runId) ?? []).entries()) lines.push({ id: `told-${i}`, at: t.at, text: t.text, you: true });
  // stable by time: lines at the same moment keep the order they were heard in
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.at - b.l.at || a.i - b.i)
    .map(({ l }) => l);
}

/** The newest thing the run wrote in the chat, whole: a question while it waits, its findings when it is done. */
function wroteLast(written: WrittenBy, runId: string): Written | undefined {
  return written.get(runId)?.at(-1);
}

function fromGoing(run: GoingRun, written: WrittenBy, told: Told, own: number): Helper {
  const x = extrasOf(run);
  // in line for a browser is no wait on the person: it reads as at work, with what it waits for as its line
  const waiting = waitsOnPerson(run);
  const steps = run.steps ?? [];
  const latest = steps.findLast((s) => s.state === "running") ?? steps.at(-1);
  const wrote = waiting ? wroteLast(written, run.runId) : undefined;
  const question = waiting ? (x.question ?? wrote?.text) : undefined;
  return {
    id: run.runId,
    title: sentence(runTitle(run.title, undefined)),
    state: waiting ? "asking" : "working",
    startedAt: run.startedAt,
    doing: waiting ? t`I need you to answer something` : sentence(run.label ?? latest?.label ?? t`Working on it`),
    doingAt: waiting ? lastBeat(run) : (latest?.at ?? lastBeat(run)),
    log: logOf(run, true, told),
    ...(run.progress === undefined ? {} : { progress: run.progress }),
    ...(question === undefined ? {} : { question }),
    stop: run.stop.kind,
    helpers: own,
  };
}

function fromEnded(run: EndedRun, written: WrittenBy, told: Told, own: number): Helper {
  const x = extrasOf(run);
  const state: HelperState = run.ending === "stopped" ? "stopped" : run.ending === "failed" ? "failed" : "done";
  const wrote = state === "done" ? wroteLast(written, run.runId) : undefined;
  // the one line the head of its detail says too (./head-words.ts)
  const summary = endedLine(x.summary, wrote === undefined ? undefined : (wrote.raw ?? wrote.text));
  return {
    id: run.runId,
    title: sentence(runTitle(run.title, undefined)),
    state,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    doing: state === "stopped" ? t`Stopped` : state === "failed" ? failedWords(run) : run.ending === "unseen" ? t`Finished while you were away` : t`Done`,
    doingAt: run.endedAt,
    log: logOf(run, false, told),
    ...(summary === undefined ? {} : { summary }),
    ...(wrote === undefined ? {} : { result: wrote.text }),
    stop: "none",
    helpers: own,
  };
}

export type ChatHelpers = {
  /** Waiting on you first, then still at it, each in the order your Sylo started them. */
  readonly working: readonly Helper[];
  /** Ended while the app has been open, newest first. */
  readonly finished: readonly Helper[];
};

export const NO_HELPERS: ChatHelpers = { working: [], finished: [] };

/** The helpers of one chat: the main chat's (`thread` null) or one side chat's. A helper belongs to the chat that started it. */
export function helpersFor(book: RunBook, written: WrittenBy, thread: string | null, told: Told = NO_TOLD): ChatHelpers {
  const own = ownHelpers(book);
  const mine = (r: GoingRun | EndedRun) => r.thread === thread && listed(r);
  // the ones that wait on the person come first, then the rest in the order they were started
  const working = book.going
    .filter(mine)
    .map((r) => fromGoing(r, written, told, own.get(r.runId) ?? 0))
    .sort((a, b) => Number(b.state === "asking") - Number(a.state === "asking"));
  const finished = book.ended.filter(mine).map((r) => fromEnded(r, written, told, own.get(r.runId) ?? 0));
  return working.length === 0 && finished.length === 0 ? NO_HELPERS : { working, finished };
}

/** The ones that ended today (the device's day), newest first as they come: the sheet's "Done today". */
export function doneToday(finished: readonly Helper[], now: number): readonly Helper[] {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  return finished.filter((h) => (h.endedAt ?? h.startedAt) >= from);
}

/** How many are working and whether one needs you: what the header's icon says. */
export type Tally = { readonly working: number; readonly asking: number; readonly finished: number };

export function tally(h: ChatHelpers): Tally {
  return { working: h.working.length, asking: h.working.filter((x) => x.state === "asking").length, finished: h.finished.length };
}

/** "2 background tasks running", "A background task needs you": the words for a screen reader and the sheet's heading. */
export function countWords(tally: Tally): string {
  if (tally.asking > 0) return plural(tally.asking, { one: "A background task needs you", other: "# background tasks need you" });
  if (tally.working > 0) return plural(tally.working, { one: "1 background task running", other: "# background tasks running" });
  return t`No background tasks running`;
}

/** How long, in the words people use: "40 s", "11 min", "1 h 5 min". */
export function span(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) {
    const s = Math.max(1, sec);
    return t`${s} s`;
  }
  const min = Math.floor(sec / 60);
  if (min < 60) return t`${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest === 0 ? t`${h} h` : t`${h} h ${rest} min`;
}

/** How long a helper has been at it, or took. */
export function elapsed(h: Helper, now: number): string {
  return span((h.endedAt ?? now) - h.startedAt);
}
