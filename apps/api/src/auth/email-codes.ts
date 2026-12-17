import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { CODE_DIGITS, LETTER_CODE_ALPHABET, LETTER_CODE_LENGTH, type SignInCodeKind } from "@sylo/protocol/api/auth";
import type pg from "pg";
import * as z from "zod";
import type { Config } from "../config.ts";
import type { EmailLanguage } from "../mail/language.ts";
import { CODE_MINUTES } from "../mail/templates.ts";
import type { SignInList } from "./allowlist.ts";

type Queryable = Pick<pg.Pool, "query">;

/** Wrong codes a challenge takes; the last of them burns it. */
export const MAX_ATTEMPTS = 5;
/** Codes one address may be sent per day, so guessing gets at most this many times `MAX_ATTEMPTS` tries a day. */
export const MAX_CODES_PER_DAY = 10;
/** The review sign-in's address alone: reviewers and the store smoke sign in again and again, and no email is sent, so it has a higher day. Its wrong-code tries stay `MAX_ATTEMPTS` per challenge. */
export const REVIEW_CODES_PER_DAY = 200;
/**
 * Wrong codes the review address takes in an hour, over all its challenges together. Its code is fixed, so tries on it add up across challenges and
 * days as tries on an emailed code never do: past this many its sign-in pauses for everyone, the reviewer too, until the hour has moved on. A wrong
 * try is dated by its challenge, made up to `CODE_MINUTES` before it, so the most anyone gets is this many in any 50 minutes: 288 a day.
 */
export const REVIEW_WRONG_PER_HOUR = 10;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const CODE_MS = CODE_MINUTES * 60_000;

// The row's key: the client's challenge id is 16 random bytes it alone holds, so its hash names the row and gives a reader nothing to search.
function rowId(challenge: Uint8Array): Buffer {
  return createHash("sha256").update(challenge).digest();
}

/** The codes a deployment makes and takes: a standalone server's letters, any other's digits, never both (backend API spec, rule 228). */
export function codeKindOf(config: Pick<Config, "standalone">): SignInCodeKind {
  return config.standalone === undefined ? "digits" : "letters";
}

/** A new code of `kind`, as it is kept and sent: each digit or letter drawn on its own, uniformly, from a CSPRNG. */
export function drawCode(kind: SignInCodeKind): string {
  if (kind === "digits") {
    return String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
  }
  return Array.from({ length: LETTER_CODE_LENGTH }, () => LETTER_CODE_ALPHABET[randomInt(0, LETTER_CODE_ALPHABET.length)]).join("");
}

function codeHash(challenge: Uint8Array, code: string): Buffer {
  return createHash("sha256").update(challenge).update(code, "ascii").digest();
}

async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// Held to the end of the transaction: one address's codes are made, and the review address's wrong tries counted, one request at a time.
async function lockAddress(client: pg.PoolClient, email: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`email-code:${email}`]);
}

// The wrong codes tried on an address in the last hour, over every challenge made for it in that hour.
async function wrongTries(client: pg.PoolClient, email: string, now: number): Promise<number> {
  const { rows } = await client.query("SELECT coalesce(sum(attempts), 0)::int AS wrong FROM api.email_codes WHERE email = $1 AND created > $2", [
    email,
    now - HOUR_MS,
  ]);
  return z.strictObject({ wrong: z.int() }).parse(rows[0]).wrong;
}

/** A drawn code of the deployment's kind, or the review sign-in's fixed one. */
export type CodeMade = { readonly kind: SignInCodeKind } | { readonly fixed: string };

/**
 * A new challenge for an address, and the code the email carries; or `rate_limited` once the address had its codes for the day. Every code
 * counts, used or burned, until the sweep; only one whose email didn't go out (`codeNotSent`) stops counting. `fixed` is the review sign-in's code:
 * the challenge is made as any other is, so it expires and takes `MAX_ATTEMPTS` wrong tries, and it counts toward the day, which is `REVIEW_CODES_PER_DAY` for it.
 * None is made for it (`review_paused`) while its wrong tries of the last hour are at `REVIEW_WRONG_PER_HOUR`. `lang`, the language the email
 * went in, is kept with the challenge for the verify, which gives it to the user's row (rule 210).
 */
