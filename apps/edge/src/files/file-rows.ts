// Your Sylo's working copy of the person's Files (client protocol, rules 771 to 773), in its own storage: each file's record envelope, sealed
// under `files` as the backend holds it, so the list opens here without a read of the backend; and the staging area, where a file saved before
// a `files` key arrived waits, its record, pieces and words sealed to the scope's public key alone (backend API spec, rule 34).
//
// In the clear beside a file: its id, when it was kept, its size and where it stands; never a name, a folder, a type or a word. Its class (a picture or
// other), the task that kept it, the app whose task that was and the bytes its blobs hold at the backend are the object's own words for the Drive's
// breakdown, in the same row, and never leave this storage.
import { type CatalogChange, DocsBackend, DocTotals, WaitingTotals } from "./doc-totals.ts";
import { DriveRows } from "./drive-rows.ts";
import type { MediaClass } from "./drive-usage.ts";

/** The tables this store writes, for the checks that read all of the object's storage. */
export const FILE_TABLES = ["files", "file_waiting", "file_orphans", "artifact_thumbs", "file_attached", "file_pinned", "folders", "folder_ops"] as const;

export const FILE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    version INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('stored', 'waiting')),
    synced INTEGER NOT NULL CHECK (synced IN (0, 1)),
    authed INTEGER NOT NULL CHECK (authed IN (0, 1)),
    sealed BLOB NOT NULL,
    work TEXT,
    class TEXT CHECK (class IN ('files', 'photos')),
    run TEXT,
    app TEXT,
    held INTEGER CHECK (held >= 0),
    from_app TEXT,
    trashed INTEGER,
    beside BLOB
  );
  CREATE INDEX IF NOT EXISTS files_by_time ON files (at, id);
  CREATE INDEX IF NOT EXISTS files_by_work ON files (work) WHERE work IS NOT NULL;
  CREATE TABLE IF NOT EXISTS file_waiting (
    id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    blob TEXT NOT NULL,
    authed INTEGER NOT NULL CHECK (authed IN (0, 1)),
    sealed BLOB NOT NULL,
    PRIMARY KEY (id, idx)
  );
  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    version INTEGER NOT NULL,
    synced INTEGER NOT NULL CHECK (synced IN (0, 1)),
    sealed BLOB NOT NULL,
    trashed INTEGER
  );
  CREATE TABLE IF NOT EXISTS folder_ops (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    item TEXT NOT NULL UNIQUE,
    expand INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS file_orphans (
    blob TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
    scope TEXT NOT NULL DEFAULT 'files' CHECK (scope IN ('files', 'core'))
  );
  CREATE TABLE IF NOT EXISTS file_attached (
    att TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    file TEXT,
    released INTEGER NOT NULL DEFAULT 0 CHECK (released IN (0, 1)),
    message TEXT
  );
  CREATE INDEX IF NOT EXISTS file_attached_by_thread ON file_attached (thread);
  CREATE INDEX IF NOT EXISTS file_attached_by_file ON file_attached (file) WHERE file IS NOT NULL;
  CREATE TABLE IF NOT EXISTS file_pinned (
    file TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS artifact_thumbs (
    id TEXT PRIMARY KEY,
    made_of TEXT NOT NULL,
    r INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'text')),
    bytes INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    blob TEXT,
    blob_ok INTEGER NOT NULL DEFAULT 0 CHECK (blob_ok IN (0, 1))
  );
`;

/**
 * Trash (change `drive_trash`): the time an item was moved to Trash (ms), on a trash root only, in the clear beside the row so the 30-day sweep needs no key; and the journal's flag
 * for a folder whose subtree is not yet known (a sweep has no key to read the tree). A time and a flag, never a name, a parent or a folder. The indexes are made here, after the
 * columns exist on an object made before them.
 */
export function addTrashColumns(sql: SqlStorage): void {
  const has = (table: string, column: string): boolean =>
    sql
      .exec(`PRAGMA table_info(${table})`)
      .toArray()
      .some((each) => each.name === column);
  for (const table of ["files", "folders"]) {
    if (!has(table, "trashed")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN trashed INTEGER`);
    }
    sql.exec(`CREATE INDEX IF NOT EXISTS ${table}_by_trash ON ${table} (trashed) WHERE trashed IS NOT NULL`);
  }
  if (!has("folder_ops", "expand")) {
    sql.exec("ALTER TABLE folder_ops ADD COLUMN expand INTEGER NOT NULL DEFAULT 0");
  }
}

/**
 * What another desk keeps of a file in Locked (a song's track), sealed under the item's own key: in the file's row and not in its record, so an edge that does not know it reads
 * the record as it always did, and whatever deletes the row deletes this with it.
 */
export function addBeside(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(files)")
      .toArray()
      .some((column) => column.name === "beside")
  ) {
    sql.exec("ALTER TABLE files ADD COLUMN beside BLOB");
  }
}

