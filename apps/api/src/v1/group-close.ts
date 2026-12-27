// Closing a group (docs/specs/backend-api/v1.md, rule 242; the chats spec, rules 46 and 51): the review action `close` names the group the reviewer saw
// in the report's evidence, keeps it on its resolution record, and the backend asks the edge's `edge_close` to have the group's object set its `closed`
// mark, once after the action has committed and then again at growing gaps, until the edge answers that it is closed or that chats aren't open there.
// The name is then cleared, so a record keeps it only while the asking lasts. Nothing opens a group again in this version. The backend learns nothing of
// the group but its name, from the evidence a reporter sent, and no log line holds the name.
import type pg from "pg";
import * as z from "zod";
import type { EdgeClose } from "../edge-close.ts";
import type { Logger } from "../log.ts";

/** The first gap after the first try: the gaps then double until they reach `LAST_GAP_MS`, and stay there. */
const FIRST_GAP_MS = 60_000;
/** The longest gap between two tries: an hour. */
const LAST_GAP_MS = 3_600_000;
/** The tries after the action's own, in ms since it, while the gaps double: 1, 3, 7, 15, 31 and 63 minutes. Hourly from the last of them on. */
const DOUBLING_TRIES: readonly number[] = (() => {
  const tries: number[] = [];
  for (let gap = FIRST_GAP_MS, at = 0; gap < LAST_GAP_MS; gap *= 2) {
    at += gap;
    tries.push(at);
  }
  return tries;
})();
const HOURLY_FROM = DOUBLING_TRIES.at(-1) ?? FIRST_GAP_MS;
/** How many due groups one statement of a pass reads: a pass reads every due one, a page at a time. */
const DUE_PAGE = 100;

type Queryable = Pick<pg.PoolClient, "query">;

/**
 * Whether `chat` is a group a `close` of the report may close: one of its kept entries carries evidence from that group (rule 243), with at least one
 * message from the reported account whose card the backend checked against that account's line when the entry came (`line` is `now` or `replaced`,
 * which a message the core refused never is). So the reviewer closes the group they saw, whatever entry came after, and no reporter has a group closed on
 * their own words, nor on a card they made up for the reported account under a key of their own. An account with no line the backend holds can't have
 * a group closed this way: the reviewer escalates.
 */
export async function mayClose(db: Queryable, report: string, chat: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM api.person_report_entries e JOIN api.person_report_chat_evidence c ON c.entry = e.evidence " +
      "WHERE e.report = $1 AND e.target IS NOT NULL AND c.chat = $2 AND NOT c.mine AND c.line <> 'none' LIMIT 1",
    [report, chat],
  );
  return rows.length > 0;
}

/**
 * Whether a try of a pass falls in the window of a group's asking from `from` (left out) to `to` (counted), both in ms since its action. The first try is
 * the action's own, once it has committed; the passes' follow it at gaps of 1, 2, 4, 8, 16 and 32 minutes, then hourly. The passes' query reads the
 * same schedule (`DUE`).
 */
export function tryFalls(from: number, to: number): boolean {
  if (DOUBLING_TRIES.some((at) => at > from && at <= to)) {
    return true;
  }
  // From `HOURLY_FROM` on, a try each hour: the last one at or before `to`, if there is one, falls in the window when it is after `from`.
  return to >= HOURLY_FROM && HOURLY_FROM + Math.floor((to - HOURLY_FROM) / LAST_GAP_MS) * LAST_GAP_MS > from;
}

// `tryFalls` in SQL, for a group whose first `close` was at min(at): $1 the window's start (null for a process's first pass, which asks for every one),
// $2 its end, $3 the doubling tries, $4 `HOURLY_FROM`, $5 `LAST_GAP_MS`. Integer division of non-negative bigints is the floor.
const DUE =
  "($1::bigint IS NULL OR EXISTS (SELECT 1 FROM unnest($3::bigint[]) t WHERE t > $1 - min(at) AND t <= $2 - min(at)) " +
  "OR ($2 - min(at) >= $4::bigint AND $4::bigint + (($2 - min(at) - $4::bigint) / $5::bigint) * $5::bigint > $1 - min(at)))";

