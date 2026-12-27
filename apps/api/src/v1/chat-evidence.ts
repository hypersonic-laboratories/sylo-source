// A chat's messages as evidence in a person report (docs/specs/backend-api/v1.md, rule 240; docs/specs/chats/v1.md, rule 35): the signed messages a reporter
// sends with their okay, each with the talk card it names. The backend refuses the report when anything in it isn't of the direct chat of the two accounts,
// then marks each message by what it can tell at that moment, by its own clock: whether the card bears it out, how that card stood, whose identity signed the
// card by the account's line, and whether it is a card it stored. It holds no key: the crypto core checks a message against a card with none (crypto objects
// rule 379). A mark is not a verdict. Nothing is refused for it, only the review page reads it (`get_evidence`), and no log line holds any of it.
import { randomBytes } from "node:crypto";
import { type chatEvidenceChecks, type chatEvidenceLines, isGroupName, PERSON_LIMITS } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { ChatMessageNames, Core } from "../core.ts";

type Queryable = Pick<pg.PoolClient, "query">;
export type ChatEvidenceCheck = (typeof chatEvidenceChecks)[number];
export type ChatEvidenceLine = (typeof chatEvidenceLines)[number];

/** A chat's evidence as `post_feedback` takes it (rule 240), its bytes decoded. */
export interface ChatEvidenceBody {
  readonly name: string;
  readonly messages: readonly { readonly message: Uint8Array; readonly seq: number }[];
  readonly cards: readonly Uint8Array[];
}

/** A message the report may hold: what it names, its card, and whether the reporter's own account is its sender. */
export interface NamedMessage {
  readonly message: Uint8Array;
  readonly seq: number;
  readonly names: ChatMessageNames;
  readonly card: Uint8Array;
  readonly mine: boolean;
}

/** A message with rule 240's marks, as stored. */
export interface MarkedMessage {
  readonly message: Uint8Array;
  readonly seq: number;
  readonly card: Uint8Array;
  readonly mine: boolean;
  readonly check: ChatEvidenceCheck;
  readonly line: ChatEvidenceLine;
  readonly known: boolean;
}

const same = (one: Uint8Array, other: Uint8Array): boolean => Buffer.from(one).equals(Buffer.from(other));
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/**
 * Rule 240's refusal, which needs nothing stored: `name` is the direct chat of the reporter's account and the reported one (crypto objects rule 377); every
 * card decodes as a talk card, and none comes twice; every message decodes as one of that chat, from one of the two, and names a card that is there, and none
 * comes twice; and every card is one a message names, so none is of a third account. Undefined when any isn't: the report is then `evidence_invalid`, and nothing of it is checked or stored. What a
 * message or a card names here is only decoded, which anyone can write; the marks below are what bear it out.
 *
 * From change `groups` (rule 243), `name` may be a group's, `g.` and 22 characters, which no two accounts make: the backend can't tell who is in one, so in
 * place of the test of the name it holds every message to the same tests, of that group and from one of the two, with a card of one of the two. So no
 * other member's words come in. A message signs its chat's name, so the reported person's messages can't be shown as words of a group they weren't in.
 */
export function namedMessages(core: Core, reporter: Uint8Array, reported: Uint8Array, chat: ChatEvidenceBody): readonly NamedMessage[] | undefined {
  if (!isTheirs(core, reporter, reported, chat.name)) {
    return undefined;
  }
  const isOfTwo = (account: Uint8Array): boolean => same(account, reporter) || same(account, reported);
  const cards = new Map<string, Uint8Array>();
  for (const card of chat.cards) {
    const decoded = core.decodeTalkCard(card);
    if (!decoded.ok) {
      return undefined;
    }
    const key = `${hex(decoded.account)}.${decoded.rotations}.${decoded.n}`;
    if (cards.has(key)) {
      return undefined;
    }
    cards.set(key, card);
  }
  const named: NamedMessage[] = [];
  const used = new Set<string>();
  const seen = new Set<string>();
  for (const { message, seq } of chat.messages) {
    const names = core.decodeChatMessage(message);
    if (!names.ok || names.chat !== chat.name || !isOfTwo(names.from) || seen.has(hex(message))) {
      return undefined;
    }
    seen.add(hex(message));
    const key = `${hex(names.from)}.${names.card.rotations}.${names.card.n}`;
    const card = cards.get(key);
    if (card === undefined) {
      return undefined;
    }
    used.add(key);
    named.push({ message, seq, names, card, mine: same(names.from, reporter) });
  }
  return used.size === cards.size ? named : undefined;
}