export function newCode(
  pool: pg.Pool,
  email: string,
  now: number,
  made: CodeMade,
  lang?: EmailLanguage,
): Promise<{ readonly challenge: Uint8Array; readonly code: string } | "rate_limited" | "review_paused"> {
  const fixed = "fixed" in made ? made.fixed : undefined;
  return inTransaction(pool, async (client) => {
    // One address at a time, so requests racing for the last code of the day can't both see room for it.
    await lockAddress(client, email);
    if (fixed !== undefined && (await wrongTries(client, email, now)) >= REVIEW_WRONG_PER_HOUR) {
      return "review_paused";
    }
    const { rows } = await client.query("SELECT count(*)::int AS sent FROM api.email_codes WHERE email = $1 AND created > $2 AND state <> 'failed'", [
      email,
      now - DAY_MS,
    ]);
    if (z.strictObject({ sent: z.int() }).parse(rows[0]).sent >= (fixed === undefined ? MAX_CODES_PER_DAY : REVIEW_CODES_PER_DAY)) {
      return "rate_limited";
    }
    const challenge = randomBytes(16);
    const code = "fixed" in made ? made.fixed : drawCode(made.kind);
    await client.query("INSERT INTO api.email_codes (id, email, code_hash, state, created, expires, lang) VALUES ($1, $2, $3, 'live', $4, $5, $6)", [
      rowId(challenge),
      email,
      codeHash(challenge, code),
      now,
      now + CODE_MS,
      lang ?? null,
    ]);
    return { challenge, code };
  });
}

/**
 * How many codes were sent in the last hour and the last day, by anyone, to any address but `except`: what the backend-wide limits count
 * (`send-limits.ts`). The route leaves out the review address, whose codes go in no email, so a day of its sign-ins stops nobody else's.
 */
export async function codesSent(db: Queryable, now: number, except: string | undefined): Promise<{ readonly hour: number; readonly day: number }> {
  // IS DISTINCT FROM, as `<>` against no address (NULL) would count no row at all.
  const { rows } = await db.query(
    "SELECT count(*) FILTER (WHERE created > $1)::int AS hour, count(*)::int AS day FROM api.email_codes " +
      "WHERE created > $2 AND state <> 'failed' AND email IS DISTINCT FROM $3",
    [now - HOUR_MS, now - DAY_MS, except ?? null],
  );
  return z.strictObject({ hour: z.int(), day: z.int() }).parse(rows[0]);
}

/**
 * Ends a challenge whose email may have gone out, though no answer said so: it takes no code (the client never got its challenge), and it
 * still counts toward the address's day, as a send that went out would.
 */
export async function codeUnsure(db: Queryable, challenge: Uint8Array): Promise<void> {
  await db.query("UPDATE api.email_codes SET state = 'burned' WHERE id = $1 AND state = 'live'", [rowId(challenge)]);
}

/** Marks a challenge whose email didn't go out: it takes no code, and doesn't count toward the address's day. */
export async function codeNotSent(db: Queryable, challenge: Uint8Array): Promise<void> {
  await db.query("UPDATE api.email_codes SET state = 'failed' WHERE id = $1 AND state = 'live'", [rowId(challenge)]);
}

const codeRow = z.strictObject({
  email: z.string(),
  code_hash: z.instanceof(Uint8Array),
  state: z.string(),
  attempts: z.int(),
  expires: z.int(),
  lang: z.enum(["en", "ko", "es"]).nullable(),
});

/** What a try at a code is held to beside its own challenge's count, where the deployment has a review sign-in. */
export interface CodeTries {
  /**
   * The review address, whose wrong tries are counted over all its challenges (`REVIEW_WRONG_PER_HOUR`), and whether the asker's own wrong tries
   * on it have stopped them (the edition's count). Asked under the address's lock, which `wrong` is also told under: tries made at once are
   * each asked after the one before was counted, so an asker gets no more of them than the edition allows.
   */
  readonly review?: { readonly email: string; readonly stopped: () => boolean } | undefined;
  /** Told of a wrong code, with the address the challenge was sent to and whether it was the last the challenge allows; never the code. */
  readonly wrong?: (email: string, burned: boolean) => void;
  /**
   * A standalone server's list of who may sign in. A challenge an unlisted address was given, kept nowhere, is answered as a row with no right code
   * would be; the right code for an address taken off the list since its start is a wrong one, and burns its challenge, so no user is made for it.
   */
  readonly list?: Pick<SignInList, "allows" | "unlistedTry"> | undefined;
  /** Told when a right code is refused because the list no longer holds its address; never the address. */
  readonly unlisted?: (() => void) | undefined;
}

