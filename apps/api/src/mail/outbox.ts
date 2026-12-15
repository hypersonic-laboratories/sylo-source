// The emails no request waits on (rules 211 to 214): notices queued in the transaction that decides them and sent by the minute's sweep, and the
// one reminder the hourly sweep sends someone who signed in but never started their account. Logs hold the user, the kind and how the send
// ended; never an address, a key or a link.

import { createHash, randomBytes } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { EmailSender } from "../auth/email.ts";
import type { Environment } from "../config.ts";
import type { Logger } from "../log.ts";
import { storedLanguage } from "./language.ts";
import type { RenderedEmail } from "./layout.ts";
import { type DevicePlatform, deviceEmail, nudgeEmail, recoveryEmail, welcomeEmail } from "./templates.ts";

type Queryable = Pick<pg.Pool, "query">;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A notice the outbox holds: the welcome (rule 211), a new device's (rule 212) or new recovery words' (rule 212). */
export type Notice = { readonly kind: "welcome" } | { readonly kind: "device"; readonly platform: DevicePlatform } | { readonly kind: "recovery" };

/** Queues a notice in the caller's transaction, so it goes only if what it tells of commits. `at` is when that happened. */
export async function queueNotice(db: Queryable, userId: string, notice: Notice, at: number): Promise<void> {
  await db.query("INSERT INTO api.mail_outbox (user_id, kind, platform, at) VALUES ($1, $2, $3, $4)", [
    userId,
    notice.kind,
    notice.kind === "device" ? notice.platform : null,
    at,
  ]);
}

export interface MailDeps {
  readonly pool: pg.Pool;
  /** The sender sign-in codes go through; none, and queued notices are dropped and no reminder goes. */
  readonly email: EmailSender | undefined;
  readonly log: Logger;
  /** The backend's own origin, which a reminder's stop link points at; none, and no reminder goes, as it couldn't be stopped. */
  readonly origin: string | undefined;
  /** The review sign-in's address, which gets no reminder and no notice (its code is fixed and goes in no email). */
  readonly reviewEmail: string | undefined;
  /** The environment the backend checks under, whose download page the welcome and the reminder link to (rule 211). */
  readonly environment: Environment;
}

/** Notices one pass sends at most; the rest wait a minute. */
export const NOTICE_BATCH = 50;
/** A notice older than this when the sweep reaches it (the sender was down, say) is dropped: news of a device a day late helps nobody. */
export const NOTICE_STALE_MS = DAY_MS;

const takenRow = z.strictObject({
  user_id: z.string(),
  kind: z.enum(["welcome", "device", "recovery"]),
  platform: z.enum(["ios", "android", "windows", "macos", "linux", "web", "terminal"]).nullable(),
  at: z.coerce.number().int(),
  email: z.string().nullable(),
  lang: z.string().nullable(),
});

/**
 * Sends the queued notices, oldest first, up to `NOTICE_BATCH`. Each row is deleted before its email is sent, so a notice goes once at most:
 * one whose send fails or never answers is not tried again, as rule 126's emails aren't. Two replicas' passes take different rows.
 */
export async function sendNotices(deps: MailDeps, now: number): Promise<number> {
  const { rows } = await deps.pool.query(
    "WITH taken AS (DELETE FROM api.mail_outbox WHERE id IN (SELECT id FROM api.mail_outbox ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED) " +
      "RETURNING id, user_id, kind, platform, at) " +
      "SELECT t.user_id, t.kind, t.platform, t.at, u.email, u.lang FROM taken t JOIN api.users u ON u.id = t.user_id ORDER BY t.id",
    [NOTICE_BATCH],
  );
  let sent = 0;
  for (const row of rows.map((value: unknown) => takenRow.parse(value))) {
    const outcome = await sendNotice(deps, row, now);
    deps.log.event("mail.notice", { user: row.user_id, kind: row.kind, outcome });
    sent += outcome === "sent" ? 1 : 0;
  }
  return sent;
}

async function sendNotice(deps: MailDeps, row: z.infer<typeof takenRow>, now: number): Promise<string> {
  // The review address gets no email at all: its code is fixed, and its mailbox is the store reviewers', not a person's.
  if (row.email === null || row.email === deps.reviewEmail) {
    return "no_address";
  }
  if (deps.email === undefined) {
    return "off";
  }
  if (row.at < now - NOTICE_STALE_MS) {
    return "stale";
  }
  return deps.email.send({ to: row.email, ...noticeWords(row, deps.environment) }).catch(() => "unknown" as const);
}

