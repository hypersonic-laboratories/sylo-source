/**
 * The task's Activity as one rail (./TaskTimeline.tsx): the conversation's moments (what Sylo handed the task, what was said to it, what it wrote back,
 * the tasks it started) with the steps between them. A task of a few steps shows every step; a long one folds each run of steps between two moments
 * into one row that opens in place. Pure: a task goes in, the nodes come out, so every fold and every label is tested without a screen.
 *
 *   const nodes = timelineOf(task);
 */
import { t } from "@lingui/core/macro";

import { rowWords } from "./activity";
import { goingOn } from "./milestones";
import type { Task, TaskStep } from "./task";
import { type ThreadEntry, threadOf } from "./thread";

/** A task of this many steps or fewer shows them all, flat; one of more folds each run of steps. */
export const FLAT_STEPS = 8;

type Moment = Extract<ThreadEntry, { kind: "brief" | "in" | "said" }>;

export type Node =
  | { readonly kind: "moment"; readonly id: string; readonly entry: Moment }
  | { readonly kind: "helper"; readonly id: string; readonly group: Task }
  | { readonly kind: "step"; readonly id: string; readonly step: TaskStep }
  | { readonly kind: "run"; readonly id: string; readonly steps: readonly TaskStep[]; readonly aborted?: boolean };

/** The rail of `task`, oldest first. `without`: the words of a closing message the head already says, left off the rail. */
export function timelineOf(task: Task, without?: string): Node[] {
  const thread = threadOf(task);
  const total = thread.reduce((n, e) => n + (e.kind === "work" ? e.steps.length : 0), 0);
  const flat = total <= FLAT_STEPS;
  // the task failed, so its last run of steps is the one it ended in: only that run reads as failed
  const endedIn = task.status === "failed" ? thread.findLast((e) => e.kind === "work")?.id : undefined;
  const out: Node[] = [];
  for (const e of thread) {
    if (e.kind === "work") {
      if (flat || e.steps.length === 1) for (const step of e.steps) out.push({ kind: "step", id: step.id, step });
      else out.push({ kind: "run", id: e.id, steps: e.steps, ...(e.id === endedIn ? { aborted: true } : null) });
    } else if (e.kind === "helper") out.push({ kind: "helper", id: e.id, group: e.group });
    else if (e.kind === "said" && without !== undefined && e.text === without) continue;
    else out.push({ kind: "moment", id: e.id, entry: e });
  }
  return out;
}

/** The one step of the rail that is working now: the latest running one, whichever run it is in. Any other "running" step is drawn as done. */
export function liveStepOf(nodes: readonly Node[]): string | undefined {
  let live: string | undefined;
  for (const n of nodes) {
    if (n.kind === "step" && n.step.state === "running") live = n.step.id;
    else if (n.kind === "run") live = n.steps.findLast((s) => s.state === "running")?.id ?? live;
  }
  return live;
}

/**
 * What a folded run says of itself. A step that did not work along the way is no failure of the run: the row stays quiet and counts them
 * ("20 steps · 3 didn't work"), and the red is the failed steps' own once it opens. Only a run the task ended in (`aborted`: the task failed there)
 * is drawn failed, red, leading with the step that did not work. One with a step the person stopped says Stopped. `live`: the rail's one live step
 * (liveStepOf, only of a task at work): the run is going, with the ring turning and its words in the present tense, only when it holds that step; a
 * stale "running" step reads as done.
 */
export function runWords(
  steps: readonly TaskStep[],
  live: string | undefined,
  aborted = false,
): { readonly text: string; readonly trouble: string | undefined; readonly state: TaskStep["state"]; readonly failed: boolean } {
  const failed = steps.filter((s) => s.state === "failed");
  const liveStep = live === undefined ? undefined : steps.find((s) => s.id === live && s.state === "running");
  const ended = aborted && liveStep === undefined;
  const at = (ended ? failed[0] : undefined) ?? liveStep ?? steps.at(-1);
  const stopped = steps.some((s) => s.state === "declined");
  const count = steps.length;
  const broke = failed.length;
  const tally = broke > 0 ? t`${broke} didn’t work` : undefined;
  const quiet = !ended && liveStep === undefined && tally !== undefined;
  // a quiet row with failures names the count where the step would be: one message, so the translations stay as they are
  const words = quiet ? tally : at === undefined ? "" : at === liveStep ? goingOn(rowWords(at)) : rowWords(at);
  if (ended) return { text: t`${count} steps · ${words}`, trouble: tally ?? t`Didn’t work`, state: "failed", failed: true };
  if (liveStep !== undefined)
    return { text: t`${count} steps · ${words}`, trouble: tally ?? (stopped ? t`Stopped` : undefined), state: "running", failed: false };
  return { text: t`${count} steps · ${words}`, trouble: stopped ? t`Stopped` : undefined, state: stopped && !quiet ? "declined" : "done", failed: false };
}
