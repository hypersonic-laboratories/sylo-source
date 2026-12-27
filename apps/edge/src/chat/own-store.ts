// What a person's own object keeps of their chats (docs/specs/chats/v1.md, rules 5, 6, 8, 25 and 29 to 32, and for a group rules 29, 50, 52 and 53), and the only SQL
// of it: a plain row for each chat, the passes it gave, and what it still has to tell. No word, no sealed byte and no pass: a pass's bytes are the device's alone. It
// decides nothing. The tables are made with the first chat, pass or change of a contact, so a Sylo without any has none of them.
import { type ChatAlerts, type ChatGroupListRow, type ChatListRow, chatAlerts } from "@sylo/protocol/chat";
import type { GroupStanding, PassKind } from "./own-object.ts";
import { groupUnread, type Place, type Span, unreadOf } from "./own-rules.ts";

/** The tables, and the prefix of the keys beside them: the object's own, which no export or move takes along and a reset of a dev user leaves. */
export const OWN_CHAT_TABLES: readonly string[] = Object.freeze([
  "own_chats",
  "own_chat_spans",
  "own_chat_passes",
  "own_chat_ends",
  "own_chat_words",
  "own_chat_proofs",
  "own_chat_asks",
  "own_chat_alerts",
  "own_chat_left",
  "own_groups",
  "own_group_places",
  "own_chat_revs",
]);
export const OWN_CHAT_KEY_PREFIX = "chats.";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS own_chats (
    chat TEXT PRIMARY KEY,
    other TEXT NOT NULL UNIQUE,
    rev INTEGER NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL,
    mine INTEGER NOT NULL DEFAULT 0,
    heard INTEGER NOT NULL DEFAULT 0,
    count INTEGER NOT NULL DEFAULT 0,
    read INTEGER NOT NULL DEFAULT 0,
    read_count INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    kept INTEGER NOT NULL DEFAULT 0,
    away_seq INTEGER,
    away_count INTEGER,
    back_seq INTEGER,
    back_count INTEGER,
    gone INTEGER NOT NULL DEFAULT 0,
    line INTEGER NOT NULL,
    pause INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS own_chats_newest ON own_chats (at DESC, chat DESC);
  CREATE INDEX IF NOT EXISTS own_chats_rev ON own_chats (rev);
  CREATE TABLE IF NOT EXISTS own_chat_spans (
    chat TEXT NOT NULL,
    from_seq INTEGER NOT NULL,
    from_count INTEGER NOT NULL,
    to_seq INTEGER NOT NULL,
    to_count INTEGER NOT NULL,
    PRIMARY KEY (chat, from_seq)
  );
  CREATE TABLE IF NOT EXISTS own_chat_passes (
    chat TEXT NOT NULL,
    device TEXT NOT NULL,
    other TEXT NOT NULL,
    sends INTEGER NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (chat, device)
  );
  CREATE TABLE IF NOT EXISTS own_chat_ends (
    chat TEXT NOT NULL,
    device TEXT NOT NULL,
    until INTEGER NOT NULL,
    times INTEGER NOT NULL DEFAULT 1,
    tries INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat, device)
  );
  CREATE TABLE IF NOT EXISTS own_chat_words (
    account TEXT PRIMARY KEY,
    contact TEXT,
    contact_at INTEGER NOT NULL DEFAULT 0,
    block TEXT,
    block_at INTEGER NOT NULL DEFAULT 0,
    muted INTEGER
  );
  CREATE TABLE IF NOT EXISTS own_chat_proofs (nonce BLOB PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS own_chat_asks (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS own_chat_alerts (id INTEGER PRIMARY KEY, sender TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS own_chat_alerts_of ON own_chat_alerts (sender, at);
  CREATE TABLE IF NOT EXISTS own_chat_left (chat TEXT PRIMARY KEY);
`;

/**
 * What a group's row has beside a direct chat's (rules 29, 50 and 53), and the places kept for groups being joined or made (rule 52). A group's row in `own_chats`
 * names the group itself as `other`: it has no other person, and the column stays unique. Made with the other tables, and beside them where those were made before
 * groups were.
 */
const GROUP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS own_groups (
    chat TEXT PRIMARY KEY,
    standing TEXT NOT NULL,
    invited_by TEXT,
    invite_at INTEGER,
    alerts TEXT NOT NULL DEFAULT 'all',
    fresh INTEGER NOT NULL DEFAULT 1,
    changed_at INTEGER NOT NULL DEFAULT 0,
    invite_n INTEGER,
    ended_here INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS own_group_places (chat TEXT PRIMARY KEY, until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS own_chat_revs (id INTEGER PRIMARY KEY CHECK (id = 1), high INTEGER NOT NULL);
`;

/** The group rows whose person is no longer in the group: their chat's object has nothing more to hear of them (rules 15, 17 and 26). */
const OUT_OF = "(SELECT chat FROM own_groups WHERE standing NOT IN ('invited', 'member'))";

/** Every row with what a group's has beside it. */
const ROWS = `SELECT own_chats.*, g.standing, g.invited_by, g.invite_at, g.alerts, g.fresh, g.invite_n, g.ended_here FROM own_chats LEFT JOIN own_groups g USING (chat)`;

/**
 * What a group's row has beside: where the person stands, the log number of their newest invite, who invited them and when, their alerts, whether the next bell is
 * their first since they joined, and whether this object ended the invite itself (`OPEN_INVITES`).
 */
export interface OwnGroup {
  readonly standing: GroupStanding;
  readonly invite: number | undefined;
  readonly by: string | undefined;
  readonly inviteAt: number | undefined;
  readonly alerts: ChatAlerts;
  readonly fresh: boolean;
  readonly endedHere: boolean;
}

/** What a word of a group's says beside where the person stands: the log number of their newest invite, and while invited, who invited them and when. */
export interface GroupWord {
  readonly invite?: number | undefined;
  readonly by?: string | undefined;
  readonly at?: number | undefined;
}

/** An open invite in the list, as `OPEN_INVITES` weighs it: who invited the person, when, and whether a join of it holds a place. */
export interface OpenInvite {
  readonly chat: string;
  readonly by: string | undefined;
  readonly at: number;
  readonly placed: boolean;
}

/** A chat's row as the object works with it. */
export interface OwnRow {
  readonly chat: string;
  readonly other: string;
  readonly rev: number;
  readonly seq: number;
  readonly at: number;
  readonly mine: boolean;
  /** The newest message of the other person's a bell told of. */
  readonly heard: number;
  readonly count: number;
  readonly read: Place;
  /** A device of the person's took it off the list (`hidden`). */
  readonly hidden: boolean;
  /** A device said that a removal doesn't hide it (the home spec, rule 79). */
  readonly kept: boolean;
  /** Set while the two aren't linked: where the chat was when it left the list, and the newest place the backend's "no contact" is known to be later than. */
  readonly away: Span | undefined;
  readonly gone: boolean;
  /** A group's, from 1.1. */
  readonly group: OwnGroup | undefined;
}

/** What a device, or the computer's Sylo, said of an account, and when. */
export interface OwnWord {
  readonly account: string;
  /** `again`: a removal or a block ended the link, and was taken back at that time. The two may have linked anew, and an answer from before doesn't know. */
  readonly contact: "removed" | "missing" | "again" | undefined;
  readonly contactAt: number;
  readonly block: "blocked" | "unblocked" | undefined;
  readonly blockAt: number;
  /** A mute set while the Sylo lives on the person's computer, which its next list of the muted doesn't have yet. */
  readonly muted: boolean | undefined;
}

export interface OwnPass {
  readonly chat: string;
  readonly device: string;
  readonly other: string;
  /** Until when it sends: 0 for one that only reads. */
  readonly sends: number;
  readonly until: number;
}

/** What a chat is still to be told: its account's line and pause, or that a device's passes there ended. */
export type OwnOwed =
  | { readonly what: "row"; readonly chat: string; readonly line: boolean; readonly pause: boolean; readonly tries: number }
  | { readonly what: "end"; readonly chat: string; readonly device: string; readonly times: number; readonly tries: number };

type Row = Record<string, SqlStorageValue>;

const optional = (value: SqlStorageValue | undefined): number | undefined => (value === null || value === undefined ? undefined : Number(value));

function placeOf(seq: SqlStorageValue | undefined, count: SqlStorageValue | undefined): Place {
  return { seq: Number(seq), count: Number(count) };
}

const STANDINGS: readonly string[] = ["invited", "member", "left", "removed", "declined", "ended"] as const satisfies readonly GroupStanding[];
const ALERTS: readonly string[] = chatAlerts;

function groupOf(row: Row): OwnGroup | undefined {
  if (!STANDINGS.includes(String(row.standing))) {
    return undefined;
  }
  return {
    standing: String(row.standing) as GroupStanding,
    by: row.invited_by === null || row.invited_by === undefined ? undefined : String(row.invited_by),
    inviteAt: optional(row.invite_at),
    alerts: (ALERTS.includes(String(row.alerts)) ? String(row.alerts) : "all") as ChatAlerts,
    fresh: row.fresh === 1,
    invite: optional(row.invite_n),
    endedHere: row.ended_here === 1,
  };
}

function rowOf(row: Row): OwnRow {
  return {
    chat: String(row.chat),
    other: String(row.other),
    rev: Number(row.rev),
    seq: Number(row.seq),
    at: Number(row.at),
    mine: row.mine === 1,
    heard: Number(row.heard),
    count: Number(row.count),
    read: placeOf(row.read, row.read_count),
    hidden: row.hidden === 1,
    kept: row.kept === 1,
    away: row.away_seq === null ? undefined : { from: placeOf(row.away_seq, row.away_count), to: placeOf(row.back_seq, row.back_count) },
    gone: row.gone === 1,
    group: groupOf(row),
  };
}

function wordOf(row: Row): OwnWord {
  const muted = optional(row.muted);
  return {
    account: String(row.account),
    contact: row.contact === "removed" || row.contact === "missing" || row.contact === "again" ? row.contact : undefined,
    contactAt: Number(row.contact_at),
    block: row.block === "blocked" || row.block === "unblocked" ? row.block : undefined,
    blockAt: Number(row.block_at),
    muted: muted === undefined ? undefined : muted === 1,
  };
}

function endOf(row: Row): Extract<OwnOwed, { readonly what: "end" }> {
  return { what: "end", chat: String(row.chat), device: String(row.device), times: Number(row.times), tries: Number(row.tries) };
}

/** The next `rev`: above every row's, and above every row's that was let go (`pruneGroups`), so no number is given twice. */
const LET_GO_REV = "COALESCE((SELECT high FROM own_chat_revs), 0)";
const NEXT_REV = `(SELECT max(COALESCE(MAX(rev), 0), ${LET_GO_REV}) + 1 FROM own_chats)`;
const CURSOR = /^(0|[1-9][0-9]{0,15})\.(d\.[A-Za-z0-9_-]{43}|g\.[A-Za-z0-9_-]{22})$/;

export class OwnChatStore {
  readonly #storage: DurableObjectStorage;
  #made: boolean;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    this.#made = this.#rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'own_chats'").length > 0;
    if (this.#made) {
      this.#addLater();
    }
  }

  /**
   * What was added to the tables after a list could first be made, added to a list made before it: the groups' tables up to the last one added (`own_chat_revs`),
   * and each column added to a table that was there already. Every later table or column goes here the same way, or a list made before it breaks on it.
   */
  #addLater(): void {
    if (this.#rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'own_chat_revs'").length === 0) {
      this.#storage.sql.exec(GROUP_SCHEMA);
    }
    for (const [table, column, type] of [
      ["own_groups", "invite_n", "INTEGER"],
      ["own_groups", "ended_here", "INTEGER NOT NULL DEFAULT 0"],
    ] as const) {
      if (this.#rows(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`, column).length === 0) {
        this.#storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    }
  }

  /** Whether the tables are here, so whether there is anything at all. */
  get made(): boolean {
    return this.#made;
  }

  make(): void {
    if (!this.#made) {
      this.#storage.sql.exec(SCHEMA + GROUP_SCHEMA);
      this.#made = true;
    }
  }

  step<T>(work: () => T): T {
    return this.#storage.transactionSync(work);
  }

  #rows(sql: string, ...values: SqlStorageValue[]): Row[] {
    return this.#storage.sql.exec(sql, ...values).toArray();
  }

  /** Runs one statement and says whether it changed anything. */
  #run(sql: string, ...values: SqlStorageValue[]): boolean {
    return this.#storage.sql.exec(sql, ...values).rowsWritten > 0;
  }

  // The keys beside the tables.

  get(key: "line" | "pause" | "self" | "want"): unknown {
    return this.#storage.kv.get(`${OWN_CHAT_KEY_PREFIX}${key}`);
  }

  put(key: "line" | "pause" | "self" | "want", value: unknown): void {
    this.#storage.kv.put(`${OWN_CHAT_KEY_PREFIX}${key}`, value);
  }

  drop(key: "want"): void {
    this.#storage.kv.delete(`${OWN_CHAT_KEY_PREFIX}${key}`);
  }

  // The rows.

  row(chat: string): OwnRow | undefined {
    const [row] = this.#made ? this.#rows(`${ROWS} WHERE chat = ?`, chat) : [];
    return row === undefined ? undefined : rowOf(row);
  }

  /** The person's chat with this account. */
  rowWith(other: string): OwnRow | undefined {
    const [row] = this.#made ? this.#rows(`${ROWS} WHERE other = ?`, other) : [];
    return row === undefined ? undefined : rowOf(row);
  }

  /** The chats in the list with any of these accounts. */
  shownWith(others: ReadonlySet<string>): OwnRow[] {
    const listed = `${ROWS} WHERE away_seq IS NULL AND other IN (SELECT value FROM json_each(?))`;
    return this.#made && others.size > 0 ? this.#rows(listed, JSON.stringify([...others])).map(rowOf) : [];
  }

  /** The rows that count toward rule 29's bound: those of groups the person is out of don't, and go by themselves (`pruneGroups`). */
  count(): number {
    return this.#made ? Number(this.#rows(`SELECT COUNT(*) AS n FROM own_chats WHERE chat NOT IN ${OUT_OF}`)[0]?.n) : 0;
  }

  /** A chat's row, made as its object first asks; `away` when the two aren't linked, so that it starts off the list. It was told of `line` and `pause` with the answer. */
  add(chat: string, other: string, made: { readonly at: number; readonly away: boolean; readonly line: number; readonly pause: number }): void {
    const away = made.away ? 0 : null;
    this.#run(
      `INSERT INTO own_chats (chat, other, rev, at, away_seq, away_count, back_seq, back_count, line, pause) VALUES (?1, ?2, ${NEXT_REV}, ?3, ?4, ?4, ?4, ?4, ?5, ?6)`,
      chat,
      other,
      made.at,
      away,
      made.line,
      made.pause,
    );
  }

  #change(chat: string, sets: string, ...values: SqlStorageValue[]): void {
    this.#run(`UPDATE own_chats SET rev = ${NEXT_REV}, ${sets} WHERE chat = ?`, ...values, chat);
  }

  /** The other person's newest message, as a bell tells it. */
  heard(chat: string, { seq, at, count }: { readonly seq: number; readonly at: number; readonly count: number }): void {
    this.#change(
      chat,
      "heard = ?1, count = max(count, ?2), at = CASE WHEN ?1 > seq THEN ?3 ELSE at END, mine = CASE WHEN ?1 > seq THEN 0 ELSE mine END, seq = max(seq, ?1)",
      seq,
      count,
      at,
    );
  }

  /** The person's own newest message, from one of their devices. */
  sent(chat: string, seq: number, at: number): void {
    this.#change(chat, "seq = ?, at = ?, mine = 1", seq, at);
  }

  /** Moves the read mark up. */
  read(chat: string, { seq, count }: Place): void {
    this.#change(chat, "read = ?, read_count = max(read_count, ?)", seq, count);
  }

  setHidden(chat: string, hidden: boolean): void {
    this.#change(chat, "hidden = ?", hidden ? 1 : 0);
  }

  setKept(chat: string, kept: boolean): void {
    this.#run("UPDATE own_chats SET kept = ? WHERE chat = ?", kept ? 1 : 0, chat);
  }

  setGone(chat: string): void {
    this.#change(chat, "gone = 1");
  }

  /** The row shows what isn't kept in it: the other person's mute. */
  touch(chat: string): void {
    this.#change(chat, "gone = gone");
  }

  /** The chat leaves the list, where it is now (rule 25). */
  leave(chat: string): void {
    this.#change(chat, "away_seq = seq, away_count = count, back_seq = seq, back_count = count");
  }

  /** Everything heard up to `place` came before an answer that names no contact. */
  stillAway(chat: string, place: Place): void {
    this.#run(
      "UPDATE own_chats SET back_seq = max(back_seq, ?), back_count = max(back_count, ?) WHERE chat = ? AND away_seq NOT NULL",
      place.seq,
      place.count,
      chat,
    );
  }

  /** The chat is in the list again, and keeps the span of what came meanwhile. */
  comeBack(chat: string): void {
    this.#run(
      `INSERT OR IGNORE INTO own_chat_spans (chat, from_seq, from_count, to_seq, to_count)
        SELECT chat, away_seq, away_count, back_seq, back_count FROM own_chats WHERE chat = ? AND back_seq > away_seq`,
      chat,
    );
    this.#change(chat, "away_seq = NULL, away_count = NULL, back_seq = NULL, back_count = NULL");
  }

  away(): OwnRow[] {
    return this.#rows(`${ROWS} WHERE away_seq NOT NULL`).map(rowOf);
  }

  spans(chat: string): Span[] {
    const spans = this.#rows("SELECT from_seq, from_count, to_seq, to_count FROM own_chat_spans WHERE chat = ? ORDER BY from_seq", chat);
    return spans.map((row) => ({ from: placeOf(row.from_seq, row.from_count), to: placeOf(row.to_seq, row.to_count) }));
  }

  /** The row as a device reads it. While it is off the list, all that came since counts as not linked: which part of it did is known when it comes back. */
  listed(row: OwnRow, muted: boolean): ChatListRow {
    const spans = [...this.spans(row.chat), ...(row.away === undefined ? [] : [{ from: row.away.from, to: { seq: row.seq, count: row.count } }])];
    return {
      chat: row.chat,
      with: row.other,
      newest: row.seq === 0 ? null : { seq: row.seq, at: row.at, mine: row.mine },
      read: row.read.seq,
      unread: unreadOf(row.count, row.read.count, spans),
      muted,
      hidden: row.hidden || row.away !== undefined,
      gone: row.gone,
      spans: spans.filter(({ from, to }) => to.seq > from.seq).map(({ from, to }) => [from.seq, to.seq] as const),
      rev: row.rev,
    };
  }

  /** A group's row as a device that knows groups reads it (rule 53). */
  listedGroup(row: OwnRow, group: OwnGroup): ChatGroupListRow {
    return {
      chat: row.chat,
      kind: "group",
      newest: row.seq === 0 ? null : { seq: row.seq, at: row.at, mine: row.mine },
      read: row.read.seq,
      unread: groupUnread(row.heard, row.read.seq),
      hidden: row.hidden,
      state: group.standing,
      ...(group.standing === "invited" && group.by !== undefined ? { by: group.by } : {}),
      alerts: group.alerts,
      rev: row.rev,
    };
  }

  /** A page of the rows, newest first, after the one a cursor names, the groups' among them or not; undefined for a cursor of another form. */
  page(after: string | undefined, limit: number, groups: boolean): { readonly rows: readonly OwnRow[]; readonly next: string | undefined } | undefined {
    const [, at, chat] = after === undefined ? [] : (after.match(CURSOR) ?? []);
    if (after !== undefined && (at === undefined || chat === undefined)) {
      return undefined;
    }
    if (!this.#made) {
      return { rows: [], next: undefined };
    }
    const from = at === undefined || chat === undefined ? [] : [Number(at), chat];
    const where = [...(from.length === 0 ? [] : ["(at, chat) < (?, ?)"]), ...(groups ? [] : ["other <> chat"])];
    const sql = `${ROWS}${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ORDER BY at DESC, chat DESC LIMIT ?`;
    const rows = this.#rows(sql, ...from, limit + 1).map(rowOf);
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return { rows: rows.slice(0, limit), next: last === undefined ? undefined : `${last.at}.${last.chat}` };
  }

  // A group's row, and the places kept for groups (rules 29, 50, 52 and 53).

  /**
   * A group's row, made where the person stands now: told of the line and the pause once at once, since the group's object asked before the row was made, and a
   * lock-out may have come between.
   */
  addGroup(chat: string, standing: GroupStanding, word: GroupWord, now: number): void {
    this.#run(`INSERT INTO own_chats (chat, other, rev, at, line, pause) VALUES (?1, ?1, ${NEXT_REV}, ?2, 0, 0)`, chat, now);
    this.#run(
      "INSERT INTO own_groups (chat, standing, invited_by, invite_at, invite_n, changed_at) VALUES (?, ?, ?, ?, ?, ?)",
      chat,
      standing,
      word.by ?? null,
      word.at ?? null,
      word.invite ?? null,
      now,
    );
  }

  /**
   * Where the person stands now, by a word of the invite numbered `invite`, and while invited who invited them and when. A member who wasn't one before counts
   * their next bell as their first. A word of the group's own takes the place of an end this object set.
   */
  setStanding(chat: string, standing: GroupStanding, word: GroupWord, now: number): void {
    this.#run(
      `UPDATE own_groups SET fresh = CASE WHEN ?1 = 'member' AND standing <> 'member' THEN 1 ELSE fresh END,
        changed_at = CASE WHEN standing <> ?1 THEN ?4 ELSE changed_at END, standing = ?1, ended_here = 0,
        invited_by = COALESCE(?2, invited_by), invite_at = COALESCE(?3, invite_at), invite_n = COALESCE(?6, invite_n) WHERE chat = ?5`,
      standing,
      word.by ?? null,
      word.at ?? null,
      now,
      chat,
      word.invite ?? null,
    );
    this.touch(chat);
  }

  /** The invite counts as ended here, past `OPEN_INVITES`, until a word of the group's says otherwise; its place goes with it. */
  endHere(chat: string, now: number): void {
    this.#run("UPDATE own_groups SET standing = 'ended', ended_here = 1, changed_at = ? WHERE chat = ?", now, chat);
    this.dropPlace(chat);
    this.touch(chat);
  }

  /** The open invites in the list. */
  openInvites(now: number): OpenInvite[] {
    return this.#rows(
      `SELECT chat, invited_by, invite_at, EXISTS (SELECT 1 FROM own_group_places p WHERE p.chat = own_groups.chat AND p.until > ?) AS placed
        FROM own_groups WHERE standing = 'invited'`,
      now,
    ).map((row) => ({
      chat: String(row.chat),
      by: row.invited_by === null ? undefined : String(row.invited_by),
      at: Number(row.invite_at ?? 0),
      placed: row.placed === 1,
    }));
  }

  /**
   * Lets go of the rows of groups the person was out of since `before` or earlier, but `keep`'s, which a word is about to change, and what was kept beside them. The
   * highest `rev` among them is kept, so none is given again.
   */
  pruneGroups(before: number, keep: string): void {
    const old = `(SELECT chat FROM own_groups WHERE standing NOT IN ('invited', 'member') AND changed_at <= ?1 AND chat <> ?2)`;
    this.#run(
      `INSERT INTO own_chat_revs (id, high) SELECT 1, MAX(rev) FROM own_chats WHERE chat IN ${old} HAVING MAX(rev) IS NOT NULL
        ON CONFLICT DO UPDATE SET high = max(high, excluded.high)`,
      before,
      keep,
    );
    this.#run(`DELETE FROM own_chats WHERE chat IN ${old}`, before, keep);
    this.#run(`DELETE FROM own_chat_spans WHERE chat IN ${old}`, before, keep);
    this.#run("DELETE FROM own_groups WHERE standing NOT IN ('invited', 'member') AND changed_at <= ?1 AND chat <> ?2", before, keep);
  }

  setAlerts(chat: string, alerts: ChatAlerts): void {
    this.#run("UPDATE own_groups SET alerts = ? WHERE chat = ?", alerts, chat);
    this.touch(chat);
  }

  /** A group's first bell since its person joined was heard: what came before it counts as read. */
  heardFirst(chat: string): void {
    this.#run("UPDATE own_groups SET fresh = 0 WHERE chat = ?", chat);
  }

  /**
   * Keeps a place for a group being joined or made, until `until`, unless the person is in `most` groups already: those they are a member of, and the places kept
   * that haven't ended (rule 52). `had` for a group they are a member of or had a place for, whose place now stands until `until` at least.
   */
  keepPlace(chat: string, until: number, now: number, most: number): "kept" | "had" | "full" {
    this.#run("DELETE FROM own_group_places WHERE until <= ?", now);
    if (this.#rows("SELECT 1 FROM own_groups WHERE chat = ? AND standing = 'member'", chat).length > 0) {
      return "had";
    }
    if (this.#run("UPDATE own_group_places SET until = max(until, ?) WHERE chat = ?", until, chat)) {
      return "had";
    }
    const [counted] = this.#rows(
      `SELECT (SELECT COUNT(*) FROM own_groups WHERE standing = 'member')
        + (SELECT COUNT(*) FROM own_group_places WHERE chat NOT IN (SELECT chat FROM own_groups WHERE standing = 'member')) AS n`,
    );
    if (Number(counted?.n) >= most) {
      return "full";
    }
    this.#run("INSERT INTO own_group_places (chat, until) VALUES (?, ?)", chat, until);
    return "kept";
  }

  /** Lets a kept place go. */
  dropPlace(chat: string): void {
    if (this.#made) {
      this.#run("DELETE FROM own_group_places WHERE chat = ?", chat);
    }
  }

  // What was said of an account.

  word(account: string): OwnWord | undefined {
    const [row] = this.#made ? this.#rows("SELECT * FROM own_chat_words WHERE account = ?", account) : [];
    return row === undefined ? undefined : wordOf(row);
  }

  words(): OwnWord[] {
    return this.#rows("SELECT * FROM own_chat_words").map(wordOf);
  }

  sayContact(account: string, contact: OwnWord["contact"], at: number): void {
    this.#run(
      "INSERT INTO own_chat_words (account, contact, contact_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET contact = excluded.contact, contact_at = excluded.contact_at",
      account,
      contact ?? null,
      at,
    );
    this.#sweepWords();
  }

  sayBlock(account: string, block: OwnWord["block"], at: number): void {
    this.#run(
      "INSERT INTO own_chat_words (account, block, block_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET block = excluded.block, block_at = excluded.block_at",
      account,
      block ?? null,
      at,
    );
    this.#sweepWords();
  }

  sayMuted(account: string, muted: boolean | undefined): void {
    const value = muted === undefined ? null : Number(muted);
    this.#run("INSERT INTO own_chat_words (account, muted) VALUES (?, ?) ON CONFLICT DO UPDATE SET muted = excluded.muted", account, value);
    this.#sweepWords();
  }

  #sweepWords(): void {
    this.#run("DELETE FROM own_chat_words WHERE contact IS NULL AND block IS NULL AND muted IS NULL");
  }

  // The passes, and their ends.

  /** A proof's nonce, kept `ms` so that it passes once: false for one that was here. */
  proofUsed(nonce: Uint8Array, now: number, ms: number): boolean {
    this.#run("DELETE FROM own_chat_proofs WHERE at < ?", now - ms);
    return !this.#run("INSERT OR IGNORE INTO own_chat_proofs (nonce, at) VALUES (?, ?)", nonce.slice().buffer, now);
  }

  /** Counts an ask for a pass, unless there were `most` in the hour: then it says in how many milliseconds the oldest is an hour old. */
  asked(now: number, most: number, hour: number): number | undefined {
    this.#run("DELETE FROM own_chat_asks WHERE at <= ? OR at > ?", now - hour, now);
    const [kept] = this.#rows("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM own_chat_asks");
    if (Number(kept?.n) >= most) {
      return Number(kept?.oldest) + hour - now;
    }
    this.#run("INSERT INTO own_chat_asks (at) VALUES (?)", now);
    return undefined;
  }

  /** Keeps that a device is given a pass here, until when, and whether it sends. */
  givePass(pass: Omit<OwnPass, "sends">, kind: PassKind, now: number): void {
    this.#run("DELETE FROM own_chat_passes WHERE until <= ?", now);
    this.#run(
      `INSERT INTO own_chat_passes (chat, device, other, sends, until) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET sends = max(sends, excluded.sends), until = max(until, excluded.until)`,
      pass.chat,
      pass.device,
      pass.other,
      kind === "send" ? pass.until : 0,
      pass.until,
    );
  }

  passes(now: number): OwnPass[] {
    const passes = this.#made ? this.#rows("SELECT * FROM own_chat_passes WHERE until > ?", now) : [];
    return passes.map((row) => ({
      chat: String(row.chat),
      device: String(row.device),
      other: String(row.other),
      sends: Number(row.sends),
      until: Number(row.until),
    }));
  }

  /** Whether the device still has a pass here that wasn't ended, one that sends when `kind` says so. */
  holdsPass(chat: string, device: string, kind: PassKind, now: number): boolean {
    const column = kind === "send" ? "sends" : "until";
    return this.#rows(`SELECT 1 FROM own_chat_passes WHERE chat = ? AND device = ? AND ${column} > ?`, chat, device, now).length > 0;
  }

  /** Ends the device's passes in a chat: the chat is still to be told, until it answered or the last of them has ended by itself (rule 8). */
  endPasses(chat: string, device: string, until: number): void {
    this.#run("DELETE FROM own_chat_passes WHERE chat = ? AND device = ?", chat, device);
    this.#run(
      "INSERT INTO own_chat_ends (chat, device, until) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET until = max(until, excluded.until), times = times + 1, tries = 0, due = 0",
      chat,
      device,
      until,
    );
  }

  owesEnd(chat: string, device: string): OwnOwed | undefined {
    const [row] = !this.#made ? [] : this.#rows("SELECT * FROM own_chat_ends WHERE chat = ? AND device = ?", chat, device);
    return row === undefined ? undefined : endOf(row);
  }

  // What is still to be told.

  /** What is due to be told now, `most` of it: `line` and `pause` are the versions a row should have been told of. */
  owed(now: number, line: number, pause: number, most: number): OwnOwed[] {
    if (!this.#made) {
      return [];
    }
    this.#run("DELETE FROM own_chat_ends WHERE until <= ?", now);
    const ends = this.#rows("SELECT * FROM own_chat_ends WHERE due <= ? LIMIT ?", now, most).map(endOf);
    const rows = this.#rows(
      `SELECT chat, tries, line < ?1 AS line, pause < ?2 AS pause FROM own_chats WHERE (line < ?1 OR pause < ?2) AND due <= ?3 AND chat NOT IN ${OUT_OF} LIMIT ?4`,
      line,
      pause,
      now,
      most - ends.length,
    ).map((row): OwnOwed => ({ what: "row", chat: String(row.chat), line: row.line === 1, pause: row.pause === 1, tries: Number(row.tries) }));
    return [...ends, ...rows];
  }

  /** When the next of it is due. */
  nextOwed(line: number, pause: number): number | undefined {
    if (!this.#made) {
      return undefined;
    }
    const [next] = this.#rows(
      `SELECT MIN(due) AS due FROM (SELECT due FROM own_chat_ends UNION ALL SELECT due FROM own_chats WHERE (line < ? OR pause < ?) AND chat NOT IN ${OUT_OF})`,
      line,
      pause,
    );
    return optional(next?.due);
  }

  /** The chat answered: it was told up to these versions, whatever changed since. */
  told(chat: string, versions: { readonly line?: number; readonly pause?: number }): void {
    this.#run(
      "UPDATE own_chats SET line = max(line, ?), pause = max(pause, ?), tries = 0, due = 0 WHERE chat = ?",
      versions.line ?? 0,
      versions.pause ?? 0,
      chat,
    );
  }

  /** The chat ended them, unless more ended since it was told: a pass may have reached it after that word. */
  toldEnd({ chat, device, times }: Extract<OwnOwed, { readonly what: "end" }>): void {
    this.#run("DELETE FROM own_chat_ends WHERE chat = ? AND device = ? AND times = ?", chat, device, times);
  }

  /** The chat didn't answer, and is told again at `due`. */
  tried(owed: OwnOwed, due: number): void {
    if (owed.what === "row") {
      this.#run("UPDATE own_chats SET tries = ?, due = ? WHERE chat = ?", owed.tries + 1, due, owed.chat);
    } else {
      this.#run("UPDATE own_chat_ends SET tries = ?, due = ? WHERE chat = ? AND device = ?", owed.tries + 1, due, owed.chat, owed.device);
    }
  }

  /** Something new is to be told to every chat, so none waits out the gap of what came before. */
  tellAgain(): void {
    this.#run("UPDATE own_chats SET tries = 0, due = 0 WHERE tries > 0");
  }

  /**
   * Chats the account is in that weren't told yet that it is gone (rule 26), `most` of them: those in the list, but groups it is no longer in, and those a pass was
   * only just placed in.
   */
  untoldGone(most: number): string[] {
    const chats = this.#rows(
      `SELECT chat FROM (SELECT chat FROM own_chats WHERE chat NOT IN ${OUT_OF} UNION SELECT chat FROM own_chat_passes UNION SELECT chat FROM own_chat_ends)
        WHERE chat NOT IN (SELECT chat FROM own_chat_left) LIMIT ?`,
      most,
    );
    return chats.map((row) => String(row.chat));
  }

  toldGone(chat: string): void {
    this.#run("INSERT OR IGNORE INTO own_chat_left (chat) VALUES (?)", chat);
  }

  /** Counts an alert of a sender's, unless they had `most` in the hour (rule 32). */
  alerts(sender: string, now: number, most: number, hour: number): boolean {
    this.#run("DELETE FROM own_chat_alerts WHERE at <= ? OR at > ?", now - hour, now);
    if (Number(this.#rows("SELECT COUNT(*) AS n FROM own_chat_alerts WHERE sender = ?", sender)[0]?.n) >= most) {
      return false;
    }
    return this.#run("INSERT INTO own_chat_alerts (sender, at) VALUES (?, ?)", sender, now);
  }
}

