// An app's declared tables over its saved items (spec 2.4: `db.*` is tables over the per-app store, and the generated actions of a table are the same operations). A row is one saved
// item under `t/<table>/<id>`, an id that sorts by the time it was made. Every table and field is the manifest's, so a row that names another is refused whole; nothing here knows
// who asked. The store behind it is the Hub apps' `KvCall`, which owns the room, the minute and the commit.
import type { AppManifest } from "@sylo/bundle/manifest";
import type { KvCall } from "../hub-apps/kv.ts";

/** The rows `db.list` and `db.query` answer at most, and the rows a table scan reads. */
export const MAX_ROWS = 100;
const SCAN_ROWS = 200;
const MAX_TEXT_VALUE = 8000;

type Tables = AppManifest["app"]["tables"];
type Field = Tables[string]["fields"][string];
export type Row = Record<string, unknown>;

/** A call the app got wrong: its table, id or row is not the manifest's. The caller turns it into the one code `invalid` or `not_found`. */
export class TableRefusal extends Error {
  readonly code: "invalid" | "not_found";
  constructor(code: TableRefusal["code"]) {
    super(`table refused: ${code}`);
    this.name = "TableRefusal";
    this.code = code;
  }
}

const keyOf = (table: string, id: string): string => `t/${table}/${id}`;
const ID = /^[0-9a-z]{9,20}$/u;

function fieldFits(field: Field, value: unknown): boolean {
  switch (field.type) {
    case "text":
      return typeof value === "string" && value.isWellFormed() && [...value].length <= (field.max ?? MAX_TEXT_VALUE);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "time":
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }
}

function tableOf(tables: Tables, name: unknown): Tables[string] {
  const table = typeof name === "string" ? tables[name] : undefined;
  if (table === undefined) {
    throw new TableRefusal("invalid");
  }
  return table;
}

function rowOf(table: Tables[string], row: unknown, whole: boolean): Row {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    throw new TableRefusal("invalid");
  }
  const out: Row = {};
  for (const [name, value] of Object.entries(row)) {
    const field = table.fields[name];
    if (field === undefined || !fieldFits(field, value)) {
      throw new TableRefusal("invalid");
    }
    out[name] = value;
  }
  if (whole && Object.entries(table.fields).some(([name, field]) => field.required === true && out[name] === undefined)) {
    throw new TableRefusal("invalid");
  }
  return out;
}

function idOf(id: unknown): string {
  if (typeof id !== "string" || !ID.test(id)) {
    throw new TableRefusal("invalid");
  }
  return id;
}

/** A new row id: the time in base 36, then three characters from `random`, so ids sort by when they were made. */
export function newId(now: number, random: () => number): string {
  const tail = Array.from({ length: 4 }, () => Math.floor(random() * 36).toString(36)).join("");
  return `${Math.floor(now).toString(36).padStart(9, "0")}${tail}`;
}

async function read(kv: KvCall, table: string, id: string): Promise<Row | undefined> {
  const held = await kv.get(keyOf(table, id));
  return held !== null && typeof held === "object" && !Array.isArray(held) ? { id, ...(held as Row) } : undefined;
}

async function scan(kv: KvCall, table: string, after: unknown, limit: number): Promise<Row[]> {
  const prefix = keyOf(table, "");
  const start = after === undefined ? undefined : idOf(after);
  const keys = (await kv.list(prefix)).map((key) => key.slice(prefix.length)).filter((id) => ID.test(id));
  const newestFirst = keys
    .sort()
    .reverse()
    .filter((id) => start === undefined || id < start);
  const rows: Row[] = [];
  for (const id of newestFirst.slice(0, limit)) {
    const row = await read(kv, table, id);
    if (row !== undefined) {
      rows.push(row);
    }
  }
  return rows;
}

const compare = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

const limitOf = (value: unknown, otherwise: number): number => {
  if (value === undefined) {
    return otherwise;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new TableRefusal("invalid");
  }
  return Math.min(value, otherwise);
};

