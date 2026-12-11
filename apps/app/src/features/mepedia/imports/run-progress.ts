/**
 * How far an import's reading has got, from the run your Sylo opens for it. The reading's own counts reach the device when it starts and when it ends,
 * but the run says "this far" after every chunk (client protocol, rule 277), so that is what a bar can really follow.
 *
 *   readFraction(runPercent)   // 0 to 1 of the reading, or undefined when the run has said nothing
 */
/** The reading is the first 80 percent of the run (the edge's own scale: filing the facts is the rest). */
const READING_SHARE = 80;

export function readFraction(percent: number | undefined): number | undefined {
  if (percent === undefined) return undefined;
  return Math.max(0, Math.min(1, percent / READING_SHARE));
}

/**
 * The run now going for the import of `source`: the first is `import-<source>` (apps/edge/src/import-desk.ts), and the one that carries on after a stop is
 * `import-<source>r<N>`, N the count of Carry ons (apps/edge/src/history-replay.ts makes it as `${baseRun}r${resumes + 1}`; a test in this folder holds the two
 * together). A run id is compared with a source id the app already holds; it is never cut up to find a source (an id says nothing of one).
 */
export function runOf<T extends { readonly runId: string }>(going: readonly T[], source: string): T | undefined {
  const head = `import-${source}`;
  return going.find((run) => run.runId === head || (run.runId.startsWith(head) && /^r\d+$/u.test(run.runId.slice(head.length))));
}

export const percentWords = (fraction: number): string => `${Math.round(fraction * 100)}%`;
