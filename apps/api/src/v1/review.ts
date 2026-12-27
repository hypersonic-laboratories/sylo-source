// The review page's routes (docs/specs/backend-api/v1.md, rules 180 to 183; docs/specs/people/v1.md, rules 9 to 12): the open person reports, and
// what a reviewer does with one, each action recorded with the reviewer the page names. A review request acts for no account: it reads no record
// of anyone's and appends no Unlock Log entry. A warning reaches the warned account's devices as the fixed `review` notification (rule 189). A
// restriction holds at the backend alone in this version: the invite routes refuse the account (standing.ts). From change `groups`, `close` closes the
// group a report's evidence came from, at the edge (rule 242, group-close.ts). The resolution records hold no word of a report, name no user, and outlast
// the purge of either account for their year. Staff-side and other people's protection, so the same in lab.
import { reviewActions } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient } from "../config.ts";
import { deleteInBatches } from "../db/sweep.ts";
import type { EdgeClose } from "../edge-close.ts";
import type { Logger } from "../log.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { askOnce, mayClose } from "./group-close.ts";
import type { ReviewHandler } from "./pipeline.ts";
import { type Notifier, notifyDevices } from "./push.ts";
import { WARNING_KEEP_MS } from "./standing.ts";

const DAY_MS = 86_400_000;
/** How long a resolution record is kept (rule 115; the people spec, rule 11): a year, whoever is purged. */
export const REVIEW_RECORD_KEEP_MS = 365 * DAY_MS;

const reportRow = z.strictObject({
  id: z.string(),
  account: z.instanceof(Uint8Array),
  reporter: z.instanceof(Uint8Array),
  escalated_by: z.string().nullable(),
  escalated_at: z.int().nullable(),
  restricted: z.boolean(),
  warnings: z.int(),
  others: z.int(),
});
const entryRow = z.strictObject({
  report: z.string(),
  target: z.string(),
  reason: z.string(),
  note: z.string().nullable(),
  at: z.int(),
  evidence: z.int(),
});
const heldRow = z.strictObject({ account: z.instanceof(Uint8Array), closed: z.string().nullable() });
const reviewBody = z.strictObject({
  action: z.enum(reviewActions),
  reason: z.string(),
  reviewer: z.string(),
  note: z.string().optional(),
  chat: z.string().optional(),
});
const liftBody = z.strictObject({ reviewer: z.string(), note: z.string() });

/**
 * `list_reports` (rule 181): the open person reports, oldest first by their first entry and then by id, at most `limit` after the report `after`,
 * each with its kept entries, the reporter's and the reported account, an escalation, the reported account's standing, and how many other open
 * person reports name it. A report `after` names that the backend no longer keeps has nothing after it.
 */
export function listReports(pool: pg.Pool): ReviewHandler {
  return async ({ params, now }) => {
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const after = typeof params.after === "string" ? params.after : null;
    const { rows } = await pool.query(
      "SELECT r.id, r.account, u.account AS reporter, r.escalated_by, r.escalated_at, " +
        "EXISTS (SELECT 1 FROM api.restrictions x JOIN api.users t ON t.id = x.user_id WHERE t.account = r.account) AS restricted, " +
        "(SELECT count(*)::int FROM api.warnings w JOIN api.users t ON t.id = w.user_id WHERE t.account = r.account AND w.at > $3) AS warnings, " +
        "(SELECT count(*)::int FROM api.person_reports o WHERE o.account = r.account AND o.closed IS NULL AND o.id <> r.id) AS others " +
        "FROM api.person_reports r JOIN api.users u ON u.id = r.user_id " +
        "WHERE r.closed IS NULL AND ($1::text IS NULL OR (r.opened, r.id) > (SELECT a.opened, a.id FROM api.person_reports a WHERE a.id = $1)) " +
        "ORDER BY r.opened, r.id LIMIT $2",
      [after, limit + 1, now - WARNING_KEEP_MS],
    );
    const page = rows.slice(0, limit).map((row: unknown) => reportRow.parse(row));
    const entries = await entriesOf(
      pool,
      page.map((report) => report.id),
    );
    const reports = page.map((report) => ({
      id: report.id,
      account: encodeBase64url(report.account),
      reporter: encodeBase64url(report.reporter),
      entries: entries.get(report.id) ?? [],
      ...(report.escalated_by === null || report.escalated_at === null ? {} : { escalated: { reviewer: report.escalated_by, at: report.escalated_at } }),
      standing: { restricted: report.restricted, warnings: report.warnings },
      others: report.others,
    }));
    const last = reports.at(-1);
    return ok(rows.length > limit && last !== undefined ? { reports, next: last.id } : { reports });
  };
}