export interface TableHost {
  readonly tables: Tables;
  readonly kv: KvCall;
  readonly now: () => number;
  readonly random: () => number;
}

/** The ids and rows operations of `db.*` and the generated actions. Each takes the arguments object the app sent and answers what the app is told. */
export const TABLE_OPS = {
  async list(host: TableHost, args: Row): Promise<{ rows: Row[] }> {
    tableOf(host.tables, args.table);
    const query = (args.query ?? {}) as { limit?: unknown; after?: unknown };
    return { rows: await scan(host.kv, args.table as string, query.after, limitOf(query.limit, MAX_ROWS)) };
  },
  async get(host: TableHost, args: Row): Promise<Row | null> {
    tableOf(host.tables, args.table);
    return (await read(host.kv, args.table as string, idOf(args.id))) ?? null;
  },
  async add(host: TableHost, args: Row): Promise<{ id: string }> {
    const table = tableOf(host.tables, args.table);
    const row = rowOf(table, args.row, true);
    const id = newId(host.now(), host.random);
    await host.kv.set(keyOf(args.table as string, id), row);
    return { id };
  },
  async update(host: TableHost, args: Row): Promise<{ id: string }> {
    const table = tableOf(host.tables, args.table);
    const id = idOf(args.id);
    const held = await read(host.kv, args.table as string, id);
    if (held === undefined) {
      throw new TableRefusal("not_found");
    }
    const { id: _id, ...rest } = held;
    const changes = rowOf(table, args.changes, false);
    await host.kv.set(keyOf(args.table as string, id), rowOf(table, { ...rest, ...changes }, true));
    return { id };
  },
  async remove(host: TableHost, args: Row): Promise<{ id: string }> {
    tableOf(host.tables, args.table);
    const id = idOf(args.id);
    if ((await read(host.kv, args.table as string, id)) === undefined) {
      throw new TableRefusal("not_found");
    }
    await host.kv.delete(keyOf(args.table as string, id));
    return { id };
  },
  async query(host: TableHost, args: Row): Promise<{ rows: Row[] }> {
    const table = tableOf(host.tables, args.table);
    const where = (args.where ?? {}) as Row;
    const order = (args.order ?? undefined) as { by?: unknown; dir?: unknown } | undefined;
    for (const name of Object.keys(where)) {
      if (table.fields[name] === undefined) {
        throw new TableRefusal("invalid");
      }
    }
    if (order?.by !== undefined && (typeof order.by !== "string" || table.fields[order.by] === undefined)) {
      throw new TableRefusal("invalid");
    }
    const all = await scan(host.kv, args.table as string, args.after, SCAN_ROWS);
    const matched = all.filter((row) => Object.entries(where).every(([name, value]) => row[name] === value));
    if (typeof order?.by === "string") {
      const by = order.by;
      const sign = order.dir === "desc" ? -1 : 1;
      matched.sort((a, b) => sign * compare(String(a[by] ?? ""), String(b[by] ?? "")));
    }
    return { rows: matched.slice(0, limitOf(args.limit, MAX_ROWS)) };
  },
  /** The generated `search` action: rows whose text fields hold every word of `q`, newest first. */
  async search(host: TableHost, args: Row): Promise<{ rows: Row[] }> {
    const table = tableOf(host.tables, args.table);
    if (typeof args.q !== "string" || args.q.trim() === "" || args.q.length > 200) {
      throw new TableRefusal("invalid");
    }
    const words = args.q
      .toLowerCase()
      .split(/\s+/u)
      .filter((word) => word !== "");
    const texts = Object.entries(table.fields)
      .filter(([, field]) => field.type === "text")
      .map(([name]) => name);
    const all = await scan(host.kv, args.table as string, undefined, SCAN_ROWS);
    const hay = (row: Row): string =>
      texts
        .map((name) => String(row[name] ?? ""))
        .join(" ")
        .toLowerCase();
    return { rows: all.filter((row) => words.every((word) => hay(row).includes(word))).slice(0, MAX_ROWS) };
  },
} as const;
