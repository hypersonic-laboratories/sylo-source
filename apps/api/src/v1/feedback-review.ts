// The review page's routes for the reports to the team (docs/specs/backend-api/v1.md, rule 241): the list, which holds no word of a report; a report
// whole, each read recorded and logged with who read it; marking one handled; and answering the person by email. They take the review page's key
// alone (rule 180) and answer nothing of whose a report is, not even an address: staff write to the person, and the backend knows where they are.
// What a report says is in no log line here, nor is an answer.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { EmailSender } from "../auth/email.ts";
import type { Logger } from "../log.ts";
import { storedLanguage } from "../mail/language.ts";
import { feedbackAnswerEmail } from "../mail/templates.ts";
import { ok, refusal } from "./answers.ts";
import type { ReviewHandler } from "./pipeline.ts";

/**
 * How long after an answer was kept its send must have ended: past the sender's one try of 10 s, and one more without the mark where the service
 * refused the first (auth/email.ts). An answer with no outcome by then lost it, to a process that stopped or a failed write, and is `unknown`.
 */
export const SETTLED_BY_MS = 30_000;

export interface FeedbackReviewDeps {
  readonly pool: pg.Pool;
  /** The sender sign-in codes go through; none, and no report can be answered. */
  readonly email: EmailSender | undefined;
  /** The review sign-in's address, which gets no email (rule 213): its mailbox is the store reviewers'. */
  readonly reviewEmail: string | undefined;
  readonly log: Logger;
}

const listedRow = z.strictObject({
  id: z.string(),
  kind: z.string(),
  reason: z.string().nullable(),
  category: z.string().nullable(),
  at: z.int(),
  note: z.boolean(),
  screenshot: z.boolean(),
  answers: z.int(),
  handled_by: z.string().nullable(),
  handled_at: z.int().nullable(),
});
const reportRow = z.strictObject({
  id: z.string(),
  kind: z.string(),
  reason: z.string().nullable(),
  reply: z.string().nullable(),
  note: z.string().nullable(),
  text: z.string().nullable(),
  build: z.record(z.string(), z.string()).nullable(),
  category: z.string().nullable(),
  screenshot: z.instanceof(Uint8Array).nullable(),
  at: z.int(),
  handled_by: z.string().nullable(),
  handled_at: z.int().nullable(),
  email: z.string().nullable(),
});
const answerRow = z.strictObject({
  id: z.string(),
  report: z.string(),
  text: z.string(),
  reviewer: z.string(),
  outcome: z.enum(["sent", "refused", "unknown"]).nullable(),
  at: z.int(),
});
const personRow = z.strictObject({ at: z.int(), email: z.string().nullable(), lang: z.string().nullable() });
const handledRow = z.strictObject({ handled_by: z.string(), handled_at: z.int() });
const handledBody = z.strictObject({ reviewer: z.string() });
const answerBody = z.strictObject({ id: z.string(), text: z.string(), reviewer: z.string() });

/** The members that aren't null: what a report doesn't have, its answer leaves out. */
function present<T extends object>(members: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
  return Object.fromEntries(Object.entries(members).filter(([, value]) => value !== null)) as Partial<{ [K in keyof T]: NonNullable<T[K]> }>;
}

const handledOf = (row: { readonly handled_by: string | null; readonly handled_at: number | null }) =>
  row.handled_by === null || row.handled_at === null ? {} : { handled: { reviewer: row.handled_by, at: row.handled_at } };

/** `list_feedback`: the reports not handled, oldest first, or with `show=handled` the handled ones, newest first; at most `limit` after the report `after`. */
export function listFeedback(pool: pg.Pool): ReviewHandler {
  return async ({ params }) => {
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const after = typeof params.after === "string" ? params.after : null;
    const [state, beyond, order] = params.show === "handled" ? ["IS NOT NULL", "<", "DESC"] : ["IS NULL", ">", "ASC"];
    const { rows } = await pool.query(
      "SELECT f.id, f.kind, f.reason, f.category, f.at, f.note IS NOT NULL AS note, f.screenshot IS NOT NULL AS screenshot, f.handled_by, f.handled_at, " +
        "(SELECT count(*)::int FROM api.feedback_answers a WHERE a.report = f.id) AS answers FROM api.feedback f " +
        `WHERE f.handled_at ${state} AND ($1::text IS NULL OR (f.at, f.id) ${beyond} (SELECT c.at, c.id FROM api.feedback c WHERE c.id = $1)) ` +
        `ORDER BY f.at ${order}, f.id ${order} LIMIT $2`,
      [after, limit + 1],
    );
    const reports = rows.slice(0, limit).map((row: unknown) => {
      const { reason, category, handled_by, handled_at, ...rest } = listedRow.parse(row);
      return { ...rest, ...present({ reason, category }), ...handledOf({ handled_by, handled_at }) };
    });
    const last = reports.at(-1);
    return ok(rows.length > limit && last !== undefined ? { reports, next: last.id } : { reports });
  };
}

