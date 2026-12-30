// What a chat's object keeps (docs/specs/chats/v1.md, rule 3), and the only SQL of it: sealed messages and key sets, the card entries, and the plain facts that
// table lists; in a group, from 1.1, the member entries among them and what rule 3 adds for each member and invited account. It decides nothing (./chat-rules.ts,
// ./group-rules.ts) and holds nothing that opens a message. The tables are made with the first pass, so a name nobody was given a pass for leaves nothing behind.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PAGE, CHAT_PAGE_BYTES, type ChatNow, type ChatRemoved, type ChatRow, type ChatSend, type ChatSetRow, type ChatTaken } from "@sylo/protocol/chat";
import {
  type AddedRun,
  type AdmittedMessage,
  bellDue,
  type CardNumber,
  type ChatCore,
  type ChatView,
  type CheckedLog,
  type LogDraft,
  type Member,
  type NewestSet,
  utcDay,
} from "./chat-rules.ts";
import type { GroupPerson, GroupSet, GroupView, LineNote, Standing } from "./group-rules.ts";
import type { AccountLine, PassKind, PlacedPass } from "./own-object.ts";

const SCHEMA = `
  CREATE TABLE chat (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))
  );
  INSERT INTO chat (id) VALUES (1);
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    rotations INTEGER NOT NULL,
    card INTEGER NOT NULL,
    count INTEGER NOT NULL,
    epoch INTEGER NOT NULL,
    log INTEGER NOT NULL,
    at INTEGER NOT NULL,
    size INTEGER NOT NULL,
    hash BLOB NOT NULL,
    run BLOB NOT NULL,
    envelope BLOB,
    removal BLOB,
    removed INTEGER,
    UNIQUE (sender, count)
  );
  CREATE UNIQUE INDEX removed_as ON messages (removed) WHERE removed IS NOT NULL;
  CREATE INDEX kept_of ON messages (sender, rotations, card, seq) WHERE removal IS NULL;
  CREATE TABLE log (
    n INTEGER PRIMARY KEY,
    id BLOB NOT NULL,
    account TEXT NOT NULL,
    rotations INTEGER NOT NULL,
    card INTEGER,
    day INTEGER NOT NULL,
    entry BLOB NOT NULL
  );
  CREATE INDEX log_of ON log (account, rotations, day);
  CREATE TABLE keys (
    epoch INTEGER PRIMARY KEY,
    maker TEXT NOT NULL,
    cards TEXT NOT NULL,
    unopened INTEGER NOT NULL DEFAULT 0 CHECK (unopened IN (0, 1)),
    sealed BLOB NOT NULL
  );
  CREATE TABLE members (
    account TEXT PRIMARY KEY,
    answered INTEGER NOT NULL DEFAULT 0 CHECK (answered IN (0, 1)),
    first BLOB,
    rotations INTEGER NOT NULL DEFAULT 0,
    tip_n INTEGER,
    tip_id BLOB,
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    head INTEGER NOT NULL DEFAULT -1,
    gone INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
    bytes INTEGER NOT NULL DEFAULT 0,
    day INTEGER NOT NULL DEFAULT 0,
    day_messages INTEGER NOT NULL DEFAULT 0,
    day_bytes INTEGER NOT NULL DEFAULT 0,
    pace_at INTEGER NOT NULL DEFAULT 0,
    rang_at INTEGER
  ) WITHOUT ROWID;
  CREATE TABLE passes (
    hash TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    device TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('send', 'read')),
    until INTEGER NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE bells (
    account TEXT PRIMARY KEY,
    heard INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    alert BLOB
  ) WITHOUT ROWID;
  CREATE TABLE owed (
    account TEXT NOT NULL,
    what TEXT NOT NULL CHECK (what IN ('ask', 'ring', 'sent', 'gone')),
    tries INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL,
    PRIMARY KEY (account, what)
  ) WITHOUT ROWID;
`;

/**
 * What a group keeps beside (rules 3, 40 to 46 and 52): for each member and invited account, where its log leaves it and the `seq` and time of its newest invite,
 * its line note and the wait for one, the epoch of its gone mark, the newest message that named it, and its member entries that day; for each key set, the entry
 * it names and whom it leaves out; the epochs each account said it lacks; and the number of the newest entry that makes a set due. A pass keeps whether it was
 * given while its account was only invited. The owed kinds are a group's too.
 */
const GROUP_SCHEMA = `
  CREATE TABLE people (
    account TEXT PRIMARY KEY,
    standing TEXT NOT NULL CHECK (standing IN ('invited', 'member', 'left', 'removed', 'declined')),
    invite_seq INTEGER NOT NULL DEFAULT 0,
    invite_at INTEGER,
    invite_n INTEGER,
    invited_by TEXT,
    note TEXT,
    note_n INTEGER,
    note_id BLOB,
    note_rotations INTEGER,
    note_index TEXT,
    wait_from INTEGER,
    wait_rotations INTEGER,
    no_note INTEGER NOT NULL DEFAULT 0 CHECK (no_note IN (0, 1)),
    gone_epoch INTEGER,
    mentioned INTEGER NOT NULL DEFAULT 0,
    entry_day INTEGER NOT NULL DEFAULT 0,
    day_entries INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE sets (
    epoch INTEGER PRIMARY KEY,
    log INTEGER NOT NULL,
    out TEXT NOT NULL
  );
  CREATE TABLE lacked (
    account TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    PRIMARY KEY (account, epoch)
  ) WITHOUT ROWID;
  CREATE TABLE changed (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    n INTEGER NOT NULL
  );
  INSERT INTO changed (id, n) VALUES (1, 0);
  ALTER TABLE passes ADD COLUMN invited INTEGER NOT NULL DEFAULT 0 CHECK (invited IN (0, 1));
`;

