import { randomBytes } from "node:crypto";
import type pg from "pg";
import * as z from "zod";
import { deleteInBatches } from "../db/sweep.ts";
import type { NoteActive } from "../edition.ts";
import { secretHash, type User } from "./users.ts";

type Queryable = Pick<pg.Pool, "query">;

const DAY_MS = 24 * 3_600_000;
const HOUR_MS = 3_600_000;
/** A session ends this long after its last renewal (or its sign-in): each renewal moves its end. */
export const SESSION_IDLE_MS = 30 * DAY_MS;
/** A web session (a web device's, or a browser's companion session) unused this long is over: a browser that dropped its sign-in without telling the backend. */
export const WEB_SESSION_IDLE_MS = 7 * DAY_MS;
/** And never later than this long after its sign-in, however often it is renewed. */
export const SESSION_MAX_MS = 365 * DAY_MS;

/** How a session began: a sign-in (dev or email), or a pairing that gave a new device or a browser its session (rule 133). */
export type SignInMethod = "dev" | "email" | "pairing";

/** A live session: its id, which session tokens name, its user, how it began, the identity it may start an account with, and when it ends. */
export interface Session {
  readonly id: Uint8Array;
  readonly user: User;
  readonly method: SignInMethod;
  /** The identity public key a genesis posted under this session must name; null when the device signing in gave none. */
  readonly identity: Uint8Array | null;
  readonly expires: number;
  /** The device whose registration it came with, which ends it when the device is removed (rule 140); null until one registers with it. */
  readonly device: Uint8Array | null;
  /** A companion session's grant (rule 134); null for any other session. */
  readonly grant: Uint8Array | null;
  /** A web device's session (rule 148): held to its allow-list from the claim, and carrying the `vault` claim in its tokens. */
  readonly web: boolean;
}

/** How a session begins: whose, by which sign-in, and the identity public key the device signing in gave, if any. */
export interface SessionStart {
  readonly user: User;
  readonly method: SignInMethod;
  readonly identity: Uint8Array | null;
  /** The device a pairing gave it to, known before its registration (rule 136). */
  readonly device?: Uint8Array | null;
  /**
   * A companion session's grant and when the grant ends, which the session never outlives (rule 134). `untilEnd` is a hands login's (rule 143): its
   * session lives to the grant's end, however long it is left unused, where a web login's ends after 30 days unused and a year after its start.
   */
  readonly grant?: { readonly id: Uint8Array; readonly exp: number; readonly untilEnd?: boolean };
  /** The session's secret, when the caller made it; a fresh random one otherwise. */
  readonly secret?: Uint8Array;
  /** A web device's session (rule 148). */
  readonly web?: boolean;
  /** When the session ends at the latest, if sooner than its sign-in's limits: a web device's cap (rule 148). It only ever lowers the end. */
  readonly ends?: number;
}

const sessionRow = z.strictObject({
  id: z.instanceof(Uint8Array),
  user_id: z.string(),
  account: z.instanceof(Uint8Array).nullable(),
  method: z.enum(["dev", "email", "pairing"]),
  identity: z.instanceof(Uint8Array).nullable(),
  expires: z.int(),
  device: z.instanceof(Uint8Array).nullable(),
  grant_id: z.instanceof(Uint8Array).nullable(),
  web: z.boolean(),
});
const COLUMNS = "s.id, s.user_id, u.account, s.method, s.identity, s.expires, s.device, s.grant_id, s.web";

function toSession(row: unknown): Session {
  const parsed = sessionRow.parse(row);
  const user = { id: parsed.user_id, account: parsed.account };
  const { id, method, identity, expires, device } = parsed;
  return { id, user, method, identity, expires, device, grant: parsed.grant_id, web: parsed.web };
}

/** A time rounded down to the hour: how the device list keeps a last use (rule 138). */
export function toHour(time: number): number {
  return time - (time % HOUR_MS);
}

