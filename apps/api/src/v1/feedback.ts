// Reports to the team (docs/specs/backend-api/v1.md, rules 113 to 116): a reply of your Sylo's that the person reports, with its text, an
// issue with the app, with its build, or from 1.50 a person (rule 179, in person-reports.ts). Stored as sent, 20 a user each UTC day, kept 90
// days. The team hears that one came, never what it says, and no log line holds a word of it.
import { randomBytes } from "node:crypto";
import type { postFeedbackBodySchema } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import type * as z from "zod";
import type { EmailMessage, EmailSender } from "../auth/email.ts";
import { type Deployment, isLenient } from "../config.ts";
import type { Core } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import type { Logger } from "../log.ts";
import { otherEmail } from "../mail/templates.ts";
import { ok, refusal } from "./answers.ts";
import { chatBytes, markMessages, namedMessages, storeChatEvidence } from "./chat-evidence.ts";
import { markItems, namedItems, storeEvidence } from "./evidence.ts";
import { type EntryEvidence, type PersonReportBody, storePersonReport } from "./person-reports.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

const DAY_MS = 86_400_000;
/** How long a report is kept from when it came (rule 115). */
export const FEEDBACK_KEEP_MS = 90 * DAY_MS;

type FeedbackBody = z.output<typeof postFeedbackBodySchema>;
type Reason = Extract<FeedbackBody, { readonly kind: "reply" | "person" }>["reason"];

/**
 * What the team hears of a report (rule 116): its kind, a reply's or a person report's reason, a person report's target, and when it came.
 * Nothing it says, and nothing that names whose, or whom.
 */
export interface FeedbackNotice {
  readonly kind: FeedbackBody["kind"];
  readonly reason: Reason | undefined;
  readonly target?: PersonReportBody["target"] | undefined;
  readonly at: number;
}

/** Tells the team a report came, without waiting: a report is stored and answered whether or not the team hears of it. */
export type NoticeSender = (notice: FeedbackNotice) => void;

export interface FeedbackDeps {
  readonly pool: pg.Pool;
  /** Decodes and checks a person report's evidence (rule 208); it holds no key. */
  readonly core: Core;
  readonly log: Logger;
  /** How the team hears of each report beside the log line; none, and the log line alone says one came. */
  readonly notice: NoticeSender | undefined;
  /** How many reports a user sends in a UTC day before `rate_limited`: the spec's 20, unless a test runs many. */
  readonly perDay: number;
  /** Where the backend runs: a chat's messages are taken only where chats are open (change `chats`, rule 240). */
  readonly deployment: Deployment;
}

/**
 * `post_feedback` (rule 113): the day's count and the insert in the transaction holding the user's row, so reports sent at once can't pass
 * the count together. The notice and the log line follow only a stored report.
 */
export function postFeedback(deps: FeedbackDeps): RouteHandler {
  return async (context) => {
    const body = context.body as FeedbackBody;
    if (body.kind === "person") {
      return postPersonReport(deps, context, body);
    }
    const at = context.now;
    const id = encodeBase64url(randomBytes(16));
    const answer = await asUser(deps.pool, context.user.id, async (client) => {
      if ((await sentToday(client, context.user.id, at)) >= deps.perDay) {
        return refusal("rate_limited");
      }
      await client.query(
        "INSERT INTO api.feedback (id, user_id, kind, reason, reply, note, text, build, category, screenshot, at) " +
          "VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)",
        [id, context.user.id, body.kind, ...columnsOf(body), at],
      );
      return ok({ id, at });
    });
    if (answer.status === 200) {
      const reason = body.kind === "reply" ? body.reason : undefined;
      deps.log.event("feedback.received", {
        kind: body.kind,
        reason,
        note: body.kind === "reply" && body.note !== undefined,
        screenshot: body.kind === "issue" && body.screenshot !== undefined,
      });
      deps.notice?.({ kind: body.kind, reason, at });
    }
    return answer;
  };
}

