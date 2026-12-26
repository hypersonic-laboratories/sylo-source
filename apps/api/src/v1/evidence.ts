// Evidence in a person report (docs/specs/backend-api/v1.md, rule 208; docs/specs/people/v1.md, rule 49): the signed peer items a reporter
// sends with their okay. The backend refuses a report holding anything that isn't an item between the reporter's account and the reported
// one, then marks each item by what its own card history says of the item's signature at that moment, by its own clock and never by the
// item's `at`. It holds no key: the crypto core checks an item against a card the backend verified when it stored it (crypto objects rule
// 359). A mark is not a verdict. Nothing is refused for it, only the review page reads it (`get_evidence`), and no log line holds any of it.
import { randomBytes } from "node:crypto";
import { EVIDENCE_LIMITS, type evidenceChecks, PERSON_LIMITS } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core, PeerItemNames } from "../core.ts";
import { ok, refusal } from "./answers.ts";
import { chatEvidenceOf } from "./chat-evidence.ts";
import { cardKey } from "./person-record.ts";
import type { ReviewHandler } from "./pipeline.ts";

type Queryable = Pick<pg.PoolClient, "query">;
export type EvidenceCheck = (typeof evidenceChecks)[number];

/** An item the report may hold: what it names, and whether the reporter's own account is its `from`. */
export interface NamedItem {
  readonly item: Uint8Array;
  readonly names: PeerItemNames;
  readonly mine: boolean;
}

/** An item with rule 208's check, as stored. `replaced` is when the card that verifies it was replaced, for every check but the first two. */
export interface MarkedItem {
  readonly item: Uint8Array;
  readonly check: EvidenceCheck;
  readonly mine: boolean;
  readonly replaced: number | null;
}

const same = (one: Uint8Array, other: Uint8Array): boolean => Buffer.from(one).equals(Buffer.from(other));

/**
 * Rule 208's first refusal, which needs nothing stored: every item decodes as a peer item (crypto objects rules 48 and 351) and is between
 * the reporter's account and the reported one, either way round. Undefined when any isn't: the report is then `evidence_invalid`, and
 * nothing of it is checked or stored. What an item names here is only decoded, which anyone can write; the check below is what bears it out.
 */
export function namedItems(core: Core, reporter: Uint8Array, reported: Uint8Array, items: readonly Uint8Array[]): readonly NamedItem[] | undefined {
  const named: NamedItem[] = [];
  for (const item of items) {
    const names = core.decodePeerItem(item);
    if (!names.ok) {
      return undefined;
    }
    const mine = same(names.from, reporter) && same(names.to, reported);
    if (!mine && !(same(names.from, reported) && same(names.to, reporter))) {
      return undefined;
    }
    named.push({ item, names, mine });
  }
  return named;
}

const cardRow = z.strictObject({
  seq: z.int(),
  spk: z.instanceof(Uint8Array).nullable(),
  card: z.instanceof(Uint8Array),
  replaced: z.int().nullable(),
  by: z.enum(["card", "rotation", "line"]).nullable(),
});
type CardRow = z.output<typeof cardRow>;
const REPLACED_BY = { card: "earlier", rotation: "rotated", line: "restarted" } as const;

/**
 * Rule 208's check of each item, at `now`: against one card for each peer signing key (`spk`) the cards of the item's epoch carry in the card
 * history of its `from`, the one stored last for that key, the card stored last first; the first under which the item passes (crypto objects
 * rule 359) is the card used. Any refusal of a card means that card doesn't bear the item out, and the next is tried; none left is
 * `unchecked`. The mark then comes from the history alone: that card is the account's newest (`current`), or what replaced it, and when. A
 * replaced card counts for its 90 days (rule 205) whether or not the hourly sweep has deleted it yet, so a mark never depends on when the sweep
 * last ran. Rule 203 keeps an epoch to 4 keys there, so every key is tried, and no item costs more than 4 checks: an account that republishes
 * its card under one key 20 times a day pushes no card of another key out, and the item it really signed is still found. Were a history to
 * hold more, as it can of cards stored before 1.74, the 4 keys whose cards were stored last are tried.
 *
 * The same reads are made whether or not the backend holds the reported account, and an item with no card of its epoch to try costs one
 * padded check, so the time a report takes doesn't say whether an account exists or has a card of an epoch. What a pass names is taken
 * from the core's checked answer, not from the decode.
 */
