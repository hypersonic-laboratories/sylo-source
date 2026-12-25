// The outbox of what the person sends another person with words (the people spec, rules 66 to 69 and 73): every item is kept before it is sent, sealed when a
// device releases the `peers` secret, and put again by the clock with no key. It decides what is kept, when it is put and how it ends; the checks of rule 42, the
// contact's card and the route are its road's (./peers.ts), in the cloud and at home alike.
//
// Two kinds of table. `people_items` holds the sealed records, the person's own, which a package carries and the backend keeps a copy of. The rest is this
// object's own and holds no word and no kind: a row beside each record, the sealed envelopes that still go, and one wait for each receiver. What an answer changes
// with no key held is written there, and the record follows at the next moment `core` is held (`#settle`).
//
// No word, account or record id is ever logged: counts, steps and the route's answers alone.
import type { ItemBody } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AnswerState, CameRecord, CameState, ItemEnd, PeerItemRecord, SentRecord, SentState } from "@sylo/protocol/client/requests";
import { errorName, type Log } from "./log.ts";
import { DAY_MS, HOUR_MS, MAX_LIFE_MS, PEER_KEY_PREFIX, type PeerAnswer, utcDay } from "./peer-store.ts";
import { blob, bytes, decoded, makeRecordTables, newId, type PeerRecords } from "./peers-records.ts";
import type { SyloKeys } from "./sylo-keys.ts";

