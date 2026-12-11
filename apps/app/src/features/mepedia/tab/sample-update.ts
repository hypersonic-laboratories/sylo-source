/**
 * The update the sample world runs (?world=tab, the sample-data build only): a made-up job that reads, plans and writes, then says what it did.
 * A build with a backend has no source for one yet, so the tab shows none there (use-data.ts hands it no job and no way to start one).
 *
 *   elapsed (ms)   0 ──── reading ──── planning ──── writing ──── done (held) ──── gone
 *
 * Pure: the job at a moment, so the steps, the counts and the end are tested without a clock.
 */
import { plural, t } from "@lingui/core/macro";
import { factsOf, type UpdateJob } from "./pipeline";

/** How long each step takes (ms). */
export const SAMPLE_PLAN = { reading: 1400, planning: 1200, writing: 2600 } as const;
/** How long the card says what it did before it goes (ms). */
export const SAMPLE_HOLD = 3000;

const RUN = SAMPLE_PLAN.reading + SAMPLE_PLAN.planning + SAMPLE_PLAN.writing;

export type SampleScope = { pages: number; facts: number };

const pagesOf = (n: number): string => plural(n, { one: "# page", other: "# pages" });

const sampleDone = (pages: number, facts: number): string => t`Updated ${{ pages: pagesOf(pages) }} from ${{ facts: factsOf(facts) }}`;
const sampleWriting = (pages: number, done: number): string => t`Writing ${{ pages: pagesOf(pages) }} · ${done} of ${pages} done`;

/** The job `elapsed` ms after it began (null once its card has gone), and whether it has written what it was to. */
export function sampleJobAt(elapsed: number, scope: SampleScope): { job: Omit<UpdateJob, "stop"> | null; written: boolean } {
  const { pages, facts } = scope;
  if (elapsed >= RUN + SAMPLE_HOLD) return { job: null, written: true };
  if (elapsed >= RUN) return { job: { phase: "done", progress: 1, detail: sampleDone(pages, facts) }, written: true };
  if (elapsed < SAMPLE_PLAN.reading) {
    const k = Math.max(0, elapsed) / SAMPLE_PLAN.reading;
    const parts = Math.max(1, Math.ceil(facts / 8));
    const read = Math.min(parts, Math.floor(k * parts));
    return {
      job: { phase: "reading", progress: k, detail: t`Read ${read} of ${parts} parts · ${{ found: Math.round(k * facts) }} facts found so far` },
      written: false,
    };
  }
  if (elapsed < SAMPLE_PLAN.reading + SAMPLE_PLAN.planning) {
    const k = (elapsed - SAMPLE_PLAN.reading) / SAMPLE_PLAN.planning;
    return { job: { phase: "planning", progress: k, detail: t`Choosing pages for ${{ facts: factsOf(facts) }}` }, written: false };
  }
  const k = (elapsed - SAMPLE_PLAN.reading - SAMPLE_PLAN.planning) / SAMPLE_PLAN.writing;
  const done = Math.min(pages, Math.floor(k * pages));
  return { job: { phase: "writing", progress: k, detail: sampleWriting(pages, done) }, written: false };
}
