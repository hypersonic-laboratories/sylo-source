/**
 * What a task did, read as milestones for the Activity section (./TaskActivity.tsx). Pure: a task (./task.ts) goes in, the result, the count and the
 * lines of "How it got there" come out, so every merge and caption is tested without a screen.
 *
 *   const d = digestOf(task);   // result (what it sent to the chat, first), steps, the failures among them, and the lines
 *
 * Steps of one kind are one line across the whole task, wherever they happened: every search and page read is "Searched the web 24 times · read 3 pages"
 * (with its sources), a repeated step "<words> · 3 times". A step that did not work folds into its kind's line ("· 1 didn’t
 * work"); when every try of a kind failed it is a line in a person's words ("Couldn’t search your email (2 tries)"), never the tool's. The words of a step
 * are `rowWords` (./activity.ts), and no step is dropped: "Show all" lists every one.
 */
import { plural, t } from "@lingui/core/macro";
import { type Activity, activitiesOf, type MomentFrom } from "./activity";
import { addsBeyond } from "./head-words";
import type { Task } from "./task";
import { threadOf } from "./thread";

export type Line =
  /** Words in the conversation: what Sylo handed the task, what was said to it, what it wrote back. */
  | { readonly kind: "moment"; readonly id: string; readonly at: number; readonly from: MomentFrom; readonly text: string }
  /** What it did: every step of one kind across the whole task, merged. */
  | {
      readonly kind: "work";
      readonly id: string;
      readonly text: string;
      readonly steps: readonly Activity[];
      readonly sources: readonly string[];
      readonly state: Activity["state"];
      /** How many of its steps did not work (a line where some did is still a line of what it did; one where all failed says so in its words). */
      readonly failed: number;
      readonly detail?: string;
      /** True for a merged run of searching and reading: its sources are chips. */
      readonly sweep: boolean;
      /** When its last step began. */
      readonly last: number;
    }
  /** A task it started for itself. */
  | { readonly kind: "helper"; readonly id: string; readonly group: Task };

export type Digest = {
  /** What the task sent to the chat when it ended, in full: the answer, shown first. */
  readonly result?: { readonly text: string; readonly at: number | undefined };
  /** The steps the run took, every one counted. */
  readonly steps: number;
  /** How many steps did not work. */
  readonly failed: number;
  readonly lines: readonly Line[];
};

const times = (n: number): string => plural(n, { one: "# time", other: "# times" });
const isWeb = (a: Activity) => a.kind === "search" || a.kind === "read";
const lowered = (s: string) => (/^[A-Z][A-Z]/.test(s) ? s : `${s[0]?.toLowerCase() ?? ""}${s.slice(1)}`);

/** "Searched the web 4 times · read 5 pages" for a run of searching and reading. */
export function sweepWords(steps: readonly Activity[]): string {
  const s = steps.filter((a) => a.kind === "search").length;
  const r = steps.filter((a) => a.kind === "read").length;
  const parts = [
    s > 0 ? plural(s, { one: "searched the web once", other: "searched the web # times" }) : undefined,
    r > 0 ? plural(r, { one: "read # page", other: "read # pages" }) : undefined,
  ].filter((p): p is string => p !== undefined);
  const out = parts.join(" · ");
  return `${out[0]?.toUpperCase() ?? ""}${out.slice(1)}`;
}

export const sourcesOf = (steps: readonly Activity[]): string[] => [
  ...new Set(steps.flatMap((a) => (a.state === "failed" || a.site === undefined ? [] : [a.site]))),
];

