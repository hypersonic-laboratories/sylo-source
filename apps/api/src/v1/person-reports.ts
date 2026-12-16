// Person reports (docs/specs/backend-api/v1.md, rule 179; docs/specs/people/v1.md, rules 5 to 8): a report to the team of kind `person`, about an
// account, with a target, a reason and the reporter's own note, and from 1.74 the evidence they okayed (rule 208, in evidence.ts). One reporter's report about an account while an
// earlier one of theirs is open folds into it as one more entry, up to 50; a repeat past that is still counted toward the day's 20 and answered,
// and adds nothing. No number of reports acts on an account: only a reviewer does (review.ts). Kept 90 days from the newest entry.
import { randomBytes } from "node:crypto";
import { PERSON_REPORT_ENTRIES, type postFeedbackBodySchema } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { deleteInBatches } from "../db/sweep.ts";
import { evidenceFits, type MarkedItem, storeEvidence } from "./evidence.ts";

const DAY_MS = 86_400_000;
/** How long a person report is kept from its newest entry (rule 115; the people spec, rule 8). */
export const PERSON_REPORT_KEEP_MS = 90 * DAY_MS;

export type PersonReportBody = Extract<z.output<typeof postFeedbackBodySchema>, { readonly kind: "person" }>;

const openRow = z.strictObject({ id: z.string(), kept: z.int() });

/** What became of the evidence an entry came with (rule 208): stored with the entry, or left out. */
export type EvidenceKept = "kept" | "dropped";

/**
 * Stores a person report in the transaction holding the reporter's row: folded into their open report about the account, or a new one. Answers
 * the report's id, and whether the entry was kept (false past a report's 50, where only its time is, so it counts toward the day).
 *
 * An entry that came with evidence (rule 208) keeps it while the report's evidence stays at most 4194304 bytes together: `marks` then makes
 * each item's check, at this moment, and the items are stored with the entry. Past that the entry is stored without it, and past the
 * report's 50 nothing but the time is, so no check is made for either: `evidence` says which.
 */
export async function storePersonReport(
  client: Pick<pg.PoolClient, "query">,
  userId: string,
  body: PersonReportBody,
  now: number,
  marks?: () => Promise<readonly MarkedItem[]>,
): Promise<{ readonly id: string; readonly kept: boolean; readonly evidence?: EvidenceKept }> {
  // The report's row is held, so a reviewer closing it at once either closes it first (and this one starts a new report) or waits for this entry.
  const { rows } = await client.query(
    "SELECT r.id, (SELECT count(*)::int FROM api.person_report_entries e WHERE e.report = r.id AND e.target IS NOT NULL) AS kept " +
      "FROM api.person_reports r WHERE r.user_id = $1 AND r.account = $2 AND r.closed IS NULL FOR UPDATE OF r",
    [userId, body.account],
  );
  const open = rows.length === 0 ? undefined : openRow.parse(rows[0]);
  if (open !== undefined && open.kept >= PERSON_REPORT_ENTRIES) {
    await client.query("INSERT INTO api.person_report_entries (report, user_id, at) VALUES ($1, $2, $3)", [open.id, userId, now]);
    return { id: open.id, kept: false, ...(marks === undefined ? {} : { evidence: "dropped" as const }) };
  }
  const id = open?.id ?? encodeBase64url(randomBytes(16));
  if (open === undefined) {
    await client.query("INSERT INTO api.person_reports (id, user_id, account, opened, newest) VALUES ($1, $2, $3, $4, $4)", [id, userId, body.account, now]);
  } else {
    await client.query("UPDATE api.person_reports SET newest = GREATEST(newest, $2) WHERE id = $1", [id, now]);
  }
  const evidence = marks === undefined ? null : await keptEvidence(client, { id, userId, body }, marks);
  await client.query("INSERT INTO api.person_report_entries (report, user_id, at, target, reason, note, evidence) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    id,
    userId,
    now,
    body.target,
    body.reason,
    body.note ?? null,
    evidence,
  ]);
  return { id, kept: true, ...(marks === undefined ? {} : { evidence: evidence === null ? ("dropped" as const) : ("kept" as const) }) };
}

// An entry's evidence, stored with its checks while the report's evidence stays within its 4194304 bytes: the id the entry names it by, or
// null for evidence left out, for which no check is made.
async function keptEvidence(
  client: Pick<pg.PoolClient, "query">,
  entry: { readonly id: string; readonly userId: string; readonly body: PersonReportBody },
  marks: () => Promise<readonly MarkedItem[]>,
): Promise<string | null> {
  const size = (entry.body.evidence ?? []).reduce((sum, item) => sum + item.length, 0);
  return (await evidenceFits(client, entry.id, size)) ? storeEvidence(client, entry.id, entry.userId, await marks()) : null;
}

/** Deletes the person reports kept 90 days from their newest entry (rule 115), with their entries and their evidence, and answers how many went. */
export function sweepPersonReports(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.person_reports WHERE ctid IN (SELECT ctid FROM api.person_reports WHERE newest < $1 LIMIT $2)",
    now - PERSON_REPORT_KEEP_MS,
  );
}