/** Whether `name` may be the two accounts' chat: their direct chat, or a group's name (rule 243), whose messages are then held to the two alone. */
function isTheirs(core: Core, reporter: Uint8Array, reported: Uint8Array, name: string): boolean {
  if (isGroupName(name)) {
    return true;
  }
  const direct = core.directChat(reporter, reported);
  return direct.ok && direct.chat === name;
}

/** What one account's records say of its talk cards and its line, read once for a report. */
interface Held {
  /**
   * The rotation heads its chain holds now, as its records say: the most any statement of its line now, or any talk or peer card it stored, was made at. Each
   * was checked against the chain when it was stored, and a rotation head needs a statement (crypto objects rule 357). 0 for an account the backend doesn't
   * hold. The chain itself isn't opened: that would hold the reported account's chain in the reporter's transaction.
   */
  readonly rotations: number;
  /** Its newest talk card, if it has one. */
  readonly newest: Uint8Array | undefined;
  /** Every talk card it stored that is still kept: the newest and those replaced in the last 90 days. */
  readonly known: ReadonlySet<string>;
  /** The identities its line gives for each count of rotations, now and in a line it started over within 90 days. */
  readonly now: ReadonlyMap<number, readonly Uint8Array[]>;
  readonly replaced: ReadonlyMap<number, readonly Uint8Array[]>;
}

const NOBODY: Held = { rotations: 0, newest: undefined, known: new Set(), now: new Map(), replaced: new Map() };
const statementRow = z.strictObject({ statement: z.instanceof(Uint8Array), replaced: z.int().nullable() });
const cardRow = z.strictObject({ card: z.instanceof(Uint8Array), replaced: z.int().nullable() });

async function heldOf(db: Queryable, core: Core, userId: string | undefined, now: number): Promise<Held> {
  if (userId === undefined) {
    return NOBODY;
  }
  const since = now - PERSON_LIMITS.keptMs;
  const counted = await db.query(
    "SELECT GREATEST((SELECT max(rotations) FROM api.talk_cards WHERE user_id = $1), (SELECT max(rotations) FROM api.peer_cards WHERE user_id = $1), 0)::bigint AS n",
    [userId],
  );
  const fromCards = Number(z.strictObject({ n: z.coerce.number() }).parse(counted.rows[0]).n);
  const cards = await db.query("SELECT card, replaced FROM api.talk_cards WHERE user_id = $1 AND (replaced IS NULL OR replaced > $2)", [userId, since]);
  const lines = await db.query("SELECT statement, replaced FROM api.peer_lines WHERE user_id = $1 AND (replaced IS NULL OR replaced > $2)", [userId, since]);
  const kept = cards.rows.map((row: unknown) => cardRow.parse(row));
  const [current, earlier] = [new Map<number, Uint8Array[]>(), new Map<number, Uint8Array[]>()];
  for (const { statement, replaced } of lines.rows.map((row: unknown) => statementRow.parse(row))) {
    const read = core.decodeLineStatement(statement);
    if (!read.ok) {
      throw new Error("a stored line statement doesn't decode, which rule 209 checked before it stored it");
    }
    const into = replaced === null ? current : earlier;
    into.set(read.rotations, [...(into.get(read.rotations) ?? []), read.identity]);
  }
  return {
    rotations: Math.max(fromCards, ...current.keys()),
    newest: kept.find((row) => row.replaced === null)?.card,
    known: new Set(kept.map((row) => hex(row.card))),
    now: current,
    replaced: earlier,
  };
}

/** Whether one of `identities` signed the card a message passed under, as the core says. */
function signedBy(core: Core, { message, card }: NamedMessage, identities: readonly Uint8Array[]): boolean {
  return identities.some((identity) => {
    const checked = core.checkChatMessage(message, card, identity);
    return checked.ok && checked.cardSigned === true;
  });
}

/**
 * Rule 240's marks of each message, at `now`: `check` from the core's check of the message under its card (`unchecked` for any refusal), then how that card
 * stands by the account's chain and its talk cards; `line` from the identities the account's line gives for the card's count of rotations, now or in a line it
 * started over that is still kept; `known` whether the backend stored that card. A message the core refuses has no card it passed under, so its `line` is
 * `none`. The reporter's account is read under their user, the reported one by its account id, and one the backend doesn't hold has nothing to read.
 * Rule 240 says `rotated` by the chain: what is read here is its records, so a rotation whose statement isn't stored yet counts once it is.
 */
