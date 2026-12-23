// What a contact's card and photo share at the backend (docs/specs/backend-api/v1.md, rules 233 to 235; docs/specs/people/v1.md, rules 57 and
// 63): one sealed box of each kind for each writer and reader, which the backend stores and serves as bytes and never opens, with its `rev`,
// when it was stored, and `seq`, a number from the reader's own counter, a member of the reader's user row, given once to a card or a photo
// and never to both. A box is stored only to an account the writer's row names, and served only to its reader while the reader's row names the
// writer. No route says a box was deleted: a deleted one is simply no longer answered. The same in lab and in the default mode.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Answer, ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";
import { inLockOrder } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const DAY_MS = 86_400_000;
const readerRow = z.strictObject({ id: z.string(), account: z.instanceof(Uint8Array) });
const storedRow = z.strictObject({ from: z.instanceof(Uint8Array), rev: z.int(), box: z.instanceof(Uint8Array), stored: z.int(), seq: z.int() });

/** One kind of box: its tables, the name of its box in a body, an answer and its table, the list that holds them, and its limits. */
export interface BoxKind {
  readonly table: "contact_cards" | "contact_photos";
  readonly puts: "contact_card_puts" | "contact_photo_puts";
  readonly member: "card" | "photo";
  readonly list: "cards" | "photos";
  readonly putsPerDay: number;
  readonly page: number;
  /** Whether a box of the same `rev` as the one kept replaces it (rule 235), or changes nothing (rule 233). */
  readonly replacesSame: boolean;
}

interface BoxEntry {
  readonly to: Uint8Array;
  readonly rev: number;
  readonly box: Uint8Array;
}

/**
 * Counts one put of the user's in the UTC day `now` falls in, in the database, so every instance shares the count, and answers the day's count
 * with this one, or undefined for a user the purge deleted. It holds nothing else while it waits.
 */
async function countPut(pool: pg.Pool, kind: BoxKind, userId: string, now: number): Promise<number | undefined> {
  const day = now - (now % DAY_MS);
  const { rows } = await pool.query(
    `INSERT INTO api.${kind.puts} AS p (user_id, day, n) SELECT id, $2::bigint, 1 FROM api.users WHERE id = $1 ` +
      "ON CONFLICT (user_id) DO UPDATE SET n = CASE WHEN p.day = $2::bigint THEN p.n + 1 ELSE 1 END, day = $2::bigint RETURNING n",
    [userId, day],
  );
  return (rows[0] as { n?: number } | undefined)?.n;
}

/** Whole seconds until the next UTC day begins, when a put is within the day's limit again: what `Retry-After` says. */
function untilTomorrow(now: number): number {
  return Math.max(1, Math.ceil((DAY_MS - (now % DAY_MS)) / 1000));
}

/**
 * One entry of a put to a contact, in its transaction, which holds the reader's row: a box behind the one kept changes nothing; otherwise the
 * box is stored with the next number of the reader's counter. Answers the `rev` kept after.
 */
async function storeBox(client: pg.PoolClient, kind: BoxKind, writer: string, reader: string, entry: BoxEntry, now: number): Promise<number> {
  const kept = await client.query(`SELECT rev FROM api.${kind.table} WHERE user_id = $1 AND reader = $2`, [writer, reader]);
  const rev = (kept.rows[0] as { rev?: number } | undefined)?.rev;
  if (rev !== undefined && (rev > entry.rev || (rev === entry.rev && !kind.replacesSame))) {
    return rev;
  }
  await client.query(
    "WITH seq AS (UPDATE api.users SET contact_seq = contact_seq + 1 WHERE id = $2 RETURNING contact_seq) " +
      `INSERT INTO api.${kind.table} (user_id, reader, rev, ${kind.member}, stored, seq) ` +
      "SELECT $1::text, $2::text, $3::bigint, $4::bytea, $5::bigint, contact_seq FROM seq " +
      `ON CONFLICT (user_id, reader) DO UPDATE SET rev = EXCLUDED.rev, ${kind.member} = EXCLUDED.${kind.member}, stored = EXCLUDED.stored, seq = EXCLUDED.seq`,
    [writer, reader, entry.rev, entry.box, now],
  );
  return entry.rev;
}

/**
 * A put of boxes of one kind (rules 233 and 235): after rule 10, the user's puts of the UTC day (`rate_limited`, with `Retry-After`). Then, in
 * one transaction, it holds the user's row and the row of every `to` in the request that the backend holds, whether or not a row names it,
 * together in increasing order of user id (rule 234), and only then looks at each entry in the order sent: no row of the user's naming `to`,
 * `not_a_contact` and nothing stored; otherwise the box as `storeBox` says. It never reads whether `to` holds a row naming the user, nor a block.
 */
