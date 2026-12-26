// A Sylo's package carries every table of its storage (apps/edge/src/package.ts), and its tests prove it with a fixture row for each table
// a started object holds. A table a desk makes only on first use, or only at home, isn't in a started object: this reads the edge's source
// for every table it makes and fails for one with no fixture row, so a new table can't move without being carried.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const EDGE_SRC = fileURLToPath(new URL("../../apps/edge/src/", import.meta.url));

/** The tables the fixture has a row for: each a member of its own in what `fixtureRows` returns. */
function fixtureTables(): Set<string> {
  const source = readFileSync(join(EDGE_SRC, "package-fixtures/rows.ts"), "utf8");
  const rows = source.slice(source.indexOf("export function fixtureRows"), source.indexOf("export function fixtureKv"));
  return new Set([...rows.matchAll(/^ {4}([a-z]\w*): \{/gm)].map(([, table]) => table as string));
}

/** The names a frozen list of strings writes out, `const <name>: readonly string[] = Object.freeze([...])`, in a source file. */
function frozenList(source: string, name: string): string | undefined {
  return source.match(new RegExp(`const ${name}: readonly string\\[\\] = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`))?.[1];
}

/**
 * The object's own tables, which no package carries: `OWN_TABLES` in package.ts. A list spread into it (`...OWN_CHAT_TABLES`) is read where
 * package.ts imports it from, so each of its names counts as written there, and one that can't be found fails rather than counting none.
 */
function ownTables(): Set<string> {
  const source = readFileSync(join(EDGE_SRC, "package.ts"), "utf8");
  const listed = frozenList(source, "OWN_TABLES");
  if (listed === undefined) {
    throw new Error("package.ts lists no OWN_TABLES");
  }
  const tables = [...listed.matchAll(/"([^"]+)"/g)].map(([, table]) => table as string);
  for (const [, spread] of listed.matchAll(/\.\.\.([A-Z_]+)/g)) {
    const from = source.match(new RegExp(`import \\{[^}]*\\b${spread}\\b[^}]*\\} from "(\\./[^"]+)"`))?.[1];
    const inner = from === undefined ? undefined : frozenList(readFileSync(join(EDGE_SRC, from), "utf8"), spread as string);
    if (inner === undefined) {
      throw new Error(`package.ts spreads ${spread} into OWN_TABLES, but no file it imports lists it`);
    }
    tables.push(...[...inner.matchAll(/"([^"]+)"/g)].map(([, table]) => table as string));
  }
  return new Set(tables);
}

/**
 * Files whose tables are not in a person's Sylo's storage: the news pool's, a phone call's and a chat's own objects, and a dev user's plaintext store,
 * which has no keys and never moves.
 */
const NOT_THE_SYLOS = new Set(["chat/chat-store.ts", "news-pool.ts", "phone/call-object.ts", "plain-store.ts"]);

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.startsWith("test-") ? [path] : [];
  });
}

describe("the package's fixture", () => {
  it("has a row for every table the edge's Sylo makes", () => {
    const made = new Map<string, string>();
    for (const file of sourceFiles(EDGE_SRC)) {
      const name = relative(EDGE_SRC, file);
      if (NOT_THE_SYLOS.has(name)) {
        continue;
      }
      for (const [, table] of readFileSync(file, "utf8").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([A-Za-z]\w*)/g)) {
        made.set(table as string, name);
      }
    }
    expect(made.size).toBeGreaterThan(100);
    const fixture = fixtureTables();
    const own = ownTables();
    expect(own.has("chain_heads")).toBe(true);
    expect(own.has("own_chats")).toBe(true);
    const missing = [...made].filter(([table]) => !fixture.has(table) && !own.has(table)).map(([table, file]) => `${table} (${file})`);
    expect(missing, "give each a row in fixtureRows, apps/edge/src/package-fixtures/rows.ts").toEqual([]);
  });
});
