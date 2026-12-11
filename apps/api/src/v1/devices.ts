// Device registrations (docs/specs/backend-api/v1.md, rules 24, 25 and 138): a device the bundle lists registers itself, with its request
// proof; any listed device may remove a registration, its push token with it (rule 105). The bundle says who the devices are. With them, the
// device list's content-free half: when each was last used and, for one that joined by a pairing, when and by which device, and the web logins.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { bindSession, LIVE_SESSION, revokeSessionsOf, WEB_SESSION_IDLE_MS } from "../auth/sessions.ts";
import type { Core } from "../core.ts";
import { queueNotice } from "../mail/outbox.ts";
import type { DevicePlatform } from "../mail/templates.ts";
import { ok, refusal } from "./answers.ts";
import { newestHead } from "./chain.ts";
import type { RouteHandler } from "./pipeline.ts";

type Queryable = Pick<pg.Pool, "query">;

const deviceRow = z.strictObject({ device: z.instanceof(Uint8Array), platform: z.string(), at: z.int(), core: z.int().nullable() });
const listedRow = z.strictObject({
  device: z.instanceof(Uint8Array),
  platform: z.string(),
  at: z.int(),
  seen: z.int().nullable(),
  added: z.int().nullable(),
  by_device: z.instanceof(Uint8Array).nullable(),
  core: z.int().nullable(),
});
const loginRow = z.strictObject({
  grant_id: z.instanceof(Uint8Array),
  by_device: z.instanceof(Uint8Array),
  at: z.int(),
  exp: z.int(),
  seen: z.int().nullable(),
  ended: z.int().nullable(),
  end_reason: z.string().nullable(),
  kind: z.enum(["web", "hands"]),
  lapsed: z.int().nullable(),
  lapsed_by_sign_out: z.boolean().nullable(),
});
const grantRow = z.strictObject({ grant_id: z.instanceof(Uint8Array) });
/** How long a login's record is kept after it ended (rule 138, provisional). */
export const LOGIN_KEEP_MS = 30 * 86_400_000;

/** The ids of the devices the newest head lists, as base64url; none before the genesis. */
export async function listedDevices(db: Pick<pg.Pool, "query">, core: Core, userId: string): Promise<ReadonlySet<string>> {
  const newest = await newestHead(db, userId);
  if (newest === undefined) {
    return new Set();
  }
  const decoded = core.decodeBundleHead(newest.head);
  if (!decoded.ok) {
    throw new Error("a stored head no longer decodes");
  }
  return new Set(decoded.devices.map((device) => encodeBase64url(device)));
}

/** The ids of the web entries the newest head lists, as base64url (crypto objects rule 246); none before the genesis. */
export async function webEntries(db: Pick<pg.Pool, "query">, core: Core, userId: string): Promise<ReadonlySet<string>> {
  const newest = await newestHead(db, userId);
  if (newest === undefined) {
    return new Set();
  }
  const decoded = core.decodeBundleHead(newest.head);
  if (!decoded.ok) {
    throw new Error("a stored head no longer decodes");
  }
  return new Set(decoded.web.map((entry) => encodeBase64url(entry.id)));
}

/** A registration's `core` member (rule 24, from 1.51): the version it last registered with, absent when it said none. */
function coreOf(version: number | null): { readonly core?: number } {
  return version === null ? {} : { core: version };
}

/**
 * `put_device` (rule 24): only a listed device, and only itself. Registering again replaces the platform and the core version (none when the
 * body leaves it out, never the one stored before: a device back on an older build says no more than that build verifies) and keeps when it
 * was first made.
 * The listing is read under the user's row lock, the one head changes take, so a head removing the device can't land between the check and
 * the registration.
 */