/** The waits for one receiver after an answer "later", the last one again and again (rule 66, step 4). */
export const RETRY_MS: readonly number[] = Object.freeze([60_000, 300_000, 900_000, HOUR_MS]);
/** How long an item waits when the sender's own side is why, and no day, release or pin says otherwise (rule 66, step 5). */
export const OWN_WAIT_MS = 600_000;
/** How long a record is kept after it closed, and the most bytes of them all (rule 68). */
export const KEPT_MS = 2_592_000_000;
export const KEPT_BYTES = 65_536_000;
/** How long after the `exp` of the item it names an answer still counts, by when it was stored (rule 65), and so goes on waiting to be sent (rule 66, step 6). */
export const ANSWER_MS = DAY_MS;
/** How far ahead of a receiver's clock an item's `at` may be (rule 39, step 6): past it a clock that was put right has the item sealed again. */
const AHEAD_MS = 300_000;
/** The alarm never comes back sooner than this, whatever is due: a pass has just done what it could. */
const ALARM_FLOOR_MS = 60_000;
/** Until when nothing is put, for the account's own standing or the day's calls. */
const HOLD_KEY = `${PEER_KEY_PREFIX}outbox_hold`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS peer_outbox (
    id BLOB PRIMARY KEY,
    record TEXT NOT NULL,
    account BLOB NOT NULL,
    kept INTEGER NOT NULL,
    at INTEGER,
    exp INTEGER,
    epoch INTEGER,
    envelope BLOB,
    size INTEGER,
    put INTEGER NOT NULL CHECK (put IN (0, 1)),
    counted INTEGER NOT NULL CHECK (counted IN (0, 1)),
    waited INTEGER NOT NULL CHECK (waited IN (0, 1)),
    clock INTEGER NOT NULL CHECK (clock IN (0, 1)),
    after INTEGER NOT NULL,
    done TEXT CHECK (done IN ('held', 'gone', 'failed', 'ended'))
  );
  CREATE TABLE IF NOT EXISTS peer_waits (
    account BLOB PRIMARY KEY,
    step INTEGER NOT NULL,
    until INTEGER NOT NULL,
    shortest INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

/** Makes the outbox's tables, and changes nothing where they are: `makePeerTables` calls it with the desk's own. */
export function makeOutboxTables(sql: SqlStorage): void {
  makeRecordTables(sql);
  sql.exec(SCHEMA);
}

/** What a put came to: the route's answer, or `own` when this account's own side refused it before the route was asked (rule 48 at home). */
export type PutSaid =
  | { readonly answer: "held" | "busy" | "gone" }
  | { readonly answer: "refused"; readonly code: Extract<PeerAnswer, { readonly answer: "refused" }>["code"] }
  /** `newer` takes the card that came, or asks for the contact's record. */
  | { readonly answer: "stale_key"; readonly newer: () => Promise<"newer" | "none" | "moved" | "changed"> }
  | { readonly answer: "own"; readonly wait: OwnWait };

/** How long the sender's own side holds an item back: to the next UTC day where a count of the day is why, or a while. */
export type OwnWait = "day" | "while";

/** What an item is sealed with: the account's own newest card and its epoch, and the receiver's card. */
export interface SealTo {
  readonly own: Uint8Array;
  readonly epoch: number;
  readonly card: Uint8Array;
}

/** Rule 42's checks, the contacts' cards and the route, in the cloud or at home (./peers.ts). */
export interface OutboxRoad {
  /** Whether this object sends for its account: never a relay, whose computer does, and nowhere the route is refused. */
  sends(): boolean;
  /** Steps 1 and 2. */
  standing(): Promise<"ok" | "not_available" | "restricted" | "terms_required" | "standing_unknown">;
  /** Step 4, by the pin held: `none` without one. */
  contact(account: Uint8Array): "ok" | "moved" | "changed" | "none";
  /** Whether the person has a `contact` record for the account, so that only its pin is missing (rule 66, step 1). True when the records can't be read now. */
  hasRecord(account: Uint8Array): Promise<boolean>;
  /** Step 3, where the counts are raised: one call, and one new item where `fresh`. What holds it back, or nothing. */
  count(fresh: boolean): "items" | "calls" | undefined;
  /** Whether the day has room for one more call, and for one more new item where `fresh`. */
  room(fresh: boolean): boolean;
  /** Step 5: the epoch of the account's own newest card. */
  ownEpoch(): number | undefined;
  /** Step 6. */
  sealTo(account: Uint8Array): Promise<SealTo | { readonly wait: OwnWait } | "moved" | "changed">;
  put(account: Uint8Array, envelope: Uint8Array): Promise<PutSaid>;
}

export interface OutboxHost {
  readonly storage: DurableObjectStorage;
  readonly keys: Pick<SyloKeys, "holds" | "sealPeerItem" | "keptItemBody" | "writePeerBody" | "peersHeld">;
  readonly records: PeerRecords;
  readonly road: OutboxRoad;
  now(): number;
  readonly log: Log;
  /** A request or a question of the person's now counts as sent, as its card says: told once for each, in the step that marks it. */
  sent(item: { readonly kind: "request" | "ask"; readonly account: string }): void;
  /** The object's alarm is to wake for the outbox at `at` (`due`). */
  wake(at: number): void;
  /** What waits for the secret may have changed; `first` when something began to wait for one, which an older app is asked for with a `rekey`. */
  waiting(first: boolean): void;
}

/** Why nothing is kept for a contact (rule 66, step 1): the first that applies. */
export type SendRefusal = "not_available" | "restricted" | "terms_required" | "no_contact" | "contact_moved" | "contact_changed";
/** Why an item was not kept: its contact, its words, or `locked`, this Sylo holding no key to write the record with. */
export type KeepRefusal = SendRefusal | "too_large" | "malformed_item_body" | "locked";

/** What taking an item back came to: `before` its first put, `after` it with a `withdraw` kept for the contact, or `untold` where nothing could be sent to them. */
export type Withdrawn =
  | { readonly ok: true; readonly left: "before" | "after" | "untold"; readonly account: string }
  | { readonly ok: false; readonly code: "locked" | "unknown" }
  | { readonly ok: false; readonly code: "closed"; readonly state: SentState };

export type Kept = { readonly ok: true; readonly record: string } | { readonly ok: false; readonly code: KeepRefusal };

/** An item in the outbox, without its envelope. */
interface Waiting {
  readonly id: Uint8Array;
  readonly record: string;
  readonly account: Uint8Array;
  readonly kept: number;
  readonly at: number | undefined;
  readonly exp: number | undefined;
  readonly size: number;
  readonly put: boolean;
  readonly counted: boolean;
  readonly waited: boolean;
}

const COLUMNS = "id, record, account, kept, at, exp, size, put, counted, waited";
/** The items whose record is the one their row was written beside: a record an import brought takes the place of whatever this object knew of it. */
const LIVE =
  "done IS NULL AND EXISTS (SELECT 1 FROM peer_cards JOIN people_items ON id = record AND people_items.version = peer_cards.version WHERE record = peer_outbox.record)";

const optional = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

function waitingOf(row: Record<string, SqlStorageValue>): Waiting {
  return {
    id: bytes(row.id),
    record: String(row.record),
    account: bytes(row.account),
    kept: Number(row.kept),
    at: optional(row.at),
    exp: optional(row.exp),
    size: Number(row.size ?? 0),
    put: Number(row.put) === 1,
    counted: Number(row.counted) === 1,
    waited: Number(row.waited) === 1,
  };
}

interface NewItem {
  readonly kind: "request" | "ask";
  readonly to: Uint8Array;
  readonly text: string;
}

export class PeersOutbox {
  readonly #host: OutboxHost;
  readonly #sql: SqlStorage;
  /** The pass under way, and whether something came since it began that wants another. */
  #running: Promise<void> | undefined;
  #again: boolean = false;
  /** Whether something waited for the secret when the last pass ended. */
  #wanted: boolean = false;
  /** The items a route answered `stale_key` with nothing newer to seal to, since the last release: not sealed again under that same release. */
  readonly #stale = new Set<string>();
  /** The item whose put is out now: marked before the call, it counts as sent only by the answer (rule 69) or after a stop. */
  #out: Uint8Array | undefined;

  constructor(host: OutboxHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
  }

  // Keeping (rule 66, step 1) and taking back (step 7).

  /** Why `keep` would keep nothing for `item` now. */
  async refuses(item: NewItem): Promise<KeepRefusal | undefined> {
    const made = await this.#made(item);
    return made.ok ? undefined : made.code;
  }

  /** The body of an item that may be kept now, or why it may not. */
  async #made(item: NewItem): Promise<{ readonly ok: true; readonly body: Uint8Array } | { readonly ok: false; readonly code: KeepRefusal }> {
    const refused = await this.refusal(item.to);
    if (refused !== undefined) {
      return { ok: false, code: refused };
    }
    const body = this.#host.keys.writePeerBody({ kind: item.kind, members: { text: item.text } });
    if (!body.ok) {
      return { ok: false, code: body.code === "too_large" ? "too_large" : "malformed_item_body" };
    }
    return this.#host.keys.holds("core") ? { ok: true, body: body.body } : { ok: false, code: "locked" };
  }

  /** Keeps one `request` or `ask` to be sent. `after` is the `seq` of the main chat's newest message. */
  async keep(item: NewItem & { readonly after: number }): Promise<Kept> {
    const made = await this.#made(item);
    if (!made.ok) {
      return made;
    }
    const now = this.#host.now();
    const [record, id] = [encodeBase64url(newId()), newId()];
    this.#host.storage.transactionSync(() => {
      this.#host.records.write(record, {
        v: 1,
        way: "out",
        made: now,
        account: encodeBase64url(item.to),
        item: { id: encodeBase64url(id), kind: item.kind, body: encodeBase64url(made.body) },
        state: "sending",
        after: item.after,
      });
      this.#wait(id, record, item.to, { kept: now });
    });
    this.go();
    return { ok: true, record };
  }

  /**
   * Takes back what the person sent: the record is `withdrawn` at once. With no put made nothing more happens; after one a `withdraw` is kept and sent, unless
   * step 1 would keep nothing for the contact.
   */
  async withdraw(record: string, opId?: string): Promise<Withdrawn> {
    if (!this.#host.keys.holds("core")) {
      return { ok: false, code: "locked" };
    }
    this.tend();
    const before = this.#sentRecord(record);
    if (before === undefined) {
      return { ok: false, code: "unknown" };
    }
    const to = decoded(before.account);
    const refused = await this.refusal(to);
    // Read again after the wait: an answer or an end may have come meanwhile.
    const kept = this.#sentRecord(record);
    const now = this.#host.now();
    if (kept === undefined) {
      return { ok: false, code: this.#host.keys.holds("core") ? "unknown" : "locked" };
    }
    if (!stillOpen(kept, now)) {
      return kept.state === "withdrawn" && opId !== undefined && kept.opId === opId
        ? { ok: true, left: kept.withdraw === undefined ? "before" : "after", account: kept.account }
        : { ok: false, code: "closed", state: kept.state };
    }
    const put = this.#wasPut(kept);
    const sent = put && refused === undefined;
    this.#host.storage.transactionSync(() => this.#takeBack(record, kept, { now, sent, opId }));
    this.#host.log("peers.outbox", { step: "withdrawn", sent });
    this.#kick();
    const left = sent ? "after" : "untold";
    return { ok: true, left: put ? left : "before", account: kept.account };
  }

  #sentRecord(id: string): SentRecord | undefined {
    const record = this.#host.records.read(id);
    return record?.way === "out" ? record : undefined;
  }

  /** Whether a put of the item counts as sent, one that was under way when the object stopped among them. */
  #wasPut(record: SentRecord): boolean {
    const waiting = this.#sql.exec("SELECT put FROM peer_outbox WHERE id = ?", blob(decoded(record.item.id))).toArray()[0];
    return record.state === "sent" || Number(waiting?.put ?? 0) === 1;
  }

  /**
   * Keeps the person's answer to a card that came, which closes it (rule 66, step 1), in the transaction of the caller, who then calls `go`. With `refused`, that
   * step would keep nothing for the contact: the card closes all the same, and its answer is `failed` (rule 70).
   */
  answer(id: string, card: CameRecord, act: { readonly body: Uint8Array; readonly opId: string; readonly refused: boolean }): void {
    const [now, item] = [this.#host.now(), newId()];
    this.#host.records.write(id, {
      ...card,
      state: "answered",
      closed: now,
      opId: act.opId,
      answer: { id: encodeBase64url(item), body: encodeBase64url(act.body), made: now, state: act.refused ? "failed" : "sending" },
    });
    if (!act.refused) {
      this.#wait(item, id, decoded(card.account), { kept: now });
    }
  }

  /** Something new was kept to be sent. */
  go(): void {
    this.#host.log("peers.outbox", { step: "kept" });
    this.#kick();
  }

  #takeBack(id: string, kept: SentRecord, act: { readonly now: number; readonly sent: boolean; readonly opId: string | undefined }): void {
    const item = decoded(kept.item.id);
    this.#sql.exec("DELETE FROM peer_outbox WHERE id = ?", blob(item));
    const closed = { ...kept, state: "withdrawn" as const, closed: act.now, ...(act.opId === undefined ? {} : { opId: act.opId }) };
    const body = act.sent ? this.#host.keys.writePeerBody({ kind: "withdraw", members: { re: item } }) : undefined;
    if (body?.ok !== true) {
      this.#host.records.write(id, closed);
      return;
    }
    const withdraw = newId();
    this.#host.records.write(id, { ...closed, withdraw: { id: encodeBase64url(withdraw), body: encodeBase64url(body.body), made: act.now } });
    this.#wait(withdraw, id, decoded(kept.account), { kept: act.now });
  }

  /** Step 1: the facts of the person's own account and list that keep nothing. A standing that can't be read, and a pin that is only missing, wait. */
  async refusal(to: Uint8Array): Promise<SendRefusal | undefined> {
    const standing = this.#host.road.sends() ? await this.#host.road.standing() : "not_available";
    if (standing !== "ok" && standing !== "standing_unknown") {
      return standing;
    }
    const contact = this.#host.road.contact(to);
    if (contact === "none") {
      return (await this.#host.road.hasRecord(to)) ? undefined : "no_contact";
    }
    return contact === "ok" ? undefined : `contact_${contact}`;
  }

  // What changes under a card (rule 73).

  /**
   * The contact was removed or blocked (`left`), or found changed: what waits for them ends. What had no put failed; what was put stays sent, and then expires.
   * With `until`, the time of a removal found out about later, what was kept after it goes on.
   */
  ended(account: Uint8Array, until?: number): void {
    const to = blob(account);
    const theirs = "account = ? AND done IS NULL AND kept <= ?";
    const by = until ?? Number.MAX_SAFE_INTEGER;
    this.#sql.exec(
      `UPDATE peer_cards SET state = 'failed', closed = ?, noted = 0 WHERE state = 'sending' AND item IN (SELECT id FROM peer_outbox WHERE ${theirs} AND put = 0)`,
      until ?? this.#host.now(),
      to,
      by,
    );
    this.#answersFailed(`${theirs} AND put = 0`, to, by);
    const ended = this.#sql.exec(
      `UPDATE peer_outbox SET done = CASE put WHEN 1 THEN 'ended' ELSE 'failed' END, envelope = NULL WHERE ${theirs}`,
      to,
      by,
    ).rowsWritten;
    this.#sql.exec("DELETE FROM peer_waits WHERE account = ? AND account NOT IN (SELECT account FROM peer_outbox WHERE done IS NULL)", to);
    if (ended > 0) {
      const over = "SELECT record FROM peer_outbox WHERE account = ? AND done IS NOT NULL";
      this.#sql.exec(`UPDATE peer_cards SET noted = 0 WHERE record IN (${over})`, to);
      for (const { record } of this.#sql.exec(over, to).toArray()) {
        this.#host.records.touch(String(record));
      }
      this.#host.log("peers.outbox", { step: "ended" });
    }
  }

  /** The contact was removed or blocked: what came from them and is open closes, and what waits for them ends. No key is needed. `until` is as for `ended`. */
  left(account: Uint8Array, until?: number): void {
    this.ended(account, until);
    // One whose own time was over before the removal expired, and is not closed by it.
    const where = "way = 'in' AND state = 'open' AND account = ? AND kept <= ? AND (exp IS NULL OR exp > ?)";
    const values = [blob(account), until ?? Number.MAX_SAFE_INTEGER, until ?? 0];
    const open = this.#sql.exec(`SELECT record FROM peer_cards WHERE ${where}`, ...values).toArray();
    this.#sql.exec(`UPDATE peer_cards SET state = 'closed', closed = ?, noted = 0 WHERE ${where}`, until ?? this.#host.now(), ...values);
    for (const { record } of open) {
      this.#host.records.touch(String(record));
    }
  }

  /** The person's own answers whose item in the outbox, as `where` picks it, will not go any more: their cards say so. */
  #answersFailed(where: string, ...values: SqlStorageValue[]): void {
    this.#sql.exec(
      `UPDATE peer_cards SET answer = 'failed', noted = 0 WHERE answer IN ('sending', 'sent') AND record IN (SELECT record FROM peer_outbox WHERE ${where})`,
      ...values,
    );
  }

  /** Nothing more of a record goes: its item was answered, or it is deleted. In the caller's transaction. */
  forget(record: string): void {
    this.#sql.exec("DELETE FROM peer_outbox WHERE record = ?", record);
  }

  // Sending.

  /** Whether an item waits for a release of the secret that it could use now (rule 67; client protocol, rule 1170). */
  waitsForSecret(): boolean {
    const now = this.#host.now();
    return (
      this.#host.road.sends() && this.#host.keys.holds("core") && !this.#onHold(now) && this.#toSeal(now).some((item) => this.#host.road.room(!item.counted))
    );
  }

  /** A release of the secret came: what waits is sealed and sent, a stale key's items among it. */
  released(): Promise<void> {
    this.#stale.clear();
    return this.run();
  }

  /** One pass over everything that waits; another when something came while it ran. It never rejects. */
  run(): Promise<void> {
    this.#again = true;
    this.#running ??= this.#passes();
    return this.#running;
  }

  #kick(): void {
    // The alarm finishes what an object that stops now would leave. What is to be sent is kept already, so an alarm not set fails no step.
    try {
      this.#host.wake(this.#host.now() + ALARM_FLOOR_MS);
    } catch (error) {
      this.#host.log("peers.outbox", { step: "wake", ok: false, error: errorName(error) });
    }
    void this.run();
  }

  async #passes(): Promise<void> {
    while (this.#again) {
      this.#again = false;
      try {
        await this.#pass();
      } catch {
        this.#host.log("peers.outbox", { step: "stopped" });
      }
    }
    // Cleared in the step that found nothing more to do, so a call that comes next starts a pass of its own.
    this.#running = undefined;
    const due = this.due();
    if (due !== undefined) {
      this.#host.wake(due);
    }
    const wants = this.waitsForSecret() && this.#host.keys.peersHeld() === undefined;
    const first = wants && !this.#wanted;
    this.#wanted = wants;
    this.#host.waiting(first);
  }

  async #pass(): Promise<void> {
    // A relay leaves the records to its computer, whose they are now.
    if (!this.#host.road.sends()) {
      return;
    }
    this.tend();
    if (this.#onHold(this.#host.now()) || this.#sql.exec(`SELECT 1 FROM peer_outbox WHERE ${LIVE} LIMIT 1`).toArray().length === 0) {
      return;
    }
    const standing = await this.#host.road.standing();
    if (standing !== "ok") {
      this.#hold("while");
      return;
    }
    await this.#sealAll();
    for (const account of this.#receivers()) {
      await this.#putAll(account);
    }
    this.tend();
  }

  /** The items that want a seal: never sealed, a stale key's, or sealed under another epoch than the account's own newest card (rule 66, step 3). */
  #toSeal(now: number): Waiting[] {
    const own = this.#host.road.ownEpoch();
    if (own === undefined) {
      return [];
    }
    // A stale key's item with nothing newer to seal to waits for the next release, and not for the one held now.
    const passed = this.#host.keys.peersHeld() === undefined ? new Set<string>() : this.#stale;
    return this.#sql
      .exec(
        `SELECT ${COLUMNS} FROM peer_outbox WHERE ${LIVE} AND (envelope IS NULL OR epoch != ?) AND NOT (after > ? AND after <= ?) ORDER BY kept, rowid`,
        own,
        now,
        now + DAY_MS,
      )
      .toArray()
      .map(waitingOf)
      .filter((item) => !passed.has(encodeBase64url(item.id)) && this.#host.road.contact(item.account) === "ok");
  }

  /** Step 2: what waits is sealed under the secret held, oldest first. */
  async #sealAll(): Promise<void> {
    for (const item of this.#toSeal(this.#host.now())) {
      if (this.#host.keys.peersHeld() === undefined || !this.#host.keys.holds("core")) {
        return;
      }
      if (this.#host.road.room(!item.counted)) {
        await this.#seal(item);
      }
    }
  }

  async #seal(item: Waiting): Promise<boolean> {
    const to = await this.#host.road.sealTo(item.account);
    // Ended, taken back or sealed no longer by the same record while the card was asked for.
    if (!this.#waits(item)) {
      return false;
    }
    if (to === "changed") {
      this.ended(item.account);
      return false;
    }
    if (to === "moved") {
      return false;
    }
    if ("wait" in to) {
      this.#later(item, to.wait);
      return false;
    }
    if (this.#host.keys.peersHeld(to.epoch) === undefined) {
      return false;
    }
    const record = this.#host.records.read(item.record);
    const own = record === undefined ? undefined : this.#toSign(record, item.id);
    if (record === undefined || own === undefined) {
      return false;
    }
    const now = this.#host.now();
    // An item that names another is signed no earlier than it (rule 64).
    const at = item.at ?? Math.max(now, own.part === "item" ? 0 : (record.item.at ?? 0));
    const exp = item.exp ?? at + MAX_LIFE_MS;
    const sealed = this.#host.keys.sealPeerItem({ own: to.own, card: to.card, to: item.account, id: item.id, kind: own.kind, at, exp, body: own.body });
    if (!sealed.ok) {
      this.#host.log("peers.seal_refused", { code: sealed.code });
      if (sealed.code !== "scope_not_granted") {
        this.#later(item, "while");
      }
      return false;
    }
    // The record keeps what this envelope holds, as it was signed. To a newer card of the receiver's that is the very same signed item (rule 42), and nothing is
    // written; under a newer card of the person's own, or with new times, it was signed anew (the crypto objects spec, rule 354).
    const signed = encodeBase64url(sealed.item);
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        "UPDATE peer_outbox SET at = ?, exp = ?, epoch = ?, envelope = ?, size = ?, clock = 0 WHERE id = ?",
        at,
        exp,
        to.epoch,
        blob(sealed.envelope),
        sealed.envelope.length,
        blob(item.id),
      );
      if (own.sent.signed !== signed) {
        const { body: _, ...sent } = own.sent;
        this.#host.records.write(item.record, { ...record, [own.part]: { ...sent, at, exp, signed } } as PeerItemRecord);
      }
    });
    return true;
  }

  /** An item of a record with the body it is signed with, which is read from the signed item once there is one (rule 68). */
  #toSign(record: PeerItemRecord, id: Uint8Array): (SentPart & { readonly body: Uint8Array }) | undefined {
    const own = partOf(record, id);
    if (own === undefined) {
      return undefined;
    }
    const { signed, body: unsigned = "" } = own.sent;
    const body = signed === undefined ? decoded(unsigned) : this.#host.keys.keptItemBody(decoded(signed));
    return body === undefined ? undefined : { ...own, body };
  }

  /** Whether an item still waits to go, as it is now: a wait may have crossed an end, a withdrawal or an import. */
  #waits(item: Waiting): boolean {
    return this.#sql.exec(`SELECT 1 FROM peer_outbox WHERE ${LIVE} AND id = ?`, blob(item.id)).toArray().length > 0;
  }

  #receivers(): Uint8Array[] {
    return this.#sql
      .exec(
        `SELECT account, MIN(kept) AS first, MIN(rowid) AS row FROM peer_outbox WHERE ${LIVE} AND envelope IS NOT NULL GROUP BY account ORDER BY first, row`,
      )
      .toArray()
      .map((row) => bytes(row.account));
  }

  /** Steps 3 and 4 for one receiver: puts until nothing more may go now. */
  async #putAll(account: Uint8Array): Promise<void> {
    for (let next = this.#next(account); next !== undefined; next = this.#next(account)) {
      const envelope = this.#sql.exec("SELECT envelope FROM peer_outbox WHERE id = ?", blob(next.id)).toArray()[0]?.envelope;
      if (envelope instanceof ArrayBuffer && this.#counted(next)) {
        await this.#put(next, bytes(envelope));
      }
    }
  }

  /**
   * The next item one receiver may be put now: with no wait the oldest; while one runs only an item shorter than the shortest that was answered "later"; when it
   * ended the shortest. Sizes, times and the route's answers alone decide it.
   */
  #next(account: Uint8Array): Waiting | undefined {
    const now = this.#host.now();
    const own = this.#host.road.ownEpoch();
    const contact = this.#host.road.contact(account);
    if (contact === "changed") {
      this.ended(account);
    }
    if (own === undefined || contact !== "ok" || this.#onHold(now)) {
      return undefined;
    }
    const wait = this.#waitOf(account);
    const limit = wait !== undefined && runs(wait.until, now, HOUR_MS) ? wait.shortest : Number.MAX_SAFE_INTEGER;
    const row = this.#sql
      .exec(
        `SELECT ${COLUMNS} FROM peer_outbox WHERE ${LIVE} AND account = ? AND envelope IS NOT NULL AND epoch = ? AND size < ? AND NOT (after > ? AND after <= ?)
          ORDER BY ${wait === undefined ? "kept, rowid" : "size, kept, rowid"} LIMIT 1`,
        blob(account),
        own,
        limit,
        now,
        now + DAY_MS,
      )
      .toArray()[0];
    return row === undefined ? undefined : waitingOf(row);
  }

  #waitOf(account: Uint8Array): { readonly step: number; readonly until: number; readonly shortest: number } | undefined {
    const row = this.#sql.exec("SELECT step, until, shortest FROM peer_waits WHERE account = ?", blob(account)).toArray()[0];
    return row === undefined ? undefined : { step: Number(row.step), until: Number(row.until), shortest: Number(row.shortest) };
  }

  /**
   * One call is counted, and the item marked as put, in one step before the call: an object that stops while the call is out finds an item that may have arrived,
   * and puts the same envelope again under the same id, which its receiver takes once (rule 40).
   */
  #counted(item: Waiting): boolean {
    return this.#host.storage.transactionSync(() => {
      const held = this.#host.road.count(!item.counted);
      if (held === "items") {
        this.#later(item, "day");
      } else if (held === "calls") {
        this.#hold("day");
      } else {
        this.#sql.exec("UPDATE peer_outbox SET put = 1, counted = 1 WHERE id = ?", blob(item.id));
      }
      return held === undefined;
    });
  }

  async #put(item: Waiting, envelope: Uint8Array): Promise<void> {
    this.#out = item.id;
    try {
      const first = await this.#said(item, envelope);
      // A `stale_key` counts as put, whatever comes of the second call.
      const [from, said] = first.answer === "stale_key" ? [{ ...item, put: true }, await this.#secondPut({ ...item, put: true }, first)] : [item, first];
      this.#host.log("peers.outbox", { step: "put", answer: said.answer });
      this.#take(from, said);
    } finally {
      this.#out = undefined;
    }
  }

  async #said(item: Waiting, envelope: Uint8Array): Promise<PutSaid> {
    try {
      return await this.#host.road.put(item.account, envelope);
    } catch {
      return { answer: "busy" };
    }
  }

  /** After a `stale_key`: sealed to the newer card and put once more now, where the secret is held; otherwise left for the next release. */
  async #secondPut(item: Waiting, said: Extract<PutSaid, { readonly answer: "stale_key" }>): Promise<PutSaid> {
    const newer = await said.newer().catch(() => "none" as const);
    if (newer === "changed") {
      this.ended(item.account);
    }
    if (newer !== "newer" || !this.#waits(item) || !(await this.#seal(item))) {
      return said;
    }
    const envelope = this.#sql.exec("SELECT envelope FROM peer_outbox WHERE id = ?", blob(item.id)).toArray()[0]?.envelope;
    if (!(envelope instanceof ArrayBuffer) || !this.#counted({ ...item, counted: true })) {
      // Sealed to the newer card, with no call of the day left for it.
      return { answer: "own", wait: "day" };
    }
    return this.#said(item, bytes(envelope));
  }

  /** What an answer does to its item (rule 66, step 3), unless the item ended or was taken back while the call was out. */
  #take(item: Waiting, said: PutSaid): void {
    this.#out = undefined;
    this.#host.storage.transactionSync(() => {
      if (!this.#waits(item)) {
        return;
      }
      const refused = said.answer === "refused" || said.answer === "own";
      if (refused && !item.put) {
        this.#sql.exec("UPDATE peer_outbox SET put = 0 WHERE id = ?", blob(item.id));
      }
      this.#answered(item, said);
      this.#markSent();
    });
  }

  #answered(item: Waiting, said: PutSaid): void {
    switch (said.answer) {
      case "held":
        // The receiver took what had to wait: the next "later" is a first one again.
        if (item.waited) {
          this.#sql.exec("DELETE FROM peer_waits WHERE account = ?", blob(item.account));
        }
        this.#finish(item, "held");
        return;
      case "gone":
        this.#finish(item, "gone");
        return;
      case "stale_key":
        this.#stale.add(encodeBase64url(item.id));
        this.#sql.exec("UPDATE peer_outbox SET envelope = NULL WHERE id = ?", blob(item.id));
        return;
      case "own":
        this.#later(item, said.wait);
        return;
      case "refused":
        this.#refused(item, said.code);
        return;
      default:
        this.#retry(item);
    }
  }

  /** `bad_envelope` is a clock's, this side's or the other's: put again later, and the card says `clock` while its end is more than a day off. */
  #refused(item: Waiting, code: string): void {
    if (code !== "bad_envelope") {
      this.#finish(item, "failed");
      return;
    }
    this.#sql.exec("UPDATE peer_outbox SET clock = ? WHERE id = ?", (item.exp ?? 0) > this.#host.now() + DAY_MS ? 1 : 0, blob(item.id));
    this.#host.records.touch(item.record);
    this.#retry(item);
  }

  #finish(item: Waiting, end: ItemEnd): void {
    this.#sql.exec("UPDATE peer_outbox SET done = ?, envelope = NULL WHERE id = ?", end, blob(item.id));
    this.#sql.exec("UPDATE peer_cards SET noted = 0 WHERE record = ?", item.record);
    if (end === "failed") {
      this.#sql.exec("UPDATE peer_cards SET state = 'failed', closed = ? WHERE item = ? AND state IN ('sending', 'sent')", this.#host.now(), blob(item.id));
      this.#answersFailed("id = ?", blob(item.id));
    }
  }

  /** An answer "later": the receiver's one wait begins, goes on to its next step once it had ended, or keeps running with a shorter item in it. */
  #retry(item: Waiting): void {
    const now = this.#host.now();
    const wait = this.#waitOf(item.account);
    const running = wait !== undefined && runs(wait.until, now, HOUR_MS);
    const step = wait === undefined ? 0 : wait.step + 1;
    const [at, until, shortest] = running
      ? [wait.step, wait.until, Math.min(wait.shortest, item.size)]
      : [step, now + (RETRY_MS[Math.min(step, RETRY_MS.length - 1)] ?? HOUR_MS), item.size];
    this.#sql.exec("INSERT OR REPLACE INTO peer_waits (account, step, until, shortest) VALUES (?, ?, ?, ?)", blob(item.account), at, until, shortest);
    this.#sql.exec("UPDATE peer_outbox SET waited = 1 WHERE id = ?", blob(item.id));
  }

  /** The sender's own side holds one item back (step 5). */
  #later(item: Waiting, wait: OwnWait): void {
    this.#sql.exec("UPDATE peer_outbox SET after = ? WHERE id = ?", this.#until(wait), blob(item.id));
  }

  /** The sender's own side holds everything back. */
  #hold(wait: OwnWait): void {
    this.#host.storage.kv.put(HOLD_KEY, this.#until(wait));
  }

  #until(wait: OwnWait): number {
    const now = this.#host.now();
    return wait === "day" ? (utcDay(now) + 1) * DAY_MS : now + OWN_WAIT_MS;
  }

  #holdUntil(): number {
    const kept: unknown = this.#host.storage.kv.get(HOLD_KEY);
    return typeof kept === "number" ? kept : 0;
  }

  #onHold(now: number): boolean {
    return runs(this.#holdUntil(), now, DAY_MS);
  }

  // The clock's work and the records' (rules 66, 68 and 69).

  /** An item whose put counts as sent makes its card, or the answer on it, Sent, one the object stopped in the middle of among them. */
  #markSent(): void {
    const out = this.#out === undefined ? null : blob(this.#out);
    const sent = this.#sql.exec(
      "UPDATE peer_cards SET state = 'sent', noted = 0 WHERE state = 'sending' AND item IN (SELECT id FROM peer_outbox WHERE put = 1 AND id IS NOT ?) RETURNING record",
      out,
    );
    for (const { record } of sent.toArray()) {
      this.#sentNow(String(record));
    }
    this.#sql.exec(
      "UPDATE peer_cards SET answer = 'sent', noted = 0 WHERE answer = 'sending' AND record IN (SELECT record FROM peer_outbox WHERE put = 1 AND id IS NOT ?)",
      out,
    );
  }

  #sentNow(id: string): void {
    const record = this.#sentRecord(id);
    if (record !== undefined) {
      this.#host.sent({ kind: record.item.kind, account: record.account });
    }
  }

  /** Everything the clock ends or lets go of, with no key; and with `core` held, the rows made again from the records and the records brought up to date. */
  tend(now: number = this.#host.now()): void {
    const core = this.#host.keys.holds("core");
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        "DELETE FROM peer_cards WHERE NOT EXISTS (SELECT 1 FROM people_items WHERE people_items.id = peer_cards.record AND people_items.version = peer_cards.version)",
      );
      this.#sql.exec("DELETE FROM peer_outbox WHERE record NOT IN (SELECT record FROM peer_cards)");
      if (core) {
        this.#remake(now);
        // A removal or a block from before these rows were made closes what it would have closed then (`PeersCards.removed`), before anything of it is put.
        for (const { account, at } of this.#sql.exec("SELECT account, at FROM peer_forgotten WHERE how = 'close'").toArray()) {
          this.left(bytes(account), Number(at));
        }
      }
      this.#markSent();
      this.#expire(now);
      if (core) {
        this.#settle();
      }
      this.#sql.exec("DELETE FROM peer_waits WHERE account NOT IN (SELECT account FROM peer_outbox WHERE done IS NULL)");
      this.#purge(now);
    });
  }

  #expire(now: number): void {
    // The clock was put right: what it signed too far ahead is signed again at the next release, with new times.
    const ahead = "done IS NULL AND clock = 1 AND at > ?";
    this.#sql.exec(`UPDATE peer_cards SET at = NULL, exp = NULL WHERE item IN (SELECT id FROM peer_outbox WHERE ${ahead})`, now + AHEAD_MS);
    this.#sql.exec(`UPDATE peer_outbox SET envelope = NULL, at = NULL, exp = NULL WHERE ${ahead}`, now + AHEAD_MS);
    this.#sql.exec("UPDATE peer_cards SET state = 'expired', closed = exp, noted = 0 WHERE state = 'open' AND exp <= ?", now);
    const over = "((at IS NULL AND kept <= ?) OR exp <= ?)";
    this.#sql.exec(
      `UPDATE peer_cards SET state = CASE state WHEN 'sent' THEN 'expired' ELSE 'failed' END, closed = COALESCE(exp, ?), noted = 0
        WHERE state IN ('sending', 'sent') AND ${over}`,
      now,
      now - MAX_LIFE_MS,
      now,
    );
    // An answer that could count for nothing any more ends too, whatever its own end is.
    const ended = `done IS NULL AND (${over} OR record IN (SELECT record FROM peer_cards WHERE way = 'in' AND exp <= ?))`;
    const ends = [now - MAX_LIFE_MS, now, now - ANSWER_MS];
    this.#answersFailed(`${ended} AND put = 0`, ...ends);
    this.#sql.exec(`UPDATE peer_cards SET noted = 0 WHERE record IN (SELECT record FROM peer_outbox WHERE ${ended})`, ...ends);
    this.#sql.exec(`UPDATE peer_outbox SET done = CASE put WHEN 1 THEN 'ended' ELSE 'failed' END, envelope = NULL WHERE ${ended}`, ...ends);
  }

  /** A record goes, with its row, 30 days after it closed, and past the bound in bytes the ones that closed first go sooner: never an open one. */
  #purge(now: number): void {
    let total = Number(this.#sql.exec("SELECT COALESCE(SUM(size), 0) AS size FROM peer_cards").one().size);
    for (const row of this.#sql.exec("SELECT record, closed, size FROM peer_cards WHERE closed IS NOT NULL ORDER BY closed, record").toArray()) {
      if (Number(row.closed) + KEPT_MS > now && total <= KEPT_BYTES) {
        return;
      }
      total -= Number(row.size);
      const record = String(row.record);
      this.#host.records.drop(record);
      this.forget(record);
    }
  }

  /** The records whose row an answer or the clock changed while no key was held, written up to date. One whose item is out right now waits for the call's answer. */
  #settle(): void {
    const out = this.#out === undefined ? null : blob(this.#out);
    const rows = this.#sql.exec(
      "SELECT record, state, closed, answer FROM peer_cards WHERE noted = 0 AND record NOT IN (SELECT record FROM peer_outbox WHERE id IS ?)",
      out,
    );
    for (const row of rows.toArray()) {
      const id = String(row.record);
      const record = this.#host.records.read(id);
      if (record === undefined) {
        continue;
      }
      const ends = new Map(
        this.#sql
          .exec("SELECT id, done FROM peer_outbox WHERE record = ? AND done IS NOT NULL", id)
          .toArray()
          .map((each) => [encodeBase64url(bytes(each.id)), String(each.done) as ItemEnd]),
      );
      const end = <T extends { readonly id: string }>(item: T): T => (ends.has(item.id) ? { ...item, end: ends.get(item.id) } : item);
      const closed = row.closed === null ? {} : { closed: Number(row.closed) };
      if (record.way === "out") {
        this.#host.records.write(id, {
          ...record,
          item: end(record.item),
          ...(record.withdraw === undefined ? {} : { withdraw: end(record.withdraw) }),
          state: String(row.state) as SentState,
          ...closed,
        });
      } else {
        const { answer } = record;
        this.#host.records.write(id, {
          ...record,
          ...(answer === undefined ? {} : { answer: { ...end(answer), state: String(row.answer) as AnswerState } }),
          state: String(row.state) as CameState,
          ...closed,
        });
      }
      this.#sql.exec("DELETE FROM peer_outbox WHERE record = ? AND done IS NOT NULL", id);
    }
  }

  /** The rows of the records that have none (rule 68): after a move, an import or a reinstall. What still waits is sealed again under its own id. */
  #remake(now: number): void {
    for (const { id, record } of this.#host.records.remake()) {
      const to = decoded(record.account);
      const waits = record.way === "out" ? sentWaits(record, now) : cameWaits(record);
      if (waits !== undefined) {
        const { item, kept, put } = waits;
        this.#wait(decoded(item.id), id, to, { kept, at: item.at, exp: item.exp, put });
      }
    }
  }

  /** Records the backend kept, after this storage was lost: taken where none is held under their id, and rows made from them. */
  restore(records: Parameters<PeerRecords["restore"]>[0]): void {
    this.#host.records.restore(records);
    this.#kick();
  }

  #wait(
    id: Uint8Array,
    record: string,
    account: Uint8Array,
    item: { readonly kept: number; readonly at?: number | undefined; readonly exp?: number | undefined; readonly put?: boolean },
  ): void {
    const put = item.put === true ? 1 : 0;
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_outbox (id, record, account, kept, at, exp, put, counted, waited, clock, after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)",
      blob(id),
      record,
      blob(account),
      item.kept,
      item.at ?? null,
      item.exp ?? null,
      put,
      put,
    );
  }

  /** When the alarm next has something to do here: a put that comes due, an item's end, or a record's. Nothing when nothing is kept. */
  due(): number | undefined {
    // A relay's records are its computer's now, and no pass here does anything with them.
    if (!this.#host.road.sends()) {
      return undefined;
    }
    const now = this.#host.now();
    const times: number[] = [];
    const least = (sql: string, ...values: SqlStorageValue[]): void => {
      const found = this.#sql.exec(sql, ...values).one().due;
      if (found !== null) {
        times.push(Number(found));
      }
    };
    least("SELECT MIN(COALESCE(exp, kept + ?)) AS due FROM peer_cards WHERE state IN ('sending', 'sent')", MAX_LIFE_MS);
    least("SELECT MIN(exp) AS due FROM peer_cards WHERE state = 'open'");
    least("SELECT MIN(COALESCE(exp, kept + ?)) AS due FROM peer_outbox WHERE done IS NULL", MAX_LIFE_MS);
    least("SELECT MIN(peer_cards.exp) + ? AS due FROM peer_cards JOIN peer_outbox USING (record) WHERE way = 'in' AND done IS NULL", ANSWER_MS);
    least("SELECT MIN(closed) + ? AS due FROM peer_cards", KEPT_MS);
    times.push(...this.#sealsDue(now), ...this.#putsDue());
    return times.length === 0 ? undefined : Math.max(Math.min(...times), now + ALARM_FLOOR_MS);
  }

  /** When what this side holds an unsealed item by is over, and the secret is asked for again; one that only waits for the secret needs no alarm. */
  #sealsDue(now: number): number[] {
    return this.#sql
      .exec("SELECT after, counted FROM peer_outbox WHERE done IS NULL AND envelope IS NULL")
      .toArray()
      .map((row) => {
        const day = this.#host.road.room(Number(row.counted) === 0) ? 0 : this.#until("day");
        return Math.max(Number(row.after), this.#holdUntil(), day);
      })
      .filter((at) => at > now);
  }

  /** When each kept envelope may be put next. */
  #putsDue(): number[] {
    return this.#sql
      .exec(
        `SELECT peer_outbox.account, size, after, until, shortest FROM peer_outbox LEFT JOIN peer_waits ON peer_waits.account = peer_outbox.account
          WHERE done IS NULL AND envelope IS NOT NULL AND epoch = ?`,
        this.#host.road.ownEpoch() ?? -1,
      )
      .toArray()
      .filter((row) => this.#host.road.contact(bytes(row.account)) === "ok")
      .map((row) => Math.max(Number(row.after), this.#holdUntil(), row.until !== null && Number(row.size) >= Number(row.shortest) ? Number(row.until) : 0));
  }

  /** Whether a wrong clock holds an item back that ends more than a day from now (rule 69). */
  heldByClock(item: Uint8Array): boolean {
    return this.#sql.exec("SELECT 1 FROM peer_outbox WHERE id = ? AND clock = 1 AND exp > ?", blob(item), this.#host.now() + DAY_MS).toArray().length > 0;
  }
}

/** Whether a wait runs now. One that ends further ahead than any wait of its kind is a clock's that went back: it holds nothing up. */
function runs(until: number, now: number, longest: number): boolean {
  return until > now && until <= now + longest;
}

/** Whether a card can still be acted on: open, sending or sent, and not past its end. */
export function stillOpen({ state, item }: PeerItemRecord, now: number): boolean {
  return (state === "open" || state === "sending" || state === "sent") && (item.exp === undefined || item.exp > now);
}

/** What still goes of a record read back, with whether a put of it counted as sent. */
interface Goes {
  readonly item: { readonly id: string; readonly at?: number; readonly exp?: number };
  readonly kept: number;
  readonly put: boolean;
}

function sentWaits(record: SentRecord, now: number): Goes | undefined {
  const { item, withdraw } = record;
  if (stillOpen(record, now) && item.end === undefined) {
    return { item, kept: record.made, put: record.state === "sent" };
  }
  return record.state === "withdrawn" && withdraw !== undefined && withdraw.end === undefined ? { item: withdraw, kept: withdraw.made, put: false } : undefined;
}

function cameWaits({ answer }: CameRecord): Goes | undefined {
  return answer === undefined || answer.end !== undefined || answer.state === "failed"
    ? undefined
    : { item: answer, kept: answer.made, put: answer.state === "sent" };
}

/** The part of a record an item is, with its kind. */
interface SentPart {
  readonly part: "item" | "withdraw" | "answer";
  readonly kind: ItemBody["kind"];
  readonly sent: SentRecord["item"] | NonNullable<SentRecord["withdraw"]> | NonNullable<CameRecord["answer"]>;
}

function partOf(record: PeerItemRecord, id: Uint8Array): SentPart | undefined {
  const text = encodeBase64url(id);
  if (record.way === "in") {
    return record.answer?.id === text ? { part: "answer", kind: "answer", sent: record.answer } : undefined;
  }
  if (record.item.id === text) {
    return { part: "item", kind: record.item.kind, sent: record.item };
  }
  return record.withdraw?.id === text ? { part: "withdraw", kind: "withdraw", sent: record.withdraw } : undefined;
}