/**
 * The list of chats and what is still to be told of it, read before a dev user's reset empties the storage: what is given puts it back. The chats' objects and the
 * other people know nothing of a reset, and a lock-out after it still has to reach every chat (rules 15 and 29).
 */
export function ownChatsAcrossReset(storage: DurableObjectStorage): () => void {
  const named = JSON.stringify(OWN_CHAT_TABLES);
  const made = storage.sql
    .exec("SELECT tbl_name, sql FROM sqlite_master WHERE sql NOT NULL AND tbl_name IN (SELECT value FROM json_each(?)) ORDER BY type DESC", named)
    .toArray();
  // (a list made before groups were has no tables of theirs)
  const present = new Set(made.map((row) => String(row.tbl_name)));
  const tables = OWN_CHAT_TABLES.map((name) => ({ name, rows: present.has(name) ? [...storage.sql.exec(`SELECT * FROM ${name}`).raw()] : [] }));
  const keys = [...storage.kv.list({ prefix: OWN_CHAT_KEY_PREFIX })];
  return () =>
    storage.transactionSync(() => {
      for (const { sql } of made) {
        storage.sql.exec(String(sql));
      }
      for (const { name, rows } of tables) {
        for (const row of rows) {
          storage.sql.exec(`INSERT INTO ${name} VALUES (${row.map(() => "?").join(", ")})`, ...row);
        }
      }
      for (const [key, value] of keys) {
        storage.kv.put(key, value);
      }
    });
}
