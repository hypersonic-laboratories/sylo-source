import { createHash, randomBytes } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { EmailLanguage } from "../mail/language.ts";

type Queryable = Pick<pg.Pool, "query">;

/** A user as the backend acts for one: their id, and their account id once their genesis head is stored (rule 20). */
export interface User {
  readonly id: string;
  readonly account: Uint8Array | null;
}

const userRow = z.strictObject({ id: z.string(), account: z.instanceof(Uint8Array).nullable() });

function toUser(row: unknown): User {
  return userRow.parse(row);
}

function newUserId(): string {
  return encodeBase64url(randomBytes(16));
}

/**
 * The user an address signs in, made on its first sign-in. Two sign-ins racing for one new address make one user. `lang`, the language the sign-in's
 * code went in, is kept for the emails no request carries a language to (rule 210); a sign-in that names none keeps the one held.
 */
export async function userForEmail(db: Queryable, email: string, now: number, lang: EmailLanguage | null = null): Promise<User> {
  const { rows } = await db.query(
    "INSERT INTO api.users (id, email, created, lang) VALUES ($1, $2, $3, $4) " +
      "ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email, lang = coalesce(EXCLUDED.lang, api.users.lang) RETURNING id, account",
    [newUserId(), email, now, lang],
  );
  return toUser(rows[0]);
}

/** The user a dev name signs in, made on its first sign-in. */
export async function userForDevName(db: Queryable, name: string, now: number): Promise<User> {
  const { rows } = await db.query(
    "INSERT INTO api.users (id, dev_name, created) VALUES ($1, $2, $3) ON CONFLICT (dev_name) DO UPDATE SET dev_name = EXCLUDED.dev_name RETURNING id, account",
    [newUserId(), name, now],
  );
  return toUser(rows[0]);
}

export async function userById(db: Queryable, id: string): Promise<User | undefined> {
  const { rows } = await db.query("SELECT id, account FROM api.users WHERE id = $1", [id]);
  return rows.length === 0 ? undefined : toUser(rows[0]);
}

/** The user whose account a service request names (rule 20), if the backend holds that account. */
export async function userByAccount(db: Queryable, account: Uint8Array): Promise<User | undefined> {
  const { rows } = await db.query("SELECT id, account FROM api.users WHERE account = $1", [account]);
  return rows.length === 0 ? undefined : toUser(rows[0]);
}

/** When the user last verified a phone number, or null. */
export async function phoneVerified(db: Queryable, userId: string): Promise<number | null> {
  const { rows } = await db.query("SELECT phone_verified FROM api.users WHERE id = $1", [userId]);
  return z.object({ phone_verified: z.number().nullable() }).parse(rows[0]).phone_verified;
}

/** What the user is known by: the address they sign in with (null for a dev sign-in) and when they last verified a phone number. */
export async function accountFacts(db: Queryable, userId: string): Promise<{ readonly email: string | null; readonly phoneVerified: number | null }> {
  const { rows } = await db.query("SELECT email, phone_verified FROM api.users WHERE id = $1", [userId]);
  const row = z.object({ email: z.string().nullable(), phone_verified: z.number().nullable() }).parse(rows[0]);
  return { email: row.email, phoneVerified: row.phone_verified };
}

/** Records that the user verified a phone number now, keeping the latest time. */
export async function markPhoneVerified(db: Queryable, userId: string, now: number): Promise<number> {
  const { rows } = await db.query("UPDATE api.users SET phone_verified = GREATEST(phone_verified, $2) WHERE id = $1 RETURNING phone_verified", [userId, now]);
  return z.object({ phone_verified: z.number() }).parse(rows[0]).phone_verified;
}

/** A session's secret as the backend keeps it. The secret is 32 random bytes, so an unsalted hash is enough. */
export function secretHash(secret: Uint8Array): Buffer {
  return createHash("sha256").update(secret).digest();
}
