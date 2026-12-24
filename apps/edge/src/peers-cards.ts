// What came from another person with words (the people spec, rules 65 and 68 to 73): each `request` and `ask` that opened is a sealed record of the person's own, an
// `answer` closes the item it names, and a `withdraw` takes one back. Nothing here starts a turn, and nothing here hands a word to a log or another record; one read
// of `items` alone goes to a model, in work the person asked for (`sylo people inbox`).
import type { ContactItem } from "@sylo/cli/context";
import type { ItemBody } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  type CameRecord,
  MAX_REQUEST_EVIDENCE,
  MAX_REQUEST_REMIND_MS,
  MAX_REQUESTS_GONE,
  MAX_REQUESTS_PAGE,
  type PeerItemRecord,
  type RequestActFrame,
  type RequestCardFrame,
  type RequestEvidenceFrame,
  type RequestEvidenceGetFrame,
  type RequestRefusal,
  type RequestResultFrame,
  type RequestsGetFrame,
  type RequestsServerFrame,
} from "@sylo/protocol/client/requests";
import { errorName, type Log } from "./log.ts";
import { UNLINKED_KEY } from "./peer-store.ts";
import { ANSWER_MS, type PeersOutbox, stillOpen } from "./peers-outbox.ts";
import { blob, decoded, newId, type PeerRecords, recordOf } from "./peers-records.ts";
import type { SyloKeys } from "./sylo-keys.ts";
import type { Placed } from "./todo-list.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS peer_withdrawn (
    sender BLOB NOT NULL,
    id BLOB NOT NULL,
    exp INTEGER NOT NULL,
    PRIMARY KEY (sender, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS peer_forgotten (
    account BLOB NOT NULL,
    how TEXT NOT NULL CHECK (how IN ('forget', 'close')),
    at INTEGER NOT NULL,
    PRIMARY KEY (account, how)
  ) WITHOUT ROWID;
`;

/** Makes the cards' own tables, and changes nothing where they are: `makePeerTables` calls it with the desk's own. */
export function makeCardTables(sql: SqlStorage): void {
  sql.exec(SCHEMA);
}

/** An item with words that opened, as its sender signed it, and when this Sylo or its relay stored it. */
export interface CameItem {
  readonly from: Uint8Array;
  readonly id: Uint8Array;
  readonly at: number;
  readonly exp: number;
  readonly signed: Uint8Array;
  readonly stored: number;
  readonly says: ItemBody;
}

/** The person's own lists, for what they make from a card (client protocol, rule 1173). Each write is part of the caller's transaction. */
export interface CardLists {
  todo(request: string): Placed;
  remind(request: string, when: { readonly at: number; readonly zone: string }): Placed;
  /** The cards a to-do still on the list or a coming reminder was made from; none while they can't be read. */
  linked(): ReadonlyMap<string, "todo" | "reminder"> | undefined;
  /** Lets go of the record id beside each to-do and reminder whose record `gone` says is no longer kept. False where it wasn't done, as without the keys. */
  drop(gone: (request: string) => boolean): Promise<boolean>;
}

export interface CardsHost {
  readonly storage: DurableObjectStorage;
  readonly records: PeerRecords;
  readonly outbox: PeersOutbox;
  readonly keys: Pick<SyloKeys, "holds" | "keptItemBody" | "readPeerBody" | "writePeerBody">;
  now(): number;
  readonly log: Log;
  /** Whether records of this account may still come from the backend, after this storage was lost. */
  owed(): boolean;
  readonly lists: CardLists;
  /** Frames for every device in sync that speaks `requests`: never for a companion's connection. */
  tell(frames: readonly RequestsServerFrame[]): void;
}

/** A card's item as `sylo people inbox` prints it, but for whose it is, which is still an account. */
export type KeptItem = Omit<ContactItem, "name"> & { readonly account: string };

/** A card without its words, which never change. */
const shownOf = (card: RequestCardFrame): string => JSON.stringify({ ...card, text: undefined });

export class PeersCards {
  readonly #host: CardsHost;
  readonly #sql: SqlStorage;
  /** Each card as the devices were last told it, but for its words: a record that changed in what no card shows tells nothing. In memory. */
  readonly #shown = new Map<string, string>();
  /** The cards that changed while no key was held to read them. */
  #untold: ReadonlySet<string> = new Set();
  /** The cards an act is being carried out on: only their record ids, and only while it waits for something. */
  readonly #acting = new Set<string>();
  /** The cards a to-do or a reminder stands for, as the devices were last told them; undefined until the first look since the object started. */
  #linked: ReadonlyMap<string, "todo" | "reminder"> | undefined;

  constructor(host: CardsHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    // With no card here at the start there is nothing a device could show wrongly.
    this.#linked = this.#any() ? undefined : new Map();
    host.records.watch(() => this.#told(() => this.tell()));
  }

  /** Runs what tells of a step that is kept already: a failure changes nothing of the step, is logged, and what it leaves untold comes with the next sync. */
  #told(tell: () => void): void {
    try {
      tell();
    } catch (error) {
      this.#host.log("peers.cards", { ok: false, error: errorName(error) });
    }
  }

  // The frames (client protocol, rules 1171 and 1174).

  /** Tells the devices what changed since they were last told. Without `core` no card can be read: those that wait are told when the key comes. */
  tell(): void {
    if (this.#host.keys.holds("core")) {
      this.#dropForgotten();
      this.#host.outbox.tend();
    }
    this.relinked();
    const changed = [...new Set([...this.#untold, ...this.#host.records.changes()])];
    const gone = changed.filter((id) => !this.#host.records.has(id));
    this.#untold = this.#host.keys.holds("core") ? new Set() : new Set(changed.filter((id) => !gone.includes(id)));
    for (let from = 0; from < gone.length; from += MAX_REQUESTS_GONE) {
      this.#host.tell([{ type: "request_gone", ids: gone.slice(from, from + MAX_REQUESTS_GONE) }]);
    }
    for (const id of gone) {
      this.#shown.delete(id);
    }
    if (gone.length > 0) {
      this.#unlink();
    }
    for (const id of changed) {
      const [card, ...words] = gone.includes(id) ? [] : this.#card(id);
      if (card === undefined) {
        continue;
      }
      const shown = shownOf(card);
      if (this.#shown.get(id) !== shown) {
        this.#shown.set(id, shown);
        this.#host.tell([card, ...words]);
      }
    }
  }

  /**
   * The newest cards, or those before the oldest a device holds, with `requests_end` after them; nothing while no key is held to read them. One before a card
   * this Sylo doesn't hold starts from the newest.
   */
  page(asked?: RequestsGetFrame): RequestsServerFrame[] | undefined {
    if (!this.#host.keys.holds("core")) {
      return undefined;
    }
    this.#host.outbox.tend();
    this.relinked();
    return this.#page(asked);
  }

  #page(asked?: RequestsGetFrame): RequestsServerFrame[] {
    const limit = asked?.limit ?? MAX_REQUESTS_PAGE;
    const [oldest] = asked?.before === undefined ? [] : this.#sql.exec("SELECT kept FROM peer_cards WHERE record = ?", asked.before).toArray();
    const rows = this.#sql
      .exec(
        "SELECT record FROM peer_cards WHERE ? IS NULL OR (kept, record) < (?, ?) ORDER BY kept DESC, record DESC LIMIT ?",
        oldest === undefined ? null : Number(oldest.kept),
        oldest === undefined ? null : Number(oldest.kept),
        asked?.before ?? null,
        limit + 1,
      )
      .toArray();
    return [
      ...rows.slice(0, limit).flatMap((row) => this.#card(String(row.record))),
      { type: "requests_end", ...(asked === undefined ? {} : { requestId: asked.requestId }), more: rows.length > limit },
    ];
  }

  /**
   * What the cards say, newest first, for `sylo people inbox` alone: what came, of `account` or of it only what waits for the person; and with `sent` what the
   * person sent too. Undefined while no key is held to read them.
   */
  items(asked: { readonly account?: string; readonly open: boolean; readonly sent: boolean }): KeptItem[] | undefined {
    if (!this.#host.keys.holds("core")) {
      return undefined;
    }
    this.#dropForgotten();
    this.#host.outbox.tend();
    const rows = this.#sql
      .exec(
        "SELECT record FROM peer_cards WHERE ((way = 'in' AND (? = 0 OR state = 'open')) OR (way = 'out' AND ? = 1)) AND (? IS NULL OR account = ?) ORDER BY kept DESC, record DESC",
        asked.open ? 1 : 0,
        asked.sent ? 1 : 0,
        asked.account ?? null,
        asked.account === undefined ? null : blob(decoded(asked.account)),
      )
      .toArray();
    return rows.flatMap((row) => this.#kept(String(row.record)));
  }

  #kept(id: string): KeptItem[] {
    const record = this.#host.records.read(id);
    if (record === undefined) {
      return [];
    }
    const { way, item, state, account, made } = record;
    const says = way === "in" && state === "withdrawn" ? undefined : this.#says(item.kind, item);
    const text = says !== undefined && "text" in says.members ? says.members.text : undefined;
    const answer = way === "out" ? this.#answer(record) : undefined;
    return [
      {
        id,
        way,
        kind: item.kind,
        at: made,
        state,
        account,
        ...(text === undefined ? {} : { text }),
        ...(answer === undefined ? {} : { answer: answer.text === undefined ? { did: answer.said.did ?? "seen" } : { text: answer.text } }),
      },
    ];
  }

  /** The signed items a report carries (the people spec, rule 49): the one reported and the newest before it between the two accounts, by when each was sealed or opened. */
  evidence({ requestId, id, part }: RequestEvidenceGetFrame): RequestEvidenceFrame[] | undefined {
    if (!this.#host.keys.holds("core")) {
      return undefined;
    }
    const kept = signedOf(this.#host.records.read(id));
    const reported = kept.find((each) => each.part === part);
    const account = this.#sql.exec("SELECT account FROM peer_cards WHERE record = ?", id).toArray()[0]?.account;
    if (reported === undefined || !(account instanceof ArrayBuffer)) {
      return [{ type: "request_evidence", requestId, code: "not_held" }];
    }
    const before = this.#sql
      .exec("SELECT record FROM peer_cards WHERE account = ?", account)
      .toArray()
      .flatMap((row) => signedOf(this.#host.records.read(String(row.record))))
      .filter((each) => each.signed !== reported.signed && each.when <= reported.when)
      .sort((a, b) => b.when - a.when)
      .slice(0, MAX_REQUEST_EVIDENCE - 1);
    const items = [reported, ...before];
    return items.map((each, n) => ({ type: "request_evidence", requestId, n, last: n === items.length - 1, item: each.signed }));
  }

  /** A card, and the words of its answer after it where the answer is words. */
  #card(id: string): [] | [RequestCardFrame, ...RequestsServerFrame[]] {
    const record = this.#host.records.read(id);
    if (record === undefined) {
      return [];
    }
    const { item, state, way } = record;
    const says = this.#says(item.kind, item);
    const text = says !== undefined && "text" in says.members ? says.members.text : undefined;
    const answer = this.#answer(record);
    const linked = this.#linked?.get(id);
    const card: RequestCardFrame = {
      type: "request_card",
      id,
      way,
      account: record.account,
      // One this version can't read is shown as one it has no name for.
      kind: text === undefined ? "other" : item.kind,
      made: record.made,
      after: record.after,
      ...(item.at === undefined || item.exp === undefined ? {} : { at: item.at, exp: item.exp }),
      state,
      ...(text === undefined || (way === "in" && state === "withdrawn") ? {} : { text }),
      ...(answer === undefined ? {} : { answer: answer.said }),
      ...(linked === undefined ? {} : { linked }),
      ...(state === "sending" && this.#host.outbox.heldByClock(decoded(item.id)) ? { clock: true } : {}),
    };
    return answer?.text === undefined ? [card] : [card, { type: "request_answer", id, text: answer.text }];
  }

  #answer(record: PeerItemRecord): { readonly said: NonNullable<RequestCardFrame["answer"]>; readonly text?: string } | undefined {
    if (record.state !== "answered" || record.answer === undefined) {
      return undefined;
    }
    const says = this.#says("answer", record.answer);
    const at = record.answer.made;
    const own = record.way === "in" ? { state: record.answer.state } : {};
    if (says?.kind === "answer" && "text" in says.members) {
      return { said: { long: true, at, ...own }, text: says.members.text };
    }
    return { said: { did: says?.kind === "answer" && "did" in says.members ? says.members.did : "seen", at, ...own } };
  }

  /** What an item kept in a record says: from the signed item, or from the body of one not sealed yet. */
  #says(kind: string, item: { readonly body?: string; readonly signed?: string }): ItemBody | undefined {
    const body = item.signed === undefined ? decoded(item.body ?? "") : this.#host.keys.keptItemBody(decoded(item.signed));
    const read = body === undefined ? undefined : this.#host.keys.readPeerBody({ kind, body });
    return read?.ok === true ? read : undefined;
  }

  /** A to-do and a reminder let go of a record that is no longer kept (client protocol, rule 1173). Not while records may still be read back: those would look gone. */
  unlink(): void {
    if (this.#any() || this.#host.storage.kv.get(UNLINKED_KEY) !== true) {
      this.#unlink();
    }
  }

  #unlink(): void {
    if (!this.#host.keys.holds("core") || this.#host.owed()) {
      return;
    }
    const kept = (done: boolean): void => {
      // With no record held every id was let go of, and only an act on a card makes another.
      if (done && !this.#any() && !this.#unseen()) {
        this.#host.storage.kv.put(UNLINKED_KEY, true);
      }
    };
    this.#host.lists
      .drop((id) => !this.#host.records.has(id))
      .then(kept, (error: unknown) => this.#host.log("peers.cards", { ok: false, error: errorName(error) }));
  }

  /** Whether any card is held. */
  #any(): boolean {
    return this.#sql.exec("SELECT 1 FROM peer_cards LIMIT 1").toArray().length > 0;
  }

  /**
   * Marks the cards whose to-do or reminder was made or went since the last look: the card says so (`linked`). Nothing with no key or no card. What went before
   * the first look since the object started is not known, and a device that stayed connected may show it still: every device is sent the newest cards then.
   */
  relinked(): void {
    if (!this.#any()) {
      this.#linked = new Map();
      return;
    }
    const linked = this.#host.keys.holds("core") ? this.#host.lists.linked() : undefined;
    if (linked === undefined) {
      return;
    }
    if (linked.size > 0) {
      // Lists read back since may hold ids though none was found before.
      this.#host.storage.kv.delete(UNLINKED_KEY);
    }
    const before = this.#linked;
    this.#linked = linked;
    if (before === undefined) {
      const page = this.#page();
      for (const frame of page) {
        if (frame.type === "request_card") {
          this.#shown.set(frame.id, shownOf(frame));
        }
      }
      this.#host.tell(page);
      return;
    }
    for (const id of new Set([...before.keys(), ...linked.keys()])) {
      if (before.get(id) !== linked.get(id) && this.#host.records.has(id)) {
        this.#host.records.touch(id);
      }
    }
  }

  // The person's acts on a card (rule 70; client protocol, rule 1172). No model runs in any of them.

  /**
   * Carries out what the person pressed on a device, and answers it with the first refusal that applies. What it makes, the card's closing and the answer kept to
   * send are one step; the devices are told the card before the answer goes back.
   */
  async act(frame: RequestActFrame): Promise<RequestResultFrame> {
    const result = { type: "request_result", opId: frame.opId } as const;
    if (this.#host.keys.holds("core") && this.#acting.has(frame.id)) {
      return { ...result, code: "busy" };
    }
    this.#acting.add(frame.id);
    let refused: Refused | undefined;
    try {
      refused = await this.#acted(frame);
    } catch {
      refused = { code: "unavailable" };
    } finally {
      this.#acting.delete(frame.id);
    }
    this.#told(() => this.tell());
    return refused === undefined ? { ...result, ok: true } : { ...result, ...refused };
  }

  async #acted(frame: RequestActFrame): Promise<Refused | undefined> {
    if (!this.#host.keys.holds("core")) {
      return { code: "no_keys" };
    }
    this.#host.outbox.tend();
    const record = this.#host.records.read(frame.id);
    if (record === undefined) {
      return { code: "unknown" };
    }
    if (record.opId === frame.opId) {
      return undefined;
    }
    if (!stillOpen(record, this.#host.now())) {
      return { code: "closed" };
    }
    if (record.way === "out") {
      return frame.act === "withdraw" ? this.#withdraw(frame) : { code: "invalid_act" };
    }
    return this.#fits(frame, record) ? this.#answers(frame, record) : { code: "invalid_act" };
  }

  /** An act on a card that came: each answers it. Only a reply is refused where nothing could be sent, since it exists to be sent. */
  async #answers(frame: RequestActFrame, record: CameRecord): Promise<Refused | undefined> {
    const re = decoded(record.item.id);
    const did = frame.act === "not_now" ? "seen" : "on_it";
    const body = this.#host.keys.writePeerBody({ kind: "answer", members: frame.act === "reply" ? { re, text: frame.text ?? "" } : { re, did } });
    if (!body.ok) {
      return { code: "invalid_text", ...(body.code === "too_large" ? { detail: "too_large" as const } : {}) };
    }
    const refused = await this.#host.outbox.refusal(decoded(record.account));
    if (refused !== undefined && frame.act === "reply") {
      return { code: refused };
    }
    return this.#close(frame, { body: body.body, refused: refused !== undefined });
  }

  async #withdraw(frame: RequestActFrame): Promise<Refused | undefined> {
    const taken = await this.#host.outbox.withdraw(frame.id, frame.opId);
    return taken.ok ? undefined : { code: taken.code === "locked" ? "no_keys" : taken.code };
  }

  /** Whether the act is one for a card that came: a to-do or a reminder is made from a request alone, and a reminder at a time ahead in a zone that is one. */
  #fits(frame: RequestActFrame, record: CameRecord): boolean {
    if (frame.act !== "todo" && frame.act !== "remind") {
      return frame.act !== "withdraw";
    }
    const ahead = (frame.at ?? 0) - this.#host.now();
    return record.item.kind === "request" && (frame.act === "todo" || (ahead > 0 && ahead <= MAX_REQUEST_REMIND_MS && isZone(frame.zone)));
  }

  /** The step itself. The card is read again first: an item that came, or its end, may have closed it while the contact was looked up. */
  #close(frame: RequestActFrame, answer: { readonly body: Uint8Array; readonly refused: boolean }): Refused | undefined {
    const { outbox, records, lists, storage } = this.#host;
    if (!this.#host.keys.holds("core")) {
      return { code: "no_keys" };
    }
    const placed = storage.transactionSync((): Placed | Refused => {
      const card = records.read(frame.id);
      if (card?.way !== "in" || !stillOpen(card, this.#host.now())) {
        return { code: card === undefined ? "unknown" : "closed" };
      }
      const made = this.#place(frame, lists);
      if (made.outcome === "made") {
        storage.kv.delete(UNLINKED_KEY);
        outbox.answer(frame.id, card, { ...answer, opId: frame.opId });
      }
      return made;
    });
    if ("code" in placed) {
      return placed;
    }
    if (placed.outcome !== "made") {
      return { code: placed.outcome === "full" ? "list_full" : "unavailable" };
    }
    this.#told(() => placed.tell());
    this.#told(() => outbox.go());
    return undefined;
  }

  #place(frame: RequestActFrame, lists: CardLists): Placed {
    switch (frame.act) {
      case "todo":
        return lists.todo(frame.id);
      case "remind":
        return lists.remind(frame.id, { at: frame.at ?? 0, zone: frame.zone ?? "" });
      default:
        return { outcome: "made", tell: () => undefined };
    }
  }

  // What came (rule 65).

  /**
   * What an opened item does (rule 65), in the caller's transaction, which notes its id as opened and deletes its envelope. `after` is the `seq` of the newest
   * message of the main chat. What names nothing, comes too late or was taken back already is dropped here, and nobody is told.
   */
  opened(item: CameItem, after: number): void {
    const { says } = item;
    switch (says.kind) {
      case "request":
      case "ask":
        this.#came(item, says.kind, after);
        return;
      case "answer":
        this.#answered(item, says.members.re);
        return;
      default:
        this.#takenBack(item, says.members.re);
    }
  }

  #came(item: CameItem, kind: "request" | "ask", after: number): void {
    const back = this.#sql.exec("SELECT 1 FROM peer_withdrawn WHERE sender = ? AND id = ? AND exp > ?", blob(item.from), blob(item.id), this.#host.now());
    // One whose record is held is here already: a relay may hand an envelope again to a computer that moved in.
    if (back.toArray().length > 0 || recordOf(this.#sql, "in", item.from, item.id) !== undefined) {
      return;
    }
    this.#host.records.write(encodeBase64url(newId()), {
      v: 1,
      way: "in",
      made: this.#host.now(),
      account: encodeBase64url(item.from),
      item: { id: encodeBase64url(item.id), kind, at: item.at, exp: item.exp, signed: encodeBase64url(item.signed) },
      state: "open",
      after,
    });
  }

  /** The first answer that counts closes the item it names, whatever it says; one stored 24 hours or more past that item's `exp` counts for nothing. */
  #answered(item: CameItem, re: Uint8Array): void {
    const [id, record] = this.#named("out", item.from, re);
    if (id === undefined || record?.way !== "out" || record.answer !== undefined || record.state === "withdrawn") {
      return;
    }
    if (record.item.exp !== undefined && item.stored >= record.item.exp + ANSWER_MS) {
      return;
    }
    const now = this.#host.now();
    this.#host.outbox.forget(id);
    this.#host.records.write(id, {
      ...record,
      state: "answered",
      closed: now,
      answer: { id: encodeBase64url(item.id), made: now, signed: encodeBase64url(item.signed) },
    });
  }

  /** The sender took an item of theirs back: an open one closes, and one not opened yet is remembered until the `exp` of the withdrawal. */
  #takenBack(item: CameItem, re: Uint8Array): void {
    const [id, record] = this.#named("in", item.from, re);
    if (id === undefined) {
      const opened = this.#sql.exec("SELECT 1 FROM peer_opened WHERE sender = ? AND id = ?", blob(item.from), blob(re)).toArray().length > 0;
      if (!opened) {
        this.#sql.exec("INSERT OR REPLACE INTO peer_withdrawn (sender, id, exp) VALUES (?, ?, ?)", blob(item.from), blob(re), item.exp);
      }
      return;
    }
    if (record?.way === "in" && record.state === "open") {
      this.#host.records.write(id, { ...record, state: "withdrawn", closed: this.#host.now() });
    }
  }

  // What changes under a card (rule 73).

  /**
   * These contacts were removed or blocked: what came from them and is open closes, and what waits for them ends. The records stay for their 30 days. No key is
   * needed: where a record held by now has no row yet, or is still to be read back, the account is kept beside the time, and the outbox closes it with its row.
   */
  removed(accounts: readonly Uint8Array[]): void {
    const unseen = accounts.length > 0 && this.#unseen();
    for (const account of accounts) {
      this.#host.outbox.left(account);
      if (unseen) {
        this.#mark(account, "close");
      }
    }
  }

  /**
   * The contact's row went away and nothing says why: every record from and to them goes, with its card and what waits. The account is kept beside the time until
   * every record held by then has been looked at: one with no row yet, or still to be read back, is known for theirs only once a key opens it.
   */
  forget(account: Uint8Array): void {
    this.#host.storage.transactionSync(() => {
      this.#mark(account, "forget");
      this.#dropForgotten();
    });
  }

  #mark(account: Uint8Array, how: "forget" | "close"): void {
    this.#sql.exec(
      "INSERT INTO peer_forgotten (account, how, at) VALUES (?, ?, ?) ON CONFLICT (account, how) DO UPDATE SET at = max(at, excluded.at)",
      blob(account),
      how,
      this.#host.now(),
    );
  }

  /** Whether a record may be held whose account isn't known here: one with no row of its version yet, or one still to be read back. */
  #unseen(): boolean {
    const rowless = `SELECT 1 FROM people_items WHERE NOT EXISTS
      (SELECT 1 FROM peer_cards WHERE peer_cards.record = people_items.id AND peer_cards.version = people_items.version) LIMIT 1`;
    return this.#host.owed() || this.#sql.exec(rowless).toArray().length > 0;
  }

  #dropForgotten(): void {
    if (this.#sql.exec("SELECT 1 FROM peer_forgotten LIMIT 1").toArray().length === 0) {
      return;
    }
    if (this.#host.keys.holds("core")) {
      this.#host.outbox.tend();
    }
    const theirs = "SELECT record FROM peer_cards JOIN peer_forgotten USING (account) WHERE how = 'forget' AND kept <= peer_forgotten.at";
    for (const { record } of this.#sql.exec(theirs).toArray()) {
      this.#host.records.drop(String(record));
      this.#host.outbox.forget(String(record));
    }
    if (!this.#unseen()) {
      this.#sql.exec("DELETE FROM peer_forgotten");
    }
  }

  #named(way: "in" | "out", account: Uint8Array, item: Uint8Array): readonly [string | undefined, PeerItemRecord | undefined] {
    const id = recordOf(this.#sql, way, account, item);
    return [id, id === undefined ? undefined : this.#host.records.read(id)];
  }

  /** The withdrawals remembered go when they could take nothing back any more. */
  sweep(now: number): void {
    this.#sql.exec("DELETE FROM peer_withdrawn WHERE exp <= ?", now);
  }
}

/** A refusal of an act, as its answer says it. */
type Refused = { readonly code: RequestRefusal; readonly detail?: "too_large" };

/** Whether `Intl` knows an IANA zone. */
function isZone(zone: string | undefined): boolean {
  try {
    return zone !== undefined && new Intl.DateTimeFormat("en-US", { timeZone: zone }) !== undefined;
  } catch {
    return false;
  }
}

/** The signed items of a record with words, each with when this Sylo opened or sealed it: a `withdraw` holds none, and is evidence of nothing. */
function signedOf(record: PeerItemRecord | undefined): { readonly part: "item" | "answer"; readonly signed: string; readonly when: number }[] {
  if (record === undefined) {
    return [];
  }
  const { item, answer } = record;
  const own = (sealed: { readonly at?: number; readonly signed?: string } | undefined): { readonly signed?: string; readonly when: number } => ({
    ...(sealed?.signed === undefined ? {} : { signed: sealed.signed }),
    when: sealed?.at ?? 0,
  });
  const parts =
    record.way === "in"
      ? [
          { part: "item" as const, signed: item.signed, when: record.made },
          { part: "answer" as const, ...own(answer) },
        ]
      : [
          { part: "item" as const, ...own(item) },
          { part: "answer" as const, ...(answer === undefined ? {} : { signed: answer.signed }), when: answer?.made ?? 0 },
        ];
  return parts.flatMap(({ part, signed, when }) => (signed === undefined ? [] : [{ part, signed, when }]));
}