export async function markMessages(
  db: Queryable,
  core: Core,
  sides: { readonly reporter: string; readonly reported: Uint8Array },
  messages: readonly NamedMessage[],
  now: number,
): Promise<readonly MarkedMessage[]> {
  const found = await db.query("SELECT id FROM api.users WHERE account = $1", [sides.reported]);
  const other = found.rows.length === 0 ? undefined : z.strictObject({ id: z.string() }).parse(found.rows[0]).id;
  const mine = await heldOf(db, core, sides.reporter, now);
  const theirs = await heldOf(db, core, other, now);
  return messages.map((named) => markOf(core, named, named.mine ? mine : theirs));
}

/** One message's marks from what its sender's records hold. */
function markOf(core: Core, named: NamedMessage, held: Held): MarkedMessage {
  const base = { message: named.message, seq: named.seq, card: named.card, mine: named.mine, known: held.known.has(hex(named.card)) };
  const checked = core.checkChatMessage(named.message, named.card, null);
  if (!checked.ok) {
    return { ...base, check: "unchecked", line: "none" };
  }
  const { rotations } = checked.card;
  return { ...base, check: checkOf(rotations, named.card, held), line: lineOf(core, named, held.now.get(rotations), held.replaced.get(rotations)) };
}

function checkOf(rotations: number, card: Uint8Array, held: Held): ChatEvidenceCheck {
  if (rotations < held.rotations) {
    return "rotated";
  }
  return held.newest !== undefined && same(held.newest, card) ? "current" : "earlier";
}

function lineOf(core: Core, named: NamedMessage, now: readonly Uint8Array[] = [], replaced: readonly Uint8Array[] = []): ChatEvidenceLine {
  if (signedBy(core, named, now)) {
    return "now";
  }
  return signedBy(core, named, replaced) ? "replaced" : "none";
}

/** The bytes an entry's chat evidence takes in a report (rule 208's 4194304): its messages', and each card of it once. */
export function chatBytes(messages: readonly NamedMessage[]): number {
  const cards = new Map(messages.map((each) => [hex(each.card), each.card.length]));
  return messages.reduce((sum, each) => sum + each.message.length, 0) + [...cards.values()].reduce((sum, length) => sum + length, 0);
}

/** Stores an entry's messages with their marks, in the order sent, in one statement, and answers the id the entry names them by. */
export async function storeChatEvidence(
  db: Queryable,
  entry: { readonly report: string; readonly userId: string; readonly chat: string },
  messages: readonly MarkedMessage[],
): Promise<string> {
  const id = encodeBase64url(randomBytes(16));
  // One row a message: its place, then what it holds, each a parameter of its own; the entry, the report, the user and the chat are the first four.
  const width = 7;
  const rows = messages.map((_, n) => `($1, ${n}, $2, $3, $4, ${Array.from({ length: width }, (__, at) => `$${5 + width * n + at}`).join(", ")})`);
  await db.query(
    `INSERT INTO api.person_report_chat_evidence (entry, n, report, user_id, chat, message, seq, card, checked, line, known, mine) VALUES ${rows.join(", ")}`,
    [
      id,
      entry.report,
      entry.userId,
      entry.chat,
      ...messages.flatMap((each) => [Buffer.from(each.message), each.seq, Buffer.from(each.card), each.check, each.line, each.known, each.mine]),
    ],
  );
  return id;
}

const chatRow = z.strictObject({
  entry: z.string(),
  chat: z.string(),
  message: z.instanceof(Uint8Array),
  seq: z.coerce.number().int(),
  card: z.instanceof(Uint8Array),
  checked: z.enum(["unchecked", "current", "earlier", "rotated"]),
  line: z.enum(["now", "replaced", "none"]),
  known: z.boolean(),
  mine: z.boolean(),
});

/** A report's chat evidence by entry, each message in the order sent, as `get_evidence` answers it. */
export async function chatEvidenceOf(
  db: Pick<pg.Pool, "query">,
  report: string,
): Promise<ReadonlyMap<string, { readonly name: string; readonly messages: readonly Record<string, unknown>[] }>> {
  const { rows } = await db.query(
    "SELECT entry, chat, message, seq, card, checked, line, known, mine FROM api.person_report_chat_evidence WHERE report = $1 ORDER BY entry, n",
    [report],
  );
  const byEntry = new Map<string, { name: string; messages: Record<string, unknown>[] }>();
  for (const row of rows.map((each: unknown) => chatRow.parse(each))) {
    const held = byEntry.get(row.entry) ?? { name: row.chat, messages: [] };
    held.messages.push({
      message: encodeBase64url(row.message),
      seq: row.seq,
      card: encodeBase64url(row.card),
      mine: row.mine,
      check: row.checked,
      line: row.line,
      known: row.known,
    });
    byEntry.set(row.entry, held);
  }
  return byEntry;
}
