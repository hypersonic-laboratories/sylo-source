/**
 * Whether a run is the reading of one of the import sources this device holds. A run id is compared with a source id the app already has, never cut up to find
 * one (an id says nothing of an import; the run of a source is `import-<source>`, and the one that carries on after a stop `import-<source>r<N>`, see
 * ../../mepedia/imports/run-progress `runOf`).
 */
import { runOf } from "../../mepedia/imports/run-progress";

export function runReadsSource(runId: string, sources: Iterable<string>): boolean {
  for (const source of sources) if (runOf([{ runId }], source) !== undefined) return true;
  return false;
}
