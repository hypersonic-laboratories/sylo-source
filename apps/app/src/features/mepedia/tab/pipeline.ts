/**
 * Where a fact stands between being read and being written onto a page. Facts are read as they arrive, and pages are written in a batched
 * update (when an import settles, nightly, or when a page's Update is pressed), so a fact is one of three things:
 *
 *   onPage    it is in its page's text (the row links to the page)
 *   waiting   read, not written yet: it goes onto its page in the next update (tonight)
 *   kept      kept, but on no page: too small to earn a line, or about no one
 *
 * Today's sources only know the last and the first: a fact on a page is on it, a fact with no page is kept. A source that stages facts marks a
 * note `waiting` (noted/source `NotedLine.waiting`), and the tab says so; none does yet, so nothing here is drawn for a build without them.
 */

import { plural, t } from "@lingui/core/macro";
import type { FrontFact } from "../front/new-view";

export type FactState = "onPage" | "waiting" | "kept";

/** A fact as the tab reads it: the front's fact, and where it stands. */
export type TabFact = FrontFact & { state: FactState };

export const waitingWord = (): string => t`Waiting for the next update (tonight)`;
export const keptWord = (): string => t`Kept, not on a page`;

export function factStateOf(fact: Pick<FrontFact, "page"> & { waiting?: boolean }): FactState {
  if (fact.waiting === true) return "waiting";
  return fact.page === undefined ? "kept" : "onPage";
}

export const withState = (fact: FrontFact & { waiting?: boolean }): TabFact => ({ ...fact, state: factStateOf(fact) });

// ───────────────────────────────────────────── the update job

/** The update's four steps, as the import view and Tasks show them. */
export const PHASES = ["reading", "planning", "writing", "done"] as const;
export type JobPhase = (typeof PHASES)[number];

export const PHASE_WORD: Record<JobPhase, string> = {
  get reading() {
    return t`Reading`;
  },
  get planning() {
    return t`Planning`;
  },
  get writing() {
    return t`Writing`;
  },
  get done() {
    return t`Done`;
  },
};

/** What an update says it is doing: the step, one line of where it is, how far (0 to 1) in that step, and the way to stop it. */
export type UpdateJob = {
  phase: JobPhase;
  /** "Choosing pages for 619 facts" · "Writing 20 pages · 7 of 20 done" · "Updated 20 pages from 619 facts". */
  detail: string;
  progress: number;
  stop?: () => void;
};

export const stepOf = (phase: JobPhase): number => PHASES.indexOf(phase);

/** The heading over the steps: the job running, or what it left. */
export const jobTitle = (phase: JobPhase): string => (phase === "done" ? t`Mepedia is up to date` : t`Updating Mepedia`);

/** The steps' bars, each one "past", "on" (with how far) or "next": what the job card draws. */
export function stepsOf(job: Pick<UpdateJob, "phase" | "progress">): { phase: JobPhase; state: "past" | "on" | "next"; fill: number }[] {
  const at = stepOf(job.phase);
  return PHASES.map((phase, i) => {
    if (job.phase === "done" || i < at) return { phase, state: "past", fill: 1 };
    if (i === at) return { phase, state: "on", fill: Math.max(0, Math.min(1, job.progress)) };
    return { phase, state: "next", fill: 0 };
  });
}

/** Whether the job running now is one that can still change things: not done. */
export const jobRunning = (job: Pick<UpdateJob, "phase"> | null): boolean => job !== null && job.phase !== "done";

/**
 * Whether a page's "Updating…" badge is over. It was set when "Update page" was pressed; the update then runs as a job, so it ends when that job
 * has been seen and has finished, or when the page's waiting facts changed (they were written onto it, or more arrived).
 */
export function updatingOver(s: { sawRunning: boolean; running: boolean; waitingAtPress: number; waiting: number }): boolean {
  return s.waiting !== s.waitingAtPress || (s.sawRunning && !s.running);
}

/** "48 facts", "1 new page": a count and its noun, one message per number so each language writes its own. */
export const factsOf = (n: number): string => plural(n, { one: "# fact", other: "# facts" });
export const newPagesOf = (n: number): string => plural(n, { one: "# new page", other: "# new pages" });
export const newFactsOf = (n: number): string => plural(n, { one: "# new fact", other: "# new facts" });

/** The bars' grain, said as the label's and the caption's ending: "facts by day", "by day". */
export function factsByGrain(grain: "hour" | "day" | "month"): string {
  return grain === "hour" ? t`facts by hour` : grain === "day" ? t`facts by day` : t`facts by month`;
}
export function byGrain(grain: "hour" | "day" | "month"): string {
  return grain === "hour" ? t`by hour` : grain === "day" ? t`by day` : t`by month`;
}

/** "48 facts waiting for tonight's update": the line under the title when no job runs. */
export function waitingLine(count: number): string | undefined {
  if (count <= 0) return undefined;
  return plural(count, { one: "# fact waiting for tonight's update", other: "# facts waiting for tonight's update" });
}