/**
 * A person report (rule 179): the user's own account is `own_account`; evidence holding anything that isn't a peer item between the two
 * accounts is `evidence_invalid` (rule 208), and so is a chat's that isn't of their direct chat (rule 240), which needs nothing stored; then the day's 20 (`rate_limited`), which it counts toward like any
 * report; then it folds into the user's open report about the account, or starts one, with each item's check made then. The notice and the
 * log line follow only a stored entry, and name the target and the reason alone: never the reporter, the account or the note, and nothing
 * of the evidence, not even that there was any.
 */
async function postPersonReport(deps: FeedbackDeps, context: Parameters<RouteHandler>[0], body: PersonReportBody) {
  const { user, now } = context;
  const reporter = user.account;
  if (reporter === null) {
    throw new Error("a person report reached its route with no account, which rule 10's step 10 refuses");
  }
  if (Buffer.from(reporter).equals(Buffer.from(body.account))) {
    return refusal("own_account");
  }
  const items = body.evidence === undefined ? undefined : namedItems(deps.core, reporter, body.account, body.evidence);
  // no chat is open on a deployment held as production is, a standalone one too (rule 236): nothing of one is taken there, as no card is
  const messages = body.chat === undefined || !isLenient(deps.deployment) ? undefined : namedMessages(deps.core, reporter, body.account, body.chat);
  if ((body.evidence !== undefined && items === undefined) || (body.chat !== undefined && messages === undefined)) {
    return refusal("evidence_invalid");
  }
  let kept = false;
  const answer = await asUser(deps.pool, user.id, async (client) => {
    if ((await sentToday(client, user.id, now)) >= deps.perDay) {
      return refusal("rate_limited");
    }
    const stored = await storePersonReport(client, user.id, body, now, evidenceOf(client, { deps, user: user.id, body, now }, items, messages));
    kept = stored.kept;
    return ok({ id: stored.id, at: now, ...(stored.evidence === undefined ? {} : { evidence: stored.evidence }) });
  });
  if (answer.status === 200 && kept) {
    deps.log.event("feedback.received", { kind: "person", target: body.target, reason: body.reason, note: body.note !== undefined });
    deps.notice?.({ kind: "person", reason: body.reason, target: body.target, at: now });
  }
  return answer;
}

/** What an entry's evidence takes and how it is marked and stored: rule 208's items, or rule 240's chat messages; none for an entry without. */
function evidenceOf(
  client: Pick<pg.PoolClient, "query">,
  entry: { readonly deps: FeedbackDeps; readonly user: string; readonly body: PersonReportBody; readonly now: number },
  items: ReturnType<typeof namedItems>,
  messages: ReturnType<typeof namedMessages>,
): EntryEvidence | undefined {
  const { deps, user, body, now } = entry;
  if (items !== undefined) {
    return {
      bytes: items.reduce((sum, each) => sum + each.item.length, 0),
      store: async (report) => storeEvidence(client, report, user, await markItems(client, deps.core, user, body.account, items, now)),
    };
  }
  if (messages !== undefined && body.chat !== undefined) {
    const chat = body.chat.name;
    return {
      bytes: chatBytes(messages),
      store: async (report) =>
        storeChatEvidence(
          client,
          { report, userId: user, chat },
          await markMessages(client, deps.core, { reporter: user, reported: body.account }, messages, now),
        ),
    };
  }
  return undefined;
}

/** How many reports the user sent this UTC day (rule 113): to the team, and each person report's entries, those past a report's 50 among them. */
async function sentToday(client: Pick<pg.PoolClient, "query">, userId: string, at: number): Promise<number> {
  const since = at - (at % DAY_MS);
  const { rows } = await client.query(
    "SELECT (SELECT count(*) FROM api.feedback WHERE user_id = $1 AND at >= $2) + " +
      "(SELECT count(*) FROM api.person_report_entries WHERE user_id = $1 AND at >= $2) AS sent",
    [userId, since],
  );
  return Number(rows[0]?.sent ?? 0);
}

