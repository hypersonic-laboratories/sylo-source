// What the Drive's breakdown is read from (client protocol, rule 780), in this object's own storage: the sums over the rows of files, documents and attachments,
// which already say what they hold. A file's row, and a document's or picture's, carries the app whose task made it; a file's also its class and the task that kept
// it. There is no counter to keep in step, so a retry, an overwrite or a delete cannot leave a part wrong.
//
// In the clear beside a file: an app id, a size and a time; never a name, a type or a word. A file's class (a picture or other) sits beside its row as a word the
// object chose when it kept the file, which the backend never gets (the object's own storage holds the keys during a session, as it holds the file's sealed record).
import type { AppRow, MediaClass } from "./drive-usage.ts";

/** A day, as a task's line is keyed. */
const DAY_MS = 86_400_000;
/** How many days a task's line is kept, like the days of the Sparks. */
export const TASK_DAYS = 14;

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

/** Whether `sql` has a column on a table: the tables made before the Drive have none until `addDriveColumns` adds it. */
function hasColumn(sql: SqlStorage, table: string, column: string): boolean {
  return sql
    .exec(`PRAGMA table_info(${table})`)
    .toArray()
    .some((each) => each.name === column);
}

/**
 * The columns the breakdown reads: a file's class, the task that kept it and the app whose task that was, and a document's picture mark and app. Each starts
 * empty on a row made before them. An empty class counts as Files and an empty mark as a document until the object reads the sealed record once, with keys, and
 * writes it (`DriveRows.classified`); an empty app is no app's. `files.held`, which layout 10 made for a check of the backend's count that could not be made
 * right, is no longer written or read; it stays, empty, for one layout, so a rollback to a build that still names it in its INSERT keeps saving files, and a later
 * layout may drop it.
 */
export function addDriveColumns(sql: SqlStorage): void {
  if (!hasColumn(sql, "files", "class")) {
    sql.exec("ALTER TABLE files ADD COLUMN class TEXT CHECK (class IN ('files', 'photos'))");
  }
  if (!hasColumn(sql, "files", "run")) {
    sql.exec("ALTER TABLE files ADD COLUMN run TEXT");
  }
  if (!hasColumn(sql, "files", "app")) {
    sql.exec("ALTER TABLE files ADD COLUMN app TEXT");
  }
  if (!hasColumn(sql, "files", "held")) {
    sql.exec("ALTER TABLE files ADD COLUMN held INTEGER CHECK (held >= 0)");
  }
  if (!hasColumn(sql, "files", "from_app")) {
    sql.exec("ALTER TABLE files ADD COLUMN from_app TEXT");
  }
  if (!hasColumn(sql, "artifacts", "picture")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN picture INTEGER CHECK (picture IN (0, 1))");
  }
  if (!hasColumn(sql, "artifacts", "app")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN app TEXT");
  }
  // Where a document's body, thumbnail and words are held beside this object (`docs-move.ts`): a blob at the backend and whether it was read back and found equal.
  if (!hasColumn(sql, "artifacts", "copied")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN copied INTEGER");
  }
  for (const table of ["artifact_bodies", "artifact_thumbs"]) {
    if (!hasColumn(sql, table, "blob")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN blob TEXT`);
    }
    if (!hasColumn(sql, table, "blob_ok")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN blob_ok INTEGER NOT NULL DEFAULT 0 CHECK (blob_ok IN (0, 1))`);
    }
  }
  if (!hasColumn(sql, "file_orphans", "scope")) {
    sql.exec("ALTER TABLE file_orphans ADD COLUMN scope TEXT NOT NULL DEFAULT 'files' CHECK (scope IN ('files', 'core'))");
  }
}

/** What the tasks kept on one day: the count of files and their bytes. */
export interface TaskLine {
  readonly day: string;
  readonly bytes: number;
  readonly count: number;
}

/** The sums of the object's own rows, in the two classes that read the media of what is kept. */
export interface ClassBytes {
  readonly files: number;
  readonly photos: number;
}

