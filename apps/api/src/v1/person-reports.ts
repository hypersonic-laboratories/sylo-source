// Person reports (docs/specs/backend-api/v1.md, rule 179; docs/specs/people/v1.md, rules 5 to 8): a report to the team of kind `person`, about an
// account, with a target, a reason and the reporter's own note, and no evidence in this version. One reporter's report about an account while an
// earlier one of theirs is open folds into it as one more entry, up to 50; a repeat past that is still counted toward the day's 20 and answered,
// and adds nothing. No number of reports acts on an account: only a reviewer does (review.ts). Kept 90 days from the newest entry.
import { randomBytes } from "node:crypto";
import { PERSON_REPORT_ENTRIES, type postFeedbackBodySchema } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { deleteInBatches } from "../db/sweep.ts";

const DAY_MS = 86_400_000;
/** How long a person report is kept from its newest entry (rule 115; the people spec, rule 8). */
export const PERSON_REPORT_KEEP_MS = 90 * DAY_MS;

export type PersonReportBody = Extract<z.output<typeof postFeedbackBodySchema>, { readonly kind: "person" }>;

const openRow = z.strictObject({ id: z.string(), kept: z.int() });

/**
 * Stores a person report in the transaction holding the reporter's row: folded into their open report about the account, or a new one. Answers
 * the report's id, and whether the entry was kept (false past a report's 50, where only its time is, so it counts toward the day).
 */
export async function storePersonReport(
  client: Pick<pg.PoolClient, "query">,
  userId: string,
  body: PersonReportBody,
  now: number,
): Promise<{ readonly id: string; readonly kept: boolean }> {
  // The report's row is held, so a reviewer closing it at once either closes it first (and this one starts a new report) or waits for this entry.
  const { rows } = await client.query(
    "SELECT r.id, (SELECT count(*)::int FROM api.person_report_entries e WHERE e.report = r.id AND e.target IS NOT NULL) AS kept " +
      "FROM api.person_reports r WHERE r.user_id = $1 AND r.account = $2 AND r.closed IS NULL FOR UPDATE OF r",
    [userId, body.account],
  );
  const open = rows.length === 0 ? undefined : openRow.parse(rows[0]);
  if (open !== undefined && open.kept >= PERSON_REPORT_ENTRIES) {
    await client.query("INSERT INTO api.person_report_entries (report, user_id, at) VALUES ($1, $2, $3)", [open.id, userId, now]);
    return { id: open.id, kept: false };
  }
  const id = open?.id ?? encodeBase64url(randomBytes(16));
  if (open === undefined) {
    await client.query("INSERT INTO api.person_reports (id, user_id, account, opened, newest) VALUES ($1, $2, $3, $4, $4)", [id, userId, body.account, now]);
  } else {
    await client.query("UPDATE api.person_reports SET newest = GREATEST(newest, $2) WHERE id = $1", [id, now]);
  }
  await client.query("INSERT INTO api.person_report_entries (report, user_id, at, target, reason, note) VALUES ($1, $2, $3, $4, $5, $6)", [
    id,
    userId,
    now,
    body.target,
    body.reason,
    body.note ?? null,
  ]);
  return { id, kept: true };
}

/** Deletes the person reports kept 90 days from their newest entry (rule 115), with their entries, and answers how many went. */
export function sweepPersonReports(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.person_reports WHERE ctid IN (SELECT ctid FROM api.person_reports WHERE newest < $1 LIMIT $2)",
    now - PERSON_REPORT_KEEP_MS,
  );
}
