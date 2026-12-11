// What each SQL statement of this object read, by the statement's shape: the storage bills every row a statement scans, and a statement that scans a table
// whole on every call is the cost nothing else in the logs names. Counts only: a statement's text has its literals cut, and no value or row is kept.

/** The statements a drain names, most rows first. */
const NAMED = 8;
/** The cursors waiting to be read for their count at most, so a burst of statements never holds them all. */
const PENDING_MAX = 256;

interface Cursor {
  readonly rowsRead: number;
}

export interface SqlRowsLine {
  readonly shape: string;
  readonly rows: number;
  readonly calls: number;
}

/** A statement's shape: one line, literals and values cut, short enough for a log field. */
export function statementShape(query: string): string {
  return query
    .replace(/'(?:[^']|'')*'/g, "?")
    .replace(/\b\d+\b/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
}

export class SqlRows {
  readonly #shapes = new Map<string, { rows: number; calls: number }>();
  readonly #pending: { readonly shape: string; readonly cursor: Cursor }[] = [];

  /** Makes `sql.exec` count the rows each statement reads; the storage is the platform's own object, so it is patched in place, not wrapped. */
  install(sql: SqlStorage): void {
    const exec = sql.exec.bind(sql) as (query: string, ...bindings: SqlStorageValue[]) => Cursor;
    Object.defineProperty(sql, "exec", {
      configurable: true,
      value: (query: string, ...bindings: SqlStorageValue[]) => {
        const cursor = exec(query, ...bindings);
        this.#watch(statementShape(query), cursor);
        return cursor;
      },
    });
  }

  #watch(shape: string, cursor: Cursor): void {
    this.#pending.push({ shape, cursor });
    if (this.#pending.length >= PENDING_MAX) {
      this.#settle();
    }
  }

  // A cursor read lazily has read only what was drawn so far; the count taken here is what it had read by now, the most a log can say without holding it open.
  #settle(): void {
    for (const { shape, cursor } of this.#pending.splice(0)) {
      const line = this.#shapes.get(shape) ?? { rows: 0, calls: 0 };
      line.rows += this.#read(cursor);
      line.calls += 1;
      this.#shapes.set(shape, line);
    }
  }

  // Diagnostics never fail the statement that was counted: a cursor that cannot say what it read counts as none.
  #read(cursor: Cursor): number {
    try {
      return cursor.rowsRead;
    } catch {
      return 0;
    }
  }

  /** The statements that read the most since the last drain, and the total; empty after. */
  drain(): { readonly total: number; readonly calls: number; readonly top: readonly SqlRowsLine[] } {
    this.#settle();
    const lines = [...this.#shapes].map(([shape, line]) => ({ shape, ...line }));
    this.#shapes.clear();
    return {
      total: lines.reduce((sum, line) => sum + line.rows, 0),
      calls: lines.reduce((sum, line) => sum + line.calls, 0),
      top: lines.sort((a, b) => b.rows - a.rows).slice(0, NAMED),
    };
  }
}

/** Counts the rows `ctx`'s statements read where `deployment` is staging (production's storage is its own); undefined elsewhere. */
export function countRows(ctx: DurableObjectState, deployment: string | undefined): SqlRows | undefined {
  if (deployment !== "staging") {
    return undefined;
  }
  const rows = new SqlRows();
  rows.install(ctx.storage.sql);
  return rows;
}
