// The route between two people's Sylos, in a person's own object (the people spec, rules 35 to 47; client protocol rules 1112 to 1115; multiplayer phase 0).
//
// What it keeps, all in this object's own storage and in the clear, so that it can act while it holds no key (rule 45): the blocked and muted lists, the contacts
// with the pin a full device signed and a working copy beside it, the sealed items other Sylos put here, the ids taken from each sender and each sender's counts,
// kept alike for a sender that is blocked or not admitted and for any other (rule 40), the ids it opened, the newest `hello`s that came, and what it last read of
// its own account from the backend. Account ids, item ids, public key values, times and
// counts: no word of the person's or of anyone else's. A sealed item is another account's envelope, kept byte for byte and opened only inside the crypto core.
//
// Every Sylo runs the one loop, and every line of this is the same for every account: each check here protects another person or is a key rule (rule 31).
// Production refuses the route in code.
//
// Rule 40 by construction. What is kept of one sender, `peer_seen` and `peer_senders`, is written, counted and let go by the same statements whether or not the
// sender is blocked or admitted. The flag is read at two places and no other: `#store`, where `applyFlag` (./peer-store.ts) decides whether the envelope's bytes
// are stored and whether the item is charged to the receiver's shared totals; and `#handle`, where an item that already opened is dropped unhandled when its
// sender is no longer admitted. The flag is made of the blocked list and of admission, `#admitted`: the test pairs, and from 1.6 a contact neither moved nor
// changed (rule 38). `#senderView`, which reads everything a sender's answer rests on, names none of them (peers-flag.guard.test.ts holds it to that).
// What a sender is shown it holds is every id taken from it until that id's `exp`, whatever a pass did (from a review of people 1.6): `peer_seen`'s `kept`
// says only whether a pass has reached an id yet, for the pass and the openable count, and no sender's answer reads it. Every decision of what a pass
// reaches and whether a pass is due reads `peer_seen` and the key state alone; the stored envelopes,
// `peer_items`, are read to fetch bytes after the decision and for the receiver's own count of what passed its time.
//
// A Sylo on the person's computer (rule 48; the home spec, rules 77 and 78) runs the same desk in two halves. Its relay, the account's object at the edge,
// which holds no key, is a desk with a `tunnel`: it answers `peerPut` with the same steps, keeps the lists as the runtime last told it and as its own read of the
// backend gives them, and hands each envelope to the runtime instead of opening it. There an id counts as reached when the relay, with a tunnel open,
// reaches it: `#reachHome`, one statement over `peer_seen` and the contacts list alone, which names no flag and no stored envelope, as `#reachIds` is for a pass.
// The half that hands envelopes on, `#handOn`, reads the stored envelopes after that and writes nothing of a sender. The runtime is a desk with a `relay`: it
// checks every pin, line and card it is handed itself, keeps its own working copy and ids opened, opens, and seals what a device asks it to send.
import type { Pinned } from "@sylo/crypto";
import type { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type {
  PeerItemFrame as CameFrame,
  CameItem,
  ContactsFrame,
  ContactsGetFrame,
  ContactsPageFrame,
  ContactsResultFrame,
  ContactsSetFrame,
  PeerItemsFrame,
  PeerResultFrame,
  PeerSendFrame,
} from "@sylo/protocol/client/frames";
import type { PeersReason, RequestsServerFrame } from "@sylo/protocol/client/requests";
import type { OwnChats } from "./chat/own-chats.ts";
import {
  encodeRelayFrame,
  MAX_PEER_ACCOUNTS,
  MAX_PEER_CONTACTS,
  MAX_PEER_LINE,
  MAX_SNAPSHOT_PARTS,
  type PeerAckOutcome,
  type PeerCardFrame,
  type PeerItemFrame,
  type PeerListFrame,
  type PeerPutResultFrame,
  type PeerSelfFrame,
  type PeerSnapshotFrame,
  type PeerStateFrame,
  type PeerToHomeFrame,
  type PeerToRelayFrame,
} from "./home/frames.ts";
import type { Log } from "./log.ts";
import {
  applyFlag,
  DAY_MS,
  HOUR_CALLS,
  HOUR_MS,
  MAX_ENVELOPE_BYTES,
  PEER_KEY_PREFIX,
  type PeerAnswer,
  type SenderView,
  type StoredItem,
  type StoreOutcome,
  senderDecision,
  utcDay,
} from "./peer-store.ts";
import type { PeersWaits } from "./peers-asks.ts";
import { type CardLists, makeCardTables, PeersCards } from "./peers-cards.ts";
import { makeOutboxTables, type OutboxRoad, type OwnWait, PeersOutbox, type PutSaid, type SealTo } from "./peers-outbox.ts";
import { PeerRecords } from "./peers-records.ts";
import type { RecordCopies } from "./sealed-store.ts";
import type { PeerRoute } from "./services/peers.ts";
import type { Service } from "./services/services.ts";
import type { BackendAnswer, Parsed, SyloBackend } from "./sylo-backend.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS peer_lists (
    list TEXT NOT NULL CHECK (list IN ('blocked', 'muted')),
    account BLOB NOT NULL,
    changed INTEGER NOT NULL DEFAULT 0,
    gone INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
    PRIMARY KEY (list, account)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_contacts (
    account BLOB PRIMARY KEY,
    pin BLOB NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('ok', 'moved', 'changed', 'ahead')),
    first BLOB NOT NULL,
    n INTEGER NOT NULL,
    line BLOB NOT NULL,
    rotations INTEGER NOT NULL,
    identity BLOB NOT NULL,
    floor INTEGER NOT NULL,
    epoch INTEGER NOT NULL,
    walked_n INTEGER NOT NULL,
    walked_line BLOB NOT NULL,
    first_statement BLOB,
    tip_statement BLOB,
    card BLOB,
    card_epoch INTEGER,
    learned INTEGER,
    earlier BLOB,
    asked INTEGER
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    at INTEGER NOT NULL,
    exp INTEGER NOT NULL,
    size INTEGER NOT NULL,
    kid BLOB NOT NULL,
    stored INTEGER NOT NULL,
    envelope BLOB NOT NULL,
    UNIQUE (sender, id)
  );
  CREATE INDEX IF NOT EXISTS peer_items_exp ON peer_items (exp);
  CREATE TABLE IF NOT EXISTS peer_seen (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    exp INTEGER NOT NULL,
    kid BLOB NOT NULL,
    held INTEGER NOT NULL CHECK (held IN (0, 1)),
    kept INTEGER NOT NULL CHECK (kept IN (0, 1)),
    charged INTEGER NOT NULL CHECK (charged IN (0, 1)),
    size INTEGER NOT NULL DEFAULT 0,
    UNIQUE (sender, id)
  );
  CREATE INDEX IF NOT EXISTS peer_seen_exp ON peer_seen (exp);
  CREATE TABLE IF NOT EXISTS peer_senders (
    account BLOB PRIMARY KEY,
    calls TEXT NOT NULL,
    day INTEGER NOT NULL,
    items INTEGER NOT NULL,
    charged INTEGER NOT NULL,
    heard INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_opened (
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    exp INTEGER NOT NULL,
    PRIMARY KEY (sender, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_hellos (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    at INTEGER NOT NULL,
    opened INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS peer_records (
    account BLOB PRIMARY KEY,
    pin BLOB NOT NULL,
    n INTEGER NOT NULL,
    first BLOB NOT NULL,
    line TEXT NOT NULL,
    card BLOB,
    earlier BLOB
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_handed (
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    tunnel TEXT,
    after INTEGER,
    PRIMARY KEY (sender, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_told_blocks (
    account BLOB PRIMARY KEY
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_staged (
    kind TEXT NOT NULL CHECK (kind IN ('contact', 'blocked', 'muted')),
    account BLOB NOT NULL,
    pin BLOB,
    state TEXT,
    PRIMARY KEY (kind, account)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_from_cloud (
    kind TEXT NOT NULL CHECK (kind IN ('contact', 'muted')),
    account BLOB NOT NULL,
    PRIMARY KEY (kind, account)
  ) WITHOUT ROWID;
`;

/** Makes the desk's tables where they aren't yet: the desk does at its start, and a test of what a package carries does without one. */
export function makePeerTables(sql: SqlStorage): void {
  sql.exec(SCHEMA);
  // An id taken before sizes were kept counts 0 bytes, stored or not (rule 41): nothing is read from its envelope, or its sender could tell a block.
  if (
    !sql
      .exec("PRAGMA table_info(peer_seen)")
      .toArray()
      .some((column) => column.name === "size")
  ) {
    sql.exec("ALTER TABLE peer_seen ADD COLUMN size INTEGER NOT NULL DEFAULT 0");
  }
  if (
    !sql
      .exec("PRAGMA table_info(peer_senders)")
      .toArray()
      .some((column) => column.name === "taken")
  ) {
    sql.exec("ALTER TABLE peer_senders ADD COLUMN taken TEXT NOT NULL DEFAULT '[]'");
  }
  // What everyone else charged is counted and summed at each put, from this index alone.
  sql.exec(`DROP INDEX IF EXISTS peer_seen_charged; DROP INDEX IF EXISTS peer_seen_charged_live;
    CREATE INDEX IF NOT EXISTS peer_seen_charged_size ON peer_seen (sender, exp, size) WHERE charged = 1`);
  makeOutboxTables(sql);
  makeCardTables(sql);
}

const SELF_KEY = `${PEER_KEY_PREFIX}self`;
const TOTALS_KEY = `${PEER_KEY_PREFIX}totals`;
const NOT_OPENED_KEY = `${PEER_KEY_PREFIX}not_opened`;
const REACH_KEY = `${PEER_KEY_PREFIX}reach`;
const ROTATIONS_KEY = `${PEER_KEY_PREFIX}rotations`;
/** The ids a relay counted toward the day's reach, so an item sent again after `stale_key` is one more call and no new item (the home spec, rule 78). */
const REACH_IDS_KEY = `${PEER_KEY_PREFIX}reach_ids`;
/** Set while this object is a relay that marked what the cloud Sylo before it held (`#markFromCloud`). */
const FROM_CLOUD_KEY = `${PEER_KEY_PREFIX}from_cloud`;
/** The keys a relay keeps beside `RELAY_PEER_TABLES` once the computer took the Sylo (the home spec, rule 13): the account's own as last read, the counts. */
export const RELAY_PEER_KEYS: readonly string[] = [SELF_KEY, TOTALS_KEY, NOT_OPENED_KEY, REACH_KEY, REACH_IDS_KEY, ROTATIONS_KEY, FROM_CLOUD_KEY] as const;

/** The most entries of a list (rule 45). */
const MAX_ENTRIES = 5000;
/** How often the backend is asked for one contact's record, and for the account's own standing, at the most (rules 35 and 42). */
export const ASK_EVERY_MS = 600_000;
/** After a read of the account's own that failed, how long before the next try: a backend that is down is not asked at every item. */
const SELF_RETRY_MS = 30_000;
/** How long a block or an unblock a device made stands against what a read of the backend's list says of that account (rule 45). */
export const BLOCK_GUARD_MS = 60_000;
/** How long a `peers` secret stays at the most (rule 43), and how long a send that was answered `no_keys` is waited for before a pass's end forgets it. */
export const SECRET_MS = 60_000;
/** The least time between two fetches of newer heads for a key id the pinned head doesn't list (rule 39, step 7). */
const HEADS_EVERY_MS = 30_000;
/** The sender's reach of the day: 1000 new items, the one loop's (lab's before it); and its calls of the route (rule 42, step 3). */
export const REACH_ITEMS = 1000;
export const REACH_CALLS = 600;
/** A `hello` lives a day (rule 44). */
const HELLO_LIFE_MS = DAY_MS;
/** The `hello`s kept: the newest 50, for at most 7 days (rule 44). */
const HELLOS_KEPT = 50;
const HELLOS_KEPT_MS = 7 * DAY_MS;
/** A sender that had this many items taken in the hour before one has no alert asked for that one (rule 46). */
const ALERT_ITEMS = 10;
/** The most `peer_send`s one connection is answered in a minute (client protocol, rule 1114). */
const SENDS_A_MINUTE = 10;
const MINUTE_MS = 60_000;
/** The most pages of a contact's line one ask walks: 256 statements each (the crypto objects spec, rule 350). */
const MAX_LINE_PAGES = 8;
/** A page of contacts is cut so that its frame fits the wire: a pin is at most 2731 characters. */
const PAGE_TEXT_BUDGET = 96_000;
/** The kind with no body (rule 44). */
const HELLO = "hello";
/** The most envelopes a relay hands its runtime without an answer (the home spec, rule 77). */
export const HANDED_AT_ONCE = 16;
/**
 * The grid a relay hands on by (the home spec, rule 77), in ms. Far longer than a put's own work (a few ms), so the pass that hands a put's envelope on is
 * never in that put's turn and nothing of it lands on the put's answer; short against what a hello waits for anyway (a release from the person's phone, or
 * the computer coming online), and only while something was taken or answered since the last pass, so an idle relay sets no timer at all.
 */
export const HAND_EVERY_MS = 250;
/** Up to this much is added to each tick at random, so the moment a pass's work lands isn't a known point of the grid. */
export const HAND_JITTER_MS = 50;
/** The most of the runtime's asks a relay holds waiting or running at once (`fromHome`): twice the 16 envelopes it hands unanswered. */
export const HOME_ASKS_WAITING = 32;
/**
 * The most of the runtime's tells a relay holds waiting or running at once (`fromHome`): a whole snapshot of the lists at their largest, `MAX_SNAPSHOT_PARTS`,
 * with the changes and answers around it.
 */
export const HOME_TELLS_WAITING = 512;
/** The most items the runtime holds handed and unanswered: the relay's 16, and room for a tunnel that went and came back meanwhile. */
const HOME_HELD = 64;
/**
 * The most parts of the relay's blocked list the runtime takes (`homeSelf`): twice the list's bound in parts of `MAX_PEER_ACCOUNTS`, room for the device-made
 * entries a relay holds past its own bound for a minute, and two to spare. Past it the list is not taken and the one before stands; it is never cut.
 */
const TOLD_PARTS = (((2 * MAX_ENTRIES + MAX_PEER_ACCOUNTS - 1) / MAX_PEER_ACCOUNTS) | 0) + 2;
/** How many handed ids' first sight the runtime keeps (`#storedAt`): far more than the 16 a relay hands unanswered. */
const SEEN_AT_KEPT = 1024;
/** The longest relay frame (the home spec, rule 2): a `peer_item` past it carries fewer of the line's statements. */
const RELAY_FRAME_BYTES = 131_072;

/** Whose content an item is (rule 47): another person's, named by the sender's account id, never the person's own. */
export function peerSource(account: Uint8Array): `peer:${string}` {
  return `peer:${encodeBase64url(account)}`;
}

/**
 * An item that opened, as its kind is handed it (rule 47): whatever it carries is outside content whose source is another person, never the person's message,
 * instruction or yes, and it starts nothing by itself. Lab keeps every hold of the default mode for this source.
 */
export interface OpenedItem {
  readonly source: `peer:${string}`;
  readonly outside: true;
  readonly from: Uint8Array;
  readonly id: Uint8Array;
  readonly kind: string;
  readonly at: number;
  readonly exp: number;
  readonly body: Uint8Array;
  /** The item as its sender signed it, which a kind with words keeps (rule 68). */
  readonly signed: Uint8Array;
  /** When this Sylo, or its relay, stored it. */
  readonly stored: number;
}

/**
 * What each admitted kind may do. A `hello` has no body. The four with words (rule 64) go into a sealed record and onto a card, and nowhere else: none of them
 * starts a turn or a run, enters a thread, a memory or a prompt, or asks for an alert. There is no way from an item to the model at all, since nothing here hands
 * an item's bytes to anything but this table.
 */
const KINDS: Readonly<Record<string, { readonly reachesModel: false; readonly body: "empty" | "words" }>> = Object.freeze({
  [HELLO]: Object.freeze({ reachesModel: false, body: "empty" }),
  request: Object.freeze({ reachesModel: false, body: "words" }),
  ask: Object.freeze({ reachesModel: false, body: "words" }),
  answer: Object.freeze({ reachesModel: false, body: "words" }),
  withdraw: Object.freeze({ reachesModel: false, body: "words" }),
});

type PersonBody = Parsed<typeof responseSchemas.get_person>;
type SelfBody = Parsed<typeof responseSchemas.get_people_self>;

export interface PeersHost {
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  /** The backend, for the account's own read and a contact's record; none where the object has no backend. */
  readonly backend: Pick<SyloBackend, "peopleSelf" | "person"> | undefined;
  /** The way to another person's Sylo, or this place's word that it has none. */
  readonly route: Service<PeerRoute>;
  heads(): HeadSource;
  /** Whether this deployment refuses the route: production, and any deployment that isn't known. */
  refusesRoute(): boolean;
  now(): number;
  readonly log: Log;
  /** Asks the devices for a sub-intent (client protocol, rule 49). */
  rekey(): void;
  /** What waits for the secret may have changed (`waits`): it was forgotten, or something came to wait for one. */
  waiting(): void;
  /** The object's alarm is to wake for the outbox at `at`. */
  wake(at: number): void;
  /** The way the outbox's records reach the backend; none where the object has no backend of its own. */
  readonly copies?: RecordCopies;
  /** Frames of the cards for every device in sync that speaks `requests`, and for no companion (client protocol, rule 1175). */
  tellCards(frames: readonly RequestsServerFrame[]): void;
  /** The person's to-dos and reminders, for what they make from a card. */
  readonly lists: CardLists;
  /** The `seq` of the main chat's newest message, 0 in an empty one: where a card that comes now stands (rule 69). */
  newestSeq(): Promise<number>;
  /** Whether the person's records are still to be read back from the backend after this storage was lost: nothing opens before, since an answer could name one. */
  owesRecords(): boolean;
  /** The accounts of the person's own `contact` records (rule 59), read when a pin is missing; undefined when they can't be read now. */
  contacts?(): Promise<readonly string[] | undefined>;
  /** A request or a question of the person's counts as sent now (`OutboxHost.sent`). */
  sent(item: { readonly kind: "request" | "ask"; readonly account: string }): void;
  /** The lists, the waiting contacts or the counts changed: every device in sync that speaks `contacts` is told the frame again. */
  changed(): void;
  /** A `hello` came: every open full device's connection that speaks `contacts` is told (client protocol, rule 1115). */
  came(item: CameFrame): void;
  /** A new item was taken, stored or not: `due` when the person is to be alerted of it (rule 46). Told before the put is answered, and acted on after (./peers-alert.ts). */
  alert(due: boolean): void;
  /** The person's chats, where there are any (./chat/own-chats.ts): they hear each change of the lists, each whole take of them, and what the backend says of the account. */
  readonly chats?: Pick<OwnChats, "changed" | "listsTaken" | "selfAsked">;
  /** A relay's (the home spec, rule 77): the tunnel to the home's runtime, which opens and seals what the relay can't. */
  readonly tunnel?: PeersTunnel;
  /** At home (the home spec, rules 77 and 78): the runtime's way to its relay, which answers the route and makes its calls. */
  readonly relay?: PeersRelay;
}

/** A relay's tunnel to its runtime (the home spec, rules 77 and 78). */
export interface PeersTunnel {
  /** The open tunnel's id, when one is open at a minor that carries the route. */
  open(): string | undefined;
  /** A frame of the route to the open tunnel: false when none is open. */
  toHome(frame: PeerToHomeFrame): boolean;
  /** The relay's alarm is set again: an envelope waits to be handed on (`homeDue`). */
  schedule(): void;
}

/** The runtime's way to its relay (the home spec, rules 77 and 78): ./at-home/peers.ts. */
export interface PeersRelay {
  ready(to: Uint8Array): Promise<PeerCardFrame | undefined>;
  /** `unsent` is told when no tunnel took the item, so that it never left. */
  hand(to: Uint8Array, envelope: Uint8Array, unsent?: () => void): Promise<PeerPutResultFrame | undefined>;
  tell(frame: Extract<PeerToRelayFrame, { readonly type: "peer_ack" | "peer_state" | "peer_list" | "peer_snapshot" }>): boolean;
}

/** An envelope the runtime was handed and hasn't answered yet: in memory alone, since the relay keeps it until the answer (the home spec, rule 77). */
interface HandedItem {
  readonly from: Uint8Array;
  readonly id: Uint8Array;
  readonly kid: Uint8Array;
  readonly envelope: Uint8Array;
  readonly stored: number;
}

/** How many reads of a record that reach the backend a hand-on pass has left, and whether it left an envelope for want of one. */
interface RecordAsks {
  left: number;
  skipped: boolean;
}

/** A contact's record as a relay last read it (the home spec, rule 77): from the pinned number on, and its newest card and the one before. */
interface RecordRow {
  readonly n: number;
  readonly first: Uint8Array;
  readonly line: readonly string[];
  readonly card: Uint8Array | undefined;
  readonly earlier: Uint8Array | undefined;
}

interface SelfRead {
  readonly at: number;
  readonly restricted: boolean;
  readonly termsOk: boolean;
  readonly card?: string;
  readonly testPeers: readonly string[];
}

interface ContactRow {
  readonly account: Uint8Array;
  readonly pin: Uint8Array;
  readonly state: "ok" | "moved" | "changed" | "ahead";
  readonly first: Uint8Array;
  readonly n: number;
  readonly line: Uint8Array;
  readonly rotations: number;
  readonly identity: Uint8Array;
  readonly floor: number;
  readonly epoch: number;
  readonly walkedN: number;
  readonly walkedLine: Uint8Array;
  readonly firstStatement: Uint8Array | undefined;
  readonly tipStatement: Uint8Array | undefined;
  readonly card: Uint8Array | undefined;
  readonly cardEpoch: number | undefined;
  readonly learned: number | undefined;
  readonly earlier: Uint8Array | undefined;
  readonly asked: number | undefined;
}

/** An id taken from a sender that no pass has reached yet, as `peer_seen` keeps it (rule 40): all a pass decides by, with the key state. */
interface UnreachedId {
  readonly sender: Uint8Array;
  readonly kid: Uint8Array;
  readonly exp: number;
}

/** What a send comes to: the device's answer, the item's id, and whether the devices are to be asked for the secret again once the send let go of it. */
interface SendOutcome {
  readonly result: PeerResultFrame["result"];
  readonly id?: Uint8Array;
  readonly rekey?: boolean;
}

/** A sender's counts (rule 41): one row, written and let go alike for a sender that is blocked or not admitted and for any other. */
interface SenderRow {
  /** Whether the row is there. */
  readonly known: boolean;
  readonly calls: number[];
  readonly day: number;
  /** The new ids taken from it this UTC day, stored or not. */
  readonly items: number;
  /** How many of them were charged to the receiver's day total: the sender's own part of that total, which `#block` takes back out. */
  readonly charged: number;
  /** When its newest items within the hour were taken, `ALERT_ITEMS` at most, stored or not: whether the next asks for an alert (rule 46). */
  readonly taken: readonly number[];
}

/** What asking for a contact's record came to. */
type Asked = "read" | "limited" | "failed" | "none" | "moved" | "changed";

function bytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new Error("a stored value that isn't bytes");
}

/** A contact's state once a pin is taken: a pin under the same identity mends no move, which only a pin that walks the handoff does (rule 35, step 4). */
function stateAfterPin(same: ContactRow | undefined, ahead: boolean): ContactRow["state"] {
  if (same?.state === "moved") {
    return "moved";
  }
  return ahead ? "ahead" : "ok";
}

/** A contact's state once its line was walked: moved before a handoff, ahead of the pin over `set` statements, or as it was. */
function stateAfterWalk(contact: ContactRow, walked: { readonly moved: boolean; readonly n: number }): ContactRow["state"] {
  // A walk never mends a move or a change: only a device's pin that walks the handoff does, or the contact's removal (rule 35, steps 4 and 5).
  if (contact.state === "moved" || contact.state === "changed") {
    return contact.state;
  }
  if (walked.moved) {
    return "moved";
  }
  if (walked.n > contact.n) {
    return "ahead";
  }
  return contact.state === "ahead" ? "ok" : contact.state;
}

/** What an ask comes to when a page of the record couldn't be read: what the pages before it gave, the backend's own word, or a failure. */
function unread(code: string, outcome: Asked): Asked {
  const said = code === "person_unknown" || code === "person_gone";
  return said || outcome !== "none" ? outcome : "failed";
}

/** Why an item was left stored and uncounted, for the log. */
const UNCOUNTED: Readonly<Partial<Record<Asked, string>>> = Object.freeze({ limited: "ask_limited", failed: "ask_failed" });

/**
 * The contact's newest card, when it is at least the card the pin was signed over (rule 35): a pin of a higher card epoch than the card held means the record
 * is asked for first, so the newer card is verified, and the one before it gets its 15 minutes, before anything is sealed to or opened from that contact.
 */
function usableCard(contact: ContactRow): Uint8Array | undefined {
  return contact.card !== undefined && (contact.cardEpoch ?? -1) >= contact.epoch ? contact.card : undefined;
}

const optionalBytes = (value: unknown): Uint8Array | undefined => (value === null || value === undefined ? undefined : bytes(value));
const optionalNumber = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));
/** Bytes as SQLite takes a BLOB: a buffer of exactly these bytes. */
const blob = (value: Uint8Array): ArrayBuffer => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
const blobOrNull = (value: Uint8Array | undefined): ArrayBuffer | null => (value === undefined ? null : blob(value));

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

function numbers(text: unknown): number[] {
  try {
    const parsed: unknown = JSON.parse(String(text));
    return Array.isArray(parsed) ? parsed.filter((each): each is number => typeof each === "number" && Number.isSafeInteger(each)) : [];
  } catch {
    return [];
  }
}

function account32(text: string): Uint8Array | undefined {
  const decoded = decodeBase64url(text);
  return decoded !== undefined && decoded.length === 32 ? decoded : undefined;
}

export class PeersDesk {
  readonly #host: PeersHost;
  readonly #sql: SqlStorage;
  readonly #kv: DurableObjectStorage["kv"];
  /** Whether the account's own was read from the backend since this object started (rules 42 and 45): each activation reads it once. */
  #selfReadHere: boolean = false;
  #selfTriedAt = Number.NEGATIVE_INFINITY;
  /** When a `peerPut` last read the account's chain and failed (rule 39, step 2): not read again for `SELF_RETRY_MS`; in memory, so a restart forgets it. */
  #chainTriedAt = Number.NEGATIVE_INFINITY;
  #selfReading: Promise<void> | undefined;
  /** When newer heads were last fetched for a key id the pinned head doesn't list (rule 39, step 7); in memory, so a restart forgets it. */
  #headsAskedAt = Number.NEGATIVE_INFINITY;
  /** When a send was last answered `no_keys`: a secret that comes within `SECRET_MS` is kept for that send past a pass's end (client protocol, rule 1114). */
  #sendAwaitedAt = Number.NEGATIVE_INFINITY;
  /** The timer that forgets a `peers` secret a minute after it was released, whatever is under way (rule 43). */
  #forgetting: ReturnType<typeof setTimeout> | undefined;
  /** How many sends and passes are using the `peers` secret now: it is forgotten when the last ends, and at `SECRET_MS` whatever they do. */
  #using = 0;
  /**
   * Which release of the secret `#using` counts for: one more at every reset (the minute's timer, a rotation, the last user's end). A send or a pass that
   * began before a reset ends without touching the count of those that began after it.
   */
  #generation = 0;
  /** The accounts a device blocked or unblocked while a read of the backend's list is out: that read's word for them is not taken, however long it took. */
  #crossed: Set<string> | undefined;
  /** When a read of the backend's list last left a device's change standing: the list is read again once `BLOCK_GUARD_MS` has passed since. */
  #guardedAt: number | undefined;
  /** Opening passes run one at a time. */
  #passing: Promise<void> = Promise.resolve();
  /** When each connection's `peer_send`s of the last minute came: the connection's own rate (client protocol, rule 1114), gone with the connection. */
  readonly #sends = new WeakMap<object, number[]>();
  /** A relay's: the envelopes are handed on one pass at a time, and the runtime's frames are taken in the order they came (the home spec, rule 77). */
  #handing: Promise<void> = Promise.resolve();
  /** Whether the relay may have something to hand on since its last pass, and the hand-on's next tick (`#handSoon`): in memory, so a restart forgets them. */
  #handDue: boolean = false;
  #handTimer: ReturnType<typeof setTimeout> | undefined;
  #fromHome: Promise<void> = Promise.resolve();
  /** How many of the runtime's asks, and of its tells, wait or run now (`fromHome`). */
  #asksWaiting = 0;
  #tellsWaiting = 0;
  /** The part of the runtime's lists a relay takes next (`peer_snapshot`); -1 waits for a part 0. In memory: a relay that started again waits for the next. */
  #snapshotNext = -1;
  /** The tunnel a snapshot's part 0 came on: its other parts are taken from that tunnel alone. */
  #snapshotTunnel: string | undefined;
  /** One more each time what was kept aside of a snapshot is dropped: a take that waited sees it went (`#takeSnapshot`). */
  #stagedGeneration = 0;
  /** At home: the envelopes the relay handed and the runtime hasn't answered, by sender and id, in memory alone (the home spec, rule 77). */
  readonly #handed = new Map<string, HandedItem>();
  /** At home: when the runtime first saw each handed id, the newest `SEEN_AT_KEPT`, in memory alone (`#storedAt`). */
  readonly #seenAt = new Map<string, number>();
  /** At home: the parts of the relay's blocked list come so far, taken whole at the last (`homeSelf`). */
  #toldBlocks: string[] | undefined;
  /** How many parts of it came, and whether a list past `TOLD_PARTS` is being let pass to its last part. */
  #toldParts = 0;
  #toldOverflow = false;

  /** The use of the secret that an open release began while no pass could run yet (`#mayOpen`). */
  #passOwed: number | undefined;

  /** What the person sends with words, kept until it is sent (rules 66 to 69), and what came with words (rules 65 to 73). */
  readonly outbox: PeersOutbox;
  readonly cards: PeersCards;

  constructor(host: PeersHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#kv = host.storage.kv;
    makePeerTables(this.#sql);
    this.#markFromCloud();
    const records = new PeerRecords({ storage: host.storage, keys: host.keys, copies: host.copies });
    this.outbox = new PeersOutbox({
      storage: host.storage,
      keys: host.keys,
      records,
      road: this.#road(),
      now: () => host.now(),
      log: host.log,
      wake: (at) => host.wake(at),
      sent: (item) => host.sent(item),
      waiting: (first) => {
        if (first) {
          host.rekey();
        } else {
          host.waiting();
        }
      },
    });
    this.cards = new PeersCards({
      storage: host.storage,
      records,
      outbox: this.outbox,
      keys: host.keys,
      now: () => host.now(),
      log: host.log,
      owed: () => host.owesRecords(),
      lists: host.lists,
      tell: (frames) => host.tellCards(frames),
    });
  }

  /**
   * As a cloud Sylo becomes its relay, the contacts and mutes it held are marked (the home spec, rule 77). No package carries them, so the computer begins with
   * neither: until it names one, its lists leave that one standing here, and nothing of that contact is handed on, which it would answer `moved`. Back in the
   * cloud the lists are the Sylo's own again, and the marks go.
   */
  #markFromCloud(): void {
    const relay = this.#host.tunnel !== undefined;
    if ((this.#kv.get(FROM_CLOUD_KEY) === true) === relay) {
      return;
    }
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM peer_from_cloud");
      if (relay) {
        this.#sql.exec("INSERT INTO peer_from_cloud (kind, account) SELECT 'contact', account FROM peer_contacts");
        this.#sql.exec("INSERT INTO peer_from_cloud (kind, account) SELECT 'muted', account FROM peer_lists WHERE list = 'muted'");
        this.#kv.put(FROM_CLOUD_KEY, true);
      } else {
        this.#kv.delete(FROM_CLOUD_KEY);
      }
    });
  }

  /** The computer named an account its cloud Sylo had as a contact or muted: from here on its word for it is the only one. */
  #named(kind: "contact" | "muted", account: Uint8Array): void {
    this.#sql.exec("DELETE FROM peer_from_cloud WHERE kind = ? AND account = ?", kind, blob(account));
  }

  // What is kept of the account's own.

  #self(): SelfRead | undefined {
    const kept: unknown = this.#kv.get(SELF_KEY);
    if (typeof kept !== "object" || kept === null) {
      return undefined;
    }
    const { at, restricted, termsOk, card, testPeers } = kept as Record<string, unknown>;
    if (typeof at !== "number" || typeof restricted !== "boolean" || typeof termsOk !== "boolean" || !Array.isArray(testPeers)) {
      return undefined;
    }
    return {
      at,
      restricted,
      termsOk,
      ...(typeof card === "string" ? { card } : {}),
      testPeers: testPeers.filter((each): each is string => typeof each === "string"),
    };
  }

  /**
   * The account's own read (the backend API spec, rule 207): its blocks, which are taken as the blocked list, its standing, its card and its test pairs, in one
   * request that names no other account. Once for each activation, then at most once in `ASK_EVERY_MS`; a read that fails leaves what was kept.
   */
  async #readSelf(now: number): Promise<void> {
    // A read under way is waited for, whoever started it: an item put while the first read is out must not be judged by lists that aren't read yet.
    if (this.#selfReading !== undefined) {
      await this.#selfReading;
      return;
    }
    const backend = this.#host.backend;
    const kept = this.#self();
    // Every span is measured both ways: a clock that went backwards makes a read due, and never puts one off.
    const guard = this.#guardedAt !== undefined && Math.abs(now - this.#guardedAt) > BLOCK_GUARD_MS;
    const due = !this.#selfReadHere || kept === undefined || Math.abs(now - kept.at) > ASK_EVERY_MS || guard;
    if (backend === undefined || !due || Math.abs(now - this.#selfTriedAt) < SELF_RETRY_MS) {
      return;
    }
    this.#selfReading ??= this.#readSelfOnce(backend, now).finally(() => {
      this.#selfReading = undefined;
      this.#crossed = undefined;
    });
    await this.#selfReading;
  }

  /**
   * One read of the account's own, which never rejects: an answer that can't be taken (a body of the wrong shape, storage that throws) is logged and leaves
   * what was kept, as a failed read does, so a send or a put that waits on it is still answered.
   */
  async #readSelfOnce(backend: Pick<SyloBackend, "peopleSelf">, now: number): Promise<void> {
    try {
      await this.#readSelfAnswer(backend, now);
    } catch {
      this.#host.log("peers.self", { ok: false, code: "untaken" });
    }
  }

  async #readSelfAnswer(backend: Pick<SyloBackend, "peopleSelf">, now: number): Promise<void> {
    this.#selfTriedAt = now;
    const crossed = new Set<string>();
    this.#crossed = crossed;
    const toChats = this.#host.chats?.selfAsked();
    const answer = await backend.peopleSelf().catch((): BackendAnswer<SelfBody> => ({ ok: false, status: 0, code: "unreachable" }));
    if (!answer.ok) {
      this.#host.log("peers.self", { ok: false, code: answer.code });
      return;
    }
    const taken = answer.body;
    const landed = this.#host.now();
    const read: SelfRead = {
      at: landed,
      restricted: taken.restricted,
      termsOk: taken.terms_ok,
      ...(taken.card === undefined ? {} : { card: taken.card }),
      testPeers: taken.test_peers ?? [],
    };
    const guarded = this.#host.storage.transactionSync(() => {
      this.#kv.put(SELF_KEY, read);
      return this.#takeBlocks(
        taken.blocks.flatMap((text) => account32(text) ?? []),
        landed,
        crossed,
      );
    });
    // A device's change stood against this answer: the list is read again once its minute has passed, and that read's word is taken.
    this.#guardedAt = guarded ? landed : undefined;
    this.#selfReadHere = true;
    this.#selfTriedAt = Number.NEGATIVE_INFINITY;
    this.#host.log("peers.self", { ok: true, blocks: taken.blocks.length, pairs: read.testPeers.length, card: read.card !== undefined, guarded });
    this.#tellSelf();
    this.#host.changed();
    toChats?.(taken);
  }

  /**
   * The backend's list of blocks becomes the blocked list (rule 45), but for the accounts a device of the person's blocked or unblocked in the last
   * `BLOCK_GUARD_MS`, or while this read was out: there the device's word stands, and `true` is given so that the list is read again after that time. Each
   * account newly on the list is blocked as a device's `add` blocks it. A time is compared both ways, so a clock that went backwards holds nothing up: an
   * entry stamped later than the clock now reads is the backend's to decide, and the list is read again soon all the same.
   */
  #takeBlocks(blocks: readonly Uint8Array[], now: number, crossed: ReadonlySet<string>): boolean {
    const wanted = new Set(blocks.map(encodeBase64url));
    // Newest first, so that past `MAX_ENTRIES` the oldest go (an entry the backend's list gave has no time of its own, and is oldest); a device's own change
    // of the last minute, or one this read crossed, is never trimmed.
    const rows = this.#sql.exec("SELECT account, changed, gone FROM peer_lists WHERE list = 'blocked' ORDER BY changed DESC, account").toArray();
    const known = new Set<string>();
    let guarded = false;
    let listed = 0;
    for (const row of rows) {
      const account = bytes(row.account);
      const name = encodeBase64url(account);
      known.add(name);
      const changed = Number(row.changed);
      const kept = this.#takeEntry(account, { changed, gone: Number(row.gone) === 1 }, { now, crossed: crossed.has(name), wanted: wanted.has(name) });
      guarded ||= kept.guarded;
      const standing = changed !== 0 && (crossed.has(name) || Math.abs(now - changed) <= BLOCK_GUARD_MS);
      if (kept.blocked && (listed < MAX_ENTRIES || standing)) {
        listed += 1;
      } else if (kept.blocked) {
        this.#sql.exec("DELETE FROM peer_lists WHERE list = 'blocked' AND account = ?", blob(account));
      }
    }
    for (const account of blocks) {
      const name = encodeBase64url(account);
      // Unblocked by a device while the read was out, and the mark's own minute already over: still the device's word, until the next read.
      guarded ||= !known.has(name) && crossed.has(name);
      if (!known.has(name) && !crossed.has(name) && listed < MAX_ENTRIES) {
        this.#block(account, 0);
        listed += 1;
        known.add(name);
      }
    }
    return guarded;
  }

  /**
   * One entry of the blocked list against a read's answer for its account. A device's own change of the last `BLOCK_GUARD_MS`, or one the read crossed,
   * stands (`changed` 0 is an entry the backend's list gave: no device's). Otherwise the answer is taken: the entry stays, goes, or comes back as a block.
   */
  #takeEntry(
    account: Uint8Array,
    entry: { readonly changed: number; readonly gone: boolean },
    read: { readonly now: number; readonly crossed: boolean; readonly wanted: boolean },
  ): { readonly blocked: boolean; readonly guarded: boolean } {
    if (entry.changed !== 0 && (read.crossed || Math.abs(read.now - entry.changed) <= BLOCK_GUARD_MS)) {
      return { blocked: !entry.gone, guarded: true };
    }
    // Stamped later than the clock now reads: the clock went back. The answer is taken, and the list is read again soon.
    const guarded = entry.changed > read.now;
    if (!entry.gone && read.wanted) {
      return { blocked: true, guarded };
    }
    this.#sql.exec("DELETE FROM peer_lists WHERE list = 'blocked' AND account = ?", blob(account));
    if (entry.gone && read.wanted) {
      this.#block(account, 0);
    }
    return { blocked: read.wanted, guarded };
  }

  /**
   * The account's own newest card, as last read, when it verifies against the pinned chain (the crypto objects spec, rule 347): the card a send signs under. None
   * after a rotation of the account's own until the new identity's is read (rule 45).
   */
  #ownCard(): { readonly card: Uint8Array; readonly epoch: number } | undefined {
    const text = this.#self()?.card;
    const card = text === undefined ? undefined : decodeBase64url(text);
    if (card === undefined) {
      return undefined;
    }
    const verified = this.#host.keys.verifyOwnCard(card);
    return verified.ok ? { card, epoch: verified.epoch } : undefined;
  }

  /**
   * A rotation of the account's own (the people spec, rules 35 and 45; the crypto objects spec, rules 349 and 355): every pin signed before it stops counting, so
   * the contacts list is emptied until the kept device signs each again, and the account's own card is forgotten until the new identity's is read. What other
   * Sylos sealed here stays, unopened, and opens through the rotation's link once its sender is pinned again; the ids taken, the ids opened and the senders'
   * counts stay as they are, so no item is taken or opened twice across a rotation and no count is reset by one.
   */
  rotated(): void {
    const now = this.#host.keys.rotations();
    // No chain pinned and no count kept: nothing is known of a rotation, so nothing is compared and nothing is written. Taken as 0, the first count read
    // after it would look like a rotation and empty the contacts list.
    if (now === undefined) {
      return;
    }
    const kept: unknown = this.#kv.get(ROTATIONS_KEY);
    if (typeof kept === "number" && now > kept) {
      this.#host.storage.transactionSync(() => {
        this.#sql.exec("DELETE FROM peer_contacts");
        const read = this.#self();
        if (read !== undefined) {
          const { card: _card, ...rest } = read;
          this.#kv.put(SELF_KEY, rest);
        }
        this.#kv.put(ROTATIONS_KEY, now);
      });
      // A secret of before the rotation signs nothing more (rule 355), and the new identity's card is read at the next use.
      this.#forget();
      this.#selfReadHere = false;
      this.#host.log("peers.rotated", { rotations: now });
      this.#host.changed();
      return;
    }
    if (typeof kept !== "number" || now !== kept) {
      this.#kv.put(ROTATIONS_KEY, now);
    }
  }

  // The lists.

  #list(list: "blocked" | "muted"): Uint8Array[] {
    return this.#sql
      .exec("SELECT account FROM peer_lists WHERE list = ? AND gone = 0 ORDER BY account", list)
      .toArray()
      .map((row) => bytes(row.account));
  }

  #count(table: "peer_lists" | "peer_contacts", list?: "blocked" | "muted"): number {
    const rows =
      list === undefined
        ? this.#sql.exec(`SELECT COUNT(*) AS n FROM ${table}`)
        : this.#sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = ? AND gone = 0", list);
    return Number(rows.one().n);
  }

  #listed(list: "blocked" | "muted", account: Uint8Array): boolean {
    const listed = this.#sql.exec("SELECT 1 FROM peer_lists WHERE list = ? AND account = ? AND gone = 0", list, blob(account)).toArray().length > 0;
    // At home the blocks the relay holds count too, those made only at the backend among them (the home spec, rule 77). Both are read every time, so the
    // work of reading the flag is the same whichever way it stands.
    const told = this.#sql.exec("SELECT 1 FROM peer_told_blocks WHERE account = ?", blob(account)).toArray().length > 0;
    return listed || (list === "blocked" && told);
  }

  #contact(account: Uint8Array): ContactRow | undefined {
    const row = this.#sql.exec("SELECT * FROM peer_contacts WHERE account = ?", blob(account)).toArray()[0];
    return row === undefined ? undefined : contactOf(row);
  }

  /**
   * Whether a sender is admitted (rule 38): the other account of one of this account's test pairs, and from 1.6 a contact whose pin is neither moved nor
   * changed, the same test as rule 43's openable. A test pair is admitted for `hello` alone (`#handle`). Read by `#hidden` alone, so a contact
   * changes what the flag says and not where it is read: a removed, moved or changed contact is handled as a stranger is, a blocked one as any blocked sender.
   * Both halves are read every time, and of the contact its state alone.
   */
  #admitted(account: Uint8Array): boolean {
    const paired = this.#self()?.testPeers.includes(encodeBase64url(account)) === true;
    const contact = this.#contactState(account);
    return paired || contact === "ok" || contact === "ahead";
  }

  /** A contact's state alone, for admission: no pin, no card and no line, undefined for an account that is no contact. */
  #contactState(account: Uint8Array): string | undefined {
    const row = this.#sql.exec("SELECT state FROM peer_contacts WHERE account = ?", blob(account)).toArray()[0];
    return row === undefined ? undefined : String(row.state);
  }

  /** Whether what a sender left here may be opened (rule 43): it has a pin and is neither moved nor changed. */
  #openable(contact: ContactRow | undefined): contact is ContactRow {
    return contact !== undefined && (contact.state === "ok" || contact.state === "ahead");
  }

  /**
   * The flag of rule 40: whether a sender is on the blocked list or isn't admitted. `#store` reads it once, for `applyFlag`; nothing that answers a sender does.
   */
  #hidden(account: Uint8Array): boolean {
    // Both halves are read every time, whichever way the first stands.
    const blocked = this.#listed("blocked", account);
    const admitted = this.#admitted(account);
    return blocked || !admitted;
  }

  /**
   * Blocks an account from this second (rule 40): the envelopes the Sylo holds from it are dropped unopened, and what they charged to the receiver's shared
   * totals is taken back out. Nothing of the sender's own is touched: its ids stay taken until their `exp` and count as held exactly as before, and
   * its row keeps its calls, its day, its items and when it was last heard from. So neither its answers nor how long its counts last say anything of the
   * block. `changed` is when a device made the block, or 0 for one the backend's list gave.
   */
  #block(account: Uint8Array, changed: number): void {
    const sender = blob(account);
    this.#sql.exec(
      "INSERT INTO peer_lists (list, account, changed, gone) VALUES ('blocked', ?, ?, 0) ON CONFLICT (list, account) DO UPDATE SET changed = excluded.changed, gone = 0",
      sender,
      changed,
    );
    this.cards.removed([account]);
    this.#sql.exec("DELETE FROM peer_items WHERE sender = ?", sender);
    this.#sql.exec("UPDATE peer_seen SET charged = 0 WHERE sender = ? AND charged = 1", sender);
    const row = this.#sql.exec("SELECT day, charged FROM peer_senders WHERE account = ?", sender).toArray()[0];
    if (row === undefined || Number(row.charged) === 0) {
      return;
    }
    const totals = this.#totals(this.#host.now());
    if (Number(row.day) === totals.day) {
      this.#kv.put(TOTALS_KEY, { day: totals.day, items: Math.max(0, totals.items - Number(row.charged)) });
    }
    // The one column of the row that is the receiver's and not the sender's: its part of the day's total.
    this.#sql.exec("UPDATE peer_senders SET charged = 0 WHERE account = ?", sender);
  }

  /** The lists' sizes, the contacts that wait on a device, and what could be opened (client protocol, rule 1112). */
  frame(): ContactsFrame {
    this.rotated();
    const now = this.#host.now();
    // What is past its time goes whenever the lists are told, not only at the next item or pass.
    this.#sweep(now);
    const waiting = this.#sql
      .exec("SELECT account, state, walked_n, walked_line FROM peer_contacts WHERE state != 'ok' ORDER BY account LIMIT 200")
      .toArray()
      .map((row) => {
        const account = encodeBase64url(bytes(row.account));
        return row.state === "ahead"
          ? { account, state: "ahead" as const, n: Number(row.walked_n), line: encodeBase64url(bytes(row.walked_line)) }
          : { account, state: row.state === "moved" ? ("moved" as const) : ("changed" as const) };
      });
    const own = this.#self();
    const card = this.#ownCard();
    const testPeers = (own?.testPeers ?? []).slice(0, 64);
    return {
      type: "contacts",
      blocked: this.#count("peer_lists", "blocked"),
      muted: this.#count("peer_lists", "muted"),
      contacts: this.#count("peer_contacts"),
      waiting,
      ...(card === undefined ? {} : { card: card.epoch }),
      ...(testPeers.length === 0 ? {} : { testPeers }),
      // At home, what the relay handed and no pass has opened yet: the ids a relay holds are its own to reach (the home spec, rule 77).
      openable: this.#openableCount(now),
      notOpened: this.#notOpened(),
    };
  }

  /**
   * What a pass would come to: every id taken from a sender whose items could be opened that no pass has reached yet, stored or not, so that a pass comes due for
   * a sender's ids whether or not its envelopes were kept (rule 40). Read from what is kept of each sender, never from the stored envelopes. The contacts
   * are named as a set so that only their ids are walked, and not those of every stranger.
   */
  #openableCount(now: number): number {
    const reached = this.#sql.exec(
      "SELECT COUNT(*) AS n FROM peer_seen WHERE kept = 1 AND exp > ? AND sender IN (SELECT account FROM peer_contacts WHERE state IN ('ok', 'ahead'))",
      now,
    );
    return Number(reached.one().n) + this.#homeOpenable();
  }

  /**
   * What waits for a release of the secret now, for each reason (client protocol, rule 1170): a send that was just answered `no_keys` or an item the outbox
   * could seal, and items a pass could open. While a secret that serves it is held, nothing waits.
   */
  waits(): PeersWaits {
    const now = this.#host.now();
    const keys = this.#host.keys;
    return {
      send: keys.peersHeld() === undefined && (Math.abs(now - this.#sendAwaitedAt) <= SECRET_MS || this.outbox.waitsForSecret()),
      open: this.#mayOpen() && keys.peersHeld(undefined, "open") === undefined && this.#openableCount(now) > 0,
    };
  }

  /** A page of a list, in increasing order of the account ids' bytes (client protocol, rule 1112). */
  page(frame: ContactsGetFrame): ContactsPageFrame {
    this.rotated();
    const after = frame.after === undefined ? undefined : account32(frame.after);
    const from = after === undefined ? new Uint8Array() : after;
    if (frame.list !== "contacts") {
      const rows = this.#sql
        .exec("SELECT account FROM peer_lists WHERE list = ? AND gone = 0 AND account > ? ORDER BY account LIMIT ?", frame.list, blob(from), frame.limit + 1)
        .toArray();
      return {
        type: "contacts_page",
        list: frame.list,
        entries: rows.slice(0, frame.limit).map((row) => ({ account: encodeBase64url(bytes(row.account)) })),
        more: rows.length > frame.limit,
      };
    }
    const rows = this.#sql
      .exec("SELECT account, state, pin FROM peer_contacts WHERE account > ? ORDER BY account LIMIT ?", blob(from), frame.limit + 1)
      .toArray();
    const entries: { account: string; state: ContactRow["state"]; pin: string }[] = [];
    let text = 0;
    for (const row of rows.slice(0, frame.limit)) {
      const pin = encodeBase64url(bytes(row.pin));
      if (entries.length > 0 && text + pin.length > PAGE_TEXT_BUDGET) {
        break;
      }
      text += pin.length;
      entries.push({ account: encodeBase64url(bytes(row.account)), state: String(row.state) as ContactRow["state"], pin });
    }
    return { type: "contacts_page", list: "contacts", entries, more: rows.length > entries.length };
  }

  /** Adds an account to a list or takes it out (client protocol, rule 1113). It needs no key. */
  async set(frame: ContactsSetFrame): Promise<ContactsResultFrame> {
    const refused = (code: "own_account" | "list_full" | "invalid_pin", detail?: string): ContactsResultFrame => ({
      type: "contacts_result",
      requestId: frame.requestId,
      code,
      ...(detail === undefined ? {} : { detail }),
    });
    const account = account32(frame.account);
    if (account === undefined) {
      return refused("invalid_pin", "malformed");
    }
    if (sameBytes(account, this.#host.keys.account)) {
      return refused("own_account");
    }
    this.rotated();
    const outcome = frame.list === "contacts" ? await this.#setContact(frame, account) : this.#setListed(frame.list, frame.op, account);
    this.#host.log("peers.list", { list: frame.list, op: frame.op, ok: outcome === undefined, ...(outcome === undefined ? {} : { code: outcome.code }) });
    if (outcome !== undefined) {
      return refused(outcome.code, outcome.detail);
    }
    // At home the relay keeps the lists for its store-time checks as the runtime tells it, a full device's change over its channel (the home spec, rule 77).
    this.#host.relay?.tell(listFrame(frame));
    // And the contact's state, `ok` among them: a pin a device signed again clears what the relay marked from an answer (the home spec, rule 78).
    const pinned = frame.list === "contacts" && frame.op === "add" && this.#host.relay !== undefined ? this.#contact(account) : undefined;
    if (pinned !== undefined) {
      this.#tellState(pinned);
    }
    this.#host.changed();
    this.#host.chats?.changed({ list: frame.list, op: frame.op, account: encodeBase64url(account), forget: frame.op === "remove" && frame.forget === true });
    return { type: "contacts_result", requestId: frame.requestId, ok: true };
  }

  /** Whether the person muted this account: the one list of them, which their chats show too (the chats spec, rule 29). */
  muted(account: Uint8Array): boolean {
    return this.#listed("muted", account);
  }

  #setListed(list: "blocked" | "muted", op: "add" | "remove", account: Uint8Array): { readonly code: "list_full"; readonly detail?: string } | undefined {
    const now = this.#host.now();
    if (list === "muted") {
      if (op === "remove") {
        this.#sql.exec("DELETE FROM peer_lists WHERE list = 'muted' AND account = ?", blob(account));
        return undefined;
      }
      if (this.#listed("muted", account)) {
        return undefined;
      }
      if (this.#count("peer_lists", "muted") >= MAX_ENTRIES) {
        return { code: "list_full" };
      }
      this.#sql.exec("INSERT OR IGNORE INTO peer_lists (list, account, changed, gone) VALUES ('muted', ?, ?, 0)", blob(account), now);
      return undefined;
    }
    // A device's word for this account stands against a read of the backend's list for `BLOCK_GUARD_MS` from now, and against any read that is out now.
    this.#crossed?.add(encodeBase64url(account));
    if (op === "remove") {
      // Nothing but the list changes (rule 40). The entry stays as a mark of when the device took the account out, so a read can't put it back meanwhile.
      this.#sql.exec(
        "INSERT INTO peer_lists (list, account, changed, gone) VALUES ('blocked', ?, ?, 1) ON CONFLICT (list, account) DO UPDATE SET changed = excluded.changed, gone = 1",
        blob(account),
        now,
      );
      this.#sweepMarks(now);
      return undefined;
    }
    // The person's own list, as its devices wrote it, holds 5000 at most: the blocks a relay told this computer are beside it and count toward none.
    const own = this.#sql.exec("SELECT 1 FROM peer_lists WHERE list = 'blocked' AND account = ? AND gone = 0", blob(account)).toArray().length > 0;
    if (!own && this.#count("peer_lists", "blocked") >= MAX_ENTRIES) {
      return { code: "list_full" };
    }
    this.#host.storage.transactionSync(() => this.#block(account, now));
    return undefined;
  }

  /** The marks unblocks leave go once they guard nothing: `BLOCK_GUARD_MS` from when they were made, by the clock either way. */
  #sweepMarks(now: number): void {
    this.#sql.exec("DELETE FROM peer_lists WHERE gone = 1 AND abs(? - changed) > ?", now, BLOCK_GUARD_MS);
  }

  /**
   * A contact enters the list only with a pin a full device signed, checked against this object's own pinned chain and the pin it holds (rule 35, step 3; the
   * crypto objects spec, rule 349). A pin that moves the contact to another identity makes the Sylo forget every card of the identity before.
   */
  async #setContact(
    frame: ContactsSetFrame,
    account: Uint8Array,
  ): Promise<{ readonly code: "list_full" | "invalid_pin"; readonly detail?: string } | undefined> {
    if (frame.op === "remove") {
      // The pin and its working copy are forgotten, and a relay's record of it; what the Sylo holds from that account stays unopened until its time runs out.
      this.#sql.exec("DELETE FROM peer_contacts WHERE account = ?", blob(account));
      this.#sql.exec("DELETE FROM peer_records WHERE account = ?", blob(account));
      this.cards.removed([account]);
      if (frame.forget === true) {
        this.cards.forget(account);
      }
      return undefined;
    }
    const pin = frame.pin === undefined ? undefined : decodeBase64url(frame.pin);
    if (pin === undefined || pin.length === 0) {
      return { code: "invalid_pin", detail: "malformed" };
    }
    if (!(await this.#host.keys.loadChain(this.#host.heads()).catch(() => false))) {
      return { code: "invalid_pin", detail: "no_chain" };
    }
    this.rotated();
    const held = this.#contact(account);
    // Nothing mends a contact that doesn't match by itself: a new pin is taken only after the contact was removed (rule 35, step 5).
    if (held?.state === "changed") {
      return { code: "invalid_pin", detail: "contact_mismatch" };
    }
    const verified = this.#host.keys.verifyContactPin({ pin, ...(held === undefined ? {} : { held: held.pin }) });
    if (!verified.ok) {
      return { code: "invalid_pin", detail: verified.code };
    }
    if (!sameBytes(verified.contact, account)) {
      return { code: "invalid_pin", detail: "wrong_account" };
    }
    if (held === undefined && this.#count("peer_contacts") >= MAX_ENTRIES) {
      return { code: "list_full" };
    }
    this.#keepPin(account, pin, verified, held);
    // What waited for this pin goes now (rule 66, step 5).
    void this.outbox.run();
    return undefined;
  }

  /**
   * A verified pin takes the held one's place. Under the same identity the working copy stays: where the Sylo walked to when the pin is behind it, the
   * statements it holds, the cards and when the record was last read. Under another identity all of it is forgotten, and the new one's record is asked for at once.
   */
  #keepPin(account: Uint8Array, pin: Uint8Array, verified: Pinned, held: ContactRow | undefined): void {
    const same = held !== undefined && held.rotations === verified.rotations && sameBytes(held.identity, verified.identity) ? held : undefined;
    const ahead = same !== undefined && same.walkedN > verified.n;
    const walked = ahead ? { n: same.walkedN, line: same.walkedLine } : { n: verified.n, line: verified.line };
    const statements = same !== undefined && same.walkedN >= verified.n ? same : undefined;
    this.#sql.exec(
      `INSERT OR REPLACE INTO peer_contacts
        (account, pin, state, first, n, line, rotations, identity, floor, epoch, walked_n, walked_line, first_statement, tip_statement, card, card_epoch, learned, earlier, asked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      blob(account),
      blob(pin),
      stateAfterPin(same, ahead),
      blob(verified.first),
      verified.n,
      blob(verified.line),
      verified.rotations,
      blob(verified.identity),
      verified.floor,
      verified.epoch,
      walked.n,
      blob(walked.line),
      blobOrNull(statements?.firstStatement),
      blobOrNull(statements?.tipStatement),
      blobOrNull(same?.card),
      same?.cardEpoch ?? null,
      same?.learned ?? null,
      blobOrNull(same?.earlier),
      // The record is asked for at once whenever what checks a card is not all here: a new contact, another identity, statements dropped because the pin is
      // ahead of the walk, or a pin signed over a newer card than the one held. Only a pin that keeps the walk and the card keeps the time of the last read.
      statements === undefined || verified.epoch > (same?.cardEpoch ?? -1) || this.#repinnedAtRelay(held, pin) ? null : (same?.asked ?? null),
    );
    // What a relay read for the pin before is no record of this one: it is read again at the next use, with no wait (the home spec, rule 77).
    if (held === undefined || !sameBytes(held.pin, pin)) {
      this.#sql.exec("DELETE FROM peer_records WHERE account = ?", blob(account));
    }
  }

  /** Whether a relay is taking another pin for a contact than it held: its record is read again at once, from the new pin's number. */
  #repinnedAtRelay(held: ContactRow | undefined, pin: Uint8Array): boolean {
    return this.#host.tunnel !== undefined && held !== undefined && !sameBytes(held.pin, pin);
  }

  // A contact's record, and the working copy beside its pin (rule 35).

  /** The pin's values as the walk stands: where the Sylo walked to over `set` statements, and the newest card's epoch it verified. */
  #working(contact: ContactRow): Pinned {
    return {
      first: contact.first,
      n: contact.walkedN,
      line: contact.walkedLine,
      rotations: contact.rotations,
      identity: contact.identity,
      floor: contact.floor,
      epoch: Math.max(contact.epoch, contact.cardEpoch ?? 0),
    };
  }

  #setState(account: Uint8Array, state: ContactRow["state"]): void {
    this.#sql.exec("UPDATE peer_contacts SET state = ? WHERE account = ?", state, blob(account));
    if (state === "changed") {
      this.outbox.ended(account);
    }
  }

  /**
   * A card of the contact's, already verified under the pin, takes the newest card's place when its epoch is higher: the one before is kept with the moment the
   * newer was first verified, for the grace of the crypto objects spec's rule 354. It never moves back.
   */
  #keepCard(contact: ContactRow, card: Uint8Array, epoch: number, now: number): boolean {
    if (contact.cardEpoch !== undefined && epoch <= contact.cardEpoch) {
      return false;
    }
    this.#sql.exec(
      "UPDATE peer_contacts SET card = ?, card_epoch = ?, learned = ?, earlier = ? WHERE account = ?",
      blob(card),
      epoch,
      contact.card === undefined ? null : now,
      contact.card === undefined ? null : blob(contact.card),
      blob(contact.account),
    );
    return true;
  }

  /**
   * Checks a card under the pin, with the statements the Sylo holds of the contact's line (the crypto objects spec, rule 350). A card that doesn't verify under
   * the pinned identity makes the contact moved, at once (rule 35, step 4); one that is merely older or unreadable changes nothing. `refusals` false is a card a
   * relay handed (the home spec, rule 77), which no signature vouches for: one that fails is not used and moves nothing, and only a handoff the walk verified
   * makes the contact moved.
   */
  #takeCard(contact: ContactRow, card: Uint8Array, now: number, refusals = true): "newer" | "none" | "moved" | "changed" {
    if (contact.firstStatement === undefined) {
      return "none";
    }
    const line = contact.walkedN === 0 || contact.tipStatement === undefined ? [] : [contact.tipStatement];
    const checked = this.#host.keys.verifyPerson({ contact: contact.account, first: contact.firstStatement, line, card, pin: this.#working(contact) });
    if (checked.ok) {
      if (checked.moved) {
        this.#setState(contact.account, "moved");
        return "moved";
      }
      return checked.card !== null && this.#keepCard(contact, card, checked.card.epoch, now) ? "newer" : "none";
    }
    return refusals ? this.#refusedCard(contact.account, checked.code) : "none";
  }

  /** What a line's refusal means for the contact: another line is changed (rule 35, step 5), unless no signature vouches for it (a relay's). */
  #refusedLine(account: Uint8Array, code: string, refusals: boolean): "none" | "moved" | "changed" {
    return refusals && code === "contact_mismatch" ? this.#refusedCard(account, code) : "none";
  }

  /** What a card's refusal means for the contact (rule 35, steps 4 and 5). */
  #refusedCard(account: Uint8Array, code: string): "none" | "moved" | "changed" {
    if (code === "contact_mismatch") {
      this.#setState(account, "changed");
      return "changed";
    }
    if (code === "bad_signature" || code === "old_identity" || code === "wrong_account" || code === "invalid_key") {
      this.#setState(account, "moved");
      return "moved";
    }
    return "none";
  }

  /**
   * Asks the backend for a contact's record and checks it against the pin (rule 35): at most once in `ASK_EVERY_MS` for one contact, whatever makes it ask. The
   * working copy moves forward over `set` statements and to a card of a higher epoch under the pinned identity; a handoff is never followed, the contact is
   * moved; another line at the pinned number makes it changed. A line that is merely behind or broken leaves everything as it was.
   */
  async #ask(account: Uint8Array, now: number): Promise<Asked> {
    const backend = this.#host.backend;
    const before = this.#contact(account);
    // A contact that is moved or changed is read no more: nothing of a record mends it, and nothing is sealed to it or opened from it (rule 35).
    if (backend === undefined || !this.#openable(before)) {
      return "none";
    }
    if (before.asked !== undefined && Math.abs(now - before.asked) < ASK_EVERY_MS) {
      return "limited";
    }
    this.#sql.exec("UPDATE peer_contacts SET asked = ? WHERE account = ?", now, blob(account));
    let outcome: Asked = "none";
    for (let page = 0; page < MAX_LINE_PAGES; page += 1) {
      const read = await this.#readPage(backend, account, now);
      if (read.ended !== undefined) {
        return read.ended(outcome);
      }
      outcome = read.step === "none" ? outcome : read.step;
      if (read.step !== "read" || !read.more) {
        break;
      }
    }
    this.#host.log("peers.record", { ok: true, outcome });
    if (outcome !== "none") {
      this.#host.changed();
    }
    return outcome;
  }

  /**
   * One page of a contact's record, read from where the walk stands and taken into the row. The row is read again when the answer lands, and an answer for a
   * row that changed under it (a device pinned, removed or moved the contact meanwhile, or another read walked it on) is not written over it.
   */
  async #readPage(
    backend: Pick<SyloBackend, "person">,
    account: Uint8Array,
    now: number,
  ): Promise<{ readonly ended: (outcome: Asked) => Asked } | { readonly ended?: undefined; readonly step: Asked; readonly more: boolean }> {
    const contact = this.#contact(account);
    if (contact === undefined) {
      return { ended: () => "none" };
    }
    const answer = await backend.person(account, contact.walkedN).catch((): BackendAnswer<PersonBody> => ({ ok: false, status: 0, code: "unreachable" }));
    if (!answer.ok) {
      this.#host.log("peers.record", { ok: false, code: answer.code });
      // A read that failed is no answer about the contact: `person_unknown` and `person_gone` are the backend's word, anything else is a failure.
      return { ended: (outcome) => unread(answer.code, outcome) };
    }
    const after = this.#contact(account);
    if (after === undefined || !sameContact(contact, after)) {
      this.#host.log("peers.record", { ok: true, outcome: "changed_meanwhile" });
      return { ended: (outcome) => outcome };
    }
    return { step: this.#takeRecord(after, answer.body, now), more: answer.body.more === true };
  }

  /**
   * One answer of `get_person` taken into the working copy: the line first, with no card, and then the card under where the walk ended. `refusals` false is a
   * record a relay handed (the home spec, rule 77): a line that fails, another line's `first` among them, is not used and makes nothing changed.
   */
  #takeRecord(contact: ContactRow, body: PersonBody, now: number, refusals = true): Asked {
    const first = body.first === undefined ? undefined : decodeBase64url(body.first);
    const line = (body.line ?? []).map((text) => decodeBase64url(text) ?? new Uint8Array());
    const card = body.card === undefined ? undefined : decodeBase64url(body.card);
    const pin = this.#working(contact);
    const walked = this.#host.keys.verifyPerson({ contact: contact.account, first: first ?? null, line, pin });
    if (!walked.ok) {
      return this.#refusedLine(contact.account, walked.code, refusals);
    }
    // The statement the walk ended at, kept so that a card that comes later is checked with it: the answer's line begins at the number asked for.
    const tip = line[walked.n - contact.walkedN] ?? contact.tipStatement;
    const state = stateAfterWalk(contact, walked);
    this.#sql.exec(
      "UPDATE peer_contacts SET walked_n = ?, walked_line = ?, first_statement = ?, tip_statement = ?, state = ? WHERE account = ?",
      walked.n,
      blob(walked.line),
      first === undefined ? null : blob(first),
      tip === undefined ? null : blob(tip),
      state,
      blob(contact.account),
    );
    if (walked.moved) {
      return "moved";
    }
    if (card === undefined) {
      return "read";
    }
    const after = this.#contact(contact.account);
    if (after === undefined) {
      return "none";
    }
    const taken = this.#takeCard(after, card, now, refusals);
    return taken === "moved" || taken === "changed" ? taken : "read";
  }

  // Receiving (rules 39 to 41).

  #totals(now: number): { readonly day: number; readonly items: number } {
    const kept = this.#kv.get(TOTALS_KEY) as { day?: unknown; items?: unknown } | undefined;
    const day = utcDay(now);
    return typeof kept?.day === "number" && typeof kept.items === "number" && kept.day === day ? { day, items: kept.items } : { day, items: 0 };
  }

  #notOpened(): number {
    const kept: unknown = this.#kv.get(NOT_OPENED_KEY);
    return typeof kept === "number" ? kept : 0;
  }

  #countNotOpened(by: number): void {
    if (by > 0) {
      this.#kv.put(NOT_OPENED_KEY, this.#notOpened() + by);
    }
  }

  /** A sender's counts as of `now`: the hour's calls, and the day's items when the day is still the one they were counted in. */
  #sender(account: Uint8Array, now: number): SenderRow {
    const row = this.#sql.exec("SELECT calls, day, items, charged, taken FROM peer_senders WHERE account = ?", blob(account)).toArray()[0];
    const day = utcDay(now);
    if (row === undefined) {
      return { known: false, calls: [], day, items: 0, charged: 0, taken: [] };
    }
    const today = Number(row.day) === day;
    return {
      known: true,
      calls: numbers(row.calls).filter((at) => at > now - HOUR_MS),
      day,
      items: today ? Number(row.items) : 0,
      charged: today ? Number(row.charged) : 0,
      taken: numbers(row.taken).filter((at) => at > now - HOUR_MS),
    };
  }

  /** Writes a sender's row after a call that counted. The one place `heard` and `day` are written: a block, an unblock and a pass never come here. */
  #keepSender(account: Uint8Array, row: SenderRow, now: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_senders (account, calls, day, items, charged, taken, heard) VALUES (?, ?, ?, ?, ?, ?, ?)",
      blob(account),
      JSON.stringify(row.calls.slice(-HOUR_CALLS)),
      row.day,
      row.items,
      row.charged,
      JSON.stringify(row.taken.slice(-ALERT_ITEMS)),
      now,
    );
  }

  /** What is past its time goes (rules 39, 41 and 43): an item whose `exp` passed is deleted and counted, and an id leaves the lists at its `exp`. */
  #sweep(now: number): void {
    const expired = Number(this.#sql.exec("SELECT COUNT(*) AS n FROM peer_items WHERE exp <= ?", now).one().n);
    if (expired > 0) {
      this.#sql.exec("DELETE FROM peer_items WHERE exp <= ?", now);
      this.#countNotOpened(expired);
    }
    this.#sql.exec("DELETE FROM peer_seen WHERE exp <= ?", now);
    this.#sql.exec("DELETE FROM peer_opened WHERE exp <= ?", now);
    this.#sql.exec("DELETE FROM peer_hellos WHERE opened <= ?", now - HELLOS_KEPT_MS);
    this.#sweepMarks(now);
    this.cards.sweep(now);
    // A sender's counts are kept while they say anything: its calls of the hour, its day's items, or an id taken from it. The statement names no list and no
    // flag: an id lasts to its `exp` whether its envelope was stored or not, so how long a row lasts says nothing of a block (rule 40).
    this.#sql.exec(
      `DELETE FROM peer_senders WHERE heard <= ? AND day < ?
        AND NOT EXISTS (SELECT 1 FROM peer_seen WHERE peer_seen.sender = peer_senders.account)`,
      now - HOUR_MS,
      utcDay(now),
    );
  }

  /**
   * Everything a sender's answer rests on (rules 39 to 41), read from what is kept of that sender and from what everyone else charged to the receiver. It
   * names neither the blocked list nor admission, and must not: a sender that is blocked or not admitted is answered from the same rows as any other (rule 40).
   * `charged` is read only to take the sender's own part out of the shared totals, so the totals it is shown are the others' whichever way its flag stands.
   */
  #senderView(from: Uint8Array, now: number, chain: SenderView["chain"]): SenderView {
    const sender = blob(from);
    const row = this.#sender(from, now);
    // Every id taken from it counts as held, with its envelope's bytes, until its `exp`, whatever became of it: no pass, opening or wait lowers either
    // (rules 40 and 41, from a review of 1.6). So a sender's own counts move by its own calls and the clock alone.
    const own = this.#sql.exec("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM peer_seen WHERE sender = ? AND exp > ?", sender, now).one();
    const others = this.#sql
      .exec("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM peer_seen WHERE charged = 1 AND sender != ? AND exp > ?", sender, now)
      .one();
    return {
      production: this.#host.refusesRoute(),
      account: this.#host.keys.account,
      chain,
      peers: this.#host.keys.peersEpochs(),
      // The account's own card as it verifies against the pinned chain, never one merely read.
      card: this.#ownCard()?.card,
      sender: {
        known: row.known,
        calls: row.calls,
        items: row.items,
        held: Number(own.n),
        heldBytes: Number(own.bytes),
        seen: (id) => this.#sql.exec("SELECT 1 FROM peer_seen WHERE sender = ? AND id = ? AND exp > ?", sender, blob(id), now).toArray().length > 0,
      },
      others: {
        items: Math.max(0, this.#totals(now).items - row.charged),
        held: Number(others.n),
        heldBytes: Number(others.bytes),
      },
      senders: Number(this.#sql.exec("SELECT COUNT(*) AS n FROM peer_senders").one().n),
    };
  }

  /**
   * `peerPut` (rule 36): another person's Sylo puts a sealed item here. `from` is the platform's word for the caller, the account of the calling object's own
   * name; every check rests on it and on this code alone, and none on anything inside the seal.
   */
  async put(from: Uint8Array, envelope: Uint8Array): Promise<PeerAnswer> {
    // Step 1 comes before anything is read, the backend included.
    if (this.#host.refusesRoute()) {
      return { answer: "refused", code: "not_available" };
    }
    if (from.length !== 32) {
      return { answer: "refused", code: "bad_envelope" };
    }
    const keys = this.#host.keys;
    let chain: SenderView["chain"] = "held";
    // Step 2: with no pinned chain, the account's chain is read from the backend, at most once in `SELF_RETRY_MS` while it fails, so a sender that calls
    // again and again doesn't make a request to the backend at each call. `unknown_account` is the backend's answer for an account it purged.
    if (!keys.hasChain && !(await this.#loadChain())) {
      chain = keys.accountUnknown ? "deleted" : "unread";
    }
    if (chain === "held") {
      await this.#readSelf(this.#host.now());
      this.rotated();
      // A Sylo that doesn't know whom it admits and whom the person blocked takes nothing and counts nothing, from anyone: never read, or read longer ago
      // than `ASK_EVERY_MS` with the backend out of reach. The same answer to every sender, so it says nothing of a block (rules 38 to 40).
      const own = this.#self();
      if (own === undefined || Math.abs(this.#host.now() - own.at) > ASK_EVERY_MS) {
        this.#host.log("peers.put", { answer: "busy" });
        return { answer: "busy" };
      }
    }
    if (this.#store(from, envelope, chain, false).unknownKid && Math.abs(this.#host.now() - this.#headsAskedAt) >= HEADS_EVERY_MS) {
      // A key id the pinned head doesn't list may be an epoch a device has just added: newer heads are fetched once, and the step looks again.
      this.#headsAskedAt = this.#host.now();
      await keys.loadChain(this.#host.heads(), true).catch(() => false);
      this.rotated();
    }
    const outcome = this.#store(from, envelope, chain, true);
    this.#host.log("peers.put", { answer: outcome.answer.answer, ...(outcome.answer.answer === "refused" ? { code: outcome.answer.code } : {}) });
    // The devices are told of an id taken whether or not its envelope was kept: the same work, at the same moment, for a sender that is blocked or not (rule 40).
    // A relay reaches it then too, with its tunnel open, and hands on what it holds after the answer: alike whether or not the envelope was kept.
    if (outcome.taken !== undefined) {
      this.#reachHome(this.#host.now());
      this.#handSoon();
      this.#host.changed();
      this.#host.alert(outcome.alerts);
    }
    return outcome.answer;
  }

  /** The account's chain read from the backend for a `peerPut`, unless a read failed within `SELF_RETRY_MS`: then the Sylo answers from what it has. */
  async #loadChain(): Promise<boolean> {
    const now = this.#host.now();
    if (Math.abs(now - this.#chainTriedAt) < SELF_RETRY_MS) {
      return false;
    }
    this.#chainTriedAt = now;
    const loaded = await this.#host.keys.loadChain(this.#host.heads()).catch(() => false);
    if (loaded) {
      this.#chainTriedAt = Number.NEGATIVE_INFINITY;
    }
    return loaded;
  }

  /**
   * The step itself, read and written with no wait between, the hard bounds of what is kept among its checks: puts that came side by side each see what the
   * one before wrote. `write` false only looks, for the one refetch of newer heads.
   */
  #store(from: Uint8Array, envelope: Uint8Array, chain: SenderView["chain"], write: boolean): StoreOutcome & { readonly alerts: boolean } {
    const now = this.#host.now();
    return this.#host.storage.transactionSync(() => {
      this.#sweep(now);
      const header = envelope.length > MAX_ENVELOPE_BYTES ? undefined : this.#host.keys.envelopeHeader(envelope);
      // The sender's answer, and what is kept of the call for that sender: decided with no word of a block or of admission.
      const decision = senderDecision(this.#senderView(from, now, chain), from, envelope, header, now);
      // The flag, read here and at no other step of a `peerPut`: whether the bytes are stored, and whether the item is charged to the shared totals.
      const outcome = applyFlag(decision, this.#hidden(from));
      const row = this.#sender(from, now);
      // Rule 46: an item that was stored, unless its sender is muted or had `ALERT_ITEMS` taken in the hour before it.
      const muted = this.#listed("muted", from);
      const alerts = outcome.keep && !muted && row.taken.length < ALERT_ITEMS;
      if (!write) {
        return { ...outcome, alerts };
      }
      const taken = outcome.taken === undefined ? [] : [now];
      if (outcome.taken !== undefined) {
        this.#keepTaken(from, outcome.taken, outcome, envelope, now);
      }
      if (outcome.counted) {
        const charged = row.charged + (outcome.charge ? 1 : 0);
        this.#keepSender(from, { ...row, calls: [...row.calls, now], items: row.items + taken.length, charged, taken: [...row.taken, ...taken] }, now);
      }
      return { ...outcome, alerts };
    });
  }

  /**
   * A new id taken from a sender: it is kept until its `exp`, counting as held with its size until then, whichever way the flag stands and whatever a pass
   * does with it; `held` is written 1 and read by nothing (the count is of the ids not past their `exp`), and `kept` 1 until a pass reaches it. The flag's two words are
   * applied here and nowhere else: `keep`, the envelope's bytes are stored; `charge`, the item is in the receiver's shared totals.
   */
  #keepTaken(from: Uint8Array, item: StoredItem, flag: Pick<StoreOutcome, "keep" | "charge">, envelope: Uint8Array, now: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_seen (sender, id, exp, kid, held, kept, charged, size) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
      blob(from),
      blob(item.id),
      item.exp,
      blob(item.kid),
      flag.charge ? 1 : 0,
      item.size,
    );
    if (flag.keep) {
      this.#keepItem(blob(from), item, envelope, now);
    }
    if (flag.charge) {
      const totals = this.#totals(now);
      this.#kv.put(TOTALS_KEY, { day: totals.day, items: totals.items + 1 });
    }
  }

  #keepItem(sender: ArrayBuffer, item: StoredItem, envelope: Uint8Array, now: number): void {
    this.#sql.exec(
      "INSERT INTO peer_items (sender, id, at, exp, size, kid, stored, envelope) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      sender,
      blob(item.id),
      item.at,
      item.exp,
      item.size,
      blob(item.kid),
      now,
      blob(envelope),
    );
  }

  // Sending (rule 42).

  #reach(now: number): { readonly day: number; readonly items: number; readonly calls: number } {
    const kept = this.#kv.get(REACH_KEY) as { day?: unknown; items?: unknown; calls?: unknown } | undefined;
    const day = utcDay(now);
    return typeof kept?.day === "number" && kept.day === day && typeof kept.items === "number" && typeof kept.calls === "number"
      ? { day, items: kept.items, calls: kept.calls }
      : { day, items: 0, calls: 0 };
  }

  /** The connection's own rate: at most ten `peer_send`s answered in any minute (client protocol, rule 1114). */
  #withinRate(connection: object, now: number): boolean {
    const recent = (this.#sends.get(connection) ?? []).filter((at) => at > now - MINUTE_MS);
    if (recent.length >= SENDS_A_MINUTE) {
      this.#sends.set(connection, recent);
      return false;
    }
    this.#sends.set(connection, [...recent, now]);
    return true;
  }

  /**
   * A device asks its own Sylo to send one `hello` (client protocol, rule 1114): rule 42's checks in their order, refused with the first that applies, then the
   * seal and the route. The answer says `sent`, `waiting` or the code, and nothing of what the receiver did with the item, which this Sylo never learns.
   */
  async send(frame: PeerSendFrame, connection: { readonly key: object; readonly full: boolean }): Promise<PeerResultFrame> {
    const result = await this.#send(frame, connection);
    this.#host.log("peers.send", { result: result.result });
    return {
      type: "peer_result",
      requestId: frame.requestId,
      to: frame.to,
      result: result.result,
      ...(result.id === undefined ? {} : { id: encodeBase64url(result.id) }),
    };
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 42's checks, one after another in the rule's own order, each with its one refusal
  async #send(
    frame: PeerSendFrame,
    connection: { readonly key: object; readonly full: boolean },
  ): Promise<{ readonly result: PeerResultFrame["result"]; readonly id?: Uint8Array }> {
    const keys = this.#host.keys;
    const route = this.#host.route;
    // 1. Production, and any place with no route: a home's is its relay's (the home spec, rule 78).
    if (this.#host.refusesRoute() || ("notHere" in route && this.#host.relay === undefined)) {
      return { result: "not_available" };
    }
    // A web device holds no `peers` key and signs no sub-intent that names it; then the connection's own rate.
    if (!connection.full) {
      return { result: "full_device_required" };
    }
    if (!this.#withinRate(connection.key, this.#host.now())) {
      return { result: "rate_limited" };
    }
    const to = account32(frame.to);
    if (to === undefined || frame.kind !== HELLO) {
      return { result: "no_contact" };
    }
    if (this.#host.relay !== undefined) {
      return this.#sendHome(this.#host.relay, to);
    }
    if ("notHere" in route) {
      return { result: "not_available" };
    }
    // 2. Its own standing, read once for each activation and then at most once in ten minutes: older than that and unreadable, it is unknown.
    await this.#readSelf(this.#host.now());
    const standing = this.#self();
    if (standing === undefined || !this.#standingKnown(standing)) {
      return { result: "standing_unknown" };
    }
    if (standing.restricted) {
      return { result: "restricted" };
    }
    if (!standing.termsOk) {
      return { result: "terms_required" };
    }
    // 3. The day's reach and calls, each its own count.
    const reach = this.#reach(this.#host.now());
    if (reach.items >= REACH_ITEMS) {
      return { result: "reach_limit" };
    }
    if (reach.calls >= REACH_CALLS) {
      return { result: "send_limit" };
    }
    // 4. The contact.
    this.rotated();
    const contact = this.#contact(to);
    if (contact === undefined) {
      return { result: "no_contact" };
    }
    if (contact.state === "moved") {
      return { result: "contact_moved" };
    }
    if (contact.state === "changed") {
      return { result: "contact_changed" };
    }
    // 5. Its own keys: the secret of the epoch of its own newest card, and never an older one.
    const own = this.#ownCard();
    if (own === undefined) {
      // No card of its own to sign under: a secret would change nothing, so none is asked for.
      return { result: "no_keys" };
    }
    if (keys.peersHeld(own.epoch) === undefined) {
      this.#sendAwaitedAt = this.#host.now();
      this.#host.rekey();
      return { result: "no_keys" };
    }
    const turn = this.#take();
    let sent: SendOutcome;
    try {
      sent = await this.#sealAndPut(to, own.card, route);
    } finally {
      // The secret was released for this send, and goes with it (rule 43), unless a pass is still opening under it.
      this.#letGo(turn, true);
    }
    // The secret went while the send waited: asked for again, as at step 5, and only after this send let go of the one it had, so the release that comes
    // is kept for the device's next send past the pass it starts.
    if (sent.rekey === true) {
      this.#sendAwaitedAt = this.#host.now();
      this.#host.rekey();
    }
    return sent;
  }

  /** A standing read in this activation, or kept from one within the last ten minutes, is known (rule 42, step 2). */
  #standingKnown(read: SelfRead): boolean {
    return Math.abs(this.#host.now() - read.at) <= ASK_EVERY_MS;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 42 after its checks: the seal, the route's five answers, and the one send again
  async #sealAndPut(to: Uint8Array, own: Uint8Array, route: PeerRoute): Promise<SendOutcome> {
    const keys = this.#host.keys;
    // 6. The receiver's card.
    let contact = this.#contact(to);
    if (contact !== undefined && usableCard(contact) === undefined) {
      const asked = await this.#ask(to, this.#host.now());
      if (asked === "moved") {
        return { result: "contact_moved" };
      }
      if (asked === "changed") {
        return { result: "contact_changed" };
      }
      contact = this.#contact(to);
      // Marked moved or changed while the record was out, by a pass or a card that came: nothing is sealed to it.
      const ended = this.#gone(contact);
      if (ended !== undefined) {
        return ended;
      }
    }
    const sealTo = contact === undefined ? undefined : usableCard(contact);
    if (sealTo === undefined) {
      return { result: "no_card" };
    }
    const id = crypto.getRandomValues(new Uint8Array(16));
    const at = this.#host.now();
    const item = { own, to, id, kind: HELLO, at, exp: at + HELLO_LIFE_MS, body: new Uint8Array() };
    let sealed = keys.sealPeerItem({ ...item, card: sealTo });
    if (!sealed.ok) {
      return this.#sealRefused(sealed.code);
    }
    // Each new id is counted once when it is first sent, whatever the route answers.
    // The count is looked at again where it is raised: sends that waited side by side can't pass the limit together.
    const reach = this.#reach(at);
    if (reach.items >= REACH_ITEMS) {
      return { result: "reach_limit" };
    }
    this.#kv.put(REACH_KEY, { ...reach, items: reach.items + 1 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const now = this.#host.now();
      const calls = this.#reach(now);
      if (calls.calls >= REACH_CALLS) {
        return { result: "waiting", id };
      }
      this.#kv.put(REACH_KEY, { ...calls, calls: calls.calls + 1 });
      let answer: PeerAnswer;
      try {
        answer = await route.put(keys.account, to, sealed.envelope);
      } catch {
        // The route itself failed: not now, and when to try again is the caller's.
        answer = { answer: "busy" };
      }
      switch (answer.answer) {
        case "held":
          return { result: "sent", id };
        case "gone":
          return { result: "gone" };
        case "refused":
          return { result: "refused" };
        case "busy":
          return { result: "waiting", id };
        default:
          break;
      }
      // `stale_key`: a second one ends this send.
      if (attempt > 0) {
        return { result: "waiting", id };
      }
      const current = this.#contact(to);
      // Marked moved or changed while the route was out (by a pass's read of the record, or a card that came): nothing more is sent to it.
      const ended = this.#gone(current);
      if (ended !== undefined || current === undefined) {
        return ended ?? { result: "no_contact" };
      }
      const newer = await this.#newerCard(current, answer.card);
      if (newer === "moved") {
        return { result: "contact_moved" };
      }
      if (newer === "changed") {
        return { result: "contact_changed" };
      }
      const after = this.#contact(to);
      // And again after the card or the record that came: a contact marked moved or changed meanwhile is sent nothing more.
      const gone = this.#gone(after);
      if (gone !== undefined) {
        return gone;
      }
      const next = after?.card;
      if (newer === "none" || next === undefined) {
        return { result: "waiting", id };
      }
      // The same item again, with the same id, time and end, to the newer card.
      sealed = keys.sealPeerItem({ ...item, card: next });
      if (!sealed.ok) {
        return this.#sealRefused(sealed.code);
      }
    }
    return { result: "waiting", id };
  }

  /**
   * After a `stale_key`: the card that came is checked under the pin, or with none the contact's record is asked for (rule 42). `newer` when the working copy
   * now holds a card of a higher epoch than the one the item was sealed to.
   */
  async #newerCard(current: ContactRow, came: Uint8Array | undefined): Promise<"newer" | "none" | "moved" | "changed"> {
    if (came !== undefined) {
      const taken = this.#takeCard(current, came, this.#host.now());
      if (taken !== "none") {
        this.#host.changed();
      }
      return taken;
    }
    const asked = await this.#ask(current.account, this.#host.now());
    if (asked === "moved" || asked === "changed") {
      return asked;
    }
    const after = this.#contact(current.account)?.cardEpoch;
    return after !== undefined && after > (current.cardEpoch ?? -1) ? "newer" : "none";
  }

  /** What the core's refusal of a seal means to the device: its own keys or card, or the receiver's card. */
  #sealRefused(code: string): SendOutcome {
    this.#host.log("peers.seal_refused", { code });
    if (code === "unknown_kem" || code === "invalid_key" || code === "wrong_account") {
      return { result: "no_card" };
    }
    // The secret went while the send waited (its minute or its sub-intent's `exp` ran out, or a rotation dropped it): `send` asks for it again once this send
    // has let go of the one it had.
    return { result: "no_keys", ...(code === "scope_not_granted" ? { rekey: true } : {}) };
  }

  /** A contact a send has read again after a wait: what ends the send when it is gone, moved or changed, and nothing when it may go on (rule 42). */
  #gone(contact: ContactRow | undefined): SendOutcome | undefined {
    if (contact === undefined) {
      return { result: "no_contact" };
    }
    if (contact.state === "moved" || contact.state === "changed") {
      return { result: contact.state === "moved" ? "contact_moved" : "contact_changed" };
    }
    return undefined;
  }

  // What the outbox sends by (rules 42 and 66): the same checks, cards and route, in the cloud and at home.

  /** Whether this object sends for its account: never a relay, whose computer does, and nowhere the route is refused. */
  sends(): boolean {
    return this.#host.tunnel === undefined && !this.#host.refusesRoute() && (!("notHere" in this.#host.route) || this.#host.relay !== undefined);
  }

  /** Whether this contact's keys are found changed (rule 73): nothing passes until the two link again. */
  changed(account: Uint8Array): boolean {
    return this.#outboxContact(account) === "changed";
  }

  #road(): OutboxRoad {
    return {
      sends: () => this.sends(),
      standing: () => this.#outboxStanding(),
      contact: (account) => this.#outboxContact(account),
      hasRecord: (account) => this.#hasContactRecord(account),
      count: (fresh) => this.#outboxCount(fresh),
      room: (fresh) => {
        const reach = this.#reach(this.#host.now());
        return this.#host.relay !== undefined || ((!fresh || reach.items < REACH_ITEMS) && reach.calls < REACH_CALLS);
      },
      ownEpoch: () => this.#ownCard()?.epoch,
      sealTo: (account) => (this.#host.relay === undefined ? this.#outboxCard(account) : this.#outboxCardHome(this.#host.relay, account)),
      put: (account, envelope) => this.#outboxPut(account, envelope),
    };
  }

  /** Rule 42's steps 1 and 2. At home the relay runs them at every call (rule 48), so there only what it last said is read. */
  async #outboxStanding(): Promise<Awaited<ReturnType<OutboxRoad["standing"]>>> {
    if (this.#host.relay === undefined) {
      const code = await this.#standingCode();
      return code === undefined ? "ok" : (code as "not_available" | "restricted" | "terms_required" | "standing_unknown");
    }
    const said = this.#self();
    if (said?.restricted === true) {
      return "restricted";
    }
    return said?.termsOk === false ? "terms_required" : "ok";
  }

  async #hasContactRecord(account: Uint8Array): Promise<boolean> {
    if (this.#host.contacts === undefined) {
      return false;
    }
    const accounts = await this.#host.contacts();
    return accounts === undefined || accounts.includes(encodeBase64url(account));
  }

  #outboxContact(account: Uint8Array): ReturnType<OutboxRoad["contact"]> {
    this.rotated();
    const state = this.#contact(account)?.state;
    if (state === undefined) {
      return "none";
    }
    return state === "ahead" ? "ok" : state;
  }

  /** The day's counts where they are raised (rule 42, step 3). At home the relay counts each put it makes. */
  #outboxCount(fresh: boolean): "items" | "calls" | undefined {
    if (this.#host.relay !== undefined) {
      return undefined;
    }
    const reach = this.#reach(this.#host.now());
    if (fresh && reach.items >= REACH_ITEMS) {
      return "items";
    }
    if (reach.calls >= REACH_CALLS) {
      return "calls";
    }
    this.#kv.put(REACH_KEY, { ...reach, items: reach.items + (fresh ? 1 : 0), calls: reach.calls + 1 });
    return undefined;
  }

  /** Step 6: the account's own newest card, and the receiver's, its record asked for where the card held is older than the pin. */
  async #outboxCard(account: Uint8Array): Promise<SealTo | { readonly wait: OwnWait } | "moved" | "changed"> {
    const held = this.#contact(account);
    if (held !== undefined && usableCard(held) === undefined) {
      const asked = await this.#ask(account, this.#host.now());
      if (asked === "moved" || asked === "changed") {
        return asked;
      }
    }
    return this.#outboxSealTo(account, this.#ownCard());
  }

  #outboxSealTo(
    account: Uint8Array,
    own: { readonly card: Uint8Array; readonly epoch: number } | undefined,
  ): SealTo | { readonly wait: OwnWait } | "moved" | "changed" {
    const contact = this.#contact(account);
    if (contact?.state === "moved" || contact?.state === "changed") {
      return contact.state;
    }
    const card = contact === undefined ? undefined : usableCard(contact);
    return own === undefined || card === undefined ? { wait: "while" } : { own: own.card, epoch: own.epoch, card };
  }

  /** The same at home: the relay runs steps 1 to 3 and hands over what it holds, which this runtime checks itself (the home spec, rule 78). */
  async #outboxCardHome(relay: PeersRelay, account: Uint8Array): Promise<SealTo | { readonly wait: OwnWait } | "moved" | "changed"> {
    const card = await relay.ready(account);
    if (card === undefined || "code" in card) {
      return { wait: ownWait(card?.code) };
    }
    this.rotated();
    const taken = this.#takeHanded(account, { pin: card.pin, first: card.first, line: card.line, cards: [card.card] });
    if (taken !== "ok") {
      return taken === "none" ? { wait: "while" } : taken;
    }
    const own = decodeBase64url(card.own);
    const verified = own === undefined ? undefined : this.#host.keys.verifyOwnCard(own);
    return this.#outboxSealTo(account, own === undefined || verified?.ok !== true ? undefined : { card: own, epoch: verified.epoch });
  }

  async #outboxPut(account: Uint8Array, envelope: Uint8Array): Promise<PutSaid> {
    const route = this.#host.route;
    if (this.#host.relay !== undefined) {
      return this.#outboxPutHome(this.#host.relay, account, envelope);
    }
    if ("notHere" in route) {
      return { answer: "own", wait: "while" };
    }
    const said = await route.put(this.#host.keys.account, account, envelope);
    if (said.answer !== "stale_key") {
      return said;
    }
    const newer = async (): Promise<"newer" | "none" | "moved" | "changed"> => {
      const contact = this.#contact(account);
      return contact === undefined || contact.state === "moved" || contact.state === "changed" ? "none" : this.#newerCard(contact, said.card);
    };
    return { answer: "stale_key", newer };
  }

  /**
   * The relay's answer to a put. One the relay gave itself (`by`) is this side's own (rule 48), and so is a code of rule 42's own checks but `not_available`,
   * which a relay from before it said so gives; every other is the receiver's route's.
   */
  async #outboxPutHome(relay: PeersRelay, account: Uint8Array, envelope: Uint8Array): Promise<PutSaid> {
    let left: boolean = true;
    const said = await relay.hand(account, envelope, () => {
      left = false;
    });
    if (said === undefined) {
      return left ? { answer: "busy" } : { answer: "own", wait: "while" };
    }
    if (said.by !== undefined || (said.code !== undefined && OWN_CODES.includes(said.code))) {
      return { answer: "own", wait: ownWait(said.code) };
    }
    switch (said.answer) {
      case "held":
      case "gone":
      case "busy":
        return { answer: said.answer };
      case "refused":
        return { answer: "refused", code: said.code === "too_large" || said.code === "not_available" ? said.code : "bad_envelope" };
      default:
        break;
    }
    const newer = async (): Promise<"newer" | "none" | "moved" | "changed"> => {
      const before = this.#contact(account);
      if (before === undefined || said.card === undefined) {
        return "none";
      }
      const taken = this.#takeHanded(account, { pin: encodeBase64url(before.pin), first: said.first ?? "", line: said.line ?? [], cards: [said.card] });
      if (taken !== "ok") {
        return taken;
      }
      return (this.#contact(account)?.cardEpoch ?? -1) > (before.cardEpoch ?? -1) ? "newer" : "none";
    };
    return { answer: "stale_key", newer };
  }

  // Opening (rule 43).

  /** One more user of the secret, a send or a pass: the release it began under, to hand back to `#letGo`. */
  #take(): number {
    this.#using += 1;
    return this.#generation;
  }

  /**
   * One user of the secret is done: the secret is forgotten once none is left and no send that was answered `no_keys` is on its way. A user that began
   * under a release since reset (`turn` is not the generation now) changes nothing: the count is of those that began after the reset, and is theirs.
   */
  #letGo(turn: number, send = false): void {
    if (turn !== this.#generation) {
      return;
    }
    if (send) {
      this.#sendAwaitedAt = Number.NEGATIVE_INFINITY;
    }
    this.#using = Math.max(0, this.#using - 1);
    if (this.#using === 0 && Math.abs(this.#host.now() - this.#sendAwaitedAt) > SECRET_MS) {
      this.#forget();
    }
  }

  #forget(): void {
    if (this.#forgetting !== undefined) {
      clearTimeout(this.#forgetting);
      this.#forgetting = undefined;
    }
    this.#reset();
  }

  /** Every reset of the secret's use starts a new generation, so that whoever was using it before can't count down those that come after. */
  #reset(): void {
    this.#generation += 1;
    this.#using = 0;
    this.#passOwed = undefined;
    this.#host.keys.dropPeers();
    this.#host.waiting();
  }

  /**
   * A sub-intent that names `peers` came, which only a full device's key signs, for the reason the device said (rule 67). One to open is the one moment this
   * Sylo opens what it holds; one to send starts no pass, and is kept only for what can be sent. The outbox sends what waits under either. The secret is
   * forgotten when its use ends, unless a send was just answered `no_keys` and is on its way, and at most a minute after it was released, whatever is under way.
   */
  keysCame(reason: PeersReason = "open"): Promise<void> {
    // A minute from this release, whichever came before: a second release within the minute is not forgotten at the first's end. Each sub-intent still ends
    // 60000 ms after it began by its own `exp` (rule 43), so no secret is held past its minute.
    if (this.#forgetting !== undefined) {
      clearTimeout(this.#forgetting);
    }
    this.#forgetting = setTimeout(() => {
      // A minute after it was released, whoever is still using it.
      this.#forgetting = undefined;
      this.#reset();
    }, SECRET_MS);
    const turn = this.#take();
    // What waits to be sent goes under either: an open release takes it along (rule 67).
    const sent = this.outbox.released();
    if (reason === "send") {
      return sent.finally(() => this.#letGo(turn));
    }
    if (!this.#mayOpen()) {
      // The pass waits for the key, and the secret for the pass, a minute at the most (rule 43).
      if (this.#passOwed !== undefined) {
        this.#letGo(this.#passOwed);
      }
      this.#passOwed = turn;
      return sent;
    }
    return this.#passUnder(turn, sent);
  }

  /** The keys of a session came, or the records were read back: what waited for either goes, a pass whose release came before them among it. */
  recordsCame(): Promise<void> {
    const turn = this.#passOwed;
    const sent = this.outbox.run();
    // What could not be opened without them is worth asking the secret for now.
    this.#host.waiting();
    this.cards.tell();
    // What went while no key was held is let go of now.
    this.cards.unlink();
    if (turn === undefined || !this.#mayOpen()) {
      return sent;
    }
    this.#passOwed = undefined;
    return this.#passUnder(turn, sent);
  }

  #passUnder(turn: number, sent: Promise<void>): Promise<void> {
    // At home the pass opens what the relay handed (the home spec, rule 77); the relay decided what is reached when it reached each id.
    const pass = this.#passing.then(() => (this.#host.relay === undefined ? this.#pass() : this.#homePass()));
    this.#passing = pass.catch(() => undefined);
    return Promise.allSettled([pass, sent])
      .then(() => pass)
      .finally(() => this.#letGo(turn));
  }

  /**
   * Whether a pass may run (rule 43): what it opens is kept in a record of the scope `core`, so with no key to seal one it reaches no id and opens nothing. Read
   * from this Sylo's own keys and storage alone, so it is the same for every sender (rule 40).
   */
  #mayOpen(): boolean {
    return this.#host.keys.holds("core") && !this.#host.owesRecords();
  }

  /** An envelope leaves the store, opened or dropped. Nothing of what is kept of its sender changes here: that was decided when a pass reached its id. */
  #drop(item: number): void {
    this.#sql.exec("DELETE FROM peer_items WHERE seq = ?", item);
  }

  /** An id a pass has yet to reach, as it is now: undefined once a pass reached it, its `exp` passed or the sweep let it go. */
  #unreached(entry: number): UnreachedId | undefined {
    const row = this.#sql.exec("SELECT sender, kid, exp FROM peer_seen WHERE seq = ? AND kept = 1", entry).toArray()[0];
    if (row === undefined || Number(row.exp) <= this.#host.now()) {
      return undefined;
    }
    return { sender: bytes(row.sender), kid: bytes(row.kid), exp: Number(row.exp) };
  }

  /** A stored envelope's bytes and row, fetched to be opened, as they are now. */
  #storedItem(seq: number):
    | {
        readonly sender: Uint8Array;
        readonly id: Uint8Array;
        readonly kid: Uint8Array;
        readonly exp: number;
        readonly stored: number;
        readonly envelope: Uint8Array;
      }
    | undefined {
    const row = this.#sql.exec("SELECT sender, id, kid, exp, stored, envelope FROM peer_items WHERE seq = ?", seq).toArray()[0];
    return row === undefined
      ? undefined
      : { sender: bytes(row.sender), id: bytes(row.id), kid: bytes(row.kid), exp: Number(row.exp), stored: Number(row.stored), envelope: bytes(row.envelope) };
  }

  /**
   * One opening pass (rule 43), in two halves. The first decides, from what is kept of each sender and the key state alone: every id no pass has reached, of a
   * sender whose items could be opened, oldest first, stored or not. The second does the work the first left: it fetches the envelopes stored for ids a pass
   * has reached and opens them. So whether an id is reached, and whether a pass comes due, never rests on whether its envelope was kept (rule 40); and what
   * a sender is shown it holds rests on neither.
   */
  async #pass(): Promise<void> {
    if (!this.#mayOpen()) {
      return;
    }
    this.rotated();
    this.#sweep(this.#host.now());
    // One read of a sender's record a pass at the most, shared by its two halves.
    const asked = new Set<string>();
    const ask = async (from: Uint8Array): Promise<Asked> => {
      const name = encodeBase64url(from);
      if (asked.has(name)) {
        return "read";
      }
      const outcome = await this.#ask(from, this.#host.now());
      if (outcome !== "limited" && outcome !== "failed") {
        asked.add(name);
      }
      return outcome;
    };
    // Whether the secret went before every id was looked at: a pass that was cut frees nothing it didn't reach.
    const cut = await this.#reachIds(ask);
    const after = await this.#host.newestSeq();
    const done = cut ? { opened: 0, dropped: 0, cut } : this.#openStored(after);
    this.#host.log("peers.pass", { opened: done.opened, dropped: done.dropped, ...(done.cut ? { cut: true } : {}) });
    this.#host.changed();
  }

  /**
   * The half of a pass that decides (rule 43): `peer_seen`, the contacts and the key state, and never the stored envelopes. An id the walk reaches while the
   * pass can have the secret of the epoch it is sealed to (`SyloKeys.peersReach`: held, or through the chain's links), and while its sender has a card to
   * check it under, is reached: `kept` 0, so its envelope, if one is stored, may be opened, and it counts toward no pass due; with no card to be had now, it
   * waits, unreached. Neither changes what its sender is shown it holds, which is every id until its `exp`. Everything is read again after each
   * wait. True when the secret went before the walk ended.
   */
  async #reachIds(ask: (from: Uint8Array) => Promise<Asked>): Promise<boolean> {
    const keys = this.#host.keys;
    // First the record of every openable sender with an id that hasn't passed its `exp`, reached or not, oldest first: what a record makes of a contact comes
    // about for every sender alike (rule 40), and an envelope that waits for a newer card is brought one by the pass that reads it.
    const senders = this.#sql
      .exec(
        `SELECT sender FROM peer_seen WHERE exp > ? AND sender IN (SELECT account FROM peer_contacts WHERE state IN ('ok', 'ahead'))
          GROUP BY sender ORDER BY MIN(seq)`,
        this.#host.now(),
      )
      .toArray();
    for (const { sender } of senders) {
      if (keys.peersHeld(undefined, "open") === undefined) {
        return true;
      }
      const from = bytes(sender);
      if (this.#openable(this.#contact(from))) {
        await ask(from);
      }
    }
    const rows = this.#sql
      .exec("SELECT seq FROM peer_seen WHERE kept = 1 AND sender IN (SELECT account FROM peer_contacts WHERE state IN ('ok', 'ahead')) ORDER BY seq")
      .toArray();
    for (const { seq } of rows) {
      const entry = Number(seq);
      const id = await this.#checkable(entry, ask);
      if (id === "cut") {
        return true;
      }
      // Rule 40's one statement: the id is reached because the pass, able to have the secret of its epoch, reached it. Stored or not, the same; and it
      // still counts as held for its sender until its `exp`.
      if (id !== undefined && keys.peersReach(id.kid)) {
        this.#sql.exec("UPDATE peer_seen SET kept = 0 WHERE seq = ?", entry);
      }
    }
    return keys.peersHeld(undefined, "open") === undefined && rows.length === 0;
  }

  /**
   * An id the walk is at, as it is now, when its sender is openable and has a card to check it under; with none, the sender's record is asked for and
   * everything read again. `cut` once the secret has gone. An id that waits for a record stays unreached, and keeps a pass due (rule 43, step 1).
   */
  async #checkable(entry: number, ask: (from: Uint8Array) => Promise<Asked>): Promise<{ readonly kid: Uint8Array } | "cut" | undefined> {
    const read = (): { readonly id: UnreachedId | undefined; readonly contact: ContactRow | undefined } => {
      const id = this.#unreached(entry);
      return { id, contact: id === undefined ? undefined : this.#contact(id.sender) };
    };
    let { id, contact } = read();
    if (this.#host.keys.peersHeld(undefined, "open") === undefined) {
      return "cut";
    }
    if (id === undefined || !this.#openable(contact)) {
      return undefined;
    }
    // The record of every sender the walk comes to is asked for, once a pass and at most once in `ASK_EVERY_MS` (rule 35), whether or not anything of it was
    // stored: what a record makes of a contact (moved, changed, a newer card) comes about alike for a sender that is blocked or not (rule 40).
    const outcome = await ask(id.sender);
    if (this.#host.keys.peersHeld(undefined, "open") === undefined) {
      return "cut";
    }
    ({ id, contact } = read());
    if (id === undefined || !this.#openable(contact)) {
      return undefined;
    }
    if (usableCard(contact) === undefined) {
      // No card to check it under yet: it stays for a later pass, unreached, counting as held to its `exp` like every id.
      this.#uncount(entry, outcome);
      return undefined;
    }
    return id;
  }

  /**
   * The half of a pass that works (rule 43): each envelope stored for an id a pass has reached, oldest first, fetched and opened under the sender's cards. It
   * opens, is dropped and counted, or waits for a later pass (signed under a card the Sylo hasn't read yet, or its epoch's secret can't be had now); what is
   * kept of its sender changes in none of them. It asks for no record and writes no contact: only the half that decides does, for every sender alike.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 43's steps for one envelope, each where the rule puts it
  #openStored(after: number): { readonly opened: number; readonly dropped: number; readonly cut: boolean } {
    const keys = this.#host.keys;
    let [opened, dropped] = [0, 0];
    // The rows an answer or a withdrawal names are made again, and what the clock closed is closed.
    this.outbox.tend();
    const rows = this.#sql
      .exec(
        `SELECT seq FROM peer_items WHERE NOT EXISTS
          (SELECT 1 FROM peer_seen WHERE peer_seen.sender = peer_items.sender AND peer_seen.id = peer_items.id AND peer_seen.kept = 1) ORDER BY seq`,
      )
      .toArray();
    for (const { seq } of rows) {
      if (keys.peersHeld(undefined, "open") === undefined || !this.#mayOpen()) {
        return { opened, dropped, cut: true };
      }
      const at = Number(seq);
      const item = this.#storedItem(at);
      if (item === undefined) {
        continue;
      }
      if (item.exp <= this.#host.now()) {
        // Past its time: deleted, and counted.
        this.#drop(at);
        this.#countNotOpened(1);
        dropped += 1;
        continue;
      }
      // An item whose id it opened before is deleted unread: a stored envelope handed to it twice is opened once.
      if (this.#sql.exec("SELECT 1 FROM peer_opened WHERE sender = ? AND id = ?", blob(item.sender), blob(item.id)).toArray().length > 0) {
        this.#drop(at);
        continue;
      }
      const contact = this.#contact(item.sender);
      if (!this.#openable(contact) || usableCard(contact) === undefined || !keys.peersReach(item.kid)) {
        // Its sender moved, changed or lost its card since its id was reached, or its epoch's secret can't be had now: it waits for a later pass.
        continue;
      }
      const result = this.#open(contact, item.envelope, item.stored);
      if (!result.ok && (result.code === "unknown_key" || result.code === "wrong_recipient" || result.code === "scope_not_granted")) {
        // Signed under a card newer than the one held, which the next pass's read of the record brings (rule 43, step 1), or sealed to an epoch whose secret
        // isn't held now: it waits, stored, and is not dropped.
        continue;
      }
      if (!result.ok) {
        // An item that fails, for any reason, is deleted, and counted. Nobody is told.
        this.#drop(at);
        this.#countNotOpened(1);
        dropped += 1;
        this.#host.log("peers.open", { ok: false, code: result.code });
        continue;
      }
      const came: OpenedItem = {
        source: peerSource(item.sender),
        outside: true,
        from: item.sender,
        id: result.id,
        kind: result.kind,
        at: result.at,
        exp: result.exp,
        body: result.body,
        signed: result.item,
        stored: item.stored,
      };
      if (this.#handle(came, after, () => this.#drop(at))) {
        opened += 1;
      } else {
        dropped += 1;
      }
    }
    return { opened, dropped, cut: false };
  }

  #open(contact: ContactRow, envelope: Uint8Array, stored: number): ReturnType<SyloKeys["openPeerItem"]> {
    const newest = usableCard(contact);
    if (newest === undefined) {
      return { ok: false, code: "unknown_key" };
    }
    return this.#host.keys.openPeerItem({
      envelope,
      from: contact.account,
      newest,
      ...(contact.earlier === undefined || contact.learned === undefined ? {} : { earlier: { card: contact.earlier, learned: contact.learned } }),
      floor: contact.floor,
      stored,
    });
  }

  /**
   * An id that waits for a record the Sylo may not ask for now (rule 43, step 1): logged, and nothing written. It stays unreached, so it keeps a pass due, and
   * counts as held to its `exp` like every id; its envelope, if one is stored, stays.
   */
  #uncount(_entry: number, outcome: Asked): void {
    this.#host.log("peers.open", { ok: false, code: UNCOUNTED[outcome] ?? "no_card" });
  }

  /**
   * An item that opened is handled as its kind says, and its envelope is deleted in the same step (rule 43, step 4), so an object that stops in between neither
   * loses an item nor takes it twice. A kind this version doesn't admit from that sender, a `hello` with any byte in it and a body that says nothing rule 64 knows
   * are dropped and counted. Nothing of the item is handed to anything but this.
   */
  #handle(item: OpenedItem, after: number, done: () => void): boolean {
    // Its own member of the table, never a name every object answers to. The flag's second and last reading: an item that opened from a sender that is no
    // longer admitted, or is blocked, is dropped here. The envelope leaves the store either way, and its id was reached when the pass reached it, before
    // its bytes were fetched, so nothing a sender is told moves.
    const kind = Object.hasOwn(KINDS, item.kind) && !this.#hidden(item.from) ? KINDS[item.kind] : undefined;
    // A test pair with no pin is admitted for `hello` alone (rule 38).
    if (kind === undefined || (kind.body === "words" && !this.#openable(this.#contact(item.from)))) {
      return this.#refuse("kind_not_admitted", done);
    }
    if (kind.body === "empty") {
      return item.body.length > 0 ? this.#refuse("hello_with_body", done) : this.#hello(item, done);
    }
    const says = this.#host.keys.readPeerBody({ kind: item.kind, body: item.body });
    if (!says.ok) {
      return this.#refuse(says.code, done);
    }
    this.#host.storage.transactionSync(() => {
      this.#noteOpened(item);
      this.cards.opened({ ...item, says }, after);
      done();
    });
    this.#host.log("peers.open", { ok: true });
    return true;
  }

  #refuse(code: string, done: () => void): false {
    this.#host.storage.transactionSync(() => {
      done();
      this.#countNotOpened(1);
    });
    this.#host.log("peers.open", { ok: false, code });
    return false;
  }

  #noteOpened(item: OpenedItem): void {
    this.#sql.exec("INSERT OR REPLACE INTO peer_opened (sender, id, exp) VALUES (?, ?, ?)", blob(item.from), blob(item.id), item.exp);
  }

  #hello(item: OpenedItem, done: () => void): true {
    const now = this.#host.now();
    this.#host.storage.transactionSync(() => {
      this.#noteOpened(item);
      this.#sql.exec("INSERT INTO peer_hellos (sender, id, at, opened) VALUES (?, ?, ?, ?)", blob(item.from), blob(item.id), item.at, now);
      this.#sql.exec("DELETE FROM peer_hellos WHERE seq NOT IN (SELECT seq FROM peer_hellos ORDER BY seq DESC LIMIT ?)", HELLOS_KEPT);
      done();
    });
    this.#host.log("peers.open", { ok: true, kind: HELLO });
    this.#host.came({ type: "peer_item", kind: HELLO, from: encodeBase64url(item.from), id: encodeBase64url(item.id), at: item.at, opened: now });
    return true;
  }

  /** The newest `hello`s that came, newest first (client protocol, rule 1115): a full device's alone. */
  items(full: boolean): PeerItemsFrame {
    if (!full) {
      return { type: "peer_items", code: "full_device_required" };
    }
    const items: CameItem[] = this.#sql
      .exec("SELECT sender, id, at, opened FROM peer_hellos WHERE opened > ? ORDER BY seq DESC LIMIT ?", this.#host.now() - HELLOS_KEPT_MS, HELLOS_KEPT)
      .toArray()
      .map((row) => ({
        kind: HELLO,
        from: encodeBase64url(bytes(row.sender)),
        id: encodeBase64url(bytes(row.id)),
        at: Number(row.at),
        opened: Number(row.opened),
      }));
    return { type: "peer_items", items };
  }

  /** Reads the account's own from the backend when this activation hasn't, so a device's sync holds its blocks, card and test pairs (rule 45). */
  activate(): Promise<void> {
    return this.#readSelf(this.#host.now());
  }

  // A relay's side of a Sylo on the person's computer (the people spec, rule 48; the home spec, rules 77 and 78). It holds no key: it answers the route,
  // keeps the envelopes, and hands each on to the runtime, which opens it.

  /** A tunnel was accepted: the account's own read told the runtime, every id of a pinned sender reached, and what the relay holds handed on. */
  async homeOpened(): Promise<void> {
    const open = this.#host.tunnel?.open();
    if (open === undefined) {
      return;
    }
    // An envelope handed on a tunnel that is gone was never answered: it is handed again on this one. A snapshot that tunnel carried in part is none.
    this.#sql.exec("UPDATE peer_handed SET tunnel = NULL WHERE tunnel IS NOT NULL AND tunnel != ?", open);
    if (this.#snapshotTunnel !== open) {
      this.#dropStaged();
    }
    const before = this.#self()?.at;
    await this.#readSelf(this.#host.now());
    this.rotated();
    // A read that landed just now told the runtime already.
    if (this.#self()?.at === before) {
      this.#tellSelf();
    }
    this.#reachHome(this.#host.now());
    this.#handLater();
    await this.#handing;
  }

  /**
   * A frame of the route from the runtime, each in the order it came (the home spec, rules 77 and 78). The asks, which do work on the runtime's behalf (a
   * read of the account's own, a record, a route's call), are held to `HOME_ASKS_WAITING` at once: past them one is answered `busy` with nothing done. What the
   * runtime tells (its lists, a contact's state, an answer) has its own bound, `HOME_TELLS_WAITING`, room for the whole of the lists at their largest at a
   * tunnel's start; past it a tell is dropped, and a snapshot that loses a part is taken not at all, so the relay keeps the lists it had.
   */
  fromHome(frame: PeerToRelayFrame, tunnel: string | undefined = this.#host.tunnel?.open()): Promise<void> {
    const ask = frame.type === "peer_ready" || frame.type === "peer_put";
    if (ask ? this.#asksWaiting >= HOME_ASKS_WAITING : this.#tellsWaiting >= HOME_TELLS_WAITING) {
      this.#host.log("peers.hand", { ok: false, code: "over_limit" });
      if (frame.type === "peer_ready") {
        this.#host.tunnel?.toHome({ type: "peer_card", id: frame.id, code: "busy" });
      } else if (frame.type === "peer_put") {
        this.#host.tunnel?.toHome({ type: "peer_put_result", id: frame.id, answer: "busy", by: "relay" });
      } else if (frame.type === "peer_snapshot") {
        this.#dropStaged();
      }
      return Promise.resolve();
    }
    const count = (by: number): void => {
      if (ask) {
        this.#asksWaiting += by;
      } else {
        this.#tellsWaiting += by;
      }
    };
    count(1);
    const next = this.#fromHome.then(() => this.#homeFrame(frame, tunnel)).finally(() => count(-1));
    this.#fromHome = next.catch(() => undefined);
    return next;
  }

  /** When a relay next hands on an envelope it was answered `unknown_key` for while it might not ask for the record (rule 35's limit): for its alarm. */
  homeDue(): number | undefined {
    if (this.#host.tunnel === undefined) {
      return undefined;
    }
    const row = this.#sql.exec("SELECT MIN(after) AS after FROM peer_handed WHERE tunnel IS NULL AND after > ?", this.#host.now()).one();
    return row.after === null ? undefined : Number(row.after);
  }

  /** The relay's alarm: what waited for the record's limit is handed on. */
  homeAlarm(): Promise<void> {
    this.#handLater();
    return this.#handing;
  }

  async #homeFrame(frame: PeerToRelayFrame, tunnel: string | undefined): Promise<void> {
    switch (frame.type) {
      case "peer_list":
        await this.#homeList(frame);
        return;
      case "peer_snapshot":
        await this.#snapshotPart(frame, tunnel);
        return;
      case "peer_state":
        this.#homeState(frame);
        return;
      case "peer_ack":
        await this.#homeAck(frame.from, frame.id, frame.outcome);
        return;
      case "peer_ready":
        await this.#homeReady(frame.id, frame.to, tunnel);
        return;
      default:
        await this.#homePut(frame.id, frame.to, frame.item, tunnel);
    }
  }

  /** What the relay last read of the account's own, to the runtime (`peer_self`): its standing, test pairs and card, and its blocked list in parts. */
  #tellSelf(): void {
    const tunnel = this.#host.tunnel;
    const own = this.#self();
    if (tunnel === undefined || own === undefined || tunnel.open() === undefined) {
      return;
    }
    const card = this.#ownCard();
    // The blocked list goes too, the person's own data to their own computer: the runtime drops at open an item of a sender blocked only at the backend
    // (the home spec, rule 77). In parts, each fitting the frame; an empty list is one part.
    const blocked = this.#list("blocked").map(encodeBase64url);
    const parts = Math.max(1, Math.ceil(blocked.length / MAX_PEER_ACCOUNTS));
    for (let part = 0; part < parts; part += 1) {
      tunnel.toHome({
        type: "peer_self",
        at: own.at,
        restricted: own.restricted,
        termsOk: own.termsOk,
        testPeers: own.testPeers.filter((each) => account32(each) !== undefined).slice(0, 64),
        ...(card === undefined ? {} : { card: encodeBase64url(card.card) }),
        blocked: blocked.slice(part * MAX_PEER_ACCOUNTS, (part + 1) * MAX_PEER_ACCOUNTS),
        ...(part < parts - 1 ? { more: true } : {}),
      });
    }
  }

  /**
   * Rule 40 at a relay: with a tunnel open, every id taken from a sender with a pin that no tunnel has reached is reached (`kept` 0), stored or
   * not. The relay holds no key, so the runtime's being there is its key state; what becomes of an envelope after, the runtime's answer, changes nothing kept
   * of its sender. The statement reads `peer_seen` and the contacts list alone: no flag, no stored envelope, and no contact's state, which is the runtime's word.
   */
  #reachHome(now: number): void {
    if (this.#host.tunnel?.open() === undefined) {
      return;
    }
    this.#sql.exec("UPDATE peer_seen SET kept = 0 WHERE kept = 1 AND exp > ? AND sender IN (SELECT account FROM peer_contacts)", now);
  }

  /**
   * Records that the relay may have something to hand on, the same for every id a put takes, and sets the hand-on's next tick if none is set. The ticks fall
   * on a fixed grid of `HAND_EVERY_MS` of the wall clock, so when the work runs depends on no single put, and it never runs within the turn that called
   * this: a put's answer settles before any envelope is read, encoded or sent, whether or not its own envelope was kept (the people spec, rule 40).
   */
  #handSoon(): void {
    if (this.#host.tunnel === undefined) {
      return;
    }
    this.#handDue = true;
    if (this.#handTimer !== undefined) {
      return;
    }
    const now = Date.now();
    const jitter = (crypto.getRandomValues(new Uint8Array(1))[0] ?? 0) % HAND_JITTER_MS;
    this.#handTimer = setTimeout(() => this.#tick(), (Math.floor(now / HAND_EVERY_MS) + 1) * HAND_EVERY_MS - now + jitter);
  }

  /** A tick of the hand-on's grid: one pass when something was recorded since the last, and no next tick until something is recorded again. */
  #tick(): void {
    this.#handTimer = undefined;
    if (this.#handDue) {
      this.#handDue = false;
      this.#handLater();
    }
  }

  /** The half that works, off a put's turn: hands on what the relay holds, one pass at a time. */
  #handLater(): void {
    if (this.#host.tunnel === undefined) {
      return;
    }
    const next = this.#handing.then(() => this.#handOn());
    this.#handing = next.catch(() => this.#host.log("peers.hand", { ok: false, code: "failed" }));
  }

  /**
   * Hands the runtime each envelope stored for an id a tunnel reached, of a sender with a pin whose state the runtime last told is neither moved nor changed,
   * oldest first, at most `HANDED_AT_ONCE` without an answer (the home spec, rule 77). It writes nothing of a sender: what counts as held was decided when
   * the id was reached. A sender whose record the relay holds none of is asked for, within rule 35's limit; one it may not ask for now waits for its alarm.
   */
  async #handOn(): Promise<void> {
    const tunnel = this.#host.tunnel;
    const open = tunnel?.open();
    if (tunnel === undefined || open === undefined) {
      return;
    }
    const now = this.#host.now();
    this.#sweep(now);
    this.#sql.exec(
      "DELETE FROM peer_handed WHERE NOT EXISTS (SELECT 1 FROM peer_items WHERE peer_items.sender = peer_handed.sender AND peer_items.id = peer_handed.id)",
    );
    const flying = Number(this.#sql.exec("SELECT COUNT(*) AS n FROM peer_handed WHERE tunnel = ?", open).one().n);
    const rows = this.#sql
      .exec(
        `SELECT seq FROM peer_items WHERE NOT EXISTS
          (SELECT 1 FROM peer_seen WHERE peer_seen.sender = peer_items.sender AND peer_seen.id = peer_items.id AND peer_seen.kept = 1)
          AND sender IN (SELECT account FROM peer_contacts WHERE state IN ('ok', 'ahead'))
          AND sender NOT IN (SELECT account FROM peer_from_cloud WHERE kind = 'contact')
          AND NOT EXISTS (SELECT 1 FROM peer_handed WHERE peer_handed.sender = peer_items.sender AND peer_handed.id = peer_items.id
            AND (peer_handed.tunnel IS NOT NULL OR peer_handed.after > ?))
          ORDER BY seq`,
        now,
      )
      .toArray();
    const room = Math.max(0, HANDED_AT_ONCE - flying);
    // At most `HANDED_AT_ONCE` reads of a record that reach the backend in one pass; a sender with no record past them waits for the next pass.
    const asks: RecordAsks = { left: HANDED_AT_ONCE, skipped: false };
    let handed = 0;
    // On until the room is used, nothing is left or the tunnel went: an envelope parked for its sender's record takes no room from the ones after it.
    for (const { seq } of rows) {
      if (handed >= room || tunnel.open() !== open) {
        break;
      }
      // One envelope a turn: a request that comes meanwhile waits for one frame's work at most, never for all 16 (the home spec's Security considerations).
      await yieldTurn();
      if (tunnel.open() !== open) {
        break;
      }
      const item = this.#storedItem(Number(seq));
      handed += item !== undefined && (await this.#handSafely(tunnel, open, item, asks)) ? 1 : 0;
    }
    if (handed > 0) {
      this.#host.log("peers.hand", { ok: true, count: handed });
    }
    if (asks.skipped && tunnel.open() === open) {
      this.#handSoon();
    }
  }

  /** One envelope handed on, or parked a while if handing it failed, so one that always fails never holds up the line. */
  async #handSafely(
    tunnel: PeersTunnel,
    open: string,
    item: { readonly sender: Uint8Array; readonly id: Uint8Array; readonly stored: number; readonly envelope: Uint8Array },
    asks: RecordAsks,
  ): Promise<boolean> {
    try {
      return await this.#handOne(tunnel, open, item, asks);
    } catch (error) {
      this.#host.log("peers.hand", { ok: false, code: error instanceof Error ? error.name : "unknown" });
      this.#waitHanded(item.sender, item.id, this.#host.now() + ASK_EVERY_MS);
      return false;
    }
  }

  /** One envelope to the runtime as `peer_item`, with the sender's pin and record; false when the tunnel went or the record can't be had now. */
  async #handOne(
    tunnel: PeersTunnel,
    opened: string,
    item: { readonly sender: Uint8Array; readonly id: Uint8Array; readonly stored: number; readonly envelope: Uint8Array },
    asks: RecordAsks,
  ): Promise<boolean> {
    let record = this.#record(item.sender);
    if (record === undefined) {
      // Past the pass's reads of the backend, or with the tunnel gone: no read, nothing stamped, and the envelope waits for the next pass as it was.
      if (asks.left <= 0 || tunnel.open() !== opened) {
        asks.skipped = true;
        return false;
      }
      const now = this.#host.now();
      const asked = await this.#askRecord(item.sender, now);
      // Every read but one rule 35's limit stopped counts, whatever the backend answered: a pass never walks past 16 reads of the backend.
      asks.left -= asked === "limited" ? 0 : 1;
      record = this.#record(item.sender);
      if (record === undefined) {
        const after = this.#host.now();
        this.#waitHanded(item.sender, item.id, asked === "limited" ? (this.#contact(item.sender)?.asked ?? now) + ASK_EVERY_MS : after + SELF_RETRY_MS);
        return false;
      }
    }
    const contact = this.#contact(item.sender);
    // Only on the tunnel the pass began on: one opened while the record was read has its own count of what is unanswered.
    if (contact === undefined || tunnel.open() !== opened) {
      return false;
    }
    const frame = peerItemFrame(item, contact.pin, record);
    this.#sql.exec("INSERT OR REPLACE INTO peer_handed (sender, id, tunnel, after) VALUES (?, ?, ?, NULL)", blob(item.sender), blob(item.id), opened);
    return tunnel.toHome(frame);
  }

  /** An envelope no tunnel holds unanswered: handed again when it is next chosen. */
  #unhand(sender: Uint8Array, id: Uint8Array): void {
    this.#sql.exec("DELETE FROM peer_handed WHERE sender = ? AND id = ?", blob(sender), blob(id));
  }

  /** An envelope handed on no tunnel until `after`. */
  #waitHanded(sender: Uint8Array, id: Uint8Array, after: number): void {
    this.#sql.exec("INSERT OR REPLACE INTO peer_handed (sender, id, tunnel, after) VALUES (?, ?, NULL, ?)", blob(sender), blob(id), after);
    this.#host.tunnel?.schedule();
  }

  /**
   * A contact's record as the relay last read it, for the pin it holds now: one read for another pin (a pin moved ahead, another identity, another line) is
   * none, since its line begins at another number and its card may be another identity's.
   */
  #record(account: Uint8Array): RecordRow | undefined {
    const row = this.#sql.exec("SELECT pin, n, first, line, card, earlier FROM peer_records WHERE account = ?", blob(account)).toArray()[0];
    const contact = this.#contact(account);
    if (row === undefined || contact === undefined || !sameBytes(bytes(row.pin), contact.pin)) {
      return undefined;
    }
    const line: unknown = JSON.parse(String(row.line));
    return {
      n: Number(row.n),
      first: bytes(row.first),
      line: Array.isArray(line) ? line.filter((each): each is string => typeof each === "string") : [],
      card: optionalBytes(row.card),
      earlier: optionalBytes(row.earlier),
    };
  }

  /**
   * A relay asks the backend for a contact's record, at most once in `ASK_EVERY_MS` (rule 35), from the pinned number on, and keeps it as it came: the relay
   * checks none of it, which is the runtime's, and moves no contact's state, which is the runtime's word. The card before the newest is kept beside it.
   */
  async #askRecord(account: Uint8Array, now: number): Promise<Asked> {
    const backend = this.#host.backend;
    const contact = this.#contact(account);
    if (backend === undefined || contact === undefined) {
      return "none";
    }
    if (contact.asked !== undefined && Math.abs(now - contact.asked) < ASK_EVERY_MS) {
      return "limited";
    }
    this.#sql.exec("UPDATE peer_contacts SET asked = ? WHERE account = ?", now, blob(account));
    const answer = await backend.person(account, contact.n).catch((): BackendAnswer<PersonBody> => ({ ok: false, status: 0, code: "unreachable" }));
    const after = this.#contact(account);
    if (!answer.ok || after === undefined || !sameBytes(after.pin, contact.pin)) {
      this.#host.log("peers.record", { ok: false, code: answer.ok ? "changed_meanwhile" : answer.code });
      return answer.ok ? "none" : unread(answer.code, "none");
    }
    return this.#keepRecord(account, contact.pin, contact.n, answer.body);
  }

  /** A record a relay read, kept as it came: the newest card, and the card it held before when this one is another. */
  #keepRecord(account: Uint8Array, pin: Uint8Array, n: number, body: PersonBody): Asked {
    const first = body.first === undefined ? undefined : decodeBase64url(body.first);
    const card = body.card === undefined ? undefined : decodeBase64url(body.card);
    if (first === undefined) {
      return "none";
    }
    const held = this.#record(account);
    const newer = card !== undefined && (held?.card === undefined || !sameBytes(held.card, card));
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_records (account, pin, n, first, line, card, earlier) VALUES (?, ?, ?, ?, ?, ?, ?)",
      blob(account),
      blob(pin),
      n,
      blob(first),
      JSON.stringify((body.line ?? []).slice(0, MAX_PEER_LINE)),
      blobOrNull(card ?? held?.card),
      blobOrNull(newer ? held?.card : held?.earlier),
    );
    this.#host.log("peers.record", { ok: true, outcome: "kept" });
    return "read";
  }

  /** `peer_list`: a full device's change of a list over its channel, which the runtime took and tells (the home spec, rule 77). */
  async #homeList(frame: PeerListFrame): Promise<void> {
    const set: ContactsSetFrame = {
      type: "contacts_set",
      requestId: "home",
      list: frame.list,
      op: frame.op,
      account: frame.account,
      ...("pin" in frame ? { pin: frame.pin } : {}),
    };
    const result = await this.set(set);
    const account = account32(frame.account);
    if (account !== undefined && frame.list !== "blocked") {
      this.#named(frame.list === "muted" ? "muted" : "contact", account);
    }
    // A contact the runtime adds is the runtime's word that it is `ok` until it says otherwise, whatever an answer marked it here before.
    if (result.ok === true && frame.list === "contacts" && frame.op === "add" && account !== undefined) {
      this.#setState(account, "ok");
    }
    this.#reachHome(this.#host.now());
    this.#handSoon();
  }

  /**
   * A part of the runtime's lists at a tunnel's start (`peer_snapshot`, the home spec, rule 77): kept aside in order, and taken whole at the part marked `last`;
   * a part out of order drops what was kept aside, and the relay keeps its lists until the next whole snapshot.
   */
  async #snapshotPart(frame: PeerSnapshotFrame, tunnel: string | undefined): Promise<void> {
    if (frame.part === 0) {
      this.#dropStaged();
      this.#snapshotNext = 0;
      this.#snapshotTunnel = tunnel;
    }
    // A part out of order, past the most a snapshot has, or from another tunnel than its part 0 came on: nothing of it is taken.
    const open = this.#host.tunnel?.open();
    if (frame.part !== this.#snapshotNext || frame.part >= MAX_SNAPSHOT_PARTS || tunnel === undefined || tunnel !== this.#snapshotTunnel || tunnel !== open) {
      this.#dropStaged();
      this.#host.log("peers.list", { list: "snapshot", op: "add", ok: false, code: "out_of_order" });
      return;
    }
    this.#host.storage.transactionSync(() => {
      for (const [at, account] of frame.contacts.entries()) {
        const pin = decodeBase64url(frame.pins[at] ?? "");
        const named = account32(account);
        if (named !== undefined && pin !== undefined) {
          this.#sql.exec(
            "INSERT OR REPLACE INTO peer_staged (kind, account, pin, state) VALUES ('contact', ?, ?, ?)",
            blob(named),
            blob(pin),
            frame.states[at] ?? "ok",
          );
        }
      }
      for (const [kind, accounts] of [
        ["blocked", frame.blocked],
        ["muted", frame.muted],
      ] as const) {
        for (const named of accounts.flatMap((each) => account32(each) ?? [])) {
          this.#sql.exec("INSERT OR IGNORE INTO peer_staged (kind, account) VALUES (?, ?)", kind, blob(named));
        }
      }
    });
    this.#snapshotNext += 1;
    if (frame.last) {
      this.#snapshotNext = -1;
      this.#snapshotTunnel = undefined;
      await this.#takeSnapshot();
    }
  }

  /** What was kept aside of a snapshot goes, and the relay waits for a part 0. */
  #dropStaged(): void {
    this.#stagedGeneration += 1;
    this.#snapshotNext = -1;
    this.#snapshotTunnel = undefined;
    this.#sql.exec("DELETE FROM peer_staged");
  }

  /** The relay's tunnel closed: a snapshot it carried in part is no snapshot. */
  relayClosed(): void {
    if (this.#host.tunnel !== undefined) {
      this.#dropStaged();
    }
  }

  /**
   * The runtime's lists taken whole (the home spec, rule 77): every contact it names is kept with the pin it names, which the relay checks against its own chain
   * before it keeps one it didn't hold, and the state it names; a contact it doesn't name goes, a removed one among them; the muted list becomes its; and each
   * account its blocked list names is blocked as a device's change. What the cloud Sylo held and the computer never named stays (`#markFromCloud`). A block is
   * never lifted here: only a device's single change and the relay's own read of the backend's list do that, so a snapshot can't open a window for a blocked
   * sender. Nothing of it rests on an envelope.
   */
  async #takeSnapshot(): Promise<void> {
    // What was kept aside is read before anything is waited for, and the take gives up if it was dropped meanwhile (a tunnel's end, the next tunnel's
    // start): a snapshot taken from rows that went would drop every contact and the muted list.
    const generation = this.#stagedGeneration;
    const rows = this.#sql.exec("SELECT kind, account, pin, state FROM peer_staged").toArray();
    const named = new Set(rows.filter((row) => row.kind === "contact").map((row) => encodeBase64url(bytes(row.account))));
    await this.#host.keys.loadChain(this.#host.heads()).catch(() => false);
    if (generation !== this.#stagedGeneration) {
      this.#host.log("peers.list", { list: "snapshot", op: "add", ok: false, code: "dropped_meanwhile" });
      return;
    }
    this.rotated();
    const now = this.#host.now();
    const missing: string[] = [];
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM peer_from_cloud WHERE (kind, account) IN (SELECT kind, account FROM peer_staged)");
      const contacts = "SELECT account FROM peer_contacts WHERE account NOT IN (SELECT account FROM peer_from_cloud WHERE kind = 'contact')";
      for (const row of this.#sql.exec(contacts).toArray()) {
        if (!named.has(encodeBase64url(bytes(row.account)))) {
          missing.push(encodeBase64url(bytes(row.account)));
          this.#sql.exec("DELETE FROM peer_contacts WHERE account = ?", blob(bytes(row.account)));
          this.#sql.exec("DELETE FROM peer_records WHERE account = ?", blob(bytes(row.account)));
        }
      }
      this.#sql.exec("DELETE FROM peer_lists WHERE list = 'muted' AND account NOT IN (SELECT account FROM peer_from_cloud WHERE kind = 'muted')");
      // Each list to its bound: the muted list the snapshot's first `MAX_ENTRIES`; the blocks the relay holds all stay, and the snapshot's are added while
      // there is room, so a list past the bound lifts nothing.
      const counts = { muted: this.#count("peer_lists", "muted"), blocked: this.#count("peer_lists", "blocked") };
      for (const row of rows) {
        const account = bytes(row.account);
        if (row.kind === "contact") {
          this.#snapshotContact(account, bytes(row.pin), String(row.state));
        } else {
          this.#snapshotListed(row.kind === "muted" ? "muted" : "blocked", account, counts, now);
        }
      }
      this.#sql.exec("DELETE FROM peer_staged");
    });
    this.#host.log("peers.list", { list: "snapshot", op: "add", ok: true });
    const blocked = rows.filter((row) => row.kind === "blocked").map((row) => encodeBase64url(bytes(row.account)));
    await this.#host.chats?.listsTaken({ missing, blocked });
    this.#reachHome(now);
    this.#handSoon();
  }

  /** One account a snapshot's muted or blocked list names, to the list's bound: muted kept, a block added that the relay doesn't hold already. */
  #snapshotListed(list: "muted" | "blocked", account: Uint8Array, counts: { muted: number; blocked: number }, now: number): void {
    if (counts[list] >= MAX_ENTRIES) {
      return;
    }
    if (list === "muted") {
      this.#sql.exec("INSERT OR IGNORE INTO peer_lists (list, account, changed, gone) VALUES ('muted', ?, ?, 0)", blob(account), now);
      counts.muted += 1;
      return;
    }
    if (this.#sql.exec("SELECT 1 FROM peer_lists WHERE list = 'blocked' AND account = ? AND gone = 0", blob(account)).toArray().length === 0) {
      this.#block(account, now);
      counts.blocked += 1;
    }
  }

  /** One contact a snapshot names: its pin kept when the relay's chain verifies it and it isn't behind the one held, and the runtime's state for it. */
  #snapshotContact(account: Uint8Array, pin: Uint8Array, state: string): void {
    const held = this.#contact(account);
    if (held === undefined || !sameBytes(held.pin, pin)) {
      const verified = this.#host.keys.verifyContactPin({ pin, ...(held === undefined ? {} : { held: held.pin }) });
      if (verified.ok && sameBytes(verified.contact, account) && (held !== undefined || this.#count("peer_contacts") < MAX_ENTRIES)) {
        this.#keepPin(account, pin, verified, held);
      }
    }
    if (this.#contact(account) !== undefined) {
      this.#setState(account, state === "moved" || state === "changed" ? state : "ok");
    }
  }

  /** `peer_state`: the runtime's word for a contact, which the relay hands on by and keeps for nothing else (the home spec, rule 78). */
  #homeState(frame: PeerStateFrame): void {
    const account = account32(frame.account);
    if (account === undefined) {
      return;
    }
    if (frame.state === "ahead") {
      const line = decodeBase64url(frame.line) ?? new Uint8Array();
      this.#sql.exec("UPDATE peer_contacts SET state = 'ahead', walked_n = ?, walked_line = ? WHERE account = ?", frame.n, blob(line), blob(account));
    } else {
      this.#setState(account, frame.state);
    }
    this.#handSoon();
  }

  /**
   * `peer_ack` (the home spec, rule 77): `opened` and `dropped` delete the envelope, `dropped` counted; `unknown_key` asks for the record and hands it again,
   * or after the record's limit; `moved` and `changed` keep it and mark the contact so. Nothing of what is kept of the sender changes: an answer is for an
   * envelope that was stored, and a sender's counts were decided when its id was reached.
   */
  async #homeAck(sender: string, itemId: string, outcome: PeerAckOutcome): Promise<void> {
    const from = account32(sender);
    const id = decodeBase64url(itemId);
    const open = this.#host.tunnel?.open();
    if (from === undefined || id === undefined || open === undefined) {
      return;
    }
    const handed = this.#sql.exec("SELECT 1 FROM peer_handed WHERE sender = ? AND id = ? AND tunnel = ?", blob(from), blob(id), open).toArray();
    const row = this.#sql.exec("SELECT seq FROM peer_items WHERE sender = ? AND id = ?", blob(from), blob(id)).toArray()[0];
    if (handed.length === 0 || row === undefined) {
      return;
    }
    const seq = Number(row.seq);
    switch (outcome) {
      case "opened":
      case "dropped":
        this.#host.storage.transactionSync(() => {
          this.#drop(seq);
          this.#sql.exec("DELETE FROM peer_handed WHERE sender = ? AND id = ?", blob(from), blob(id));
          this.#countNotOpened(outcome === "dropped" ? 1 : 0);
        });
        break;
      case "unknown_key": {
        // The record is asked for and the envelope handed once more with what it then holds; where the limit keeps it from asking, after the limit.
        const now = this.#host.now();
        const asked = await this.#askRecord(from, now);
        if (asked === "read") {
          this.#unhand(from, id);
        } else {
          this.#waitHanded(from, id, (this.#contact(from)?.asked ?? now) + ASK_EVERY_MS);
        }
        break;
      }
      default:
        // Kept, and handed on no more while the runtime says the contact is moved or changed.
        this.#setState(from, outcome);
        this.#unhand(from, id);
    }
    this.#host.log("peers.ack", { outcome });
    this.#handSoon();
  }

  /**
   * `peer_ready` (the home spec, rule 78): the people spec's rule 42, steps 1 to 3, in this relay, which is edge code: the production refusal, the account's
   * own standing and the day's reach and calls. Then what it holds for `to`: the pin a device signed, the record as last read, fetched when it holds no card,
   * and the account's own card. `no_contact` with no pin, `no_card` with no card to hand, `no_keys` with no card of its own.
   */
  async #homeReady(id: number, to: string, tunnel: string | undefined): Promise<void> {
    const code = await this.#readyCode();
    // An answer goes to the tunnel that asked or to none: another tunnel's runtime may have an ask of the same id waiting.
    const answer = (frame: PeerCardFrame): void => {
      if (tunnel !== undefined && this.#host.tunnel?.open() === tunnel) {
        this.#host.tunnel.toHome(frame);
      }
    };
    if (code !== undefined) {
      answer({ type: "peer_card", id, code });
      return;
    }
    const account = account32(to);
    const contact = account === undefined ? undefined : this.#contact(account);
    if (account === undefined || contact === undefined) {
      answer({ type: "peer_card", id, code: "no_contact" });
      return;
    }
    let record = this.#record(account);
    if (record?.card === undefined) {
      await this.#askRecord(account, this.#host.now());
      record = this.#record(account);
    }
    if (record?.card === undefined) {
      answer({ type: "peer_card", id, code: "no_card" });
      return;
    }
    const own = this.#ownCard();
    if (own === undefined) {
      answer({ type: "peer_card", id, code: "no_keys" });
      return;
    }
    const base = {
      type: "peer_card" as const,
      id,
      pin: encodeBase64url(contact.pin),
      first: encodeBase64url(record.first),
      card: encodeBase64url(record.card),
      own: encodeBase64url(own.card),
    };
    answer({ ...base, line: fitLine(record.line, (line) => ({ ...base, line })) });
  }

  /** Rule 42's steps 1 to 3 at a relay: the code that refuses, or nothing. */
  async #readyCode(): Promise<string | undefined> {
    const standing = await this.#standingCode();
    if (standing !== undefined) {
      return standing;
    }
    const reach = this.#reach(this.#host.now());
    if (reach.items >= REACH_ITEMS) {
      return "reach_limit";
    }
    return reach.calls >= REACH_CALLS ? "send_limit" : undefined;
  }

  /** Rule 42's steps 1 and 2 at a relay, for `peer_ready` and again for every `peer_put`: production, then the account's own standing. */
  async #standingCode(): Promise<string | undefined> {
    if (this.#host.refusesRoute()) {
      return "not_available";
    }
    await this.#readSelf(this.#host.now());
    const standing = this.#self();
    if (standing === undefined || !this.#standingKnown(standing)) {
      return "standing_unknown";
    }
    if (standing.restricted) {
      return "restricted";
    }
    return standing.termsOk ? undefined : "terms_required";
  }

  /**
   * `peer_put` (the home spec, rule 78): the envelope's context must name this account as `from` and `to` as asked; the call is counted, and the item's
   * id toward the day's reach if it is new, looked at again where each is raised; the call is made with this relay's own account as the platform `from`,
   * never a value the runtime names. On `stale_key` the card that came goes back, or the record the relay then read.
   *
   * A put asks nothing of `peer_ready` before it: a runtime that skips it meets the same gates here, production and the account's own standing first, then
   * the contact (`no_contact` for an account with no pin on the relay's list, as a cloud Sylo's send), each answered `refused` with its code before anything
   * is counted. Every one of them reads this account's own state alone, never the receiver's, so no answer here says anything of another account. The day's
   * reach comes last, where it is raised, since whether an id is new decides it.
   */
  async #homePut(id: number, to: string, item: string, asked: string | undefined): Promise<void> {
    const tunnel = this.#host.tunnel;
    // To the tunnel that asked or to none, as `#homeReady`'s answer.
    const answer = (result: Omit<PeerPutResultFrame, "type" | "id">): void => {
      if (asked !== undefined && tunnel?.open() === asked) {
        tunnel.toHome({ type: "peer_put_result", id, ...result });
      }
    };
    // What the relay answers before it called the route is its own, and says so: the runtime's outbox must not take it for the receiver's (the people spec, rule 48).
    const own = (code: string, given: "refused" | "busy" = "refused"): void => answer({ answer: given, by: "relay", code });
    const route = this.#host.route;
    if (this.#host.refusesRoute() || "notHere" in route) {
      own("not_available");
      return;
    }
    const standing = await this.#standingCode();
    if (standing !== undefined) {
      own(standing);
      return;
    }
    const receiver = account32(to);
    if (receiver !== undefined && this.#contact(receiver) === undefined) {
      own("no_contact");
      return;
    }
    const put = receiver === undefined ? undefined : this.#ownEnvelope(receiver, item);
    if (receiver === undefined || put === undefined) {
      own("bad_envelope");
      return;
    }
    const counted = this.#countPut(put.id);
    if (counted !== undefined) {
      own(counted, counted === "send_limit" ? "busy" : "refused");
      return;
    }
    let said: PeerAnswer;
    try {
      said = await route.put(this.#host.keys.account, receiver, put.envelope);
    } catch {
      said = { answer: "busy" };
    }
    answer(await this.#putResult(receiver, said));
  }

  /** The envelope a runtime asks to be put, with its item's id: none where it is not one from this account to `receiver`. */
  #ownEnvelope(receiver: Uint8Array, item: string): { readonly envelope: Uint8Array; readonly id: string } | undefined {
    const envelope = decodeBase64url(item);
    const ctx = envelope === undefined || envelope.length > MAX_ENVELOPE_BYTES ? undefined : this.#host.keys.envelopeHeader(envelope)?.ctx;
    const fits = ctx?.from instanceof Uint8Array && sameBytes(ctx.from, this.#host.keys.account) && ctx.to instanceof Uint8Array && sameBytes(ctx.to, receiver);
    return envelope !== undefined && fits && ctx.id instanceof Uint8Array && ctx.id.length === 16 ? { envelope, id: encodeBase64url(ctx.id) } : undefined;
  }

  /** The day's reach and calls where they are raised (rule 42, step 3): a new id counts once, every call counts. A refusal, or nothing. */
  #countPut(id: string): "reach_limit" | "send_limit" | undefined {
    const now = this.#host.now();
    const reach = this.#reach(now);
    const kept = this.#kv.get(REACH_IDS_KEY) as { day?: unknown; ids?: unknown } | undefined;
    const ids = kept?.day === reach.day && Array.isArray(kept.ids) ? kept.ids.filter((each): each is string => typeof each === "string") : [];
    const fresh = !ids.includes(id);
    if (fresh && reach.items >= REACH_ITEMS) {
      return "reach_limit";
    }
    if (reach.calls >= REACH_CALLS) {
      return "send_limit";
    }
    this.#host.storage.transactionSync(() => {
      this.#kv.put(REACH_KEY, { ...reach, items: reach.items + (fresh ? 1 : 0), calls: reach.calls + 1 });
      if (fresh) {
        this.#kv.put(REACH_IDS_KEY, { day: reach.day, ids: [...ids, id] });
      }
    });
    return undefined;
  }

  /** The route's answer to the runtime: on `stale_key` with no card, the record the relay reads then, for the runtime to check under its pin. */
  async #putResult(to: Uint8Array, put: PeerAnswer): Promise<Omit<PeerPutResultFrame, "type" | "id">> {
    switch (put.answer) {
      case "refused":
        return { answer: "refused", code: put.code };
      case "stale_key": {
        if (put.card !== undefined) {
          return { answer: "stale_key", card: encodeBase64url(put.card) };
        }
        await this.#askRecord(to, this.#host.now());
        const record = this.#record(to);
        if (record?.card === undefined) {
          return { answer: "stale_key" };
        }
        const base = { answer: "stale_key" as const, card: encodeBase64url(record.card), first: encodeBase64url(record.first) };
        return { ...base, line: fitLine(record.line, (line) => ({ type: "peer_put_result", id: 1, ...base, line })) };
      }
      default:
        return { answer: put.answer };
    }
  }

  // The runtime's side (the home spec, rules 77 and 78): every pin, line and card the relay hands it is checked here against a pin a device signed.

  /**
   * `peer_self`: what the relay last read of the account's own, which the runtime keeps as its own read, and the relay's blocked list, in parts, which the
   * runtime keeps whole beside its devices' own blocks and reads with them at open (`#listed`).
   */
  homeSelf(frame: PeerSelfFrame): void {
    const read: SelfRead = {
      at: frame.at,
      restricted: frame.restricted,
      termsOk: frame.termsOk,
      ...(frame.card === undefined ? {} : { card: frame.card }),
      testPeers: [...frame.testPeers],
    };
    this.#kv.put(SELF_KEY, read);
    if (frame.blocked !== undefined && (this.#toldParts >= TOLD_PARTS || this.#toldOverflow)) {
      // Past the most parts the relay's list can take: the list is not taken, whatever comes until its last part, and the one before stands whole.
      this.#toldBlocks = undefined;
      this.#toldParts = 0;
      this.#toldOverflow = frame.more === true;
      this.#host.log("peers.list", { list: "blocked", op: "add", ok: false, code: "too_many_parts" });
    } else if (frame.blocked !== undefined) {
      this.#toldBlocks = [...(this.#toldBlocks ?? []), ...frame.blocked];
      this.#toldParts += 1;
      if (frame.more !== true) {
        this.#toldParts = 0;
        // Once each, and all of them: a list past the relay's own bound is kept whole, since a block dropped here would let a sender's item open.
        const told = [...new Set(this.#toldBlocks)].flatMap((text) => account32(text) ?? []);
        this.#toldBlocks = undefined;
        // The relay's whole list, taken at its last part and no sooner, so a list cut short by a tunnel that went changes nothing.
        this.#host.storage.transactionSync(() => {
          this.#sql.exec("DELETE FROM peer_told_blocks");
          for (const account of told) {
            this.#sql.exec("INSERT OR IGNORE INTO peer_told_blocks (account) VALUES (?)", blob(account));
          }
          this.cards.removed(told);
        });
      }
    }
    this.#host.changed();
  }

  /**
   * A tunnel opened: the relay is told the runtime's lists whole, in parts it takes at the last (`peer_snapshot`): every contact with its pin and state, and
   * the blocked and muted lists its devices wrote. A contact a device removed is one the snapshot doesn't name, which the relay drops (no tombstone is kept for
   * it: a removal while the tunnel is open is told at once, and one while it is away by this). The relay replaces its copy with them, so it is the runtime's whatever it missed
   * while the computer was away (the home spec, rule 77). Built from the runtime's own tables alone, never from an envelope. A contact `ahead` is told so
   * after, with the statement it walked to.
   */
  homeLists(): void {
    const relay = this.#host.relay;
    if (relay === undefined) {
      return;
    }
    this.rotated();
    const contacts = this.#sql
      .exec("SELECT account, pin, state FROM peer_contacts ORDER BY account")
      .toArray()
      .map((row) => ({
        account: encodeBase64url(bytes(row.account)),
        pin: encodeBase64url(bytes(row.pin)),
        state: row.state === "moved" || row.state === "changed" ? (String(row.state) as "moved" | "changed") : ("ok" as const),
      }));
    const accounts = (query: string): string[] =>
      this.#sql
        .exec(query)
        .toArray()
        .map((row) => encodeBase64url(bytes(row.account)));
    const parts = snapshotParts(
      contacts,
      accounts("SELECT account FROM peer_lists WHERE list = 'blocked' AND gone = 0 ORDER BY account"),
      accounts("SELECT account FROM peer_lists WHERE list = 'muted' AND gone = 0 ORDER BY account"),
    );
    for (const part of parts) {
      relay.tell(part);
    }
    for (const row of this.#sql.exec("SELECT account FROM peer_contacts WHERE state = 'ahead'").toArray()) {
      const contact = this.#contact(bytes(row.account));
      if (contact !== undefined) {
        this.#tellState(contact);
      }
    }
  }

  /** A contact's state to the relay, `ok` among them, so a contact a device pinned again is handed on again (the home spec, rule 78). */
  #tellState(contact: ContactRow): void {
    const account = encodeBase64url(contact.account);
    if (contact.state === "ahead") {
      this.#host.relay?.tell({ type: "peer_state", account, state: "ahead", n: contact.walkedN, line: encodeBase64url(contact.walkedLine) });
    } else {
      this.#host.relay?.tell({ type: "peer_state", account, state: contact.state });
    }
  }

  /**
   * `peer_item` (the home spec, rule 77): the pin checked against this runtime's own chain and the one it keeps, the line and each card against the pin, the
   * id against those it opened, and then the item opened under the `peers` secret, now or at the next release. It is answered `peer_ack` once that is done.
   */
  homeItem(frame: PeerItemFrame): Promise<void> {
    const next = this.#passing.then(() => this.#homeItem(frame));
    this.#passing = next.catch(() => undefined);
    return next;
  }

  async #homeItem(frame: PeerItemFrame): Promise<void> {
    const from = account32(frame.from);
    const envelope = decodeBase64url(frame.item);
    const header = envelope === undefined ? undefined : this.#host.keys.envelopeHeader(envelope);
    const id = header?.ctx.id;
    if (from === undefined || envelope === undefined || header === undefined || !(id instanceof Uint8Array) || id.length !== 16) {
      this.#host.log("peers.item", { ok: false, code: "unreadable" });
      return;
    }
    const ack = (outcome: PeerAckOutcome): void => {
      this.#handed.delete(handedKey(from, id));
      this.#host.relay?.tell({ type: "peer_ack", from: frame.from, id: encodeBase64url(id), outcome });
    };
    this.rotated();
    // A relay that hands one envelope twice gets it opened once.
    if (this.#sql.exec("SELECT 1 FROM peer_opened WHERE sender = ? AND id = ?", blob(from), blob(id)).toArray().length > 0) {
      ack("opened");
      return;
    }
    const taken = this.#takeHanded(from, frame);
    if (taken === "none") {
      // No contact of this runtime's, and a relay's pin makes none: answered `moved`, so the relay keeps the envelope and hands that sender nothing more until
      // the runtime says otherwise. The relay's lists are not touched from an answer, which only an envelope that was stored brings: they change at a tunnel's
      // start and on a device's word alone (the home spec, rules 77 and 78; the people spec, rule 40).
      ack("moved");
      return;
    }
    if (taken !== "ok") {
      ack(taken);
      return;
    }
    if (!this.#handed.has(handedKey(from, id)) && this.#handed.size >= HOME_HELD) {
      // No answer: none of the five would be true, and the relay hands it again on the next tunnel. Only a relay that broke its 16 fills this.
      this.#host.log("peers.item", { ok: false, code: "held_full" });
      return;
    }
    this.#handed.set(handedKey(from, id), { from, id, kid: header.kid, envelope, stored: this.#storedAt(handedKey(from, id), frame.at) });
    if (this.#host.keys.peersHeld(undefined, "open") === undefined) {
      // No secret now: the devices are told there is something to open, and one releases it (the client protocol, rule 1115).
      this.#host.changed();
      return;
    }
    this.#openHanded(await this.#host.newestSeq());
  }

  /**
   * A pin, a line and cards the relay handed, taken as the runtime's own check makes them (the home spec, rule 77, steps 1 and 2): a pin that verifies against
   * this runtime's chain, for a contact this runtime holds, and is not behind the pin kept is kept; then the line is walked from where the working copy
   * stands and each card is checked under the pin. Nothing the relay hands that no device signed changes a contact's state: a line or a card that fails is
   * not used. `changed` comes only from a device's pin of another line, and `moved` only from a handoff the walk verified. `none` for an account this runtime
   * holds no contact of: a relay's pin makes none.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 77's steps 1 and 2 for one handed record: the pin, the line, then each card
  #takeHanded(from: Uint8Array, frame: PeerItemFrame | Pick<PeerItemFrame, "pin" | "first" | "line" | "cards">): "ok" | "moved" | "changed" | "none" {
    const pinned = this.#takeHandedPin(from, decodeBase64url(frame.pin) ?? new Uint8Array());
    const contact = this.#contact(from);
    if (pinned === "changed" || contact === undefined) {
      return pinned === "changed" ? "changed" : "none";
    }
    if (contact.state === "moved" || contact.state === "changed") {
      return contact.state;
    }
    // The handed line begins at the handed pin's number: from where this runtime's working copy stands on, it is walked again.
    const offset = pinned === undefined ? -1 : contact.walkedN - pinned;
    const first = decodeBase64url(frame.first);
    const line = offset < 0 ? [] : frame.line.slice(offset);
    if (first !== undefined && (line.length > 0 || contact.walkedN === 0)) {
      const walked = this.#takeRecord(contact, { account: encodeBase64url(from), first: frame.first, line } as PersonBody, this.#host.now(), false);
      if (walked === "moved" || walked === "changed") {
        this.#tellState({ ...contact, state: walked });
        return walked;
      }
    }
    // Oldest first, so the newer card takes the place of the one before and the one before keeps its grace from this moment.
    for (const text of [...frame.cards].reverse()) {
      const card = decodeBase64url(text);
      const now = this.#contact(from);
      if (card === undefined || now === undefined) {
        continue;
      }
      const taken = this.#takeCard(now, card, this.#host.now(), false);
      if (taken === "moved" || taken === "changed") {
        this.#tellState({ ...now, state: taken });
        return taken;
      }
    }
    const after = this.#contact(from);
    if (after?.state === "ahead" && (after.walkedN !== contact.walkedN || contact.state !== "ahead")) {
      this.#tellState(after);
      this.#host.changed();
    }
    return after === undefined ? "none" : "ok";
  }

  /**
   * A pin the relay handed (rule 77, steps 1 and 2): kept when it verifies against this runtime's chain, for this account, ahead of the pin kept; `changed`
   * for another line than the kept pin's, which only a device's key signs. Gives the number the handed pin was signed at, which its line begins from. For an
   * account with no contact here nothing is taken: contacts come from a full device's `contacts_set` over its channel alone (the home spec, rule 78).
   */
  #takeHandedPin(from: Uint8Array, pin: Uint8Array): number | "changed" | undefined {
    const keys = this.#host.keys;
    const kept = this.#contact(from);
    if (kept === undefined) {
      return undefined;
    }
    const checked = keys.verifyContactPin({ pin, held: kept.pin });
    if (!checked.ok && checked.code === "contact_mismatch") {
      this.#setState(from, "changed");
      this.#tellState({ ...kept, state: "changed" });
      return "changed";
    }
    if (checked.ok && kept.state !== "changed" && !sameBytes(kept.pin, pin) && sameBytes(checked.contact, from)) {
      this.#keepPin(from, pin, checked, kept);
    }
    const plain = checked.ok ? checked : keys.verifyContactPin({ pin });
    return plain.ok ? plain.n : undefined;
  }

  /**
   * When the relay stored a handed item, as the runtime takes it (the home spec, rule 77): the relay's word, but never later than this runtime's clock nor
   * earlier than when it first saw that id, so a relay can't stretch the grace of a sender's earlier card by a time it made up. In memory alone.
   */
  #storedAt(key: string, at: number): number {
    const now = this.#host.now();
    const first = this.#seenAt.get(key) ?? now;
    if (!this.#seenAt.has(key)) {
      this.#seenAt.set(key, first);
      for (const old of [...this.#seenAt.keys()].slice(0, Math.max(0, this.#seenAt.size - SEEN_AT_KEPT))) {
        this.#seenAt.delete(old);
      }
    }
    return Math.max(first, Math.min(at, now));
  }

  /** At home, the handed items a pass could open now: of a sender with a pin that is neither moved nor changed (the client protocol, rule 1112). */
  #homeOpenable(): number {
    return [...this.#handed.values()].filter((item) => this.#openable(this.#contact(item.from))).length;
  }

  /** At home, the opening pass a release starts: what the relay handed, oldest first, while the secret is held. */
  async #homePass(): Promise<void> {
    this.rotated();
    this.#openHanded(await this.#host.newestSeq());
  }

  /**
   * Opens what the relay handed (rule 43 at home), oldest first, while the secret is held: each is answered `opened`, `dropped`, `unknown_key`, `moved` or
   * `changed`; one sealed to an epoch whose secret can't be had now waits, unanswered, for a release that names it.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 43's steps for one handed envelope, each where the rule puts it
  #openHanded(after: number): void {
    const keys = this.#host.keys;
    if (!this.#mayOpen()) {
      return;
    }
    this.outbox.tend();
    let [opened, dropped] = [0, 0];
    const items = [...this.#handed.values()].sort((a, b) => a.stored - b.stored);
    for (const item of items) {
      if (keys.peersHeld(undefined, "open") === undefined || !this.#mayOpen()) {
        break;
      }
      const key = handedKey(item.from, item.id);
      const ack = (outcome: PeerAckOutcome): void => {
        this.#handed.delete(key);
        this.#host.relay?.tell({ type: "peer_ack", from: encodeBase64url(item.from), id: encodeBase64url(item.id), outcome });
      };
      if (this.#sql.exec("SELECT 1 FROM peer_opened WHERE sender = ? AND id = ?", blob(item.from), blob(item.id)).toArray().length > 0) {
        ack("opened");
        continue;
      }
      const contact = this.#contact(item.from);
      if (contact === undefined) {
        ack("dropped");
        dropped += 1;
        continue;
      }
      if (contact.state === "moved" || contact.state === "changed") {
        ack(contact.state);
        continue;
      }
      if (usableCard(contact) === undefined) {
        ack("unknown_key");
        continue;
      }
      if (!keys.peersReach(item.kid)) {
        continue;
      }
      const result = this.#open(contact, item.envelope, item.stored);
      if (!result.ok && result.code === "unknown_key") {
        ack("unknown_key");
        continue;
      }
      if (!result.ok && (result.code === "wrong_recipient" || result.code === "scope_not_granted")) {
        continue;
      }
      if (!result.ok) {
        this.#countNotOpened(1);
        this.#host.log("peers.open", { ok: false, code: result.code });
        ack("dropped");
        dropped += 1;
        continue;
      }
      const came: OpenedItem = {
        source: peerSource(item.from),
        outside: true,
        from: item.from,
        id: result.id,
        kind: result.kind,
        at: result.at,
        exp: result.exp,
        body: result.body,
        signed: result.item,
        stored: item.stored,
      };
      const handled = this.#handle(came, after, () => undefined);
      ack(handled ? "opened" : "dropped");
      [opened, dropped] = handled ? [opened + 1, dropped] : [opened, dropped + 1];
    }
    if (opened + dropped > 0) {
      this.#host.log("peers.pass", { opened, dropped });
      this.#host.changed();
    }
  }

  /** For tests alone: when each handed and unanswered item was stored, as the runtime takes it (`#storedAt`). Times, nothing else. */
  homeStored(): number[] {
    return [...this.#handed.values()].map((item) => item.stored);
  }

  /** The tunnel closed: what the relay handed and wasn't answered stays at the relay, which hands it again on the next. */
  homeClosed(): void {
    // A blocked list cut short by the tunnel's end is no list: the next tunnel's comes whole.
    this.#toldBlocks = undefined;
    this.#toldParts = 0;
    this.#toldOverflow = false;
    this.#handed.clear();
  }

  /**
   * A device's `hello` at home (the home spec, rule 78): the relay runs rule 42's steps 1 to 3 and hands over what it holds for `to`; this runtime checks the
   * pin and the record itself, its own card and keys, seals, and hands the sealed item to the relay, which makes the call. So at home `no_card` is reported
   * before `no_keys`.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 42's steps 4 to 6 at home in the rule's own order, each with its one refusal
  async #sendHome(relay: PeersRelay, to: Uint8Array): Promise<SendOutcome> {
    const card = await relay.ready(to);
    if (card === undefined) {
      return { result: "waiting" };
    }
    if ("code" in card) {
      return { result: readyResult(card.code) };
    }
    this.rotated();
    const taken = this.#takeHanded(to, { pin: card.pin, first: card.first, line: card.line, cards: [card.card] });
    if (taken === "moved" || taken === "changed") {
      return { result: taken === "moved" ? "contact_moved" : "contact_changed" };
    }
    const contact = this.#contact(to);
    const sealTo = contact === undefined || taken === "none" ? undefined : usableCard(contact);
    if (contact === undefined || sealTo === undefined) {
      return { result: contact === undefined ? "no_contact" : "no_card" };
    }
    const ownCard = decodeBase64url(card.own);
    const own = ownCard === undefined ? undefined : this.#host.keys.verifyOwnCard(ownCard);
    if (ownCard === undefined || own === undefined || !own.ok) {
      return { result: "no_keys" };
    }
    if (this.#host.keys.peersHeld(own.epoch) === undefined) {
      this.#sendAwaitedAt = this.#host.now();
      this.#host.rekey();
      return { result: "no_keys" };
    }
    const turn = this.#take();
    try {
      return await this.#sealAndPutHome(relay, to, ownCard, sealTo);
    } finally {
      this.#letGo(turn, true);
    }
  }

  /** The seal and the relay's call, and the one send again after `stale_key` to a newer card the runtime verified itself (rule 42 at home). */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 42 after its checks at home: the seal, the relay's answers, and the one send again
  async #sealAndPutHome(relay: PeersRelay, to: Uint8Array, own: Uint8Array, card: Uint8Array): Promise<SendOutcome> {
    const keys = this.#host.keys;
    const id = crypto.getRandomValues(new Uint8Array(16));
    const at = this.#host.now();
    const item = { own, to, id, kind: HELLO, at, exp: at + HELLO_LIFE_MS, body: new Uint8Array() };
    let sealed = keys.sealPeerItem({ ...item, card });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!sealed.ok) {
        return this.#sealRefused(sealed.code);
      }
      const result = await relay.hand(to, sealed.envelope);
      switch (result?.answer) {
        case "held":
          return { result: "sent", id };
        case "gone":
          return { result: "gone" };
        case "refused":
          return { result: refusedResult(result.code) };
        case "stale_key":
          break;
        default:
          return { result: "waiting", id };
      }
      if (attempt > 0 || result.card === undefined) {
        return { result: "waiting", id };
      }
      const before = this.#contact(to)?.cardEpoch;
      const kept = this.#contact(to);
      if (kept === undefined) {
        return { result: "no_contact" };
      }
      const taken = this.#takeHanded(to, { pin: encodeBase64url(kept.pin), first: result.first ?? "", line: result.line ?? [], cards: [result.card] });
      if (taken === "moved" || taken === "changed") {
        return { result: taken === "moved" ? "contact_moved" : "contact_changed" };
      }
      const after = this.#contact(to);
      const next = after === undefined ? undefined : usableCard(after);
      if (next === undefined || (after?.cardEpoch ?? -1) <= (before ?? -1)) {
        return { result: "waiting", id };
      }
      // The same item again, with the same id, time and end, to the newer card.
      sealed = keys.sealPeerItem({ ...item, card: next });
    }
    return { result: "waiting", id };
  }
}