// Each report's kept entries, in the order they came: a repeat past 50, which holds only its time, is no entry of the report.
// An entry's `evidence` counts its items and holds none of them.
async function entriesOf(pool: pg.Pool, ids: readonly string[]): Promise<Map<string, Record<string, unknown>[]>> {
  const byReport = new Map<string, Record<string, unknown>[]>();
  if (ids.length === 0) {
    return byReport;
  }
  const { rows } = await pool.query(
    "SELECT e.report, e.target, e.reason, e.note, e.at, ((SELECT count(*) FROM api.person_report_evidence v WHERE v.entry = e.evidence) + " +
      "(SELECT count(*) FROM api.person_report_chat_evidence c WHERE c.entry = e.evidence))::int AS evidence " +
      "FROM api.person_report_entries e WHERE e.report = ANY($1::text[]) AND e.target IS NOT NULL ORDER BY e.report, e.at, e.ctid",
    [ids],
  );
  for (const entry of rows.map((row: unknown) => entryRow.parse(row))) {
    const list = byReport.get(entry.report) ?? [];
    list.push({
      target: entry.target,
      reason: entry.reason,
      ...(entry.note === null ? {} : { note: entry.note }),
      at: entry.at,
      // How many items the entry carries, when it carries any (rule 208): `get_evidence` answers them.
      ...(entry.evidence === 0 ? {} : { evidence: entry.evidence }),
    });
    byReport.set(entry.report, list);
  }
  return byReport;
}

export interface ReviewDeps {
  readonly pool: pg.Pool;
  /** Sends the warned account's devices the `review` notification (rule 189). */
  readonly notifier: Notifier;
  readonly log: Logger;
  /** Where the backend runs: no report carries a group's evidence where chats aren't open, so `close` is refused there (rule 242). */
  readonly deployment: Deployment;
  /** How the edge is asked to close a group (rule 242); none while the edge's origin is unset, and the closes wait. */
  readonly close: EdgeClose | undefined;
}

/**
 * `post_review` (rule 182): no report with the id is `report_not_found`, a closed one `report_closed`; then, in one transaction holding the
 * report's row, the action and its resolution record. The warned or restricted account's user row is held against the purge, so a warning or
 * restriction of an account purged first is recorded and does nothing. A warning's notification goes once the transaction has committed, and a
 * failure to send it doesn't change the answer: the action and its record are stored, so the reviewer is told they are.
 *
 * From change `groups`, `close` (rule 242) names `chat`, the group the reviewer saw: past those two checks it is `invalid_request` unless a kept entry of
 * the report carries evidence from that group with a message from the reported account whose card was checked against that account's line
 * (`mayClose`), and always on a deployment where chats aren't open. It closes
 * the report and keeps the group on its record. Once that has committed the edge is asked to close the group, and the answer goes without waiting for it:
 * the passes ask again until the edge says it is closed.
 */
export function postReview(deps: ReviewDeps): ReviewHandler {
  return async ({ params, body, now }) => {
    const id = String(params.report);
    const review = reviewBody.parse(body);
    let applied: Applied = {};
    const answer = await inTransaction(deps.pool, async (client) => {
      const held = await client.query("SELECT account, closed FROM api.person_reports WHERE id = $1 FOR UPDATE", [id]);
      if (held.rows.length === 0) {
        return refusal("report_not_found");
      }
      const report = heldRow.parse(held.rows[0]);
      if (report.closed !== null) {
        return refusal("report_closed");
      }
      const group = review.action === "close" ? review.chat : undefined;
      if (review.action === "close" && (group === undefined || !isLenient(deps.deployment) || !(await mayClose(client, id, group)))) {
        return refusal("invalid_request");
      }
      applied = await applyReview(client, { id, account: report.account, review, now, group });
      return ok({ id, action: review.action, at: now });
    });
    if (answer.status === 200) {
      deps.log.event("review.action", { action: review.action, reason: review.reason });
      if (applied.warned !== undefined) {
        await notifyDevices(deps.notifier, applied.warned, "review").catch(() => undefined);
      }
      if (applied.closing !== undefined) {
        // Not awaited: a slow edge mustn't hold the reviewer's answer past the page's own wait. It catches all it meets.
        void closeNow(deps, applied.closing);
      }
    }
    return answer;
  };
}