/** A Sylo made before notes named their message has no column for it: it gets one, empty, once. A message is an id: no content. */
export function addAttachedMessage(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(file_attached)")
      .toArray()
      .some((column) => column.name === "message")
  ) {
    sql.exec("ALTER TABLE file_attached ADD COLUMN message TEXT");
  }
}

/**
 * Whether a note belongs to another message than `message`: the message it names is another, or it names none (made before messages were named) and has been
 * released, so its message is gone and its file is not lent to this one. A note made before messages were named whose message is there is taken over.
 */
function namesAnother(noted: Row, message: string | undefined): boolean {
  if (message === undefined) {
    return false;
  }
  return noted.message === null ? noted.released === 1 : text(noted.message) !== message;
}

/** The key under which a note retired by another message's keeps its file to be let go, which no attachment id (letters, digits, `_` and `-`) can be. */
const RETIRED = "#retired#";

/** The kv key that says the one-time sweep of the files kept before notes were made has been done. */
const LEGACY_SWEPT_KEY = "libraryLegacySwept";
const LEGACY_BLOCKED_KEY = "libraryLegacyBlocked";
const PATHS_FOLDED_KEY = "driveFoldersFolded";

/** How long a blob noted before its upload counts as pending: a save in progress, whose blobs a settle must not delete. */
export const PENDING_BLOB_MS = 600_000;

/** The index of a waiting file's words among its waiting blobs; its pieces are 0 on. */
export const WORDS_INDEX = -1;

/** A file's row: `stored` once the backend holds its blobs and record, `waiting` while they wait here for a key. */
export interface FileRow {
  readonly id: string;
  readonly at: number;
  readonly bytes: number;
  readonly version: number;
  readonly state: "stored" | "waiting";
  /** Whether the backend took this version of the record. */
  readonly synced: boolean;
  /** Whether `sealed` is authenticated under `files`, which a waiting record is once a key came. */
  readonly authed: boolean;
  readonly sealed: Uint8Array;
  /** The key of the turn or task that kept it, while that work lasts: what its caps and its reach are counted from, so they outlive this object's memory. */
  readonly work: string | undefined;
  /** The Hub app whose task or folder the Drive counts the row as (`files.app`): in the clear beside the row, as an id and nothing else. */
  readonly app: string | undefined;
  /** The Hub app a file the person saved came from (`files.from_app`): set by Save its files to Drive and Save a copy to Drive, else none. */
  readonly fromApp: string | undefined;
  /** When it was moved to Trash (ms), on a trash root only. */
  readonly trashed: number | undefined;
}

/** A waiting file's blob: a piece of its bytes (`idx` 0 on) or its words (`WORDS_INDEX`), with the id it will be stored under. */
export interface WaitingBlob {
  readonly idx: number;
  readonly blob: string;
  readonly authed: boolean;
  readonly sealed: Uint8Array;
}

/**
 * What the Library keeps of one attachment sent in a message: the thread it was sent in (`""` for the main chat), the message it was sent in (a send's
 * `clientMessageId`; none for a note made before they were named), the file it was kept as once it is, and whether its message is gone.
 */
export interface AttachedRow {
  readonly att: string;
  readonly thread: string;
  readonly message: string | undefined;
  readonly file: string | undefined;
  readonly released: boolean;
}

const ATTACHED_COLUMNS = "att, thread, message, file, released";

type Row = Record<string, SqlStorageValue>;

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