// Why a try on the review address's challenge is not looked at, or undefined when it may be.
async function reviewHeld(
  client: pg.PoolClient,
  review: NonNullable<CodeTries["review"]>,
  now: number,
): Promise<"review_stopped" | "review_paused" | undefined> {
  // Taken after the challenge's row lock and never the other way round: `newCode` holds it while it touches no existing row, so the two can't deadlock.
  await lockAddress(client, review.email);
  if (review.stopped()) {
    return "review_stopped";
  }
  return (await wrongTries(client, review.email, now)) >= REVIEW_WRONG_PER_HOUR ? "review_paused" : undefined;
}

// A challenge that takes no code: expired, but where no row holds it and it is one an unlisted address was given, kept nowhere, it answers as a row would.
function endedChallenge(missing: boolean, challenge: Uint8Array, now: number, list: CodeTries["list"]): "wrong_code" | "code_expired" {
  return (missing ? list?.unlistedTry(challenge, now) : undefined) ?? "code_expired";
}

// The right code: it uses the challenge, but for an address the list no longer holds, whose challenge it burns, refused as a wrong code.
async function rightCode(
  client: pg.PoolClient,
  id: Buffer,
  row: z.infer<typeof codeRow>,
  { list, unlisted }: Pick<CodeTries, "list" | "unlisted">,
): Promise<{ readonly email: string; readonly lang: EmailLanguage | null } | "wrong_code"> {
  if (list !== undefined && !list.allows(row.email)) {
    await client.query("UPDATE api.email_codes SET state = 'burned' WHERE id = $1", [id]);
    unlisted?.();
    return "wrong_code";
  }
  await client.query("UPDATE api.email_codes SET state = 'used' WHERE id = $1", [id]);
  return { email: row.email, lang: row.lang };
}

/**
 * Takes a code for a challenge: the address it was sent to and the language its email went in, once, or why not. A right code uses the challenge; a wrong one counts against it,
 * and the last one it allows burns it. The row is locked while it's read, so two tries at once count as two and one right code signs in once.
 * A try on the review address's challenge is not looked at, right or wrong, while its asker is stopped (`review_stopped`) or its sign-in paused
 * (`review_paused`): a refusal that still compared the code would be one more guess.
 */
export function takeCode(
  pool: pg.Pool,
  challenge: Uint8Array,
  code: string,
  now: number,
  { review, wrong, list, unlisted }: CodeTries = {},
): Promise<{ readonly email: string; readonly lang: EmailLanguage | null } | "wrong_code" | "code_expired" | "review_stopped" | "review_paused"> {
  return inTransaction(pool, async (client) => {
    const id = rowId(challenge);
    const { rows } = await client.query("SELECT email, code_hash, state, attempts, expires, lang FROM api.email_codes WHERE id = $1 FOR UPDATE", [id]);
    const row = rows.length === 0 ? undefined : codeRow.parse(rows[0]);
    if (row === undefined || row.state !== "live" || row.expires <= now) {
      return endedChallenge(row === undefined, challenge, now, list);
    }
    const held = review !== undefined && row.email === review.email ? await reviewHeld(client, review, now) : undefined;
    if (held !== undefined) {
      return held;
    }
    if (timingSafeEqual(row.code_hash, codeHash(challenge, code))) {
      return rightCode(client, id, row, { list, unlisted });
    }
    const burned = row.attempts + 1 >= MAX_ATTEMPTS;
    await client.query("UPDATE api.email_codes SET attempts = attempts + 1, state = $2 WHERE id = $1", [id, burned ? "burned" : "live"]);
    wrong?.(row.email, burned);
    return "wrong_code";
  });
}

/** Forgets challenges more than a day old: they count toward no limit any more, and expired long before. */
export async function sweepCodes(db: Queryable, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.email_codes WHERE created < $1", [now - DAY_MS]);
  return rowCount ?? 0;
}