export function putDevice(pool: pg.Pool, core: Core): RouteHandler {
  return async ({ user, params, body, proof, session, now }) => {
    const device = String(params.device);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [user.id]);
      if (!(await listedDevices(client, core, user.id)).has(device)) {
        await client.query("ROLLBACK");
        return refusal("unknown_device");
      }
      if (proof === undefined || encodeBase64url(proof.device) !== device) {
        await client.query("ROLLBACK");
        return refusal("wrong_device");
      }
      // Rule 148: a web entry registers as the platform `web`. (The rule's other half, that no other entry does, isn't enforced: the web app signed
      // in with the recovery words is a full device that registers as `web` today, and refusing it would leave its registration out.)
      const { platform, core: version = null } = body as { readonly platform: DevicePlatform; readonly core?: number };
      if (platform !== "web" && (await webEntries(client, core, user.id)).has(device)) {
        await client.query("ROLLBACK");
        return refusal("wrong_device");
      }
      await noticeNewDevice(client, user.id, device, platform, now);
      const { rows } = await client.query(
        "INSERT INTO api.devices (user_id, device, platform, at, core) VALUES ($1, $2, $3, $4, $5) " +
          "ON CONFLICT (user_id, device) DO UPDATE SET platform = EXCLUDED.platform, core = EXCLUDED.core RETURNING device, platform, at, core",
        [user.id, decodeBase64url(device), platform, now, version],
      );
      if (session !== undefined) {
        await bindSession(client, session.id, proof.device);
      }
      await client.query("COMMIT");
      const row = deviceRow.parse(rows[0]);
      return ok({ device: encodeBase64url(row.device), platform: row.platform, at: row.at, ...coreOf(row.core) });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
}

/**
 * Rule 212: a device registering for the first time, on an account that already has another registration, is told by email once the request
 * commits. The first device of an account is the welcome's (rule 211), and registering again changes nothing anyone needs to hear of.
 */
async function noticeNewDevice(client: pg.PoolClient, userId: string, device: string, platform: DevicePlatform, now: number): Promise<void> {
  const { rows } = await client.query("SELECT device FROM api.devices WHERE user_id = $1", [userId]);
  const held = rows.map((registered: { readonly device: Uint8Array }) => encodeBase64url(registered.device));
  if (held.length > 0 && !held.includes(device)) {
    await queueNotice(client, userId, { kind: "device", platform }, now);
  }
}

/**
 * `get_devices` (rules 25 and 138): every registration, with whether the newest head lists its device, its last use and how it joined; and the
 * web logins, an ended one for 30 days. A login whose grant's time is up ended then, as `expired`. A device's `core` is the version it last
 * registered with, and only says what it reported about itself (rule 24).
 */
export function getDevices(pool: pg.Pool, core: Core): RouteHandler {
  return async ({ user, now }) => {
    const listed = await listedDevices(pool, core, user.id);
    const { rows } = await pool.query(
      "SELECT d.device, d.platform, d.at, d.seen, j.added, j.by_device, d.core FROM api.devices d " +
        "LEFT JOIN api.joins j ON j.user_id = d.user_id AND j.device = d.device WHERE d.user_id = $1 ORDER BY d.device",
      [user.id],
    );
    const devices = rows.map((row: unknown) => {
      const parsed = listedRow.parse(row);
      const device = encodeBase64url(parsed.device);
      const joined = parsed.added === null || parsed.by_device === null ? {} : { added: parsed.added, by: encodeBase64url(parsed.by_device) };
      const seen = parsed.seen === null ? {} : { seen: parsed.seen };
      return { device, platform: parsed.platform, at: parsed.at, listed: listed.has(device), ...seen, ...joined, ...coreOf(parsed.core) };
    });
    const logins = await pool.query(
      // A login whose browser has signed in, and has no live session left, is over however its session ended (a sign-out, a retired
      // device, idle for a month, a purge): the cancel and sign-out paths mark `ended`, and this covers the paths that only revoke the session.
      "SELECT l.grant_id, l.by_device, l.at, l.exp, l.seen, l.ended, l.end_reason, l.kind, " +
        "CASE WHEN l.ended IS NULL AND l.seen IS NOT NULL AND l.exp > $2 AND t.live IS NOT TRUE THEN least(coalesce(t.last_end, l.seen), $2) END AS lapsed, " +
        "t.signed_out AS lapsed_by_sign_out FROM api.logins l LEFT JOIN LATERAL (" +
        `SELECT bool_or(${LIVE_SESSION}) AS live, max(coalesce(s.revoked, CASE WHEN l.kind = 'web' THEN least(s.expires, s.used + ${WEB_SESSION_IDLE_MS}) ELSE s.expires END)) AS last_end, bool_or(s.revoked IS NOT NULL) AS signed_out ` +
        "FROM api.sessions s WHERE s.user_id = l.user_id AND s.grant_id = l.grant_id) t ON true " +
        "WHERE l.user_id = $1 AND coalesce(l.ended, l.exp) > $3 ORDER BY l.at, l.grant_id",
      [user.id, now, now - LOGIN_KEEP_MS],
    );
    return ok({ devices, logins: logins.rows.map((row: unknown) => loginAnswer(loginRow.parse(row), now)) });
  };
}