export class DriveRows {
  readonly #sql: SqlStorage;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
  }

  // --- What files and documents hold ---

  /**
   * What the files the person keeps hold, those waiting for a key too, by class; a file not read yet counts as Files. A file an app's task kept is the app's,
   * counted by `appRows` and in no class.
   */
  fileBytes(): ClassBytes {
    return this.#byClass("SELECT coalesce(class, 'files') AS c, coalesce(sum(bytes), 0) AS b FROM files WHERE app IS NULL GROUP BY c");
  }

  /**
   * What the documents and pictures your Sylo made hold, with their thumbnails, by class; a document not read yet counts as a document, that is, Files. They
   * live only in this object, so the backend's count does not hold them and the usage adds them. Those an app's task made are the app's, counted by `appRows`
   * and in no class, as a file's are.
   */
  documentBytes(): ClassBytes {
    return this.#byClass(
      "SELECT CASE WHEN a.picture = 1 THEN 'photos' ELSE 'files' END AS c, coalesce(sum(a.bytes + coalesce(t.bytes, 0)), 0) AS b " +
        "FROM artifacts a LEFT JOIN artifact_thumbs t ON t.id = a.id WHERE a.app IS NULL GROUP BY c",
    );
  }

  #byClass(query: string): ClassBytes {
    let files = 0;
    let photos = 0;
    for (const row of this.#sql.exec(query).toArray()) {
      if (text(row.c) === "photos") {
        photos += int(row.b);
      } else {
        files += int(row.b);
      }
    }
    return { files, photos };
  }

  /**
   * What the apps keep: for each app, the bytes of everything its tasks made that the Drive keeps, files, documents and pictures (with their thumbnails), and
   * how many, read from those rows' own app.
   */
  appRows(): AppRow[] {
    return this.#sql
      .exec(
        "SELECT app, sum(n) AS n, sum(b) AS b FROM (" +
          "SELECT app, count(*) AS n, coalesce(sum(bytes), 0) AS b FROM files WHERE app IS NOT NULL GROUP BY app " +
          "UNION ALL " +
          "SELECT a.app, count(*), coalesce(sum(a.bytes + coalesce(t.bytes, 0)), 0) FROM artifacts a LEFT JOIN artifact_thumbs t ON t.id = a.id " +
          "WHERE a.app IS NOT NULL GROUP BY a.app" +
          ") GROUP BY app",
      )
      .toArray()
      .map((row) => ({ app: text(row.app), files: int(row.b), data: 0, count: int(row.n) }));
  }

  // --- Reading the sealed records once, for the rows made before the Drive ---

  /** Up to `limit` files whose class is not known yet and whose record a key can open, oldest first. */
  unclassifiedFiles(limit: number): string[] {
    return this.#sql
      .exec("SELECT id FROM files WHERE class IS NULL AND authed = 1 ORDER BY at, id LIMIT ?", limit)
      .toArray()
      .map((row) => text(row.id));
  }

  /** A file's class, read from its sealed record once. */
  classified(id: string, media: MediaClass): void {
    this.#sql.exec("UPDATE files SET class = ? WHERE id = ? AND class IS NULL", media, id);
  }

  // --- A task's line ---

  /** What the task `runKey` (`run:<id>`) kept and the person still has: the count of files and their bytes. A file of an app's folder carries its `app:` key here, so it is never counted. */
  runKept(runKey: string): { readonly files: number; readonly bytes: number } {
    const row = this.#sql.exec("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b FROM files WHERE run = ?", runKey).one();
    return { files: int(row.n), bytes: int(row.b) };
  }

  /** Forgets which task kept a file once its day is past the days a task's line is kept; the file stays. */
  forgetOldTasks(now: number): void {
    this.#sql.exec("UPDATE files SET run = NULL WHERE run IS NOT NULL AND at < ?", now - TASK_DAYS * DAY_MS);
  }

  /** What the tasks and chats kept on each of the last days, newest first: one line for a day, the count of files and their bytes, from the rows of the files that are still kept. */
  taskLines(now: number): TaskLine[] {
    return this.#sql
      .exec(
        "SELECT CAST(at / ? AS INTEGER) AS d, count(*) AS n, sum(bytes) AS b FROM files WHERE run IS NOT NULL AND at >= ? GROUP BY d ORDER BY d DESC",
        DAY_MS,
        now - TASK_DAYS * DAY_MS,
      )
      .toArray()
      .map((row) => ({ day: new Date(int(row.d) * DAY_MS).toISOString().slice(0, 10), bytes: int(row.b), count: int(row.n) }));
  }
}