// The action's own try at closing the group, once it has committed: a failure, or no edge to ask, leaves the name kept for the passes. It never throws.
async function closeNow(deps: ReviewDeps, chat: string): Promise<void> {
  if (deps.close === undefined) {
    deps.log.event("review.close", { outcome: "waiting", groups: 1, reason: "edge_unconfigured" });
    return;
  }
  await askOnce(deps, deps.close, chat);
}

/** What an action left to do once it has committed: the user warned, whose devices get the `review` notification, and the group to close. */
interface Applied {
  readonly warned?: string;
  readonly closing?: string;
}

/**
 * One action on an open report whose row is held, and its resolution record: the user warned, when the backend holds the account, so its devices
 * get the `review` notification once the transaction has committed; and for `close` the group, which the record keeps until the edge has closed it.
 */
async function applyReview(
  client: pg.PoolClient,
  action: {
    readonly id: string;
    readonly account: Uint8Array;
    readonly review: z.output<typeof reviewBody>;
    readonly now: number;
    readonly group: string | undefined;
  },
): Promise<Applied> {
  const { id, account, review, now, group } = action;
  const user = await heldUser(client, account);
  if (review.action === "escalate") {
    await client.query("UPDATE api.person_reports SET escalated_by = $2, escalated_at = $3 WHERE id = $1", [id, review.reviewer, now]);
  } else {
    await client.query("UPDATE api.person_reports SET closed = $2, closed_at = $3 WHERE id = $1", [id, review.action, now]);
  }
  if (review.action === "warn" && user !== undefined) {
    await client.query("INSERT INTO api.warnings (user_id, reason, at) VALUES ($1, $2, $3)", [user, review.reason, now]);
  }
  if (review.action === "restrict" && user !== undefined) {
    await client.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO NOTHING", [user, review.reason, now]);
  }
  const closing = review.action === "close" ? group : undefined;
  await client.query("INSERT INTO api.review_records (report, account, action, reason, reviewer, note, at, closing) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
    id,
    account,
    review.action,
    review.reason,
    review.reviewer,
    review.note ?? null,
    now,
    closing ?? null,
  ]);
  return { ...(review.action === "warn" && user !== undefined ? { warned: user } : {}), ...(closing === undefined ? {} : { closing }) };
}

/**
 * `post_lift` (rule 183): lifts the account's restriction and records the action `lift` with the reviewer's words; an account that isn't
 * restricted, or isn't held, is answered the same and records nothing.
 */
export function postLift(deps: ReviewDeps): ReviewHandler {
  return async ({ params, body, now }) => {
    const text = String(params.account);
    const account = decodeBase64url(text) ?? new Uint8Array();
    const lift = liftBody.parse(body);
    let lifted = false;
    const answer = await inTransaction(deps.pool, async (client) => {
      const user = await heldUser(client, account);
      const removed = user === undefined ? 0 : ((await client.query("DELETE FROM api.restrictions WHERE user_id = $1", [user])).rowCount ?? 0);
      if (removed > 0) {
        await client.query("INSERT INTO api.review_records (account, action, reviewer, note, at) VALUES ($1, 'lift', $2, $3, $4)", [
          account,
          lift.reviewer,
          lift.note,
          now,
        ]);
        lifted = true;
      }
      return ok({ account: text, at: now });
    });
    if (lifted) {
      deps.log.event("review.action", { action: "lift" });
    }
    return answer;
  };
}

// The user whose account it is, if the backend holds it, with its row held so the purge waits for this transaction (rule 121, step 3).
async function heldUser(client: Pick<pg.PoolClient, "query">, account: Uint8Array): Promise<string | undefined> {
  const { rows } = await client.query("SELECT id FROM api.users WHERE account = $1 FOR KEY SHARE", [account]);
  return rows.length === 0 ? undefined : z.strictObject({ id: z.string() }).parse(rows[0]).id;
}

// One transaction that commits an answer of 200 and rolls back a refusal, as `asUser` does for a user's own requests.
async function inTransaction(pool: pg.Pool, run: (client: pg.PoolClient) => Promise<Answer>): Promise<Answer> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const answer = await run(client);
    await client.query(answer.status === 200 ? "COMMIT" : "ROLLBACK");
    return answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Deletes the resolution records kept a year (rule 115), whoever was purged since, and answers how many went. */
export function sweepReviewRecords(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.review_records WHERE ctid IN (SELECT ctid FROM api.review_records WHERE at < $1 LIMIT $2)",
    now - REVIEW_RECORD_KEEP_MS,
  );
}
