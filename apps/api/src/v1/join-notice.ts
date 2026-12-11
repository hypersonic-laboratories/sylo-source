// The join notice (docs/specs/backend-api/v1.md, rules 154 to 156): a device signed in to an account that doesn't list it yet asks the
// person's listed devices to look, and each of their push tokens is sent a fixed alert that names no pairing, label or place. Asks are
// counted per account and per session over ten minutes and a day, kept a day with their user, session and time alone. The desktop app, which
// has no push token, reads the newest ask's time instead. Nothing here logs a user, a session, a device or a token.
import { JOIN_NOTICE_LIMITS, JOIN_NOTICE_MS } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { ok, refusal } from "./answers.ts";
import { listedDevices } from "./devices.ts";
import type { RouteHandler } from "./pipeline.ts";
import { type Notifier, notifyDevices } from "./push.ts";
import { asUser } from "./transaction.ts";

/** Rule 155's limits, which a test may lower or raise. */
export type JoinNoticeLimits = typeof JOIN_NOTICE_LIMITS;

const askRow = z.strictObject({ session: z.instanceof(Uint8Array), at: z.int() });

/** The asks of the last day, newest first, of the account and of one session: what rule 155 counts. */
interface Asks {
  readonly account: readonly number[];
  readonly device: readonly number[];
}

/**
 * How many seconds until one more ask stays within every limit (what `Retry-After` says), or undefined when it does now. For a limit of `n`
 * in `window`, the ask that would be its `n + 1`th is let through once the `n`th newest has left the window.
 */
export function joinNoticeWait(asks: Asks, now: number, limits: JoinNoticeLimits = JOIN_NOTICE_LIMITS): number | undefined {
  const waits = [
    waitFor(asks.account, limits.account.window, limits.windowMs, now),
    waitFor(asks.account, limits.account.day, limits.dayMs, now),
    waitFor(asks.device, limits.device.window, limits.windowMs, now),
    waitFor(asks.device, limits.device.day, limits.dayMs, now),
  ].filter((wait): wait is number => wait !== undefined);
  return waits.length === 0 ? undefined : Math.max(1, Math.ceil(Math.max(...waits) / 1000));
}

function waitFor(newestFirst: readonly number[], limit: number, window: number, now: number): number | undefined {
  const inWindow = newestFirst.filter((at) => at > now - window);
  const oldestCounted = inWindow[limit - 1];
  return inWindow.length < limit || oldestCounted === undefined ? undefined : oldestCounted + window - now;
}

/**
 * `post_join_notice` (rule 154): refused from a session that came with a listed device, or past the limits; otherwise recorded, in the
 * transaction holding the user's row so asks sent at once can't pass a limit together, and a `join` notification sent to every listed
 * device's token once the record has committed.
 */
export function postJoinNotice(deps: {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly notifier: Notifier;
  readonly limits?: JoinNoticeLimits;
}): RouteHandler {
  const limits = deps.limits ?? JOIN_NOTICE_LIMITS;
  return async ({ user, session, now }) => {
    if (session === undefined) {
      // An app request always comes with its session; anything else here is a route wired to the wrong caller.
      throw new Error("a join notice without a session");
    }
    let waited: number | undefined;
    const answer = await asUser(deps.pool, user.id, async (client) => {
      // A session a listed device registered with, or one a pairing gave for a device the head now lists, is a device that approves.
      if (session.device !== null && (await listedDevices(client, deps.core, user.id)).has(encodeBase64url(session.device))) {
        return refusal("wrong_device");
      }
      const { rows } = await client.query("SELECT session, at FROM api.join_notices WHERE user_id = $1 AND at > $2 ORDER BY at DESC", [
        user.id,
        now - limits.dayMs,
      ]);
      const asks = rows.map((row: unknown) => askRow.parse(row));
      const mine = asks.filter((ask) => Buffer.from(ask.session).equals(Buffer.from(session.id)));
      waited = joinNoticeWait({ account: asks.map((ask) => ask.at), device: mine.map((ask) => ask.at) }, now, limits);
      if (waited !== undefined) {
        return refusal("rate_limited");
      }
      await client.query("INSERT INTO api.join_notices (user_id, session, at) VALUES ($1, $2, $3)", [user.id, session.id, now]);
      return ok({});
    });
    if (answer.status !== 200) {
      return waited === undefined ? answer : { ...answer, headers: { "retry-after": String(waited) } };
    }
    const sent = await notifyDevices(deps.notifier, user.id, "join");
    return ok(sent);
  };
}

/**
 * `get_join_notice` (rule 154): the newest ask's time while it is under 5 minutes old, and `{}` otherwise. An ask this device's own session made is
 * not one for it to answer, and an ask an approval answered is left out (pairings.ts). It reads nothing of the person's.
 */
export function getJoinNotice(pool: pg.Pool): RouteHandler {
  return async ({ user, session, now }) => {
    const { rows } = await pool.query(
      "SELECT max(at)::bigint AS at FROM api.join_notices WHERE user_id = $1 AND at > $2 AND answered IS NULL AND session IS DISTINCT FROM $3",
      [user.id, now - JOIN_NOTICE_MS, session?.id ?? null],
    );
    const at: unknown = rows[0]?.at;
    return ok(at === null || at === undefined ? {} : { at: Number(at) });
  };
}

/** Deletes the asks kept a day (rule 155), and answers how many went. */
export function sweepJoinNotices(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.join_notices WHERE ctid IN (SELECT ctid FROM api.join_notices WHERE at <= $1 LIMIT $2)",
    now - JOIN_NOTICE_LIMITS.dayMs,
  );
}