/** The schema of a chat of either kind: a group's owes its people more kinds of word. */
function schemaOf(group: boolean): string {
  if (!group) {
    return SCHEMA;
  }
  const owed = "what IN ('ask', 'ring', 'sent', 'gone')";
  return SCHEMA.replace(owed, "what IN ('ask', 'ring', 'sent', 'gone', 'stands', 'ended', 'note')") + GROUP_SCHEMA;
}

/** The log as last checked, kept so that the next entry is checked against it alone. It is made from the `log` table and says nothing that isn't in it. */
const CHECKED_LOG = "checked-log";

/** A group whose last member left or went: it tells everyone where they stand, and is wiped once all of them were told (rule 43). */
const OVER = "over";

/**
 * What the chat owes a person's own object: rule 15's ask, a bell, word of a message they sent themselves, and that the other person is gone. In a group also where
 * the person stands (rules 29, 40 and 43), the end of an invite, due when its 30 days are (rule 40), and the ask for a line note (rule 44).
 */
export type OwedKind = "ask" | "ring" | "sent" | "gone" | "stands" | "ended" | "note";
export interface Owed {
  readonly account: string;
  readonly what: OwedKind;
  readonly tries: number;
}

/** A pass the chat knows, and how many requests came with it. */
export interface KeptPass {
  readonly hash: string;
  readonly account: string;
  readonly device: string;
  readonly kind: PassKind;
  readonly until: number;
  readonly requests: number;
  /** In a group: given while its account was only invited, so it reads the log alone (rule 38), whatever the account did since. */
  readonly invited: boolean;
}

/** What a stored message keeps of its send, of either kind: the members both bodies share. */
export interface KeptSend {
  readonly id: Uint8Array;
  readonly card: CardNumber;
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly envelope: Uint8Array;
  readonly set?: Uint8Array | undefined;
}

/** Who a message rings: each receiver, the alert made for them if any, and whether it named them (rule 50). */
export interface Rung {
  readonly account: string;
  readonly alert: Uint8Array | undefined;
  readonly mentioned: boolean;
}

/** Which rows a page starts beside: the ones before a number, the ones after it, or the newest. */
export interface PageOf {
  readonly before?: number | undefined;
  readonly after?: number | undefined;
  readonly limit: number;
}

/** What a person's bell waits to ring for: the newest message, whose `count` is how many the other person wrote, with its alert unless a newer one was removed. */
export interface WaitingBell {
  readonly newest: ChatRow;
  readonly alert: Uint8Array | undefined;
  /** The `seq` of the last message the bell was heard for. */
  readonly heard: number;
}

type Row = Record<string, SqlStorageValue>;

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number") {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function blob(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

const optionalBlob = (value: SqlStorageValue | undefined): Uint8Array | undefined => (value === null ? undefined : blob(value));

function memberOfRow(row: Row): Member {
  const first = optionalBlob(row.first);
  const tip = optionalBlob(row.tip_id);
  return {
    account: text(row.account),
    answered: row.answered === 1,
    line: {
      ...(first === undefined ? {} : { first }),
      rotations: integer(row.rotations),
      ...(tip === undefined ? {} : { tip: { n: integer(row.tip_n), id: tip } }),
    },
    paused: row.paused === 1,
    head: integer(row.head),
    gone: row.gone === 1,
    bytes: integer(row.bytes),
    day: integer(row.day),
    dayMessages: integer(row.day_messages),
    dayBytes: integer(row.day_bytes),
    paceAt: integer(row.pace_at),
  };
}

function takenOf(row: Row): ChatTaken {
  return { seq: integer(row.seq), at: integer(row.at), run: encodeBase64url(blob(row.run)) };
}

function messageOf(row: Row): ChatRow {
  const envelope = optionalBlob(row.envelope);
  const removal = optionalBlob(row.removal);
  return {
    ...takenOf(row),
    id: text(row.id),
    from: text(row.sender),
    card: { rotations: integer(row.rotations), n: integer(row.card) },
    count: integer(row.count),
    epoch: integer(row.epoch),
    log: integer(row.log),
    size: integer(row.size),
    hash: encodeBase64url(blob(row.hash)),
    ...(envelope === undefined ? {} : { envelope: encodeBase64url(envelope) }),
    ...(removal === undefined ? {} : { removal: encodeBase64url(removal) }),
  };
}

const removedOf = (row: Row): ChatRemoved => ({
  n: integer(row.removed),
  seq: integer(row.seq),
  id: text(row.id),
  removal: encodeBase64url(blob(row.removal)),
});