export async function markItems(
  db: Queryable,
  core: Core,
  reporterId: string,
  reported: Uint8Array,
  items: readonly NamedItem[],
  now: number,
): Promise<readonly MarkedItem[]> {
  const found = await db.query("SELECT id FROM api.users WHERE account = $1", [reported]);
  // No user has the empty id: an account the backend doesn't hold has no card, and is asked for its cards all the same.
  const other = found.rows.length === 0 ? "" : z.strictObject({ id: z.string() }).parse(found.rows[0]).id;
  const histories = new Map<string, readonly CardRow[]>();
  const marked: MarkedItem[] = [];
  for (const named of items) {
    const key = `${named.mine ? "mine" : "theirs"}:${named.names.epoch}`;
    let cards = histories.get(key);
    if (cards === undefined) {
      const { rows } = await db.query(
        "SELECT DISTINCT ON (coalesce(spk, card)) seq, spk, card, replaced, by FROM api.peer_cards " +
          "WHERE user_id = $1 AND epoch = $2 AND (replaced IS NULL OR replaced > $3) ORDER BY coalesce(spk, card), seq DESC",
        [named.mine ? reporterId : other, named.names.epoch, now - PERSON_LIMITS.keptMs],
      );
      cards = onePerKey(
        core,
        rows.map((row: unknown) => cardRow.parse(row)),
      );
      histories.set(key, cards);
    }
    marked.push(markOf(core, named, cards));
  }
  return marked;
}

/**
 * The card stored last for each key, newest first, at most `EVIDENCE_LIMITS.keys`. A card stored before 1.74 has no `spk` of its own: its key
 * is read from its bytes (person-record.ts), so it joins the cards of the same key stored since.
 */
function onePerKey(core: Core, rows: readonly CardRow[]): readonly CardRow[] {
  const newest = new Map<string, CardRow>();
  for (const row of rows) {
    const key = Buffer.from(row.spk ?? cardKey(core, row.card)).toString("hex");
    const held = newest.get(key);
    if (held === undefined || held.seq < row.seq) {
      newest.set(key, row);
    }
  }
  return [...newest.values()].sort((one, other) => other.seq - one.seq).slice(0, EVIDENCE_LIMITS.keys);
}

/** One item's mark from the cards of its epoch, the one stored last first. */
function markOf(core: Core, { item, names, mine }: NamedItem, cards: readonly CardRow[]): MarkedItem {
  if (cards.length === 0) {
    core.padPeerItemCheck(item, names);
  }
  const used = cards.find((held) => {
    const checked = core.checkPeerItem(item, held.card);
    // A pass names the same accounts the decode did, since both read the same bytes the same way; anything else is no pass.
    return checked.ok && same(checked.from, names.from) && same(checked.to, names.to) && checked.epoch === names.epoch;
  });
  if (used === undefined) {
    return { item, check: "unchecked", mine, replaced: null };
  }
  if (used.replaced === null) {
    return { item, check: "current", mine, replaced: null };
  }
  if (used.by === null) {
    throw new Error("a replaced card holds nothing that replaced it");
  }
  return { item, check: REPLACED_BY[used.by], mine, replaced: used.replaced };
}

/**
 * Whether an entry's evidence of `bytes` still fits the report `report`, held by its row: its evidence is at most 4194304 bytes together, the items of rule
 * 208 and, from change `chats`, the messages of rule 240 with each card of an entry once.
 */
export async function evidenceFits(db: Queryable, report: string, bytes: number): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT ((SELECT coalesce(sum(octet_length(item)), 0) FROM api.person_report_evidence WHERE report = $1) + " +
      "(SELECT coalesce(sum(octet_length(message)), 0) FROM api.person_report_chat_evidence WHERE report = $1) + " +
      "(SELECT coalesce(sum(octet_length(card)), 0) FROM (SELECT DISTINCT entry, card FROM api.person_report_chat_evidence WHERE report = $1) c))::int AS held",
    [report],
  );
  return z.strictObject({ held: z.int() }).parse(rows[0]).held + bytes <= EVIDENCE_LIMITS.reportBytes;
}