/**
 * A new session for a user: the secret goes to the device and nowhere else; the backend keeps its hash. A companion session ends when its
 * grant does, at the latest; a hands login's, only then (and by a cancel, a removed device or its sign-out).
 */
export async function createSession(db: Queryable, start: SessionStart, now: number): Promise<{ readonly session: Session; readonly secret: Uint8Array }> {
  const id = randomBytes(16);
  const secret = start.secret ?? randomBytes(32);
  // A hands login's session ends with its grant and nowhere sooner but a cancel, a removed device or its sign-out (rule 143); renewing it never moves that.
  const untilEnd = start.grant?.untilEnd === true;
  const limit = untilEnd && start.grant !== undefined ? start.grant.exp : Math.min(now + SESSION_MAX_MS, start.grant?.exp ?? Number.MAX_SAFE_INTEGER);
  // A session ends after it began (the table's check), whatever cap a caller gives.
  const ends = Math.max(Math.min(limit, start.ends ?? Number.MAX_SAFE_INTEGER), now + 1);
  const grantBound = start.grant !== undefined && !untilEnd;
  const idle = start.web === true || grantBound ? WEB_SESSION_IDLE_MS : SESSION_IDLE_MS;
  const expires = untilEnd ? ends : Math.min(now + idle, ends);
  const device = start.device ?? null;
  const grant = start.grant?.id ?? null;
  const web = start.web === true;
  await db.query(
    "INSERT INTO api.sessions (id, user_id, secret_hash, method, identity, created, used, ends, expires, device, grant_id, web) " +
      "VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11)",
    [id, start.user.id, secretHash(secret), start.method, start.identity, now, ends, expires, device, grant, web],
  );
  return { session: { id, user: start.user, method: start.method, identity: start.identity, expires, device, grant, web }, secret };
}

/** A session is a web session when it is flagged `web` or its grant is a web login's (a hands login's session is not one). */
const IS_WEB =
  "(s.web OR (s.grant_id IS NOT NULL AND EXISTS (SELECT 1 FROM api.logins wl WHERE wl.user_id = s.user_id AND wl.grant_id = s.grant_id AND wl.kind = 'web')))";
/** Not revoked, not expired, and, for a web session, used within `WEB_SESSION_IDLE_MS` of `$2` (the cheap test first, so only an idle session looks up its login). */
export const LIVE_SESSION = `s.revoked IS NULL AND s.expires > $2 AND (s.used > $2 - ${WEB_SESSION_IDLE_MS} OR NOT ${IS_WEB})`;
const LIVE = LIVE_SESSION;

/**
 * Renews the live session a device's secret opens: it now ends 30 days from `now` (7 for a web session, which a week unused already ends), never past a year from its sign-in (a companion's, its
 * grant's end) and never sooner than it did. One statement, so a sign-out racing it is taken before or after it, never undone: Postgres
 * re-reads `revoked` once the sign-out that holds the row commits. Its user comes as they are now (their account may have begun since the
 * sign-in), and is noted active that day by the edition's `noteActive`. A companion session's renewal is its login's last use, to the hour (rule 138).
 * With `allowed`, a standalone server's list of who may sign in, a live session whose user's address the list doesn't hold is ended instead, answered
 * `unlisted`, by the rule its start ends every such session with before it serves (`endUnlistedSessions`).
 */
export async function renewSession(
  db: Queryable,
  secret: Uint8Array,
  now: number,
  noteActive: NoteActive,
  allowed?: readonly string[],
): Promise<Session | "unlisted" | undefined> {
  const listed = allowed === undefined ? "" : " AND u.email = ANY($4::text[])";
  const { rows } = await db.query(
    `UPDATE api.sessions s SET used = GREATEST(s.used, $2), expires = GREATEST(s.expires, LEAST($2 + (CASE WHEN ${IS_WEB} THEN ${WEB_SESSION_IDLE_MS} ELSE $3::bigint END), s.ends)) FROM api.users u
     WHERE u.id = s.user_id AND s.secret_hash = $1 AND ${LIVE}${listed} RETURNING ${COLUMNS}`,
    [secretHash(secret), now, SESSION_IDLE_MS, ...(allowed === undefined ? [] : [allowed])],
  );
  const session = rows.length === 0 ? undefined : toSession(rows[0]);
  if (session === undefined && allowed !== undefined) {
    return (await endUnlisted(db, { secret }, now, allowed)) ? "unlisted" : undefined;
  }
  if (session !== undefined) {
    await noteActive(db, session.user.id, now);
  }
  if (session !== undefined && session.grant !== null) {
    await db.query("UPDATE api.logins SET seen = $3 WHERE user_id = $1 AND grant_id = $2 AND (seen IS NULL OR seen < $3)", [
      session.user.id,
      session.grant,
      toHour(now),
    ]);
  }
  return session;
}