function bytesOf(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

function int(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function attachedRowOf(row: Row): AttachedRow {
  return {
    att: text(row.att),
    thread: text(row.thread),
    message: row.message === null || row.message === undefined ? undefined : text(row.message),
    file: row.file === null || row.file === undefined ? undefined : text(row.file),
    released: int(row.released) === 1,
  };
}

function rowOf(row: Row): FileRow {
  return {
    id: text(row.id),
    at: int(row.at),
    bytes: int(row.bytes),
    version: int(row.version),
    state: text(row.state) === "waiting" ? "waiting" : "stored",
    synced: int(row.synced) === 1,
    authed: int(row.authed) === 1,
    sealed: bytesOf(row.sealed),
    work: row.work === null || row.work === undefined ? undefined : text(row.work),
    app: row.app === null || row.app === undefined ? undefined : text(row.app),
    fromApp: row.from_app === null || row.from_app === undefined ? undefined : text(row.from_app),
    trashed: row.trashed === null || row.trashed === undefined ? undefined : int(row.trashed),
  };
}

/** A folder's row: its record's envelope, as the backend holds it; never a name, a parent or a count in the clear. */
export interface FolderRow {
  readonly id: string;
  readonly at: number;
  readonly version: number;
  readonly synced: boolean;
  readonly sealed: Uint8Array;
  /** When it was moved to Trash (ms), on a trash root only. */
  readonly trashed: number | undefined;
}

function folderRowOf(row: Row): FolderRow {
  return {
    id: text(row.id),
    at: int(row.at),
    version: int(row.version),
    synced: int(row.synced) === 1,
    sealed: bytesOf(row.sealed),
    trashed: row.trashed === null || row.trashed === undefined ? undefined : int(row.trashed),
  };
}

/** What a list needs of a file's row to tell whether it has changed since it was last opened, without reading its sealed record. */
export interface FileHead {
  readonly id: string;
  readonly version: number;
  readonly state: "stored" | "waiting";
  readonly authed: boolean;
  readonly work: string | undefined;
  /** The clear mark of Trash, which the tree checks against the opened record. */
  readonly trashed: number | undefined;
  /** The last 16 bytes of the sealed record (its tag): differs whenever the record is written again, even at the same version. */
  readonly stamp: string;
}

type NewRow = {
  readonly id: string;
  readonly at: number;
  readonly bytes: number;
  readonly sealed: Uint8Array;
  readonly work: string;
  /** What the file's media makes it, for the Drive's bar. */
  readonly class: MediaClass;
  /** The Hub app whose task kept the file, whose it then is in the Drive's bar; none for the person's own and your Sylo's. */
  readonly app?: string;
};

export class FileRows {
  readonly #storage: DurableObjectStorage;
  readonly #sql: SqlStorage;
  readonly #docs: DocTotals;
  readonly #held: DocsBackend;
  readonly #waiting: WaitingTotals;
  /** What the Drive's breakdown reads: the apps' items and the sums over the rows of files and documents. */
  readonly drive: DriveRows;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    this.#sql = storage.sql;
    this.#docs = new DocTotals(storage);
    this.#held = new DocsBackend(storage);
    this.#waiting = new WaitingTotals(storage);
    // An object kept before the totals were counts them once, here; one that has them reads each in a row.
    this.#docs.read();
    this.#held.read();
    this.#waiting.read();
    this.drive = new DriveRows(storage);
  }

  /** Every file, newest first. */
  all(): FileRow[] {
    return this.#sql
      .exec("SELECT * FROM files ORDER BY at DESC, id DESC")
      .toArray()
      .map((row) => rowOf(row as Row));
  }

  /** Up to `limit` files after `after` (the row a page ended on) in the list's order, newest first. */
  page(after: Pick<FileRow, "at" | "id"> | undefined, limit: number): FileRow[] {
    const cursor = after === undefined ? "" : "WHERE at < ? OR (at = ? AND id < ?)";
    const args = after === undefined ? [] : [after.at, after.at, after.id];
    return this.#sql
      .exec(`SELECT * FROM files ${cursor} ORDER BY at DESC, id DESC LIMIT ?`, ...args, limit)
      .toArray()
      .map((row) => rowOf(row as Row));
  }

  /** Every file a work kept, newest first. */
  ownedBy(work: string): FileRow[] {
    return this.#sql
      .exec("SELECT * FROM files WHERE work = ? ORDER BY at DESC, id DESC", work)
      .toArray()
      .map((row) => rowOf(row as Row));
  }

  /** What a work has kept so far: its files and their bytes, which its caps are checked against (client protocol, rule 774). */
  keptBy(work: string): { readonly count: number; readonly bytes: number } {
    const row = this.#sql.exec("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b FROM files WHERE work = ?", work).one() as Row;
    return { count: int(row.n), bytes: int(row.b) };
  }

  /** A work ended: its files stay, owned by no work. */
  workEnded(work: string): void {
    this.#sql.exec("UPDATE files SET work = NULL WHERE work = ?", work);
  }

  /**
   * Hands an app's own files to the person: every row of `work` (the app's folder) loses its work, its app and its task, and is marked as from `app`. One
   * statement, so no row is half moved; no bytes are read or copied. Answers the rows it moved, newest first.
   */
  keptFrom(work: string, app: string): FileRow[] {
    return this.#storage.transactionSync(() => {
      const moved = this.ownedBy(work);
      this.#sql.exec("UPDATE files SET work = NULL, app = NULL, run = NULL, from_app = ? WHERE work = ?", app, work);
      return moved.map((row) => this.get(row.id)).filter((row) => row !== undefined);
    });
  }

  /** Makes a file the person's own copy from `app`: no work, no task, and marked as from `app`. */
  markFrom(id: string, app: string): void {
    this.#sql.exec("UPDATE files SET from_app = ?, work = NULL, run = NULL, app = NULL WHERE id = ?", app, id);
  }

  /** The Hub apps that own files of their own now, by id: the work column's `app:` keys, which only the desk's app binding writes. */
  appOwners(): string[] {
    return this.#sql
      .exec("SELECT DISTINCT work FROM files WHERE work LIKE 'app:%'")
      .toArray()
      .map((row) => text((row as Row).work).slice("app:".length));
  }

  /** Every file's id, version and standing, without its sealed record: what the tree is built from, opening only the records that changed. */
  heads(): FileHead[] {
    return this.#sql
      .exec("SELECT id, version, state, authed, work, trashed, hex(substr(sealed, -16)) AS stamp FROM files")
      .toArray()
      .map((row) => ({
        id: text(row.id),
        version: int(row.version),
        state: text(row.state) === "waiting" ? ("waiting" as const) : ("stored" as const),
        authed: int(row.authed) === 1,
        work: row.work === null || row.work === undefined ? undefined : text(row.work),
        trashed: row.trashed === null || row.trashed === undefined ? undefined : int(row.trashed),
        stamp: text(row.stamp),
      }));
  }

  // --- Folders (change `drive_folders`) ---

  /** Every folder row, oldest first. */
  folders(): FolderRow[] {
    return this.#sql
      .exec("SELECT * FROM folders ORDER BY at, id")
      .toArray()
      .map((row) => folderRowOf(row as Row));
  }

  folder(id: string): FolderRow | undefined {
    const row = this.#sql.exec("SELECT * FROM folders WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : folderRowOf(row as Row);
  }

  /** Keeps a new folder's record, not yet taken by the backend. */
  putFolder(id: string, at: number, sealed: Uint8Array): void {
    this.#sql.exec("INSERT INTO folders (id, at, version, synced, sealed) VALUES (?, ?, 1, 0, ?)", id, at, buffer(sealed));
  }

  /** A version of a folder's record the backend hasn't taken: the same version again while it hasn't. */
  reviseFolder(id: string, version: number, sealed: Uint8Array): void {
    this.#sql.exec("UPDATE folders SET version = ?, synced = 0, sealed = ? WHERE id = ?", version, buffer(sealed), id);
  }

  folderSynced(id: string, version: number): void {
    this.#sql.exec("UPDATE folders SET synced = 1 WHERE id = ? AND version = ?", id, version);
  }

  unsyncedFolders(): FolderRow[] {
    return this.#sql
      .exec("SELECT * FROM folders WHERE synced = 0")
      .toArray()
      .map((row) => folderRowOf(row as Row));
  }

  removeFolder(id: string): void {
    this.#sql.exec("DELETE FROM folders WHERE id = ?", id);
  }

  /** The items a folder delete has still to remove, in the order they go (files first, each folder after what is under it). */
  goneItems(): string[] {
    return this.#sql
      .exec("SELECT item FROM folder_ops WHERE item NOT LIKE 'lock%' ORDER BY seq")
      .toArray()
      .map((row) => text(row.item));
  }

  /** The journal with its flags: an `expand` folder is a root whose subtree the drain finds with keys (a sweep had none). */
  goneRows(): { readonly item: string; readonly expand: boolean }[] {
    return this.#sql
      .exec("SELECT item, expand FROM folder_ops WHERE item NOT LIKE 'lock%' ORDER BY seq")
      .toArray()
      .map((row) => ({ item: text(row.item), expand: int(row.expand) === 1 }));
  }

  /** Journals a folder whose subtree is not yet known (`expand`): the drain expands it with keys, bottom up, before it deletes anything. */
  markGoneRoots(items: readonly string[]): void {
    this.#storage.transactionSync(() => {
      for (const item of items) {
        this.#sql.exec("INSERT OR IGNORE INTO folder_ops (item, expand) VALUES (?, ?)", item, item.startsWith("d") ? 1 : 0);
      }
    });
  }

  /** Replaces the expand-flagged `root` in the journal by `order` (its subtree bottom up, itself last), so the drain removes children before it. One transaction. */
  expandGone(root: string, order: readonly string[]): void {
    this.#storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM folder_ops WHERE item = ?", root);
      for (const item of order) {
        this.#sql.exec("INSERT OR IGNORE INTO folder_ops (item) VALUES (?)", item);
      }
    });
  }

  /** The trash roots by the clear mark, files and folders, newest trashed first. */
  trashRoots(): { readonly id: string; readonly trashed: number }[] {
    return ["files", "folders"]
      .flatMap((table) =>
        this.#sql
          .exec(`SELECT id, trashed FROM ${table} WHERE trashed IS NOT NULL`)
          .toArray()
          .map((row) => ({ id: text(row.id), trashed: int(row.trashed) })),
      )
      .sort((a, b) => b.trashed - a.trashed || (a.id < b.id ? -1 : 1));
  }

  /** The earliest clear mark of Trash, or undefined when nothing is in Trash. */
  firstTrashed(): number | undefined {
    const times = ["files", "folders"].map((table) => this.#sql.exec(`SELECT MIN(trashed) AS first FROM ${table}`).toArray()[0]?.first);
    const marks = times.filter((each): each is number => typeof each === "number");
    return marks.length === 0 ? undefined : Math.min(...marks);
  }

  /** Sets or clears (`undefined`) the clear mark of Trash on a file or a folder. */
  setTrashed(id: string, at: number | undefined): void {
    this.#sql.exec(`UPDATE ${id.startsWith("d") ? "folders" : "files"} SET trashed = ? WHERE id = ?`, at ?? null, id);
  }

  /** The bytes the backend holds for these files, as the rows say. */
  bytesOf(ids: readonly string[]): number {
    let total = 0;
    for (const id of ids) {
      const row = this.#sql.exec("SELECT bytes FROM files WHERE id = ?", id).toArray()[0];
      total += row === undefined ? 0 : int(row.bytes);
    }
    return total;
  }

  /** The moves into Locked a crash cut, by their `lock:` marks in the same journal: they are never a delete's items. */
  lockOps(): string[] {
    return this.#sql
      .exec("SELECT item FROM folder_ops WHERE item LIKE 'lock:%' ORDER BY seq")
      .toArray()
      .map((row) => text(row.item));
  }

  /** The old blobs of a file that moved into or out of Locked, each `lockold:<file>:<blob>`, held until the new record is at the backend (never a delete's item). */
  lockOld(): string[] {
    return this.#sql
      .exec("SELECT item FROM folder_ops WHERE item LIKE 'lockold:%' ORDER BY seq")
      .toArray()
      .map((row) => text(row.item));
  }

  /** Marks `items` gone in the working copy, to be removed one by one: every list leaves them out from this step on. One transaction, so none is half marked. */
  markGone(items: readonly string[]): void {
    this.#storage.transactionSync(() => {
      for (const item of items) {
        this.#sql.exec("INSERT OR IGNORE INTO folder_ops (item) VALUES (?)", item);
      }
    });
  }

  /** `item` is removed for good: it leaves the journal. */
  goneDone(item: string): void {
    this.#sql.exec("DELETE FROM folder_ops WHERE item = ?", item);
  }

  /** Counts one request to open Locked on `day` (a UTC day number): false once `limit` were asked that day. Kept in storage, so a sleep does not reset it. */
  takeOpening(day: number, limit: number): boolean {
    const held = this.#storage.kv.get("lockOpenings") as { readonly day: number; readonly count: number } | undefined;
    const count = held?.day === day ? held.count : 0;
    if (count >= limit) {
      return false;
    }
    this.#storage.kv.put("lockOpenings", { day, count: count + 1 });
    return true;
  }

  /** Runs `task` as one transaction: what it writes is all written or none. */
  atomic<T>(task: () => T): T {
    return this.#storage.transactionSync(task);
  }

  get(id: string): FileRow | undefined {
    const row = this.#sql.exec("SELECT * FROM files WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : rowOf(row as Row);
  }

  /**
   * What only this object holds of the person's: their attachments, your Sylo's documents and pictures and the thumbnails of those, in bytes (client protocol, rules 780 and
   * 1009), each at its own size, unpadded, wherever it is held: while the object has it, and from the moment a verified blob holds it. The documents' and thumbnails' share
   * is the total kept as they are written (`doc-totals.ts`), one row, so it does not grow with how many the person has. What the backend counts of the same documents is more
   * (padding, tombstones and the catalog records), so the person's total is the backend's count less `docsBackend` plus this: the move does not change it.
   */
  localBytes(): number {
    const attachments = this.#sql.exec("SELECT coalesce(sum(bytes), 0) AS b FROM attachments").one() as Row;
    const docs = this.#docs.read();
    return int(attachments.b) + docs.bytes + docs.thumbs;
  }

  /**
   * What the backend counts of the move of the documents (`DocsBackend`): every blob it holds of them from its put's answer, and the catalog records, in the backend's own
   * bytes, which `localBytes` replaces with the documents' own. Zero before the move begins.
   */
  docsBackend(): number {
    return this.#held.read();
  }

  /** The backend took a document's or thumbnail's blob, `size` bytes of it as it counts them: it counts from now, whether or not a row names it yet. */
  docBlobHeld(blob: string, size: number): void {
    this.#held.blobHeld(blob, size);
  }

  /** The backend deleted a document's or thumbnail's blob: of its size only the tombstone it leaves counts from now. */
  docBlobGone(blob: string): void {
    this.#held.blobGone(blob);
  }

  /** The changes of a changeset the backend took that were the documents' catalog records, in the order applied. In the transaction that takes them off the outbox. */
  catalogSettled(changes: readonly CatalogChange[]): void {
    this.#held.catalogSettled(changes);
  }

  /** A body's or thumbnail's blob was verified, in the transaction that says so: one fewer waits for the flip. */
  verified(): void {
    this.#docs.verified();
  }

  /** How many bodies and thumbnails of documents have no verified blob yet: what the move asks at every write, in one row. */
  unverified(): number {
    return this.#docs.read().unverified;
  }

  /** Counts the documents and the waiting files again from the tables and keeps what they hold: an older object's first start, and the check the totals are held to. */
  recount(): void {
    this.#docs.recount();
    this.#waiting.recount();
  }

  /** How many files wait for a key, and their bytes. */
  waiting(): { readonly count: number; readonly bytes: number } {
    return this.#waiting.read();
  }

  /** Keeps a stored file's record, not yet taken by the backend, and takes its blobs off the list of those to watch for: the record now names them. */
  putStored(row: NewRow, blobs: readonly string[]): void {
    this.#storage.transactionSync(() => {
      this.#sql.exec(
        "INSERT INTO files (id, at, bytes, version, state, synced, authed, sealed, work, class, run, app) VALUES (?, ?, ?, 1, 'stored', 0, 1, ?, ?, ?, ?, ?)",
        row.id,
        row.at,
        row.bytes,
        buffer(row.sealed),
        row.work,
        row.class,
        row.work,
        row.app ?? null,
      );
      for (const blob of blobs) {
        this.#sql.exec("DELETE FROM file_orphans WHERE blob = ?", blob);
      }
    });
  }

  /** Keeps a file to wait for a key: its record and its blobs, sealed to wait, in one transaction. */
  putWaiting(row: NewRow, blobs: readonly { readonly idx: number; readonly blob: string; readonly sealed: Uint8Array }[]): void {
    this.#storage.transactionSync(() => {
      this.#waiting.around(row.id, () =>
        this.#sql.exec(
          "INSERT INTO files (id, at, bytes, version, state, synced, authed, sealed, work, class, run, app) VALUES (?, ?, ?, 1, 'waiting', 0, 0, ?, ?, ?, ?, ?)",
          row.id,
          row.at,
          row.bytes,
          buffer(row.sealed),
          row.work,
          row.class,
          row.work,
          row.app ?? null,
        ),
      );
      for (const blob of blobs) {
        this.#sql.exec("INSERT INTO file_waiting (id, idx, blob, authed, sealed) VALUES (?, ?, ?, 0, ?)", row.id, blob.idx, blob.blob, buffer(blob.sealed));
      }
    });
  }

  /** A waiting file's blobs, its words last. */
  waitingBlobs(id: string): WaitingBlob[] {
    return this.#sql
      .exec("SELECT idx, blob, authed, sealed FROM file_waiting WHERE id = ? ORDER BY idx = -1, idx", id)
      .toArray()
      .map((row) => ({ idx: int(row.idx), blob: text(row.blob), authed: int(row.authed) === 1, sealed: bytesOf(row.sealed) }));
  }

  /** A waiting file sealed again under a key: its record and every blob authenticated, in one transaction. */
  resealed(id: string, sealed: Uint8Array, blobs: readonly { readonly idx: number; readonly sealed: Uint8Array }[]): void {
    this.#storage.transactionSync(() => {
      this.#sql.exec("UPDATE files SET authed = 1, sealed = ? WHERE id = ?", buffer(sealed), id);
      for (const blob of blobs) {
        this.#sql.exec("UPDATE file_waiting SET authed = 1, sealed = ? WHERE id = ? AND idx = ?", buffer(blob.sealed), id, blob.idx);
      }
    });
  }

  /** A waiting file whose blobs the backend now holds: stored, its record still to send, its waiting blobs gone and no longer watched for. */
  stored(id: string): void {
    this.#storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM file_orphans WHERE blob IN (SELECT blob FROM file_waiting WHERE id = ?)", id);
      this.#waiting.around(id, () => this.#sql.exec("UPDATE files SET state = 'stored', synced = 0 WHERE id = ?", id));
      this.#sql.exec("DELETE FROM file_waiting WHERE id = ?", id);
    });
  }

  /** A version of a stored file's record, not yet taken by the backend: the same version again while the backend hasn't taken it. */
  revised(id: string, version: number, sealed: Uint8Array): void {
    this.#sql.exec("UPDATE files SET version = ?, synced = 0, sealed = ? WHERE id = ?", version, buffer(sealed), id);
  }

  /**
   * A version of a stored file's record that changes what its columns may say of it, as a move into Locked and out does: the row's `bytes` and `class` are rewritten and
   * its `from_app` dropped, so a locked item's plaintext size, media class and origin are not left beside its seal.
   */
  revisedAs(id: string, version: number, sealed: Uint8Array, columns: { readonly bytes: number; readonly class: MediaClass }): void {
    this.#sql.exec(
      "UPDATE files SET version = ?, synced = 0, sealed = ?, bytes = ?, class = ?, from_app = NULL WHERE id = ?",
      version,
      buffer(sealed),
      columns.bytes,
      columns.class,
      id,
    );
  }

  /** Keeps what goes beside a file in Locked, sealed under the item's key, or none (`addBeside`). */
  setBeside(id: string, sealed: Uint8Array | undefined): void {
    this.#sql.exec("UPDATE files SET beside = ? WHERE id = ?", sealed === undefined ? null : buffer(sealed), id);
  }

  beside(id: string): Uint8Array | undefined {
    const held = this.#sql.exec("SELECT beside FROM files WHERE id = ?", id).toArray()[0]?.beside;
    return held instanceof ArrayBuffer ? new Uint8Array(held) : undefined;
  }

  /** The backend took `version` of the record. */
  synced(id: string, version: number): void {
    this.#sql.exec("UPDATE files SET synced = 1 WHERE id = ? AND version = ?", id, version);
  }

  /** Stored files whose newest record the backend hasn't taken. */
  unsynced(): FileRow[] {
    return this.#sql
      .exec("SELECT * FROM files WHERE state = 'stored' AND synced = 0")
      .toArray()
      .map((row) => rowOf(row as Row));
  }

  /** Forgets a file and what waited of it, and what the Library noted of the attachments it was kept from and of the person's keeping it. */
  remove(id: string): void {
    this.#storage.transactionSync(() => {
      this.#waiting.around(id, () => this.#sql.exec("DELETE FROM files WHERE id = ?", id));
      this.#sql.exec("DELETE FROM file_waiting WHERE id = ?", id);
      this.#sql.exec("DELETE FROM file_attached WHERE file = ?", id);
      this.#sql.exec("DELETE FROM file_pinned WHERE file = ?", id);
    });
  }

  // --- The attachments the Library keeps files for (client protocol, rule 1010) ---

  /**
   * Notes that each of `atts` was sent in `thread`, as the message `message`'s. A message names them again (a send repeated), so one already noted for the same
   * message keeps its file and is no longer released: whatever released it spoke of an earlier try of that message. An id another message used before (the
   * client makes them, and may make one again once its attachment is gone) is a new note: the old one is retired, still released, still to let its file go,
   * and the file is never lent to a message whose bytes it does not hold. A note made before messages were named is taken over by the first to name it
   * while its message is there; once released, it is retired like another message's.
   */
  attachedNote(atts: readonly string[], thread: string, message?: string): void {
    this.#storage.transactionSync(() => {
      for (const att of atts) {
        const noted = this.#sql.exec("SELECT message, released FROM file_attached WHERE att = ?", att).toArray()[0];
        if (noted !== undefined && !namesAnother(noted, message)) {
          this.#sql.exec("UPDATE file_attached SET released = 0, thread = ?, message = coalesce(?, message) WHERE att = ?", thread, message ?? null, att);
          continue;
        }
        if (noted !== undefined) {
          this.#sql.exec(`UPDATE file_attached SET att = att || '${RETIRED}' || rowid, released = 1 WHERE att = ?`, att);
        }
        this.#sql.exec("INSERT INTO file_attached (att, thread, message, file, released) VALUES (?, ?, ?, NULL, 0)", att, thread, message ?? null);
      }
    });
  }

  /** The attachments of `match` that are noted: those named, or those sent in the thread. */
  attachedNoted(match: { readonly atts: readonly string[] } | { readonly thread: string }): string[] {
    if ("thread" in match) {
      return this.#sql
        .exec("SELECT att FROM file_attached WHERE thread = ? AND released = 0", match.thread)
        .toArray()
        .map((row) => text(row.att));
    }
    return match.atts.filter((att) => this.#sql.exec("SELECT 1 FROM file_attached WHERE att = ? AND released = 0", att).toArray().length > 0);
  }

  attachedOf(att: string): AttachedRow | undefined {
    const row = this.#sql.exec(`SELECT ${ATTACHED_COLUMNS} FROM file_attached WHERE att = ?`, att).toArray()[0];
    return row === undefined ? undefined : attachedRowOf(row as Row);
  }

  /** The attachment was kept as `file`: set whether or not its message has gone meanwhile, so a file kept after that is found and let go. */
  attachedFiled(att: string, file: string): void {
    this.#sql.exec("UPDATE file_attached SET file = ? WHERE att = ?", file, att);
  }

  /** The attachment's note names no file: the one it named is gone, so the next keeping makes it again. */
  attachedUnfiled(att: string): void {
    this.#sql.exec("UPDATE file_attached SET file = NULL WHERE att = ?", att);
  }

  /** The attachments noted and not yet kept, oldest note first. */
  attachedPending(): AttachedRow[] {
    return this.#sql
      .exec(`SELECT ${ATTACHED_COLUMNS} FROM file_attached WHERE file IS NULL AND released = 0 ORDER BY rowid`)
      .toArray()
      .map((row) => attachedRowOf(row as Row));
  }

  /** Every note whose message is not known to be gone, oldest first: what the truth check walks at each keys and at the start. */
  attachedLive(): AttachedRow[] {
    return this.#sql
      .exec(`SELECT ${ATTACHED_COLUMNS} FROM file_attached WHERE released = 0 ORDER BY rowid`)
      .toArray()
      .map((row) => attachedRowOf(row as Row));
  }

  /** Each of `atts` is released: its message is gone. A note stays, until it is let go. */
  attachedRelease(atts: readonly string[]): void {
    this.#storage.transactionSync(() => {
      for (const att of atts) {
        this.#sql.exec("UPDATE file_attached SET released = 1 WHERE att = ?", att);
      }
    });
  }

  /** Forgets the released notes that name no file: nothing was kept for them, or the keeping ended. Only between keepings. */
  attachedSweep(): void {
    this.#sql.exec("DELETE FROM file_attached WHERE released = 1 AND file IS NULL");
  }

  /** The files some released attachment named. */
  attachedReleasedFiles(): string[] {
    return this.#sql
      .exec("SELECT DISTINCT file FROM file_attached WHERE released = 1 AND file IS NOT NULL")
      .toArray()
      .map((row) => text(row.file));
  }

  /** Whether any attachment's note, released or not, names `file`. */
  attachedNames(file: string): boolean {
    return this.#sql.exec("SELECT 1 FROM file_attached WHERE file = ? LIMIT 1", file).toArray().length > 0;
  }

  /** Whether something still keeps `file`: an attachment of a message that is there, or the person. */
  attachedKept(file: string): boolean {
    const held = this.#sql
      .exec("SELECT 1 FROM file_attached WHERE file = ? AND released = 0 UNION ALL SELECT 1 FROM file_pinned WHERE file = ? LIMIT 1", file, file)
      .toArray();
    return held.length > 0;
  }

  /** The released notes of `file` are done with: it stays, kept by another attachment or by the person, or it is gone. */
  attachedForget(file: string): void {
    this.#sql.exec("DELETE FROM file_attached WHERE file = ? AND released = 1", file);
  }

  /** Whether the person has kept the file themselves. */
  pinned(file: string): boolean {
    return this.#sql.exec("SELECT 1 FROM file_pinned WHERE file = ?", file).toArray().length > 0;
  }

  /** Whether every v1 record's `path` has a folder record made for it (change `drive_folders`); cleared when a record that waited for a key may be a v1 one. */
  pathsFolded(): boolean {
    return this.#storage.kv.get(PATHS_FOLDED_KEY) === true;
  }

  setPathsFolded(done: boolean): void {
    if (done) {
      this.#storage.kv.put(PATHS_FOLDED_KEY, true);
    } else {
      this.#storage.kv.delete(PATHS_FOLDED_KEY);
    }
  }

  /** Whether the one-time sweep of the files kept before notes were made has been done. */
  legacySwept(): boolean {
    return this.#storage.kv.get(LEGACY_SWEPT_KEY) === true;
  }

  /**
   * The sweep could not tell, at a keys, whether an attachment held the bytes of a file it might release: counts that, and says how many times it has been
   * so. The count is kept, so one attachment that cannot be read does not make the sweep repeat for ever.
   */
  legacyBlocked(): number {
    const blocked = this.#storage.kv.get(LEGACY_BLOCKED_KEY);
    const count = (typeof blocked === "number" ? blocked : 0) + 1;
    this.#storage.kv.put(LEGACY_BLOCKED_KEY, count);
    return count;
  }

  /**
   * Ends the one-time sweep: each of `files` is released as no attachment's (a note of its own, released, for the letting go to find), and it is written down
   * in the same step that the sweep is done, so it never runs twice and never ends half made.
   */
  sweptLegacy(files: readonly string[]): void {
    this.#storage.transactionSync(() => {
      for (const file of files) {
        this.#sql.exec(
          "INSERT OR IGNORE INTO file_attached (att, thread, message, file, released) VALUES (?, '', NULL, ?, 1)",
          `${RETIRED}legacy-${file}`,
          file,
        );
      }
      this.#storage.kv.put(LEGACY_SWEPT_KEY, true);
    });
  }

  /** The person has kept the file themselves: no attachment's message ending lets it go. */
  pin(file: string): void {
    this.#sql.exec("INSERT OR IGNORE INTO file_pinned (file) VALUES (?)", file);
  }

  /** Blobs about to be uploaded by a save: kept apart so a crash before the record names them leaves them to be deleted after `PENDING_BLOB_MS`. */
  pending(blobs: readonly string[], at: number, scope: "files" | "core" = "files"): void {
    for (const blob of blobs) {
      this.#sql.exec("INSERT OR IGNORE INTO file_orphans (blob, at, pending, scope) VALUES (?, ?, 1, ?)", blob, at, scope);
    }
  }

  /** Blobs a delete couldn't reach, to delete again later: they count toward the person's storage until they go. */
  orphaned(blobs: readonly string[], at: number, scope: "files" | "core" = "files"): void {
    for (const blob of blobs) {
      this.#sql.exec("INSERT INTO file_orphans (blob, at, pending, scope) VALUES (?, ?, 0, ?) ON CONFLICT (blob) DO UPDATE SET pending = 0", blob, at, scope);
    }
  }

  /** The blobs to delete: those orphaned, and those pending for longer than `PENDING_BLOB_MS` at `now`; never one a waiting file will store. */
  orphans(now: number, scope: "files" | "core" = "files", limit = 100): string[] {
    return this.#sql
      .exec(
        "SELECT blob FROM file_orphans WHERE scope = ? AND (pending = 0 OR at < ?) AND blob NOT IN (SELECT blob FROM file_waiting) ORDER BY at LIMIT ?",
        scope,
        now - PENDING_BLOB_MS,
        limit,
      )
      .toArray()
      .map((row) => text(row.blob));
  }

  adopted(blob: string): void {
    this.#sql.exec("DELETE FROM file_orphans WHERE blob = ?", blob);
  }
}
