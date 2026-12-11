// Your Sylo's record of what it tried and how each thing ended (client protocol, rules 166 to 170): every event its Durable Object logs, in a
// table of the object's own storage, content-free as the log line is, for the person's own devices to read. One per object, in an instance field.
import {
  type DiagnosticsEntry,
  type DiagnosticsFieldValue,
  diagnosticsEntrySchema,
  isDiagnosticsEvent,
  isDiagnosticsFieldName,
  isDiagnosticsFieldValue,
  MAX_DIAGNOSTICS_ENTRIES,
  MAX_ENTRY_FIELDS,
} from "@sylo/protocol/client/frames";
import { contentFreeFields, type LogEvent, type LogFields } from "./log.ts";

/**
 * The newest entries the record keeps of each class, and how long it keeps one (rule 166). The sign-in lines (`box.signin`) are a class of their own with their own
 * newest 3,000, so the many lines of the other events cannot push a long sign-in's out before it is read; every other event shares the newest 500 as it always did.
 */
export const RECORD_LIMIT = 500;
export const SIGNIN_RECORD_LIMIT = 3000;
export const RECORD_AGE_MS = 7 * 24 * 60 * 60_000;
/**
 * The events a relay logs for every frame it passes (a streaming session: hundreds a minute): each would be a row written and, at every hundredth, a trim, and the
 * 500 newest would be these alone within seconds. Workers Logs still has them; the record, which a person reads, does not.
 */
const UNRECORDED: readonly string[] = ["remote.stream.blocks", "remote.stream.part"] as const;
/** The event of the class that keeps more. */
const SIGNIN_EVENT = "box.signin";
/** The record is trimmed once for this many entries written, not after each: it holds up to this many past `RECORD_LIMIT` in between, which a page never shows. */
export const TRIM_EVERY = 100;