// The one way a live session whose user's address the list `$1` doesn't hold (a dev user has none) is ended, at `$2`: revoked, not just left unrenewed, so
// listing the address again doesn't bring it back, and the person signs in anew. `one` narrows it to a single session, by `$3`.
function endUnlistedStatement(one = ""): string {
  return `UPDATE api.sessions s SET revoked = $2 FROM api.users u WHERE u.id = s.user_id${one} AND ${LIVE} AND NOT (coalesce(u.email, '') = ANY($1::text[]))`;
}

// Ends the live session a device's secret opens, or the one an id names, if its user's address is not on `allowed`.
async function endUnlisted(
  db: Queryable,
  named: { readonly secret: Uint8Array } | { readonly id: Uint8Array },
  now: number,
  allowed: readonly string[],
): Promise<boolean> {
  const [column, value] = "secret" in named ? ["s.secret_hash", secretHash(named.secret)] : ["s.id", named.id];
  const { rowCount } = await db.query(endUnlistedStatement(` AND ${column} = $3`), [allowed, now, value]);
  return (rowCount ?? 0) > 0;
}

/**
 * Ends every live session whose user's address `allowed` doesn't hold, as a renewal ends one, and answers how many: a standalone server's start does it before
 * it serves (`endUnlistedAtStart`), as its list changes only at a start.
 */
export async function endUnlistedSessions(db: Queryable, now: number, allowed: readonly string[]): Promise<number> {
  const { rowCount } = await db.query(endUnlistedStatement(), [allowed, now]);
  return rowCount ?? 0;
}

/**
 * The renewal's rule where a pairing approves a device or its claim gives one a session, as a sign-in does (rule 18): with `allowed`, a standalone
 * server's list of who may sign in, whether `user`'s address is off it (a dev user has none). When it is, the live session the pairing met, the
 * approver's own or the one an earlier claim gave, is ended as a renewal ends one. Never off a list where there is none.
 */
export async function unlistedAtPairing(
  db: Queryable,
  met: { readonly user: string; readonly session?: Uint8Array | null | undefined },
  now: number,
  allowed: readonly string[] | undefined,
): Promise<boolean> {
  if (allowed === undefined) {
    return false;
  }
  const off = await db.query("SELECT 1 FROM api.users WHERE id = $1 AND NOT (coalesce(email, '') = ANY($2::text[]))", [met.user, allowed]);
  if ((off.rowCount ?? 0) === 0) {
    return false;
  }
  if (met.session !== undefined && met.session !== null) {
    await endUnlisted(db, { id: met.session }, now, allowed);
  }
  return true;
}

/** The live session a session token names, if it is the token's user's (rule 18: unknown, expired and revoked sessions are refused). */
export async function sessionById(db: Queryable, id: Uint8Array, userId: string, now: number): Promise<Session | undefined> {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM api.sessions s JOIN api.users u ON u.id = s.user_id WHERE s.id = $1 AND ${LIVE} AND s.user_id = $3`, [
    id,
    now,
    userId,
  ]);
  return rows.length === 0 ? undefined : toSession(rows[0]);
}

/** The live session of an id, whoever's: a pairing's later polls answer the session its claim made again (rule 133). */
export async function liveSession(db: Queryable, id: Uint8Array, now: number): Promise<Session | undefined> {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM api.sessions s JOIN api.users u ON u.id = s.user_id WHERE s.id = $1 AND ${LIVE}`, [id, now]);
  return rows.length === 0 ? undefined : toSession(rows[0]);
}