/** Stores an entry's items with their checks, in the order sent, in one statement, and answers the id the entry names them by. */
export async function storeEvidence(db: Queryable, report: string, userId: string, items: readonly MarkedItem[]): Promise<string> {
  const entry = encodeBase64url(randomBytes(16));
  // One row an item: its place, then what it holds, each a parameter of its own; the entry, the report and the user are the first three.
  const rows = items.map((_, n) => `($1, ${n}, $2, $3, $${4 + 4 * n}, $${5 + 4 * n}, $${6 + 4 * n}, $${7 + 4 * n})`);
  await db.query(`INSERT INTO api.person_report_evidence (entry, n, report, user_id, item, checked, mine, replaced) VALUES ${rows.join(", ")}`, [
    entry,
    report,
    userId,
    ...items.flatMap((each) => [Buffer.from(each.item), each.check, each.mine, each.replaced]),
  ]);
  return entry;
}

const evidenceRow = z.strictObject({
  entry: z.string(),
  item: z.instanceof(Uint8Array),
  checked: z.enum(["unchecked", "current", "earlier", "rotated", "restarted"]),
  mine: z.boolean(),
  replaced: z.int().nullable(),
});

/** A report's items by the entry that names them, each in the order sent. */
async function itemsOf(pool: pg.Pool, report: string): Promise<ReadonlyMap<string, readonly Record<string, unknown>[]>> {
  const { rows } = await pool.query("SELECT entry, item, checked, mine, replaced FROM api.person_report_evidence WHERE report = $1 ORDER BY entry, n", [
    report,
  ]);
  const byEntry = new Map<string, Record<string, unknown>[]>();
  for (const row of rows.map((each: unknown) => evidenceRow.parse(each))) {
    const held = byEntry.get(row.entry) ?? [];
    held.push({ item: encodeBase64url(row.item), check: row.checked, mine: row.mine, ...(row.replaced === null ? {} : { replaced: row.replaced }) });
    byEntry.set(row.entry, held);
  }
  return byEntry;
}

/**
 * `get_evidence` (rule 208): a person report's entries that carry evidence, in the order they came, each with its `at` and its items in the
 * order sent: the item, its check, whether the reporter's own account signed it, and when the card that verifies it was replaced. A report the
 * backend doesn't keep, a report to the team's id among them, is `report_not_found`; a kept one is served open or closed, until it is deleted.
 * From 1.74 the query names the reviewer, and the read is recorded first, as a resolution record with the action `read`: the report, its
 * account, the reviewer and the time, and nothing of the evidence. It reads no record of anyone's and appends no Unlock Log entry.
 */
export function getEvidence(pool: pg.Pool): ReviewHandler {
  return async ({ params, now }) => {
    const report = String(params.report);
    const reviewer = String(params.reviewer);
    const kept = await pool.query(
      "INSERT INTO api.review_records (report, account, action, reviewer, at) SELECT id, account, 'read', $2, $3 FROM api.person_reports WHERE id = $1",
      [report, reviewer, now],
    );
    if (kept.rowCount === 0) {
      return refusal("report_not_found");
    }
    // Each entry that carries evidence, in the order they came: rule 208's items, or from change `chats` a chat's messages (rule 240).
    const { rows: order } = await pool.query(
      "SELECT evidence, at FROM api.person_report_entries WHERE report = $1 AND evidence IS NOT NULL ORDER BY at, ctid",
      [report],
    );
    const [items, chats] = [await itemsOf(pool, report), await chatEvidenceOf(pool, report)];
    const entries = order
      .map((each: unknown) => z.strictObject({ evidence: z.string(), at: z.int() }).parse(each))
      .flatMap(({ evidence, at }): readonly Record<string, unknown>[] => {
        const [held, chat] = [items.get(evidence), chats.get(evidence)];
        if (held !== undefined) {
          return [{ at, items: held }];
        }
        return chat === undefined ? [] : [{ at, chat }];
      });
    return ok({ entries });
  };
}