function personOfRow(row: Row): GroupPerson {
  const index = row.note_index === null ? undefined : (JSON.parse(text(row.note_index)) as LineNote["index"]);
  const note: LineNote | undefined =
    row.note === null || index === undefined
      ? undefined
      : {
          statements: (JSON.parse(text(row.note)) as string[]).map((each) => decodeBase64url(each) ?? new Uint8Array()),
          n: integer(row.note_n),
          id: blob(row.note_id),
          rotations: integer(row.note_rotations),
          index,
        };
  return {
    account: text(row.account),
    standing: text(row.standing) as Standing,
    inviteSeq: integer(row.invite_seq),
    ...(row.invite_at === null ? {} : { inviteAt: integer(row.invite_at) }),
    ...(row.invite_n === null || row.invite_n === undefined ? {} : { inviteN: integer(row.invite_n) }),
    ...(row.invited_by === null ? {} : { invitedBy: text(row.invited_by) }),
    ...(note === undefined ? {} : { note }),
    ...(row.wait_from === null ? {} : { wait: { from: integer(row.wait_from), rotations: integer(row.wait_rotations) } }),
    noNote: row.no_note === 1,
    ...(row.gone_epoch === null ? {} : { goneEpoch: integer(row.gone_epoch) }),
    mentioned: integer(row.mentioned),
    entryDay: integer(row.entry_day),
    dayEntries: integer(row.day_entries),
  };
}

const setOf = (row: Row): ChatSetRow => ({ epoch: integer(row.epoch), set: encodeBase64url(blob(row.sealed)), unopened: row.unopened === 1 });

export class ChatStore {
  readonly #storage: DurableObjectStorage;
  readonly #chat: string;
  readonly #core: () => ChatCore;
  readonly #size: () => number;
  readonly #group: boolean;
  #made: boolean;

  /** `size` gives the bytes the object's storage takes. `group`: the chat is a group, whose tables are a group's. */
  constructor(storage: DurableObjectStorage, chat: string, core: () => ChatCore, size: () => number, group = false) {
    this.#storage = storage;
    this.#chat = chat;
    this.#core = core;
    this.#size = size;
    this.#group = group;
    this.#made = this.#rows("SELECT 1 AS made FROM sqlite_master WHERE type = 'table' AND name = 'members'").length > 0;
    if (this.#made && group) {
      this.#addColumns();
    }
  }

  /**
   * The columns added to a group's tables since groups were first made here, added to a group made before them. Every column added to a made table later goes in
   * this list, so a group made earlier gets it on its next start.
   */
  #addColumns(): void {
    for (const [table, column, type] of [["people", "invite_n", "INTEGER"]] as const) {
      if (this.#rows(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`, column).length === 0) {
        this.#storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    }
  }

  /** Whether the chat was made: until then there is no table, and nothing is read or written here but by `make`. */
  get made(): boolean {
    return this.#made;
  }

  #rows(sql: string, ...values: SqlStorageValue[]): Row[] {
    return this.#storage.sql.exec(sql, ...values).toArray();
  }