/**
 * The runtime's lists cut into `peer_snapshot` parts that each fit the relay's frame and the tables' counts, numbered from 0, the last marked: at least one part,
 * so an empty list is told as empty (the home spec, rule 77).
 */
export function snapshotParts(
  contacts: readonly { readonly account: string; readonly pin: string; readonly state: "ok" | "moved" | "changed" }[],
  blocked: readonly string[],
  muted: readonly string[],
): PeerSnapshotFrame[] {
  type Part = { contacts: string[]; pins: string[]; states: ("ok" | "moved" | "changed")[]; blocked: string[]; muted: string[] };
  const fresh = (): Part => ({ contacts: [], pins: [], states: [], blocked: [], muted: [] });
  // Room for `v`, `type`, `part`, `last` and the five empty arrays, with plenty to spare; each entry adds its JSON text and a comma.
  const budget = RELAY_FRAME_BYTES - 1024;
  const parts: Part[] = [];
  let part = fresh();
  let size = 0;
  const room = (needed: number, full: boolean): void => {
    if (full || size + needed > budget) {
      parts.push(part);
      part = fresh();
      size = 0;
    }
    size += needed;
  };
  const cost = (text: string): number => text.length + 3;
  for (const each of contacts) {
    room(cost(each.account) + cost(each.pin) + cost(each.state), part.contacts.length >= MAX_PEER_CONTACTS);
    part.contacts.push(each.account);
    part.pins.push(each.pin);
    part.states.push(each.state);
  }
  for (const [name, accounts] of [
    ["blocked", blocked],
    ["muted", muted],
  ] as const) {
    for (const account of accounts) {
      room(cost(account), part[name].length >= MAX_PEER_ACCOUNTS);
      part[name].push(account);
    }
  }
  parts.push(part);
  return parts.map((each, at) => ({ type: "peer_snapshot", part: at, last: at === parts.length - 1, ...each }));
}

