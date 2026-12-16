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
// sender is no longer admitted. `#senderView`, which reads everything a sender's answer rests on, names neither list (peers-flag.guard.test.ts holds it to that).
// Every decision of what counts as held, what a pass reaches and whether a pass is due reads `peer_seen` and the key state alone; the stored envelopes,
// `peer_items`, are read to fetch bytes after the decision, for the receiver's own count of what it stores, and for the others' part of the 1000 stored.
import type { Pinned } from "@sylo/crypto";
import type { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type {
  CameItem,
  ContactsFrame,
  ContactsGetFrame,
  ContactsPageFrame,
  ContactsResultFrame,
  ContactsSetFrame,
  PeerItemFrame,
  PeerItemsFrame,
  PeerResultFrame,
  PeerSendFrame,
} from "@sylo/protocol/client/frames";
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
    UNIQUE (sender, id)
  );
  CREATE INDEX IF NOT EXISTS peer_seen_exp ON peer_seen (exp);
  CREATE INDEX IF NOT EXISTS peer_seen_charged ON peer_seen (sender) WHERE charged = 1 AND held = 1;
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
`;

/** Makes the desk's tables where they aren't yet: the desk does at its start, and a test of what a package carries does without one. */
export function makePeerTables(sql: SqlStorage): void {
  sql.exec(SCHEMA);
}

const SELF_KEY = `${PEER_KEY_PREFIX}self`;
const TOTALS_KEY = `${PEER_KEY_PREFIX}totals`;
const NOT_OPENED_KEY = `${PEER_KEY_PREFIX}not_opened`;
const REACH_KEY = `${PEER_KEY_PREFIX}reach`;
const ROTATIONS_KEY = `${PEER_KEY_PREFIX}rotations`;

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
/** The most `peer_send`s one connection is answered in a minute (client protocol, rule 1114). */
const SENDS_A_MINUTE = 10;
const MINUTE_MS = 60_000;
/** The most pages of a contact's line one ask walks: 256 statements each (the crypto objects spec, rule 350). */
const MAX_LINE_PAGES = 8;
/** A page of contacts is cut so that its frame fits the wire: a pin is at most 2731 characters. */
const PAGE_TEXT_BUDGET = 96_000;
/** The only kind of this version (rule 44). */
const HELLO = "hello";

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
}

/**
 * What each admitted kind may do. This version admits `hello` alone, which has no body and reaches no model: it starts no turn and no run, enters no thread, no
 * memory and no prompt, and asks for no alert (rule 44). A kind that carries words comes only with rule 47's hold built; until then there is no way from an item
 * to the model at all, since nothing here hands an item's bytes to anything but this table.
 */
const KINDS: Readonly<Record<string, { readonly reachesModel: false; readonly body: "empty" }>> = Object.freeze({
  [HELLO]: Object.freeze({ reachesModel: false, body: "empty" }),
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
  /** The lists, the waiting contacts or the counts changed: every device in sync that speaks `contacts` is told the frame again. */
  changed(): void;
  /** A `hello` came: every open full device's connection that speaks `contacts` is told (client protocol, rule 1115). */
  came(item: PeerItemFrame): void;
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

  constructor(host: PeersHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#kv = host.storage.kv;
    makePeerTables(this.#sql);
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
    this.#host.changed();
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
    return this.#sql.exec("SELECT 1 FROM peer_lists WHERE list = ? AND account = ? AND gone = 0", list, blob(account)).toArray().length > 0;
  }

  #contact(account: Uint8Array): ContactRow | undefined {
    const row = this.#sql.exec("SELECT * FROM peer_contacts WHERE account = ?", blob(account)).toArray()[0];
    return row === undefined ? undefined : contactOf(row);
  }

  /** Whether a sender is admitted (rule 38): in this version, only the other account of one of this account's test pairs. */
  #admitted(account: Uint8Array): boolean {
    return this.#self()?.testPeers.includes(encodeBase64url(account)) === true;
  }

  /** Whether what a sender left here may be opened (rule 43): it has a pin and is neither moved nor changed. */
  #openable(contact: ContactRow | undefined): contact is ContactRow {
    return contact !== undefined && (contact.state === "ok" || contact.state === "ahead");
  }

  /**
   * The flag of rule 40: whether a sender is on the blocked list or isn't admitted. `#store` reads it once, for `applyFlag`; nothing that answers a sender does.
   */
  #hidden(account: Uint8Array): boolean {
    return this.#listed("blocked", account) || !this.#admitted(account);
  }

  /**
   * Blocks an account from this second (rule 40): the envelopes the Sylo holds from it are dropped unopened, and what they charged to the receiver's shared
   * totals is taken back out. Nothing of the sender's own is touched: its ids stay taken until their `exp` and count as held and as kept exactly as before, and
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
    // What a pass would come to: every id taken from a sender whose items could be opened that no pass has reached yet, stored or not, so that a pass comes
    // due for a sender's ids whether or not its envelopes were kept (rule 40). Read from what is kept of each sender, never from the stored envelopes.
    const openable = Number(
      this.#sql
        .exec(
          "SELECT COUNT(*) AS n FROM peer_seen JOIN peer_contacts ON peer_contacts.account = peer_seen.sender WHERE peer_contacts.state IN ('ok', 'ahead') AND peer_seen.kept = 1 AND peer_seen.exp > ?",
          now,
        )
        .one().n,
    );
    return {
      type: "contacts",
      blocked: this.#count("peer_lists", "blocked"),
      muted: this.#count("peer_lists", "muted"),
      contacts: this.#count("peer_contacts"),
      waiting,
      ...(card === undefined ? {} : { card: card.epoch }),
      ...(testPeers.length === 0 ? {} : { testPeers }),
      openable,
      notOpened: this.#notOpened(),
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
    this.#host.changed();
    return { type: "contacts_result", requestId: frame.requestId, ok: true };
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
    if (!this.#listed("blocked", account) && this.#count("peer_lists", "blocked") >= MAX_ENTRIES) {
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
      // The pin and its working copy are forgotten; what the Sylo holds from that account stays unopened until its time runs out.
      this.#sql.exec("DELETE FROM peer_contacts WHERE account = ?", blob(account));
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
      statements === undefined || verified.epoch > (same?.cardEpoch ?? -1) ? null : (same?.asked ?? null),
    );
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
   * the pinned identity makes the contact moved, at once (rule 35, step 4); one that is merely older or unreadable changes nothing.
   */
  #takeCard(contact: ContactRow, card: Uint8Array, now: number): "newer" | "none" | "moved" | "changed" {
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
    return this.#refusedCard(contact.account, checked.code);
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

  /** One answer of `get_person` taken into the working copy: the line first, with no card, and then the card under where the walk ended. */
  #takeRecord(contact: ContactRow, body: PersonBody, now: number): Asked {
    const first = body.first === undefined ? undefined : decodeBase64url(body.first);
    const line = (body.line ?? []).map((text) => decodeBase64url(text) ?? new Uint8Array());
    const card = body.card === undefined ? undefined : decodeBase64url(body.card);
    const pin = this.#working(contact);
    const walked = this.#host.keys.verifyPerson({ contact: contact.account, first: first ?? null, line, pin });
    if (!walked.ok) {
      return walked.code === "contact_mismatch" ? this.#refusedCard(contact.account, walked.code) : "none";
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
    const taken = this.#takeCard(after, card, now);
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
    const row = this.#sql.exec("SELECT calls, day, items, charged FROM peer_senders WHERE account = ?", blob(account)).toArray()[0];
    const day = utcDay(now);
    if (row === undefined) {
      return { known: false, calls: [], day, items: 0, charged: 0 };
    }
    const today = Number(row.day) === day;
    return {
      known: true,
      calls: numbers(row.calls).filter((at) => at > now - HOUR_MS),
      day,
      items: today ? Number(row.items) : 0,
      charged: today ? Number(row.charged) : 0,
    };
  }

  /** Writes a sender's row after a call that counted. The one place `heard` and `day` are written: a block, an unblock and a pass never come here. */
  #keepSender(account: Uint8Array, row: SenderRow, now: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_senders (account, calls, day, items, charged, heard) VALUES (?, ?, ?, ?, ?, ?)",
      blob(account),
      JSON.stringify(row.calls.slice(-HOUR_CALLS)),
      row.day,
      row.items,
      row.charged,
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
    const own = this.#sql
      .exec("SELECT COALESCE(SUM(held), 0) AS held, COALESCE(SUM(kept), 0) AS kept FROM peer_seen WHERE sender = ? AND exp > ?", sender, now)
      .one();
    const count = (query: string, ...values: (ArrayBuffer | number)[]): number => Number(this.#sql.exec(query, ...values).one().n);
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
        held: Number(own.held),
        kept: Number(own.kept),
        seen: (id) => this.#sql.exec("SELECT 1 FROM peer_seen WHERE sender = ? AND id = ? AND exp > ?", sender, blob(id), now).toArray().length > 0,
      },
      others: {
        items: Math.max(0, this.#totals(now).items - row.charged),
        held: count("SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1 AND held = 1 AND sender != ? AND exp > ?", sender, now),
        stored: count("SELECT COUNT(*) AS n FROM peer_items WHERE sender != ?", sender),
      },
      senders: count("SELECT COUNT(*) AS n FROM peer_senders"),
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
    if (outcome.taken !== undefined) {
      this.#host.changed();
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
  #store(from: Uint8Array, envelope: Uint8Array, chain: SenderView["chain"], write: boolean): StoreOutcome {
    const now = this.#host.now();
    return this.#host.storage.transactionSync(() => {
      this.#sweep(now);
      const header = envelope.length > MAX_ENVELOPE_BYTES ? undefined : this.#host.keys.envelopeHeader(envelope);
      // The sender's answer, and what is kept of the call for that sender: decided with no word of a block or of admission.
      const decision = senderDecision(this.#senderView(from, now, chain), from, envelope, header, now);
      // The flag, read here and at no other step of a `peerPut`: whether the bytes are stored, and whether the item is charged to the shared totals.
      const outcome = applyFlag(decision, this.#hidden(from));
      if (!write) {
        return outcome;
      }
      const row = this.#sender(from, now);
      const taken = outcome.taken === undefined ? 0 : 1;
      if (outcome.taken !== undefined) {
        this.#keepTaken(from, outcome.taken, outcome, envelope, now);
      }
      if (outcome.counted) {
        const charged = row.charged + (outcome.charge ? 1 : 0);
        this.#keepSender(from, { ...row, calls: [...row.calls, now], items: row.items + taken, charged }, now);
      }
      return outcome;
    });
  }

  /**
   * A new id taken from a sender: it is kept until its `exp`, counting as held and as stored, whichever way the flag stands. The flag's two words are
   * applied here and nowhere else: `keep`, the envelope's bytes are stored; `charge`, the item is in the receiver's shared totals.
   */
  #keepTaken(from: Uint8Array, item: StoredItem, flag: Pick<StoreOutcome, "keep" | "charge">, envelope: Uint8Array, now: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_seen (sender, id, exp, kid, held, kept, charged) VALUES (?, ?, ?, ?, 1, 1, ?)",
      blob(from),
      blob(item.id),
      item.exp,
      blob(item.kid),
      flag.charge ? 1 : 0,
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
    // 1. Production, and any place with no route.
    if (this.#host.refusesRoute() || "notHere" in route) {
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
    this.#host.keys.dropPeers();
  }

  /**
   * A sub-intent that names `peers` came, which only a full device's key signs: the one moment this Sylo opens what it holds. The secret is forgotten when the
   * pass ends, unless a send was just answered `no_keys` and is on its way, and at most a minute after it was released, whatever is under way.
   */
  keysCame(): Promise<void> {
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
    const pass = this.#passing.then(() => this.#pass());
    this.#passing = pass.catch(() => undefined);
    return pass.finally(() => this.#letGo(turn));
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
   * has reached and opens them. So whether an id goes on counting, and whether a pass comes due, never rests on whether its envelope was kept (rule 40).
   */
  async #pass(): Promise<void> {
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
    const done = cut ? { opened: 0, dropped: 0, cut } : this.#openStored();
    this.#host.log("peers.pass", { opened: done.opened, dropped: done.dropped, ...(done.cut ? { cut: true } : {}) });
    this.#host.changed();
  }

  /**
   * The half of a pass that decides (rule 43): `peer_seen`, the contacts and the key state, and never the stored envelopes. An id the walk reaches while the
   * pass can have the secret of the epoch it is sealed to (`SyloKeys.peersReach`: held, or through the chain's links), and while its sender has a card to
   * check it under, stops counting as held and as kept; with no card to be had now, it stops counting as held and waits. Everything is read again after each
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
      if (keys.peersHeld() === undefined) {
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
      // Rule 40's one statement: the id stops counting because the pass, able to have the secret of its epoch, reached it. Stored or not, the same.
      if (id !== undefined && keys.peersReach(id.kid)) {
        this.#sql.exec("UPDATE peer_seen SET held = 0, kept = 0 WHERE seq = ?", entry);
      }
    }
    return keys.peersHeld() === undefined && rows.length === 0;
  }

  /**
   * An id the walk is at, as it is now, when its sender is openable and has a card to check it under; with none, the sender's record is asked for and
   * everything read again. `cut` once the secret has gone. An id that waits for a record counts toward no held limit from then on (rule 43, step 1).
   */
  async #checkable(entry: number, ask: (from: Uint8Array) => Promise<Asked>): Promise<{ readonly kid: Uint8Array } | "cut" | undefined> {
    const read = (): { readonly id: UnreachedId | undefined; readonly contact: ContactRow | undefined } => {
      const id = this.#unreached(entry);
      return { id, contact: id === undefined ? undefined : this.#contact(id.sender) };
    };
    let { id, contact } = read();
    if (this.#host.keys.peersHeld() === undefined) {
      return "cut";
    }
    if (id === undefined || !this.#openable(contact)) {
      return undefined;
    }
    // The record of every sender the walk comes to is asked for, once a pass and at most once in `ASK_EVERY_MS` (rule 35), whether or not anything of it was
    // stored: what a record makes of a contact (moved, changed, a newer card) comes about alike for a sender that is blocked or not (rule 40).
    const outcome = await ask(id.sender);
    if (this.#host.keys.peersHeld() === undefined) {
      return "cut";
    }
    ({ id, contact } = read());
    if (id === undefined || !this.#openable(contact)) {
      return undefined;
    }
    if (usableCard(contact) === undefined) {
      // No card to check it under yet: it stays for a later pass, and counts toward no held limit from now on.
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
  #openStored(): { readonly opened: number; readonly dropped: number; readonly cut: boolean } {
    const keys = this.#host.keys;
    let [opened, dropped] = [0, 0];
    const rows = this.#sql
      .exec(
        `SELECT seq FROM peer_items WHERE NOT EXISTS
          (SELECT 1 FROM peer_seen WHERE peer_seen.sender = peer_items.sender AND peer_seen.id = peer_items.id AND peer_seen.kept = 1) ORDER BY seq`,
      )
      .toArray();
    for (const { seq } of rows) {
      if (keys.peersHeld() === undefined) {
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
      };
      if (this.#handle(came, at)) {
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

  /** An id that waits for a record the Sylo may not ask for now counts toward no held limit from then on (rule 43, step 1): its envelope, if one is stored, stays. */
  #uncount(entry: number, outcome: Asked): void {
    this.#sql.exec("UPDATE peer_seen SET held = 0 WHERE seq = ?", entry);
    this.#host.log("peers.open", { ok: false, code: UNCOUNTED[outcome] ?? "no_card" });
  }

  /**
   * An item that opened is handled as its kind says, and its envelope is deleted (rule 43, step 4). A kind this version doesn't admit from that sender, and a
   * `hello` with any byte in it, are dropped and counted. Nothing of the signed item is kept, and nothing of it is handed to anything but this.
   */
  #handle(item: OpenedItem, seq: number): boolean {
    const now = this.#host.now();
    const sender = blob(item.from);
    // Its own member of the table, never a name every object answers to. The flag's second and last reading: an item that opened from a sender that is no
    // longer admitted, or is blocked, is dropped here. The envelope leaves the store either way, and its id stopped counting when the pass reached it, before
    // its bytes were fetched, so nothing a sender is told moves.
    const admitted = Object.hasOwn(KINDS, item.kind) && !this.#hidden(item.from);
    if (!admitted || item.body.length > 0) {
      this.#drop(seq);
      this.#countNotOpened(1);
      this.#host.log("peers.open", { ok: false, code: admitted ? "hello_with_body" : "kind_not_admitted" });
      return false;
    }
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("INSERT OR REPLACE INTO peer_opened (sender, id, exp) VALUES (?, ?, ?)", sender, blob(item.id), item.exp);
      this.#sql.exec("INSERT INTO peer_hellos (sender, id, at, opened) VALUES (?, ?, ?, ?)", sender, blob(item.id), item.at, now);
      this.#sql.exec("DELETE FROM peer_hellos WHERE seq NOT IN (SELECT seq FROM peer_hellos ORDER BY seq DESC LIMIT ?)", HELLOS_KEPT);
      this.#drop(seq);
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