// AUTOINCREMENT, so a number is never given twice while the storage lasts, even after the newest entries were pushed out (rule 166).
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS diagnostics (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    event TEXT NOT NULL,
    fields TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS diagnostics_by_time ON diagnostics (at);
  CREATE INDEX IF NOT EXISTS diagnostics_by_event ON diagnostics (event, n);
`;

// An entry past its class's limit: its number is at or below that of the class's entry just beyond the limit. The limits are bound, in this order, wherever this stands.
const PAST_LIMIT = `(event = '${SIGNIN_EVENT}' AND n <= COALESCE((SELECT n FROM diagnostics WHERE event = '${SIGNIN_EVENT}' ORDER BY n DESC LIMIT 1 OFFSET ?), 0))
  OR (event <> '${SIGNIN_EVENT}' AND n <= COALESCE((SELECT n FROM diagnostics WHERE event <> '${SIGNIN_EVENT}' ORDER BY n DESC LIMIT 1 OFFSET ?), 0))`;
const LIMITS = [SIGNIN_RECORD_LIMIT, RECORD_LIMIT] as const;

// Each class is deleted by its own statement, ended on an index or the key, so a trim reads about what it deletes: the one statement with PAST_LIMIT as an OR read
// the whole table (every construction of the object, thousands of rows) to delete a few.
const TRIM_AGE = "DELETE FROM diagnostics WHERE at < ?";
const TRIM_SIGNIN = `DELETE FROM diagnostics WHERE event = '${SIGNIN_EVENT}' AND n <= COALESCE((SELECT n FROM diagnostics WHERE event = '${SIGNIN_EVENT}' ORDER BY n DESC LIMIT 1 OFFSET ?), 0)`;
const NOT_SIGNIN = `(event < '${SIGNIN_EVENT}' OR event > '${SIGNIN_EVENT}')`;
const TRIM_OTHER = `DELETE FROM diagnostics INDEXED BY diagnostics_by_event WHERE ${NOT_SIGNIN} AND n <= COALESCE((SELECT n FROM diagnostics INDEXED BY diagnostics_by_event WHERE ${NOT_SIGNIN} ORDER BY n DESC LIMIT 1 OFFSET ?), 0)`;

/** The table the record writes, for checks that read all of a Sylo's storage. */
export const RECORD_TABLES = ["diagnostics"] as const;

/** A page of the record, newest first (rule 167). */
export interface RecordPage {
  readonly entries: DiagnosticsEntry[];
  readonly more: boolean;
}

export class Recorder {
  readonly #sql: SqlStorage;
  readonly #now: () => number;
  /** The storage is being deleted, by a dev reset: nothing more is kept, as the object restarts empty. */
  #closed: boolean = false;
  #sinceTrim = 0;
  /** A sign-in entry was written since the sign-in class was last trimmed: only then can it be past its limit, and it is read whole to find it. */
  #signinWritten: boolean = false;

  constructor(storage: DurableObjectStorage, now: () => number = Date.now) {
    this.#sql = storage.sql;
    this.#now = now;
    this.#sql.exec(SCHEMA);
    try {
      this.#trim(this.#now(), "age");
    } catch {
      // As a write in `record`: a refused trim is tried again with the next hundred entries.
    }
  }

  // What is 7 days old (by an index); and, with `counts`, what is past each class's newest entries (the number of its limit-th newest entry and all before it). A
  // construction trims by age only: the counts walk hundreds to thousands of rows, and are left to the hundred entries written, which the page hides until then.
  #trim(at: number, counts: "counts" | "age"): void {
    this.#sql.exec(TRIM_AGE, at - RECORD_AGE_MS);
    if (counts === "counts") {
      this.#sql.exec(TRIM_OTHER, RECORD_LIMIT);
      if (this.#signinWritten) {
        this.#sql.exec(TRIM_SIGNIN, SIGNIN_RECORD_LIMIT);
        this.#signinWritten = false;
      }
      this.#sinceTrim = 0;
    }
  }

  /** Keeps an event with the fields the frame can carry, and lets go of what is past the newest 3,000 sign-in entries, the newest 500 of every other event, or 7 days old. */
  record(event: LogEvent, fields: LogFields): void {
    if (this.#closed || UNRECORDED.includes(event) || !isDiagnosticsEvent(event)) {
      return;
    }
    const at = this.#now();
    try {
      this.#sql.exec("INSERT INTO diagnostics (at, event, fields) VALUES (?, ?, ?)", at, event, JSON.stringify(keptFields(contentFreeFields(fields))));
      this.#sinceTrim += 1;
      this.#signinWritten ||= event === SIGNIN_EVENT;
      if (this.#sinceTrim >= TRIM_EVERY) {
        this.#trim(at, "counts");
      }
    } catch {
      // A write the runtime refuses (work resumed in another object's I/O context, a storage gone) loses this entry, never the work that
      // logged it: Workers Logs still has the line.
    }
  }

  /** Keeps nothing more: the storage is about to be deleted, and the object restarted. */
  close(): void {
    this.#closed = true;
  }

  /** The newest entries, or those numbered below `before`: at most a page, none past a class's limit and none older than 7 days. */
  page(before?: number): RecordPage {
    const rows = this.#sql
      .exec(
        `SELECT n, at, event, fields FROM diagnostics WHERE n < ? AND at >= ? AND NOT (${PAST_LIMIT}) ORDER BY n DESC LIMIT ?`,
        before ?? Number.MAX_SAFE_INTEGER,
        this.#now() - RECORD_AGE_MS,
        ...LIMITS,
        MAX_DIAGNOSTICS_ENTRIES + 1,
      )
      .toArray();
    // An entry the frame wouldn't take is left out rather than costing the whole answer; every one written here passes.
    const entries = rows.slice(0, MAX_DIAGNOSTICS_ENTRIES).flatMap((row) => {
      const parsed = diagnosticsEntrySchema.safeParse({ n: Number(row.n), at: Number(row.at), event: row.event, fields: fieldsOf(row.fields) });
      return parsed.success ? [parsed.data] : [];
    });
    return { entries, more: rows.length > MAX_DIAGNOSTICS_ENTRIES };
  }
}

/** The fields an entry can carry, in the order logged, at most 16: an undefined, a fraction or a text that isn't a code is left out (rule 170). */
function keptFields(fields: LogFields): Record<string, DiagnosticsFieldValue> {
  const kept: [string, DiagnosticsFieldValue][] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (kept.length < MAX_ENTRY_FIELDS && isDiagnosticsFieldName(name) && isDiagnosticsFieldValue(value)) {
      kept.push([name, value]);
    }
  }
  return Object.fromEntries(kept);
}

function fieldsOf(stored: unknown): unknown {
  try {
    return typeof stored === "string" ? JSON.parse(stored) : undefined;
  } catch {
    return undefined;
  }
}