/** Lets the event loop run whatever waits before the next piece of work: a timer of 0, which workerd and the tests both keep. */
function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A list's change as the runtime tells its relay (the home spec, rule 77). */
function listFrame(frame: ContactsSetFrame): PeerListFrame {
  return frame.list === "contacts" && frame.op === "add" && frame.pin !== undefined
    ? { type: "peer_list", list: "contacts", op: "add", account: frame.account, pin: frame.pin }
    : { type: "peer_list", list: frame.list, op: frame.op, account: frame.account };
}

/** The relay's refusal of a `peer_ready` as the device is told it (the client protocol, rule 1114): a code it doesn't know is `waiting`. */
function readyResult(code: string): PeerResultFrame["result"] {
  const known: readonly PeerResultFrame["result"][] = [
    "not_available",
    "restricted",
    "terms_required",
    "standing_unknown",
    "reach_limit",
    "send_limit",
    "no_contact",
    "no_card",
    "no_keys",
  ];
  return known.find((each) => each === code) ?? "waiting";
}

/** The codes of rule 42's own checks as a relay answers them, but `not_available`: the sender's own side, never the receiver's (rule 48). */
const OWN_CODES: readonly string[] = Object.freeze(["restricted", "terms_required", "standing_unknown", "reach_limit", "send_limit", "no_contact"]);