export function putBoxes<Body>(pool: pg.Pool, kind: BoxKind, entriesOf: (body: Body) => readonly BoxEntry[]): RouteHandler {
  return async ({ user, body, now }) => {
    const puts = await countPut(pool, kind, user.id, now);
    if (puts === undefined) {
      return refusal("unauthenticated");
    }
    if (puts > kind.putsPerDay) {
      return { ...refusal("rate_limited"), headers: { "retry-after": String(untilTomorrow(now)) } };
    }
    const entries = entriesOf(body as Body);
    return inLockOrder(pool, async (client, locks): Promise<Answer> => {
      const accounts = entries.map((entry) => entry.to);
      const found = await client.query("SELECT id, account FROM api.users WHERE account = ANY($1::bytea[])", [accounts]);
      const readers = new Map(found.rows.map((raw: unknown) => readerRow.parse(raw)).map((row) => [encodeBase64url(row.account), row.id]));
      if (!(await locks.users([user.id, ...readers.values()])).has(user.id)) {
        return refusal("unauthenticated");
      }
      const named = await client.query("SELECT contact FROM api.contacts WHERE user_id = $1 AND contact = ANY($2::bytea[])", [user.id, accounts]);
      const contacts = new Set(named.rows.map((row: { contact: Uint8Array }) => encodeBase64url(row.contact)));
      const answered: Record<string, unknown>[] = [];
      for (const entry of entries) {
        const to = encodeBase64url(entry.to);
        // A row names only an account the backend holds: the purge deletes every row naming the account it purges.
        const reader = contacts.has(to) ? readers.get(to) : undefined;
        answered.push(reader === undefined ? { to, code: "not_a_contact" } : { to, rev: await storeBox(client, kind, user.id, reader, entry, now) });
      }
      return ok({ [kind.list]: answered });
    });
  };
}

/**
 * The boxes of one kind written to the user by every account the user's rows name (rules 233 and 235), in increasing order of `seq`, those
 * above `after`, at most `limit`, and `next`, the last `seq` answered, when more follow. A box whose writer no row of the user's names is
 * never answered, kept or not, and nothing says a box went.
 */
export function listBoxes(pool: pg.Pool, kind: BoxKind): RouteHandler {
  return async ({ user, params }) => {
    const limit = typeof params.limit === "number" ? params.limit : kind.page;
    const after = typeof params.after === "number" ? params.after : 0;
    const { rows } = await pool.query(
      `SELECT w.account AS from, c.rev, c.${kind.member} AS box, c.stored, c.seq FROM api.${kind.table} c JOIN api.users w ON w.id = c.user_id ` +
        "WHERE c.reader = $1 AND c.seq > $2 AND EXISTS (SELECT 1 FROM api.contacts k WHERE k.user_id = $1 AND k.contact = w.account) " +
        "ORDER BY c.seq LIMIT $3",
      [user.id, after, limit + 1],
    );
    const boxes = rows.slice(0, limit).map((raw: unknown) => {
      const row = storedRow.parse(raw);
      return { from: encodeBase64url(row.from), rev: row.rev, [kind.member]: encodeBase64url(row.box), stored: row.stored, seq: row.seq };
    });
    const last = boxes.at(-1);
    return ok(rows.length > limit && last !== undefined ? { [kind.list]: boxes, next: last.seq } : { [kind.list]: boxes });
  };
}

/** Every kind's table: a kind added to `BoxKind` and not here doesn't compile. */
const TABLES = Object.keys({ contact_cards: true, contact_photos: true } satisfies Record<BoxKind["table"], true>);

/** Deletes every box between two accounts, cards and photos, in both directions: a new link's (rule 188) and "Not them"'s (rule 230). */
export async function deleteBoxesBetween(client: Queryable, one: string, other: string): Promise<void> {
  for (const table of TABLES) {
    await client.query(`DELETE FROM api.${table} WHERE (user_id = $1 AND reader = $2) OR (user_id = $2 AND reader = $1)`, [one, other]);
  }
}

/** Deletes every box written to an account, cards and photos, and answers how many: the purge's (rule 121). Its own go with its other rows. */
export async function deleteBoxesTo(client: Queryable, reader: string): Promise<number> {
  let deleted = 0;
  for (const table of TABLES) {
    deleted += (await client.query(`DELETE FROM api.${table} WHERE reader = $1`, [reader])).rowCount ?? 0;
  }
  return deleted;
}