export interface GroupCloseDeps {
  readonly pool: Pick<pg.Pool, "query">;
  /** How the edge is asked; none while the edge's origin is unset, and the names wait. */
  readonly close: EdgeClose | undefined;
  readonly log: Logger;
}

/**
 * Asks the edge to close `chat` once, and clears the name from every record that keeps it when the edge answers that the group is closed or that chats
 * aren't open there. Answers whether the asking ended. A failure is logged with the status alone; the next try asks again.
 */
export async function askToClose(deps: GroupCloseDeps, close: EdgeClose, chat: string): Promise<boolean> {
  const answer = await close(chat);
  if (!answer.ok) {
    deps.log.event("review.close", { outcome: "failed", status: answer.status });
    return false;
  }
  await deps.pool.query("UPDATE api.review_records SET closing = NULL WHERE closing = $1", [chat]);
  deps.log.event("review.close", { outcome: answer.answer });
  return true;
}

/** `askToClose`, with anything it throws logged as a failure with no status, and never throwing: one group's trouble stops no other's try. */
export async function askOnce(deps: GroupCloseDeps, close: EdgeClose, chat: string): Promise<boolean> {
  try {
    return await askToClose(deps, close, chat);
  } catch {
    // Nothing escapes, not even a logger's own failure: the action's try isn't awaited.
    try {
      deps.log.event("review.close", { outcome: "failed", status: 0 });
    } catch {
      // The try is lost from the log alone; the passes ask again.
    }
    return false;
  }
}

const dueRow = z.strictObject({ closing: z.string(), at: z.coerce.number().int() });

/**
 * The asking's passes, one each minute (`startSweeps`): each asks again for every group still kept whose next try fell since this process's last pass
 * that finished, its gaps counted from its first `close`. A process's first pass asks for every one, as a restart may have come between two tries. A pass
 * that fails leaves its window to the next, which asks for what fell in it. Each pass answers how many groups the edge answered for.
 */
export function groupCloses(deps: GroupCloseDeps): (now: number) => Promise<number> {
  let last: number | undefined;
  return async (now) => {
    const answered = deps.close === undefined ? await logWaiting(deps) : await askDue(deps, deps.close, last, now);
    last = now;
    return answered;
  };
}

// With no edge to ask, a line saying how many groups wait, and none of their names.
async function logWaiting(deps: GroupCloseDeps): Promise<number> {
  const { rows } = await deps.pool.query("SELECT count(DISTINCT closing)::int AS n FROM api.review_records WHERE closing IS NOT NULL");
  const waiting = Number(rows[0]?.n ?? 0);
  if (waiting > 0) {
    deps.log.event("review.close", { outcome: "waiting", groups: waiting, reason: "edge_unconfigured" });
  }
  return 0;
}

// Asks once for every kept group whose try fell in (since, now], reading them a page at a time, oldest first; answers how many ended.
async function askDue(deps: GroupCloseDeps, close: EdgeClose, since: number | undefined, now: number): Promise<number> {
  let answered = 0;
  let after = { at: -1, closing: "" };
  for (;;) {
    const { rows } = await deps.pool.query(
      `SELECT closing, min(at)::bigint AS at FROM api.review_records WHERE closing IS NOT NULL GROUP BY closing HAVING ${DUE} ` +
        "AND (min(at), closing) > ($6::bigint, $7::text) ORDER BY min(at), closing LIMIT $8",
      [since ?? null, now, DOUBLING_TRIES, HOURLY_FROM, LAST_GAP_MS, after.at, after.closing, DUE_PAGE],
    );
    const due = rows.map((row: unknown) => dueRow.parse(row));
    for (const { closing } of due) {
      answered += (await askOnce(deps, close, closing)) ? 1 : 0;
    }
    const end = due.at(-1);
    if (end === undefined || due.length < DUE_PAGE) {
      return answered;
    }
    after = end;
  }
}