/** `get_feedback`: a report whole, with its answers. The read is recorded and logged first, so none is served that wasn't. */
export function getFeedback(deps: FeedbackReviewDeps): ReviewHandler {
  return async ({ params, now }) => {
    const id = String(params.report);
    const reviewer = String(params.reviewer);
    const kept = await deps.pool.query("INSERT INTO api.feedback_reads (report, reviewer, at) SELECT id, $2, $3 FROM api.feedback WHERE id = $1", [
      id,
      reviewer,
      now,
    ]);
    if (kept.rowCount === 0) {
      return refusal("report_not_found");
    }
    deps.log.event("feedback.read", { report: id, reviewer, at: now });
    const { rows } = await deps.pool.query(
      "SELECT f.id, f.kind, f.reason, f.reply, f.note, f.text, f.build, f.category, f.screenshot, f.at, f.handled_by, f.handled_at, u.email " +
        "FROM api.feedback f JOIN api.users u ON u.id = f.user_id WHERE f.id = $1",
      [id],
    );
    if (rows.length === 0) {
      return refusal("report_not_found");
    }
    const { email, screenshot, at, handled_by, handled_at, ...said } = reportRow.parse(rows[0]);
    const answers = await deps.pool.query("SELECT id, report, text, reviewer, outcome, at FROM api.feedback_answers WHERE report = $1 ORDER BY at, id", [id]);
    return ok({
      ...present({ ...said, screenshot: screenshot === null ? null : encodeBase64url(screenshot) }),
      at,
      ...handledOf({ handled_by, handled_at }),
      answerable: deps.email !== undefined && emailed(email, deps.reviewEmail) !== undefined,
      answers: answers.rows.map((row: unknown) => {
        const answer = answerRow.parse(row);
        return { id: answer.id, text: answer.text, reviewer: answer.reviewer, at: answer.at, outcome: outcomeOf(answer, now) };
      }),
    });
  };
}

/** `post_feedback_handled`: marks a report handled by the reviewer; one handled already keeps who did it first, and answers that. */
export function postFeedbackHandled(deps: FeedbackReviewDeps): ReviewHandler {
  return async ({ params, body, now }) => {
    const id = String(params.report);
    const { reviewer } = handledBody.parse(body);
    const marked = await deps.pool.query("UPDATE api.feedback SET handled_by = $2, handled_at = $3 WHERE id = $1 AND handled_at IS NULL", [id, reviewer, now]);
    if (marked.rowCount === 1) {
      deps.log.event("feedback.handled", { report: id, reviewer, at: now });
    }
    const { rows } = await deps.pool.query("SELECT handled_by, handled_at FROM api.feedback WHERE id = $1", [id]);
    return rows.length === 0 ? refusal("report_not_found") : ok({ id, ...handledOf(handledRow.parse(rows[0])) });
  };
}

/**
 * `post_feedback_answer`: the reviewer's words to the person by email, through the sender every email goes through. The answer is kept under the
 * form's id before the send, and the sender tries it once, so whatever happens after, the same form never sends a second email: it answers how the
 * first one ended. An answer that reaches nobody, the person having no address or the deployment no sender, is told and not kept.
 */
export function postFeedbackAnswer(deps: FeedbackReviewDeps): ReviewHandler {
  return async ({ params, body, now }) => {
    const report = String(params.report);
    const { id, text, reviewer } = answerBody.parse(body);
    const found = await deps.pool.query("SELECT f.at, u.email, u.lang FROM api.feedback f JOIN api.users u ON u.id = f.user_id WHERE f.id = $1", [report]);
    if (found.rows.length === 0) {
      return refusal("report_not_found");
    }
    const person = personRow.parse(found.rows[0]);
    const to = emailed(person.email, deps.reviewEmail);
    if (deps.email === undefined || to === undefined) {
      return ok({ id, at: now, outcome: deps.email === undefined ? "off" : "no_address" });
    }
    // The primary key is what holds two of the same form apart: the later insert waits for the first and then keeps nothing.
    const kept = await deps.pool.query(
      "INSERT INTO api.feedback_answers (id, report, text, reviewer, at) SELECT $1, id, $3, $4, $5 FROM api.feedback WHERE id = $2 ON CONFLICT (id) DO NOTHING",
      [id, report, text, reviewer, now],
    );
    if (kept.rowCount === 0) {
      return earlierAnswer(deps.pool, { id, report, text }, now);
    }
    const email = feedbackAnswerEmail(text, person.at, storedLanguage(person.lang));
    const outcome = await deps.email.send({ to, ...email, once: true }).catch(() => "unknown" as const);
    // The email has ended by now, so a write that fails is no failure of the answer: the reviewer hears how it ended, and later reads say `unknown`.
    const stored = await deps.pool.query("UPDATE api.feedback_answers SET outcome = $2 WHERE id = $1", [id, outcome]).then(
      () => undefined,
      () => false,
    );
    deps.log.event("feedback.answered", { report, reviewer, at: now, outcome, stored });
    return ok({ id, at: now, outcome });
  };
}

// What a form already sent answers: how its email ended, if it is the same answer to the same report; `id_reused` for any other.
async function earlierAnswer(pool: pg.Pool, sent: { readonly id: string; readonly report: string; readonly text: string }, now: number) {
  const { rows } = await pool.query("SELECT id, report, text, reviewer, outcome, at FROM api.feedback_answers WHERE id = $1", [sent.id]);
  if (rows.length === 0) {
    // Nothing was kept and nothing is there: the report went between the two reads.
    return refusal("report_not_found");
  }
  const kept = answerRow.parse(rows[0]);
  return kept.report === sent.report && kept.text === sent.text ? ok({ id: kept.id, at: kept.at, outcome: outcomeOf(kept, now) }) : refusal("id_reused");
}

function outcomeOf(answer: Pick<z.infer<typeof answerRow>, "outcome" | "at">, now: number): "sending" | "sent" | "refused" | "unknown" {
  return answer.outcome ?? (now - answer.at < SETTLED_BY_MS ? "sending" : "unknown");
}

/** The address an answer goes to: the person's, unless they have none or it is the review sign-in's. */
function emailed(address: string | null, reviewEmail: string | undefined): string | undefined {
  return address === null || address === reviewEmail ? undefined : address;
}