/** A report's own columns, in the table's order from `reason` to `screenshot`: its kind's members, and null for the other kind's. */
function columnsOf(body: Exclude<FeedbackBody, { readonly kind: "person" }>): readonly (string | Uint8Array | null)[] {
  if (body.kind === "reply") {
    return [body.reason, body.reply, body.note ?? null, null, null, null, null];
  }
  return [null, null, null, body.text, JSON.stringify(body.build), body.category ?? null, body.screenshot ?? null];
}

/** Deletes the reports kept past 90 days (rule 115), and answers how many went. */
export function sweepFeedback(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.feedback WHERE ctid IN (SELECT ctid FROM api.feedback WHERE at < $1 LIMIT $2)", now - FEEDBACK_KEEP_MS);
}

/**
 * The team's notice by email, through the sender sign-in codes go through, to the addresses the deployment names: one message to them all, so
 * one outcome is logged for it. Where the deployment has a review page, the notice links to the list the report is on there.
 */
export function emailNotice(sender: EmailSender, to: readonly string[], log: Logger, reviewPage?: string): NoticeSender {
  // One address goes as the string sign-in codes are sent to; several as the list the API takes.
  const recipients = to.length === 1 ? String(to[0]) : to;
  return (notice) => {
    sender.send({ to: recipients, ...noticeEmail(notice, reviewPage) }).then(
      (outcome) => log.event("feedback.notice", { kind: notice.kind, outcome }),
      () => log.event("feedback.notice", { kind: notice.kind, outcome: "unknown" }),
    );
  };
}

/**
 * The notice's words: what kind of report came, a reply's reason, and when, in UTC; and where the deployment has a review page, the link to the
 * list the report is on there, which names no report (rule 116). Never a word of the report, nor whose it is.
 */
export function noticeEmail(notice: FeedbackNotice, reviewPage?: string): Pick<EmailMessage, "subject" | "text" | "html" | "attachments"> {
  const { what, subject } = noticeWords(notice);
  const when = `${new Date(notice.at).toISOString().slice(0, 19).replace("T", " ")} UTC`;
  // The page's address comes from the deployment's config, an origin; the layout checks it and escapes it as it does any link.
  const button = reviewPage === undefined ? undefined : reviewButton(notice.kind, reviewPage);
  // The team's own email, on the layout every email uses (the generic one, ../mail/EMAILS.md), in English.
  return otherEmail({
    language: "en",
    subject,
    preview: `Came in at ${when}.`,
    heading: what,
    paragraphs: [`It came in at ${when}.`],
    ...(button === undefined ? { note: "Read it where the backend keeps reports: docs/ops/feedback.md in the repository says how." } : { button }),
    reason: "You got this because this address gets the team's report notices.",
  });
}

// The list a report is on: a person report's is the page's queue, and a report to the team is on the other one (rule 241).
function reviewButton(kind: FeedbackNotice["kind"], reviewPage: string): { readonly label: string; readonly url: string } {
  return kind === "person"
    ? { label: "Open the review queue", url: reviewPage }
    : { label: "Open the reports to the team", url: new URL("/feedback", reviewPage).href };
}

// What kind of report came, in the notice's words: a person report says what it is about (its target) and why, and nothing of whom.
function noticeWords(notice: FeedbackNotice): { readonly what: string; readonly subject: string } {
  const reason = notice.reason ?? "other";
  if (notice.kind === "person") {
    const about = (notice.target ?? "person").replace("_", " ");
    return { what: `A report about a person (${about}) for ${reason.replace("_", " ")}`, subject: `Sylo report: a person, ${reason}` };
  }
  if (notice.kind === "reply") {
    return { what: `A reply reported as ${reason}`, subject: `Sylo report: a reply, ${reason}` };
  }
  return { what: "An issue with the app", subject: "Sylo report: an issue" };
}
