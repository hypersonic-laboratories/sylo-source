// The runs that ended most recently, as a sync of minor 8 or more ends them again (client protocol, rule 154): each one's id, outcome and
// when it ended, read from the runs table's plaintext columns, which both stores keep alike. Nothing sealed is opened for it.
import type { Run, RunStore, SteerMatch } from "@sylo/loop/store";
import { type RunEndFrame, runOutcomes } from "@sylo/protocol/client/frames";

/** A run that ended, as its `run_end` said: content-free metadata. */
export interface EndedRun {
  readonly runId: string;
  readonly outcome: RunEndFrame["outcome"];
  readonly endedAt: number;
}

/** A run store that also says which runs ended most recently. */
export interface EdgeRunStore extends RunStore {
  /** The `limit` runs that ended most recently, oldest first by when they ended, then by id. */
  ended(limit: number): Promise<readonly EndedRun[]>;
  /** The runs that ended from `from` to `to` (milliseconds, both inclusive), oldest first by when they ended, then by id: a day's, however many ended since. */
  endedBetween(from: number, to: number): Promise<readonly EndedRun[]>;
  /**
   * The browser tasks among the 64 runs that ended most recently (client protocol, rule 637), newest ended first, at most `limit`. A sealed
   * store opens each of those runs, so it needs its key and throws as `get` does without it.
   */
  browserTasks(limit: number): Promise<readonly Run[]>;
  /** Forgets the runs that ended before `before` (ms), with the brief and steps they kept for `run_detail` (rule 322). */
  pruneEnded(before: number): Promise<void>;
  /**
   * Forgets the words of the `steer` steps `match` names, in every run kept (client protocol, rules 644 and 790): the step stays, saying
   * `Deleted message`. A sealed store opens each run, so it needs its key and throws as `get` does without it.
   */
  scrubSteers(match: SteerMatch): Promise<void>;
}

/** Deletes the ended runs older than `before`: plaintext columns only, so it needs no key. */
export function pruneEndedRuns(sql: SqlStorage, before: number): void {
  sql.exec("DELETE FROM runs WHERE status IN ('done', 'failed', 'stopped') AND ended_at IS NOT NULL AND ended_at < ?", before);
}

export function endedRuns(sql: SqlStorage, limit: number): readonly EndedRun[] {
  const rows = sql
    .exec(
      "SELECT run_id, status, ended_at FROM runs WHERE status IN ('done', 'failed', 'stopped') AND ended_at IS NOT NULL ORDER BY ended_at DESC, run_id DESC LIMIT ?",
      limit,
    )
    .toArray();
  return endedOf(rows.reverse());
}

/** The runs that ended from `from` to `to` (inclusive), oldest first: plaintext columns only, so it needs no key. */
export function endedRunsBetween(sql: SqlStorage, from: number, to: number): readonly EndedRun[] {
  return endedOf(
    sql
      .exec(
        "SELECT run_id, status, ended_at FROM runs WHERE status IN ('done', 'failed', 'stopped') AND ended_at IS NOT NULL AND ended_at >= ? AND ended_at <= ? ORDER BY ended_at, run_id",
        from,
        to,
      )
      .toArray(),
  );
}

function endedOf(rows: readonly Record<string, SqlStorageValue>[]): EndedRun[] {
  return rows.flatMap((row): EndedRun[] => {
    const { run_id: runId, status, ended_at: endedAt } = row;
    return typeof runId === "string" && isOutcome(status) && typeof endedAt === "number" ? [{ runId, outcome: status, endedAt }] : [];
  });
}

function isOutcome(status: unknown): status is RunEndFrame["outcome"] {
  return runOutcomes.some((outcome) => outcome === status);
}

/** How many of the most recently ended runs are looked through for browser tasks. */
export const BROWSER_TASK_SCAN = 64;

/** The rows of the runs that ended most recently, newest ended first (then by id, last first). */
export function recentEndedRows(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      "SELECT * FROM runs WHERE status IN ('done', 'failed', 'stopped') AND ended_at IS NOT NULL ORDER BY ended_at DESC, run_id DESC LIMIT ?",
      BROWSER_TASK_SCAN,
    )
    .toArray();
}

/** The browser tasks among `runs`, which are newest ended first, at most `limit`. */
export function browsedRuns(runs: readonly Run[], limit: number): readonly Run[] {
  return runs.filter((run) => run.browsed === true).slice(0, Math.max(0, limit));
}
