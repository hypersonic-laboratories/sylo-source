/**
 * How many tasks are in flight across every chat, for the Tasks tab's badge: the runs still going (running, or waiting on the person) that
 * are not a helper inside another task. Open to-dos never count, they are not in progress. The same rule as the per-chat Background tasks
 * button (features/background/model.ts `tally`), unscoped.
 *
 *   const badge = useTasksInFlight();   // "1"…"9", "9+", or null at none
 */

import { useRuns } from "./run-link";
import type { RunBook } from "./runs";

/** The top-level runs still going: a helper (a run with a `parent`) is inside its task, and counts with it. */
export function inFlight(going: RunBook["going"]): number {
  return going.filter((run) => run.parent === undefined).length;
}

/** The count as a badge draws it: nothing at none, "9+" over nine. */
export function countBadge(count: number): string | null {
  return count <= 0 ? null : count > 9 ? "9+" : String(count);
}

export function useTasksInFlight(): string | null {
  return useRuns((s) => countBadge(inFlight(s.book.going)));
}
