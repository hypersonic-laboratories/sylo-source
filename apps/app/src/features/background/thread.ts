/**
 * A task's detail as a thread, the way a chat reads: the brief Sylo gave it when it started, what the person or Sylo said to it since, what it wrote
 * back, and in between the steps it took, folded into one row each time (a run of steps is tool work, opened only when asked). Pure: a task
 * (./task.ts) goes in, the thread comes out, so every order and every caption is tested without a screen.
 *
 *   const thread = threadOf(task);   // brief, then everything else in the order it happened
 *
 * One source for each: the brief and the words that reached the run are the run's own record (client protocol, rules 278 and 790, which keeps the
 * whole words of a steer, rule 849) and what it wrote is the chat's own message of the run; nothing here is made up or rebuilt from the steps' labels.
 */

import { plural, t } from "@lingui/core/macro";
import { isMessage, saidInChat, type Task, type TaskStep } from "./task";

export type ThreadEntry =
  /** What Sylo asked of it when it started the task; `theirs` when that brief is the person's own message (a task started before it was named for its work). */
  | { readonly kind: "brief"; readonly id: string; readonly at: number; readonly text: string; readonly theirs?: true }
  /** Words that reached it later: the person's own (`steer`) or what Sylo passed on from the conversation (`told`). */
  | { readonly kind: "in"; readonly id: string; readonly at: number; readonly text: string; readonly from: "you" | "sylo" }
  /** What it wrote in the chat. */
  | { readonly kind: "said"; readonly id: string; readonly at: number; readonly text: string }
  /** The steps it took between two messages, oldest first: shown as one folded row. */
  | { readonly kind: "work"; readonly id: string; readonly steps: readonly TaskStep[] }
  /** A task it started for itself: a row that opens that task's own thread. */
  | { readonly kind: "helper"; readonly id: string; readonly group: Task };

type Piece = { readonly key: number; readonly step: TaskStep } | { readonly key: number; readonly entry: ThreadEntry };

/**
 * The thread of `task`, oldest first. The steps keep the order the run gave them (the words that reached it stand after the step it was on, as rule
 * 790 says); what it wrote and the tasks it started are placed among them by their time, after a step that ended at the same moment.
 */
export function threadOf(task: Task): readonly ThreadEntry[] {
  const pieces: Piece[] = [];
  let anchor = Number.NEGATIVE_INFINITY;
  for (const step of task.steps) {
    anchor = isMessage(step) ? anchor : step.at;
    pieces.push({ key: anchor, step });
  }
  for (const w of saidInChat(task)) {
    pieces.push({ key: w.at, entry: { kind: "said", id: w.id, at: w.at, text: w.text } });
  }
  for (const group of task.groups) {
    pieces.push({ key: group.startedAt, entry: { kind: "helper", id: group.id, group } });
  }
  // a stable sort: pieces of one time keep the order they were pushed in (steps, then its writing, then its helpers)
  const ordered = pieces.map((piece, order) => ({ piece, order })).sort((a, b) => a.piece.key - b.piece.key || a.order - b.order);
  const thread: ThreadEntry[] =
    task.brief === undefined
      ? []
      : [{ kind: "brief", id: "brief", at: task.startedAt, text: task.brief, ...(briefIsTheirs(task.brief, task.title) ? { theirs: true as const } : {}) }];
  let work: TaskStep[] = [];
  const fold = () => {
    if (work.length > 0) thread.push({ kind: "work", id: `work-${work[0]?.id}`, steps: work });
    work = [];
  };
  for (const { piece } of ordered) {
    if ("entry" in piece) {
      fold();
      thread.push(piece.entry);
    } else if (isMessage(piece.step)) {
      fold();
      thread.push({ kind: "in", id: piece.step.id, at: piece.step.at, text: piece.step.label, from: piece.step.kind === "steer" ? "you" : "sylo" });
    } else {
      work.push(piece.step);
    }
  }
  fold();
  // a task with no chat message of its run to show (one read from the journal, or one that reports to the conversation) ends with the words it closed
  // with: its closing message (rule 849) whole, else its one line (rule 634), so the thread ends as it did
  const closing = task.endedAt !== undefined && task.status === "done" && !thread.some((e) => e.kind === "said") ? (task.result ?? task.summary) : undefined;
  if (closing !== undefined && closing !== "") thread.push({ kind: "said", id: "closing", at: task.endedAt ?? task.startedAt, text: closing });
  return thread;
}

/** How many steps a folded row holds, in the words a row needs: "1 step", "6 steps". */
export function stepCount(steps: readonly TaskStep[]): string {
  return plural(steps.length, { one: "# step", other: "# steps" });
}

// The room a task carried on from a chat turn had for its title: its first 60 characters of the person's words, its brief all of them.
const CUT_TITLE_CHARS = 55;
const folded = (text: string): string => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

/**
 * Whether a brief is the person's own message and not one your Sylo wrote: a task carried on from a chat turn before tasks were named for their work started with
 * their words as both its title and its brief (the title cut to its room). Their words are never captioned as your Sylo's.
 */
export function briefIsTheirs(brief: string, title: string): boolean {
  const b = folded(brief);
  const own = folded(title);
  return own !== "" && (b === own || (b.startsWith(own) && Array.from(title.trim()).length >= CUT_TITLE_CHARS));
}

/** The caption under a bubble that went in to the run: whose words they are, and when. `name` is what the person calls their Sylo. */
export function inCaption(entry: Extract<ThreadEntry, { kind: "brief" | "in" }>, name: string, when: string): string {
  if (entry.kind === "brief") return entry.theirs === true ? t`You · ${when}` : t`From ${name} · ${when}`;
  return entry.from === "you" ? t`You · ${when}` : t`${name} · ${when}`;
}

/** What a screen reader hears of a bubble that went in to the run. */
export function inLabel(entry: Extract<ThreadEntry, { kind: "brief" | "in" }>, name: string, when: string): string {
  const text = entry.text;
  if (entry.kind === "brief") return entry.theirs === true ? t`You said. ${text}. ${when}` : t`From ${name}. ${text}. ${when}`;
  return entry.from === "you" ? t`You said. ${text}. ${when}` : t`${name} said. ${text}. ${when}`;
}