  #run(sql: string, ...values: (SqlStorageValue | Uint8Array)[]): void {
    this.#storage.sql.exec(sql, ...values.map((value) => (value instanceof Uint8Array ? value.slice().buffer : value)));
  }

  /** Makes the chat of two accounts, or a group with its maker alone, each still to be asked about (rule 15). */
  make(accounts: readonly string[], now: number): void {
    this.#run(schemaOf(this.#group));
    for (const account of accounts) {
      this.addMember(account);
      this.owe(account, "ask", now);
    }
    this.#made = true;
  }

  /** A row for an account the chat has none of yet: in a group, one its log names, or whose own object was asked about an entry (rule 13). */
  addMember(account: string): void {
    this.#run("INSERT INTO members (account) VALUES (?) ON CONFLICT DO NOTHING", account);
  }

  /** Deletes everything the object keeps (rule 28), its alarm with it. The chat is there until that is done: one that fails is begun again. */
  async wipe(): Promise<void> {
    await this.#storage.deleteAll();
    this.#made = false;
  }

  /** What one decision reads: the chat as it is at the call. */
  view(): ChatView {
    const [newest] = this.#rows("SELECT seq, run FROM messages ORDER BY seq DESC LIMIT 1");
    const [set] = this.#rows("SELECT epoch, maker, cards, unopened FROM keys ORDER BY epoch DESC LIMIT 1");
    const placed = set === undefined || !this.#group ? undefined : this.#setAt(integer(set.epoch));
    return {
      chat: this.#chat,
      closed: this.#rows("SELECT closed FROM chat")[0]?.closed === 1,
      members: this.members(),
      newest: newest === undefined ? { seq: 0, run: new Uint8Array(32) } : { seq: integer(newest.seq), run: blob(newest.run) },
      log: this.#storage.kv.get<CheckedLog>(CHECKED_LOG),
      set:
        set === undefined
          ? undefined
          : {
              epoch: integer(set.epoch),
              maker: text(set.maker),
              to: JSON.parse(text(set.cards)) as NewestSet["to"],
              unopened: set.unopened === 1,
              ...(placed === undefined ? {} : { log: placed.log, out: placed.out }),
            },
      objectBytes: this.#size(),
      taken: (id) => this.#rows("SELECT seq, at, run FROM messages WHERE id = ?", id).map(takenOf)[0],
      runAt: (seq) => this.#rows("SELECT run FROM messages WHERE seq = ?", seq).map((row) => blob(row.run))[0],
      newestOf: (account) =>
        this.#rows("SELECT count, hash FROM messages WHERE sender = ? ORDER BY count DESC LIMIT 1", account).map((row) => ({
          count: integer(row.count),
          hash: blob(row.hash),
        }))[0],
      entryId: (n) => this.#rows("SELECT id FROM log WHERE n = ?", n).map((row) => blob(row.id))[0],
      cardIn: (account, card) => this.#cardIn(account, card),
      newestBefore: (account, card) => this.#newestKept(account, card),
      senderOf: (id) => this.#rows("SELECT sender FROM messages WHERE id = ?", id).map((row) => text(row.sender))[0],
      entriesOn: (account, rotations, day) => {
        // A run's card stands beside its last entry alone, so counting the cards counts the runs.
        const counted = "SELECT count(card) AS runs, total(length(entry)) AS bytes FROM log WHERE account = ? AND rotations = ? AND day = ?";
        const [row] = this.#rows(counted, account, rotations, day);
        return { runs: integer(row?.runs), bytes: integer(row?.bytes) };
      },
      ...(this.#group ? { group: this.#groupView() } : {}),
    };
  }

  /** What a group's decisions read beside the rest. */
  #groupView(): GroupView {
    const people = Object.fromEntries(this.#rows("SELECT * FROM people").map((row) => [text(row.account), personOfRow(row)]));
    return {
      people,
      changed: integer(this.#rows("SELECT n FROM changed")[0]?.n),
      setAt: (epoch) => this.#setAt(epoch),
      lacked: (account, epoch) => this.#rows("SELECT 1 AS said FROM lacked WHERE account = ? AND epoch = ?", account, epoch).length > 0,
      statementsOf: (account) => this.#statementsOf(account),
    };
  }

  /** A key set of a group by its epoch: the accounts it was sealed to, the entry it names and whom it leaves out. */
  #setAt(epoch: number): GroupSet | undefined {
    const [row] = this.#rows("SELECT keys.cards AS cards, sets.log AS log, sets.out AS out FROM keys JOIN sets USING (epoch) WHERE epoch = ?", epoch);
    if (row === undefined) {
      return undefined;
    }
    const to = (JSON.parse(text(row.cards)) as NewestSet["to"]).map(({ account }) => account);
    return { epoch, to, log: integer(row.log), out: JSON.parse(text(row.out)) as GroupSet["out"] };
  }

  /** The line statements the card entries about `account` carry, in their order: whole, as the core took them. */
  #statementsOf(account: string): readonly Uint8Array[] {
    return this.#rows("SELECT entry FROM log WHERE account = ? ORDER BY n", account).flatMap((row) => {
      const read = this.#core().decodeObject("chat-card", blob(row.entry));
      const line = read.ok ? read.object.line : undefined;
      return Array.isArray(line) ? line.filter((each): each is Uint8Array => each instanceof Uint8Array) : [];
    });
  }

  #cardIn(account: string, card: CardNumber): Uint8Array | undefined {
    const [row] = this.#rows("SELECT entry FROM log WHERE account = ? AND rotations = ? AND card = ? ORDER BY n DESC LIMIT 1", account, card.rotations, card.n);
    const read = row === undefined ? undefined : this.#core().decodeObject("chat-card", blob(row.entry));
    const bytes = read?.ok === true ? read.object.card : undefined;
    return bytes instanceof Uint8Array ? bytes : undefined;
  }

  /** The `seq` of a person's newest message that isn't removed, or of the newest one under a card earlier than `before`. */
  #newestKept(account: string, before: CardNumber = { rotations: Number.MAX_SAFE_INTEGER, n: 0 }): number | undefined {
    // A person's card only ever goes up along `seq`, so the message under the highest card is the newest: the index `kept_of` ends at it.
    const found = `SELECT seq FROM messages WHERE sender = ? AND removal IS NULL AND (rotations, card) < (?, ?)
      ORDER BY rotations DESC, card DESC, seq DESC LIMIT 1`;
    return this.#rows(found, account, before.rotations, before.n).map((row) => integer(row.seq))[0];
  }

  members(): readonly Member[] {
    return this.#rows("SELECT * FROM members ORDER BY account").map(memberOfRow);
  }

  // Passes.

  /** Keeps a pass. One placed again, its first answer lost, stays as it is. In a group, `invited` says it reads the log alone (rule 38). */
  placePass(pass: PlacedPass, invited = false): void {
    const values = [encodeBase64url(pass.hash), pass.account, pass.device, pass.kind, pass.until] as const;
    if (this.#group) {
      this.#run(
        "INSERT INTO passes (hash, account, device, kind, until, invited) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        ...values,
        invited ? 1 : 0,
      );
    } else {
      this.#run("INSERT INTO passes (hash, account, device, kind, until) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", ...values);
    }
  }

  /** Whether a pass with these bytes' hash is kept, whatever its end. */
  hasPass(hash: string): boolean {
    return this.#rows("SELECT 1 AS kept FROM passes WHERE hash = ?", hash).length > 0;
  }

  /** How many passes are kept, ended ones not yet dropped among them. */
  passCount(): number {
    return integer(this.#rows("SELECT count(*) AS passes FROM passes")[0]?.passes);
  }

  pass(hash: string, now: number): KeptPass | undefined {
    return this.#rows("SELECT * FROM passes WHERE hash = ? AND until > ?", hash, now).map(
      (row): KeptPass => ({
        hash,
        account: text(row.account),
        device: text(row.device),
        kind: row.kind === "send" ? "send" : "read",
        until: integer(row.until),
        requests: integer(row.requests),
        invited: row.invited === 1,
      }),
    )[0];
  }

  countRequest(hash: string): void {
    this.#run("UPDATE passes SET requests = requests + 1 WHERE hash = ?", hash);
  }

  /** Ends the passes of an account's device, or of all its devices. */
  endPasses(account: string, device?: string): void {
    this.#run("DELETE FROM passes WHERE account = ?1 AND (?2 IS NULL OR device = ?2)", account, device ?? null);
  }

  dropEndedPasses(now: number): void {
    this.#run("DELETE FROM passes WHERE until <= ?", now);
  }

  // The two people.

  setLine(account: string, line: AccountLine): void {
    this.#run(
      "UPDATE members SET first = ?, rotations = ?, tip_n = ?, tip_id = ? WHERE account = ?",
      line.first ?? null,
      line.rotations,
      line.tip?.n ?? null,
      line.tip?.id ?? null,
      account,
    );
  }

  setAnswered(account: string): void {
    this.#run("UPDATE members SET answered = 1 WHERE account = ?", account);
    this.settle(account, "ask");
  }

  /**
   * The state an account's own object told with a head's number, unless a head as new said one before (rule 17). A lift the chat asked for after it refused a message
   * for the pause (`lifts`) is taken whatever its number, and the higher of the two numbers is kept: from 1.6 no own object says `paused`, and the one that answers
   * may have lost the number it gave.
   */
  setPaused(account: string, paused: boolean, head: number, lifts = false): void {
    if (lifts && !paused) {
      this.#run("UPDATE members SET paused = 0, head = max(head, ?1) WHERE account = ?2", head, account);
      return;
    }
    this.#run("UPDATE members SET paused = ?1, head = ?2 WHERE account = ?3 AND head < ?2", paused ? 1 : 0, head, account);
  }

  /**
   * The account is gone (rule 26): its messages, its passes and what waited to be told to it go. In a group (rule 46) the others' bells stay, and the mark keeps
   * `epoch`, the newest when it was set.
   */
  setGone(account: string, epoch = 0): void {
    this.#run("UPDATE members SET gone = 1, answered = 1 WHERE account = ?", account);
    if (this.#group) {
      this.#run("UPDATE people SET gone_epoch = ? WHERE account = ?", epoch, account);
      this.#run("DELETE FROM bells WHERE account = ?", account);
    } else {
      // Theirs, and the other person's, which only ever rings for a message of theirs.
      this.#run("DELETE FROM bells");
    }
    this.#run("UPDATE messages SET envelope = NULL WHERE sender = ? AND envelope IS NOT NULL", account);
    this.#run("DELETE FROM owed WHERE account = ?", account);
    this.endPasses(account);
  }

  // The log, the key sets and the messages.

  addEntries(draft: LogDraft, now: number): void {
    for (const run of draft.runs) {
      this.#addRun(run, utcDay(now));
    }
    if (draft.runs.length > 0) {
      this.#storage.kv.put(CHECKED_LOG, draft.log);
    }
  }

  #addRun({ account, card, entries }: AddedRun, day: number): void {
    const last = entries.at(-1);
    for (const added of entries) {
      this.#run(
        "INSERT INTO log (n, id, account, rotations, card, day, entry) VALUES (?, ?, ?, ?, ?, ?, ?)",
        added.n,
        added.id,
        account,
        card.rotations,
        added === last ? card.n : null,
        day,
        added.entry,
      );
    }
  }

  setUnopened(epoch: number): void {
    this.#run("UPDATE keys SET unopened = 1 WHERE epoch = ?", epoch);
  }

  /** Keeps a key set that was taken; in a group with the entry it names and whom it leaves out. */
  addSet(set: NewestSet, sealed: Uint8Array): void {
    this.#run("INSERT INTO keys (epoch, maker, cards, sealed) VALUES (?, ?, ?, ?)", set.epoch, set.maker, JSON.stringify(set.to), sealed);
    if (this.#group) {
      this.#run("INSERT INTO sets (epoch, log, out) VALUES (?, ?, ?)", set.epoch, set.log ?? 0, JSON.stringify(set.out ?? []));
    }
  }

  /** Everything a message that was taken leaves: its entries, its key set, its row, its sender's counts, and what the two own objects are owed for it. */
  addMessage(send: ChatSend, hash: Uint8Array, admitted: AdmittedMessage, people: { readonly sender: string; readonly receiver: string }, now: number): void {
    this.addKept(send, hash, admitted, people.sender, [{ account: people.receiver, alert: send.alert, mentioned: false }], now);
  }

  /** `addMessage` of either kind: in a group each receiver has a bell of their own, with their own alert. */
  addKept(send: KeptSend, hash: Uint8Array, admitted: AdmittedMessage, sender: string, rung: readonly Rung[], now: number): void {
    const { draft, set, place, counts } = admitted;
    this.addEntries(draft, now);
    if (set !== undefined && send.set !== undefined) {
      this.addSet(set, send.set);
    }
    this.#run(
      "INSERT INTO messages (seq, id, sender, rotations, card, count, epoch, log, at, size, hash, run, envelope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      place.seq,
      encodeBase64url(send.id),
      sender,
      send.card.rotations,
      send.card.n,
      send.count,
      send.epoch,
      send.log,
      now,
      send.envelope.length,
      hash,
      place.run,
      send.envelope,
    );
    this.#run(
      "UPDATE members SET bytes = ?, day = ?, day_messages = ?, day_bytes = ?, pace_at = ? WHERE account = ?",
      counts.bytes,
      counts.day,
      counts.dayMessages,
      counts.dayBytes,
      counts.paceAt,
      sender,
    );
    const bell =
      "INSERT INTO bells (account, heard, seq, alert) VALUES (?1, ?2 - 1, ?2, ?3) ON CONFLICT DO UPDATE SET seq = excluded.seq, alert = excluded.alert";
    for (const { account, alert, mentioned } of rung) {
      this.#run(bell, account, place.seq, alert ?? null);
      if (mentioned) {
        this.#run("UPDATE people SET mentioned = ? WHERE account = ?", place.seq, account);
      }
      this.owe(account, "ring", bellDue(this.#rangAt(account), now));
    }
    this.owe(sender, "sent", now);
  }

  // A group's people (rules 40 to 46 and 52).

  /** The account's bell and what was owed of it: they are no member any more. */
  dropBell(account: string): void {
    this.#run("DELETE FROM bells WHERE account = ?", account);
    this.#run("DELETE FROM owed WHERE account = ? AND what = 'ring'", account);
  }

  /** Where an account stands by the log now; with an invite, the `seq` the chat had, the invite's time and who signed it (rules 40 and 42). */
  setStanding(account: string, standing: Standing, invite?: { readonly seq: number; readonly n: number; readonly at: number; readonly by: string }): void {
    this.addMember(account);
    if (invite === undefined) {
      this.#run("INSERT INTO people (account, standing) VALUES (?1, ?2) ON CONFLICT DO UPDATE SET standing = ?2", account, standing);
      return;
    }
    this.#run(
      `INSERT INTO people (account, standing, invite_seq, invite_at, invited_by, invite_n) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT DO UPDATE SET standing = ?2, invite_seq = ?3, invite_at = ?4, invited_by = ?5, invite_n = ?6`,
      account,
      standing,
      invite.seq,
      invite.at,
      invite.by,
      invite.n,
    );
  }

  /** The member entries an account signed on a UTC day (rule 52), these counted, and its counts of rule 33 with their bytes. */
  countEntries(
    account: string,
    entries: { readonly day: number; readonly count: number },
    counts: Pick<Member, "bytes" | "day" | "dayMessages" | "dayBytes">,
  ): void {
    this.#run("UPDATE people SET entry_day = ?, day_entries = ? WHERE account = ?", entries.day, entries.count, account);
    this.#run(
      "UPDATE members SET bytes = ?, day = ?, day_messages = ?, day_bytes = ? WHERE account = ?",
      counts.bytes,
      counts.day,
      counts.dayMessages,
      counts.dayBytes,
      account,
    );
  }

  /** The number of the newest entry that makes a key set due (rule 45). */
  setChanged(n: number): void {
    this.#run("UPDATE changed SET n = max(n, ?)", n);
  }

  /** A wait for a line note at this count of lock-outs begins now (rule 44), unless one at that count did already. */
  waitForNote(account: string, rotations: number, now: number): void {
    this.#run(
      "UPDATE people SET wait_from = ?1, wait_rotations = ?2, no_note = 0 WHERE account = ?3 AND (wait_rotations IS NULL OR wait_rotations < ?2)",
      now,
      rotations,
      account,
    );
  }

  /** The own object can't read the statements (rule 44): the wait ends at once. */
  setNoNote(account: string): void {
    this.#run("UPDATE people SET no_note = 1 WHERE account = ?", account);
  }

  setNote(account: string, note: LineNote): void {
    this.#run(
      "UPDATE people SET note = ?, note_n = ?, note_id = ?, note_rotations = ?, note_index = ? WHERE account = ?",
      JSON.stringify(note.statements.map((each) => encodeBase64url(each))),
      note.n,
      note.id,
      note.rotations,
      JSON.stringify(note.index),
      account,
    );
  }

  /** The line notes the object holds (rule 44). */
  notes(): readonly { readonly account: string; readonly statements: readonly string[] }[] {
    return this.#rows("SELECT account, note FROM people WHERE note IS NOT NULL ORDER BY account").map((row) => ({
      account: text(row.account),
      statements: JSON.parse(text(row.note)) as string[],
    }));
  }

  /** The account said it lacks the secret of this epoch (rule 45), and the next set is due once more. */
  setLacked(account: string, epoch: number): void {
    this.#run("INSERT INTO lacked (account, epoch) VALUES (?, ?)", account, epoch);
    this.#run("UPDATE keys SET unopened = 1 WHERE epoch = (SELECT max(epoch) FROM keys)");
  }

  /** Whether the group is over: no member is left who isn't gone, and what each person is owed is all that is left to do (rule 43). */
  get over(): boolean {
    return this.overSince !== undefined;
  }

  /** When the group began to be over, by the object's clock. */
  get overSince(): number | undefined {
    return this.#group && this.#made ? this.#storage.kv.get<number>(OVER) : undefined;
  }

  /**
   * The group is over: every pass ends, and everything sealed or signed goes at once: the messages, the key sets, the log and the line notes. What is left is
   * where each person stands, which is owed to every one of them who isn't gone, now. Once all of it is told the object is wiped. Done once.
   */
  closeOut(now: number): void {
    if (this.over) {
      return;
    }
    this.#storage.kv.put(OVER, now);
    this.#storage.kv.delete(CHECKED_LOG);
    for (const table of ["passes", "owed", "bells", "messages", "keys", "sets", "log", "lacked"]) {
      this.#run(`DELETE FROM ${table}`);
    }
    this.#run(
      "UPDATE people SET note = NULL, note_n = NULL, note_id = NULL, note_rotations = NULL, note_index = NULL, wait_from = NULL, wait_rotations = NULL",
    );
    for (const row of this.#rows("SELECT people.account AS account FROM people JOIN members USING (account) WHERE members.gone = 0")) {
      this.owe(text(row.account), "stands", now);
    }
  }

  /** How many words are still owed. */
  owedCount(): number {
    return integer(this.#rows("SELECT count(*) AS owed FROM owed")[0]?.owed);
  }

  /**
   * Rows of accounts a group's log doesn't name yet, kept from an own object's answer about an entry to come (rule 13): past `keep` of them, all but `newest` are
   * dropped, so such asks don't grow the table. A dropped one is asked about again.
   */
  prunePending(newest: string, keep: number): void {
    const pending = "gone = 0 AND account NOT IN (SELECT account FROM people)";
    if (integer(this.#rows(`SELECT count(*) AS pending FROM members WHERE ${pending}`)[0]?.pending) > keep) {
      this.#run(`DELETE FROM members WHERE ${pending} AND account != ?`, newest);
    }
  }

  /** Whether the group's log ever named an account: it has a row of where it stands. */
  named(account: string): boolean {
    return this.#rows("SELECT 1 AS named FROM people WHERE account = ?", account).length > 0;
  }

  /** The closed mark (rule 46): it is set once, and nothing takes it away. */
  setClosed(): void {
    this.#run("UPDATE chat SET closed = 1");
  }

  /** The gone marks (rule 46). */
  marks(): readonly { readonly account: string; readonly epoch: number }[] {
    return this.#rows("SELECT account, gone_epoch FROM people WHERE gone_epoch IS NOT NULL ORDER BY account").map((row) => ({
      account: text(row.account),
      epoch: integer(row.gone_epoch),
    }));
  }

  /**
   * Puts a removal in the place of its message's envelope, gives it the next number, gives the bytes back, and lets go of the alert that waited. Gives what was
   * stored, the first time.
   */
  remove(id: string, removal: Uint8Array): ChatRemoved | undefined {
    const [row] = this.#rows("SELECT seq, sender, size FROM messages WHERE id = ? AND removal IS NULL", id);
    if (row === undefined) {
      return undefined;
    }
    const seq = integer(row.seq);
    const n = this.newestRemoval().n + 1;
    this.#run("UPDATE messages SET envelope = NULL, removal = ?, removed = ? WHERE seq = ?", removal, n, seq);
    this.#run("UPDATE members SET bytes = bytes - ? WHERE account = ?", integer(row.size), text(row.sender));
    this.#unring(seq, text(row.sender));
    return { n, seq, id, removal: encodeBase64url(removal) };
  }

  /** A bell that waited to ring for the removed message `seq` stands for the newest one of `sender`'s that is left, whose alert is gone; for none it is over. */
  #unring(seq: number, sender: string): void {
    this.#run("UPDATE bells SET seq = ?, alert = NULL WHERE seq = ?", this.#newestKept(sender) ?? 0, seq);
    this.#run("DELETE FROM bells WHERE seq <= heard");
  }

  // What the chat owes the two people's own objects.

  /** Owes `account` this by `due`. What is owed already keeps its tries, and comes no later than it would have. */
  owe(account: string, what: OwedKind, due: number): void {
    this.#run("INSERT INTO owed (account, what, due) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET due = min(due, excluded.due)", account, what, due);
  }

  settle(account: string, what: OwedKind): void {
    this.#run("DELETE FROM owed WHERE account = ? AND what = ?", account, what);
  }

  owedBy(now: number): readonly Owed[] {
    return this.#rows("SELECT account, what, tries FROM owed WHERE due <= ? ORDER BY due", now).map((row) => ({
      account: text(row.account),
      what: text(row.what) as OwedKind,
      tries: integer(row.tries),
    }));
  }

  /** Counts one more try, and says when the next is due should this one come to nothing. */
  tried({ account, what }: Owed, next: number): void {
    this.#run("UPDATE owed SET tries = tries + 1, due = ? WHERE account = ? AND what = ?", next, account, what);
  }

  /** When the object next has something to do by itself: a pass to end, or something owed, due when `dueOf` says. */
  nextDue(dueOf: (owed: Pick<Owed, "account" | "what"> & { readonly due: number }) => number): number | undefined {
    const ends = this.#rows("SELECT min(until) AS until FROM passes").flatMap((row) => (typeof row.until === "number" ? [row.until] : []));
    const owed = this.#rows("SELECT account, what, due FROM owed").map((row) =>
      dueOf({ account: text(row.account), what: text(row.what) as OwedKind, due: integer(row.due) }),
    );
    const all = [...ends, ...owed];
    return all.length === 0 ? undefined : Math.min(...all);
  }

  #rangAt(account: string): number | undefined {
    const [row] = this.#rows("SELECT rang_at FROM members WHERE account = ?", account);
    return typeof row?.rang_at === "number" ? row.rang_at : undefined;
  }

  waiting(account: string): WaitingBell | undefined {
    const [bell] = this.#rows("SELECT seq, alert, heard FROM bells WHERE account = ?", account);
    const newest = bell === undefined ? undefined : this.message(integer(bell.seq));
    return bell === undefined || newest === undefined ? undefined : { newest, alert: optionalBlob(bell.alert), heard: integer(bell.heard) };
  }

  /** The own object heard of its person's message `seq`. One they sent meanwhile is still to be told. */
  toldSent(account: string, seq: number, now: number): void {
    this.settle(account, "sent");
    if ((this.newestSent(account)?.seq ?? 0) > seq) {
      this.owe(account, "sent", now);
    }
  }

  /** The bell is ringing: the next one waits its time from here, whatever comes of this one. */
  rings(account: string, now: number): void {
    this.#run("UPDATE members SET rang_at = ? WHERE account = ?", now, account);
  }

  /** The own object heard of every message up to `seq`. What came meanwhile rings in its turn. */
  rang(account: string, seq: number, now: number): void {
    this.#run("DELETE FROM bells WHERE account = ? AND seq <= ?", account, seq);
    this.#run("UPDATE bells SET heard = ? WHERE account = ?", seq, account);
    this.settle(account, "ring");
    if (this.waiting(account) !== undefined) {
      this.owe(account, "ring", bellDue(this.#rangAt(account), now));
    }
  }

  // Reading.

  message(seq: number): ChatRow | undefined {
    return this.#rows("SELECT * FROM messages WHERE seq = ?", seq).map(messageOf)[0];
  }

  /** A person's own newest message, for their own object. */
  newestSent(account: string): ChatTaken | undefined {
    return this.#rows("SELECT seq, at, run FROM messages WHERE sender = ? ORDER BY count DESC LIMIT 1", account).map(takenOf)[0];
  }

  /** A page of messages; in a group none at or before `floor`, the `seq` the chat had at its reader's newest invite (rule 42). */
  messages(of: PageOf, floor = 0): readonly ChatRow[] {
    return this.#page("messages", "seq", "coalesce(length(envelope), 0)", of, floor).map(messageOf);
  }

  sets(of: PageOf): readonly ChatSetRow[] {
    return this.#page("keys", "epoch", "length(sealed)", of).map(setOf);
  }

  /**
   * The newest removal's number and its message's id; 0 and no id with none. A removed message keeps its row for as long as there is a chat, so no number is
   * given twice and none goes missing. After the platform set the object back a number may be given again, for another message: the id tells them apart.
   */
  newestRemoval(floor = 0): ChatNow["removals"] {
    // In a group, of a message after the reader's newest invite alone (rule 42).
    const [row] = this.#rows("SELECT removed, id FROM messages WHERE removed IS NOT NULL AND seq > ? ORDER BY removed DESC LIMIT 1", floor);
    return row === undefined ? { n: 0 } : { n: integer(row.removed), id: text(row.id) };
  }

  /** The removals after the number `n`, in the order they were taken; none of a message at or before `floor` (rule 42). */
  removalsAfter(n: number, floor = 0): readonly ChatRemoved[] {
    const found = "SELECT removed, seq, id, removal FROM messages WHERE removed > ? AND seq > ? ORDER BY removed LIMIT ?";
    return this.#rows(found, n, floor, CHAT_PAGE).map(removedOf);
  }

  /** Rows of one page in their order: at most `limit`, and at most `CHAT_PAGE_BYTES` of what is sealed, beside the number asked for. */
  #page(table: "messages" | "keys", number: "seq" | "epoch", size: string, { before, after, limit }: PageOf, floor = 0): readonly Row[] {
    const onwards = after !== undefined;
    const rows: Row[] = [];
    let bytes = 0;
    const found = this.#storage.sql.exec<Row>(
      `SELECT *, ${size} AS page_bytes FROM ${table} WHERE ${number} ${onwards ? ">" : "<"} ? AND ${number} > ? ORDER BY ${number} ${onwards ? "ASC" : "DESC"} LIMIT ?`,
      after ?? before ?? Number.MAX_SAFE_INTEGER,
      floor,
      Math.min(limit, CHAT_PAGE),
    );
    for (const row of found) {
      bytes += integer(row.page_bytes);
      if (bytes > CHAT_PAGE_BYTES) {
        break;
      }
      rows.push(row);
    }
    return onwards ? rows : rows.reverse();
  }

  /** The entries after `n`, whole runs alone: as many as fit a page, and one run however long it is. */
  entriesAfter(n: number): readonly Uint8Array[] {
    const page: Uint8Array[] = [];
    let run: Uint8Array[] = [];
    let bytes = 0;
    for (const row of this.#storage.sql.exec<Row>("SELECT entry, card FROM log WHERE n > ? ORDER BY n", n)) {
      const entry = blob(row.entry);
      bytes += entry.length;
      if (bytes > CHAT_PAGE_BYTES && page.length > 0) {
        break;
      }
      run.push(entry);
      if (row.card !== null) {
        page.push(...run);
        run = [];
      }
    }
    return page;
  }
}