// What a queued notice says, in the user's stored language.
function noticeWords(row: z.infer<typeof takenRow>, environment: Environment): RenderedEmail {
  const language = storedLanguage(row.lang);
  if (row.kind === "welcome") {
    return welcomeEmail(environment, language);
  }
  if (row.kind === "recovery") {
    return recoveryEmail(row.at, language);
  }
  return deviceEmail(row.platform ?? "web", row.at, language);
}

// ── the reminder (rules 213 and 214) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** How long after signing in, with no account started, the reminder goes. */
export const NUDGE_AFTER_MS = 2 * DAY_MS;
/** And no later than this after signing in: someone who signed in weeks before the reminder existed isn't written to out of the blue. */
export const NUDGE_UNTIL_MS = 14 * DAY_MS;
/** Reminders one pass sends at most; the rest wait an hour. */
export const NUDGE_BATCH = 100;

/** Where a reminder's stop link points, under the backend's origin (rule 214). */
export const STOP_PATH = "/mail/stop";

const nudgedRow = z.strictObject({ email: z.string(), lang: z.string().nullable() });

/** A stop key's hash: the link carries the 32 random bytes, the backend keeps only this. */
export function stopKeyHash(key: Uint8Array): Buffer {
  return createHash("sha256").update(key).digest();
}

/**
 * Sends the reminder to each user who signed in with an address between `NUDGE_UNTIL_MS` and `NUDGE_AFTER_MS` ago and has started no account,
 * was never reminded, never asked not to be, and has no deletion; never the review address. Each is marked reminded, with a fresh stop key,
 * before the send, so a reminder goes once at most. None goes where there is no sender or no origin for the stop link.
 */
export async function sendNudges(deps: MailDeps, now: number): Promise<number> {
  const { email, origin } = deps;
  if (email === undefined || origin === undefined) {
    return 0;
  }
  const { rows } = await deps.pool.query(
    "SELECT id FROM api.users u WHERE email IS NOT NULL AND account IS NULL AND nudged IS NULL AND mail_stop IS NULL " +
      "AND created <= $1 AND created > $2 AND email IS DISTINCT FROM $3 AND NOT EXISTS (SELECT 1 FROM api.deletions d WHERE d.user_id = u.id) " +
      "ORDER BY created LIMIT $4",
    [now - NUDGE_AFTER_MS, now - NUDGE_UNTIL_MS, deps.reviewEmail ?? null, NUDGE_BATCH],
  );
  let sent = 0;
  for (const { id } of rows.map((value: unknown) => z.strictObject({ id: z.string() }).parse(value))) {
    const key = randomBytes(32);
    const marked = await markNudged(deps.pool, id, stopKeyHash(key), now);
    if (marked === undefined) {
      continue;
    }
    const stopUrl = `${origin}${STOP_PATH}?k=${encodeBase64url(key)}`;
    const words = nudgeEmail(stopUrl, deps.environment, storedLanguage(marked.lang));
    // RFC 8058's one-click stop: a mail app that shows its own Unsubscribe button posts to the same link, which takes it as the page's button does.
    const headers = { "List-Unsubscribe": `<${stopUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } as const;
    const outcome = await email.send({ to: marked.email, ...words, headers }).catch(() => "unknown" as const);
    deps.log.event("mail.nudge", { user: id, outcome });
    sent += outcome === "sent" ? 1 : 0;
  }
  return sent;
}

// Marks the user reminded and keeps the stop key's hash, in one transaction, if they still qualify; undefined if another pass or a change got there first.
async function markNudged(pool: pg.Pool, userId: string, keyHash: Buffer, now: number): Promise<z.infer<typeof nudgedRow> | undefined> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "UPDATE api.users SET nudged = $2 WHERE id = $1 AND nudged IS NULL AND account IS NULL AND mail_stop IS NULL AND email IS NOT NULL RETURNING email, lang",
      [userId, now],
    );
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return undefined;
    }
    await client.query(
      "INSERT INTO api.mail_keys (key_hash, user_id, made) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, made = EXCLUDED.made",
      [keyHash, userId, now],
    );
    await client.query("COMMIT");
    return nudgedRow.parse(rows[0]);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Records that the holder of a stop key wants no more reminders: true if the key was a user's (whether or not they had already asked). */
export async function stopReminders(db: Queryable, key: Uint8Array, now: number): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE api.users u SET mail_stop = coalesce(u.mail_stop, $2) FROM api.mail_keys k WHERE k.key_hash = $1 AND k.user_id = u.id",
    [stopKeyHash(key), now],
  );
  return rowCount === 1;
}