function loginAnswer(row: z.infer<typeof loginRow>, now: number) {
  const lapsed = row.lapsed === null ? {} : { ended: row.lapsed, end: row.lapsed_by_sign_out === true ? "signed-out" : "expired" };
  const expired = row.exp <= now ? { ended: row.exp, end: "expired" } : lapsed;
  return {
    grant: encodeBase64url(row.grant_id),
    ...(row.kind === "web" ? {} : { kind: row.kind }),
    by: encodeBase64url(row.by_device),
    at: row.at,
    exp: row.exp,
    ...(row.seen === null ? {} : { seen: row.seen }),
    ...(row.ended === null || row.end_reason === null ? expired : { ended: row.ended, end: row.end_reason }),
  };
}

/**
 * Rule 140, when a stored head no longer lists devices an earlier one did: each one's registration and push token go, its sessions end, and
 * so do the companion sessions of the grants it signed, whose logins end as `removed`. Run in the transaction that stores the head.
 */
export async function removeDevices(db: Queryable, userId: string, removed: readonly Uint8Array[], now: number): Promise<void> {
  for (const device of removed) {
    await db.query("DELETE FROM api.devices WHERE user_id = $1 AND device = $2", [userId, device]);
    await db.query("DELETE FROM api.joins WHERE user_id = $1 AND device = $2", [userId, device]);
    await revokeSessionsOf(db, userId, { device }, now);
    const { rows } = await db.query(
      "UPDATE api.logins SET ended = $3, end_reason = 'removed' WHERE user_id = $1 AND by_device = $2 AND ended IS NULL AND exp > $3 RETURNING grant_id",
      [userId, device, now],
    );
    for (const row of rows) {
      await revokeSessionsOf(db, userId, { grant: grantRow.parse(row).grant_id }, now);
    }
  }
}

/** Rule 140 for a cancel naming a grant: its companion session ends, and its login ends as `cancelled`. Its deposit goes with the cancel. */
export async function endGrant(db: Queryable, userId: string, grant: Uint8Array, now: number): Promise<void> {
  await revokeSessionsOf(db, userId, { grant }, now);
  await db.query("UPDATE api.logins SET ended = $3, end_reason = 'cancelled' WHERE user_id = $1 AND grant_id = $2 AND ended IS NULL AND exp > $3", [
    userId,
    grant,
    now,
  ]);
}

/** Forgets the logins that ended more than 30 days ago (rule 138), and answers how many went. */
export async function sweepLogins(db: Queryable, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.logins WHERE coalesce(ended, exp) <= $1", [now - LOGIN_KEEP_MS]);
  return rowCount ?? 0;
}

/** `delete_device` (rule 25): removes the registration if there is one, whichever listed device asks. The bundle stays as it is. */
export function deleteDevice(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    await pool.query("DELETE FROM api.devices WHERE user_id = $1 AND device = $2", [user.id, decodeBase64url(String(params.device))]);
    return ok({});
  };
}

/** Records the device a pairing's approval named: when, and by which device, for its registration to come (rules 136 and 138). */
export async function recordJoin(db: Queryable, userId: string, join: { readonly device: Uint8Array; readonly by: Uint8Array; readonly at: number }) {
  await db.query(
    "INSERT INTO api.joins (user_id, device, added, by_device) VALUES ($1, $2, $3, $4) " +
      "ON CONFLICT (user_id, device) DO UPDATE SET added = EXCLUDED.added, by_device = EXCLUDED.by_device",
    [userId, join.device, join.at, join.by],
  );
}

/** A registration's last use, to the hour: an app request of a session it came with arrived (rule 138). */
export async function deviceSeen(db: Queryable, userId: string, device: Uint8Array, hour: number): Promise<void> {
  await db.query("UPDATE api.devices SET seen = $3 WHERE user_id = $1 AND device = $2 AND (seen IS NULL OR seen < $3)", [userId, device, hour]);
}