function ownWait(code: string | undefined): OwnWait {
  return code === "reach_limit" || code === "send_limit" ? "day" : "while";
}

/** The relay's refusal of a put as the device is told it: the day's reach and production are its own words, every other refusal `refused`. */
function refusedResult(code: string | undefined): PeerResultFrame["result"] {
  const own: readonly PeerResultFrame["result"][] = ["reach_limit", "not_available", "restricted", "terms_required", "standing_unknown", "no_contact"];
  return own.find((each) => each === code) ?? "refused";
}

function handedKey(from: Uint8Array, id: Uint8Array): string {
  return `${encodeBase64url(from)}.${encodeBase64url(id)}`;
}

/** As many of a record's line statements as keep a frame within the relay's limit (the home spec, rule 2): a relay that holds one back stalls, nothing more. */
export function fitLine(line: readonly string[], frame: (line: readonly string[]) => PeerToHomeFrame): string[] {
  // One pass: the frame with no statement is measured once, and each statement adds its own JSON text and, after the first, a comma.
  const encoder = new TextEncoder();
  let size = encoder.encode(JSON.stringify(frame([]))).length;
  let count = 0;
  for (const statement of line.slice(0, MAX_PEER_LINE)) {
    size += encoder.encode(JSON.stringify(statement)).length + (count > 0 ? 1 : 0);
    if (size > RELAY_FRAME_BYTES - 64) {
      break;
    }
    count += 1;
  }
  return line.slice(0, count);
}