/** A step's words, said as a person would say it did not work: "Search your email and list the messages found" is "Couldn’t search your email". No query or raw tool wording is kept. */
export function couldntWords(text: string): string {
  const what = text
    .replace(/\s*[“"].*$/, "")
    .replace(/\s+(and|for|with|using)\s.*$/i, "")
    .replace(/[.:]+$/, "")
    .trim();
  if (what === "") return t`Something didn’t work`;
  const lower = lowered(what);
  return /^\S+ing\b/i.test(what) ? t`Something went wrong while ${lower}` : t`Couldn’t ${lower}`;
}

const tries = (n: number): string => (n > 1 ? ` (${plural(n, { one: "# try", other: "# tries" })})` : "");

/** Every step of one kind, whenever it happened, as one line; its words and state follow from all of them. */
function lineOf(id: string, steps: readonly Activity[]): Extract<Line, { kind: "work" }> {
  const first = steps[0] as Activity;
  const n = steps.length;
  const failed = steps.filter((a) => a.state === "failed").length;
  const allFailed = failed === n;
  const web = isWeb(first);
  const ok = steps.filter((a) => a.state !== "failed");
  const running = steps.some((s) => s.state === "running");
  const declined = !running && !allFailed && ok.every((s) => s.state === "declined");
  const sweep = web && n > 1 && !allFailed;
  const more = failed > 0 && !allFailed ? ` · ${t`${failed} didn’t work`}` : "";
  let text: string;
  if (allFailed)
    text = `${web ? (steps.some((a) => a.kind === "search") ? t`Couldn’t search the web` : t`Couldn’t open the pages`) : couldntWords(first.text)}${tries(n)}`;
  else if (web) text = n === 1 ? first.text : `${sweepWords(ok)}${more}`;
  else text = `${(ok[0] as Activity).text}${n > 1 ? ` · ${times(n)}` : ""}${more}`;
  const detail = allFailed || sweep || n > 1 ? undefined : ok.findLast((s) => s.detail !== undefined)?.detail;
  return {
    kind: "work",
    id,
    text,
    steps,
    sources: sourcesOf(steps),
    state: running ? "running" : allFailed ? "failed" : declined ? "declined" : "done",
    failed,
    ...(detail === undefined ? null : { detail }),
    sweep,
    last: (steps.at(-1) as Activity).at,
  };
}

const keyOf = (a: Activity): string => (isWeb(a) ? "web" : `${a.kind}|${a.text}`);

/** Builds the lines of work across a whole task: a step joins the line of its kind wherever that line began, so interleaved steps and failures merge. */
type Pending = { readonly kind: "pending"; readonly id: string; readonly steps: Activity[] };
type Slot = Line | Pending;
class Merge {
  readonly slots: Slot[] = [];
  readonly #by = new Map<string, Pending>();
  add(acts: readonly Activity[]): void {
    for (const a of acts) {
      const k = keyOf(a);
      const at = this.#by.get(k);
      if (at !== undefined) at.steps.push(a);
      else {
        const p: Pending = { kind: "pending", id: `w${a.id}`, steps: [a] };
        this.#by.set(k, p);
        this.slots.push(p);
      }
    }
  }
  lines(): Line[] {
    return this.slots.map((s) => (s.kind === "pending" ? lineOf(s.id, s.steps) : s));
  }
}

/** The steps of a stretch of work, merged by kind. */
export function workLines(acts: readonly Activity[]): Line[] {
  const m = new Merge();
  m.add(acts);
  return m.lines();
}

/** Whether the card of what it sent to the chat would only say again what the lede and the paragraph under it already say (a sentence of its own keeps it). */
export const echoes = (result: string, lede: readonly (string | undefined)[]): boolean => !addsBeyond(result, lede);

const WENT: Readonly<Record<string, string>> = {
  opened: "Opening",
  visited: "Visiting",
  loaded: "Loading",
  searched: "Searching",
  checked: "Checking",
  looked: "Looking",
  compared: "Comparing",
  clicked: "Clicking",
  filled: "Filling",
  signed: "Signing",
  navigated: "Navigating",
  scrolled: "Scrolling",
  typed: "Typing",
  read: "Reading",
  found: "Finding",
};

/** A step on screen beside a spinner is going on, not done: "Opened museumca.org" is "Opening museumca.org". Words with no past-tense verb at the front stay. */
export function goingOn(text: string): string {
  const m = /^(\w+)(\s|$)/.exec(text);
  const now = m === null ? undefined : WENT[(m[1] as string).toLowerCase()];
  return now === undefined || m === null ? text : `${now}${text.slice((m[1] as string).length)}`;
}

/** The line under a running task's title: what it is on, said as going on. No step is judged by its words to be too small to show. */
export function headLiveWords(task: Task, now: string): string {
  return task.status === "running" ? goingOn(now) : now;
}

/** What a task at work is on: its latest line of work that did not fail, said as going on. */
export function focusOf(lines: readonly Line[]): { readonly line: Extract<Line, { kind: "work" }>; readonly words: string } | undefined {
  const work = lines.filter((l): l is Extract<Line, { kind: "work" }> => l.kind === "work" && l.state !== "failed");
  const line = work.reduce<Extract<Line, { kind: "work" }> | undefined>((best, l) => (best === undefined || l.last >= best.last ? l : best), undefined);
  if (line === undefined) return undefined;
  if (!line.sweep) return { line, words: goingOn(line.text) };
  const s = line.steps.filter((a) => a.kind === "search").length;
  const reads = line.steps.length;
  return {
    line,
    words: s > 0 ? plural(s, { one: "Searching the web · once so far", other: "Searching the web · # times so far" }) : t`Reading pages · ${reads} so far`,
  };
}

export function digestOf(task: Task): Digest {
  const merge = new Merge();
  const lines: Slot[] = merge.slots;
  const total = activitiesOf(task.steps, task.endedAt);
  const closed = task.status === "done" ? [task.result, task.summary].find((t) => t !== undefined && t !== "") : undefined;
  const thread = threadOf(task);
  // the last message that is the closing one is the answer; an earlier one with the same words stays a line
  const closingId = closed === undefined ? undefined : thread.findLast((e) => e.kind === "said" && (e.id === "closing" || e.text === closed))?.id;
  let result: Digest["result"];
  for (const e of thread) {
    switch (e.kind) {
      case "brief":
        lines.push({ kind: "moment", id: e.id, at: e.at, from: "brief", text: e.text });
        break;
      case "in":
        lines.push({ kind: "moment", id: e.id, at: e.at, from: e.from === "you" ? "you" : "sylo", text: e.text });
        break;
      case "said":
        // the message it closed with is the answer, shown first; it is not a line of the story
        if (e.id === closingId) result = { text: e.text, at: e.at };
        else lines.push({ kind: "moment", id: e.id, at: e.at, from: "back", text: e.text });
        break;
      case "work":
        merge.add(activitiesOf(e.steps, task.endedAt));
        break;
      case "helper":
        lines.push({ kind: "helper", id: e.id, group: e.group });
        break;
    }
  }
  if (result === undefined && closed !== undefined) result = { text: closed, at: task.endedAt };
  return { ...(result === undefined ? null : { result }), steps: total.length, failed: total.filter((a) => a.state === "failed").length, lines: merge.lines() };
}