const endedRow = z.strictObject({ user_id: z.string(), grant_id: z.instanceof(Uint8Array).nullable() });

/**
 * Ends the session a secret opens. Its tokens stop at the backend at once, and at the edge when they expire. A companion session's sign-out
 * ends its login (rule 138).
 */
export async function revokeSession(db: Queryable, secret: Uint8Array, now: number): Promise<boolean> {
  const { rows } = await db.query(
    "UPDATE api.sessions s SET revoked = $2 WHERE s.secret_hash = $1 AND s.revoked IS NULL AND s.expires > $2 RETURNING s.user_id, s.grant_id",
    [secretHash(secret), now],
  );
  const ended = rows.length === 0 ? undefined : endedRow.parse(rows[0]);
  if (ended !== undefined && ended.grant_id !== null) {
    await db.query("UPDATE api.logins SET ended = $3, end_reason = 'signed-out' WHERE user_id = $1 AND grant_id = $2 AND ended IS NULL", [
      ended.user_id,
      ended.grant_id,
      now,
    ]);
  }
  return ended !== undefined;
}

/** Ends every live session of a user's that a device's registration came with, or that a grant gave a browser (rule 140). */
export async function revokeSessionsOf(
  db: Queryable,
  userId: string,
  of: { readonly device: Uint8Array } | { readonly grant: Uint8Array },
  now: number,
): Promise<void> {
  const column = "device" in of ? "device" : "grant_id";
  const value = "device" in of ? of.device : of.grant;
  await db.query(`UPDATE api.sessions SET revoked = $3 WHERE user_id = $1 AND ${column} = $2 AND revoked IS NULL`, [userId, value, now]);
}

/**
 * Rule 148 for a stored head: every session of a web entry's registration, of any kind, is a web device's from now (the claim may not have said
 * so), ends no later than the entry's `until`, and is not renewed past it. A head that moves the `until` moves the cap with it; `expires` then
 * grows only by renewal, so it is lowered here and never raised. Run in the transaction that stores the head.
 */
export async function capWebSessions(db: Queryable, userId: string, entries: readonly { readonly id: Uint8Array; readonly until: number }[]): Promise<void> {
  for (const { id, until } of entries) {
    await db.query(
      "UPDATE api.sessions SET web = true, ends = GREATEST(LEAST($3::bigint, created + $4::bigint), created + 1), expires = LEAST(expires, GREATEST(LEAST($3::bigint, created + $4::bigint), created + 1)) " +
        "WHERE user_id = $1 AND device = $2",
      [userId, id, until, SESSION_MAX_MS],
    );
  }
}

/** Ties a session to the device it registered, once: removing that device ends it (rules 24 and 140). */
export async function bindSession(db: Queryable, session: Uint8Array, device: Uint8Array): Promise<void> {
  await db.query("UPDATE api.sessions SET device = $2 WHERE id = $1 AND device IS NULL", [session, device]);
}

/** How long a session's row is kept after it expired or was signed out: long enough that a replica whose clock lags sees it ended too. */
export const SESSION_KEEP_MS = DAY_MS;

/** Forgets the sessions that expired or were signed out more than a day ago, and answers how many went: every lookup takes only live ones. */
export async function sweepSessions(db: Queryable, now: number): Promise<number> {
  const before = now - SESSION_KEEP_MS;
  const expired = await deleteInBatches(db, "DELETE FROM api.sessions WHERE ctid IN (SELECT ctid FROM api.sessions WHERE expires < $1 LIMIT $2)", before);
  const revoked = await deleteInBatches(db, "DELETE FROM api.sessions WHERE ctid IN (SELECT ctid FROM api.sessions WHERE revoked < $1 LIMIT $2)", before);
  return expired + revoked;
}