/** An envelope the relay hands on, with the sender's pin and its record as last read: the newest card first, then the one before (the home spec, rule 77). */
function peerItemFrame(
  item: { readonly sender: Uint8Array; readonly stored: number; readonly envelope: Uint8Array },
  pin: Uint8Array,
  record: RecordRow,
): PeerItemFrame {
  const cards = [record.card, record.earlier].filter((card): card is Uint8Array => card !== undefined).map(encodeBase64url);
  const base = {
    type: "peer_item" as const,
    from: encodeBase64url(item.sender),
    at: item.stored,
    item: encodeBase64url(item.envelope),
    pin: encodeBase64url(pin),
    first: encodeBase64url(record.first),
    cards,
  };
  const frame = { ...base, line: fitLine(record.line, (line) => ({ ...base, line })) };
  // Checked as the tunnel's codec checks it, so a frame no runtime would take is never sent.
  encodeRelayFrame("to_home", frame);
  return frame;
}

/** Whether two reads of a contact's row are of the same pin and walk: what an answer read for the first may be written over the second by. */
function sameContact(a: ContactRow, b: ContactRow): boolean {
  return (
    a.state === b.state &&
    a.walkedN === b.walkedN &&
    a.cardEpoch === b.cardEpoch &&
    sameBytes(a.pin, b.pin) &&
    sameBytes(a.walkedLine, b.walkedLine) &&
    sameBytes(a.identity, b.identity)
  );
}

function contactOf(row: Record<string, unknown>): ContactRow {
  const state = String(row.state);
  return {
    account: bytes(row.account),
    pin: bytes(row.pin),
    state: state === "moved" || state === "changed" || state === "ahead" ? state : "ok",
    first: bytes(row.first),
    n: Number(row.n),
    line: bytes(row.line),
    rotations: Number(row.rotations),
    identity: bytes(row.identity),
    floor: Number(row.floor),
    epoch: Number(row.epoch),
    walkedN: Number(row.walked_n),
    walkedLine: bytes(row.walked_line),
    firstStatement: optionalBytes(row.first_statement),
    tipStatement: optionalBytes(row.tip_statement),
    card: optionalBytes(row.card),
    cardEpoch: optionalNumber(row.card_epoch),
    learned: optionalNumber(row.learned),
    earlier: optionalBytes(row.earlier),
    asked: optionalNumber(row.asked),
  };
}
