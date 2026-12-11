// Actions of an app (docs/specs/bundle/v1.md, rules 34 to 38): the named things Sylo can do in an app, and the parity check that a screen does nothing Sylo cannot.
// Every declared table has the generated actions of AUTO_ACTIONS; the manifest's `actions` adds custom ones, for logic beyond plain table edits.
import { type AppManifest, AUTO_ACTIONS } from "./manifest.ts";

export interface ActionInfo {
  readonly name: string;
  readonly says: string;
  readonly kind: "read" | "write";
  readonly args: string;
  /** `table` for a generated action over the app's tables, `custom` for one the manifest declares. */
  readonly from: "table" | "custom";
}

export interface ViewProblem {
  readonly path: string;
  readonly rule: number;
  readonly message: string;
}

const TABLE_ACTIONS: Readonly<Record<(typeof AUTO_ACTIONS)[number], Pick<ActionInfo, "says" | "kind" | "args">>> = {
  list: { says: "Rows of a table, newest first.", kind: "read", args: "{table, limit?, after?}" },
  get: { says: "One row of a table.", kind: "read", args: "{table, id}" },
  add: { says: "Adds a row to a table.", kind: "write", args: "{table, row}" },
  update: { says: "Changes fields of a row.", kind: "write", args: "{table, id, changes}" },
  remove: { says: "Deletes a row.", kind: "write", args: "{table, id}" },
  search: { says: "Rows whose text fields hold the words.", kind: "read", args: "{table, q}" },
};

/** The actions Sylo can call in an app: the generated ones when it declares a table, then its custom ones. */
export function appActions(app: AppManifest["app"]): ActionInfo[] {
  const out: ActionInfo[] = [];
  if (Object.keys(app.tables).length > 0) {
    for (const name of AUTO_ACTIONS) {
      out.push({ name, ...TABLE_ACTIONS[name], from: "table" });
    }
  }
  for (const [name, action] of Object.entries(app.actions)) {
    const args = Object.keys(action.args);
    out.push({ name, says: action.says, kind: action.kind, args: `{${args.join(", ")}}`, from: "custom" });
  }
  return out;
}

const APP_CALL = /\bapp\s*\.\s*call\s*\(\s*(["'`])([^"'`$\\\n]*)\1/g;
const KV_WRITE = /\bkv\s*\.\s*(?:set|delete)\s*\(\s*(?:(["'`])([^"'`$\\\n]*)\1)?/g;
const CALL_KV_WRITE = /\bcall\s*\(\s*(["'`])kv\.(?:set|delete)\1\s*,\s*\{[^}]*?\bkey\s*:\s*(?:(["'`])([^"'`$\\\n]*)\2)?/g;
const DB_TABLE = /\bdb\s*\.\s*table\s*\(\s*(["'`])([^"'`$\\\n]*)\1/g;
const CALL_DB = /\bcall\s*\(\s*(["'`])db\.(?:list|get|add|update|remove|query)\1\s*,\s*\{[^}]*?\btable\s*:\s*(["'`])([^"'`$\\\n]*)\2/g;

/**
 * Reads the screen's own files for what it does that Sylo cannot (rules 36 and 37): an `app.call` of an action the manifest does not have, a write to a key-value
 * entry outside the prefixes marked `uiOnly`, or a table the manifest does not declare. A call whose name or key is not a literal cannot be read, and a key-value write
 * must be: the check refuses what it cannot see.
 */
export function viewProblems(sources: Readonly<Record<string, string>>, app: AppManifest["app"]): ViewProblem[] {
  const actions = new Set(appActions(app).map((entry) => entry.name));
  const prefixes = (app.kv?.uiOnly ?? []).map((entry) => entry.prefix);
  const tables = new Set(Object.keys(app.tables));
  return Object.entries(sources).flatMap(([path, source]) =>
    [...callProblems(source, actions), ...kvProblems(source, prefixes), ...tableProblems(source, tables), ...fieldProblems(source, app.tables)].map(
      (found) => ({ path, ...found }),
    ),
  );
}

type Found = Omit<ViewProblem, "path">;

function callProblems(source: string, actions: ReadonlySet<string>): Found[] {
  return [...source.matchAll(APP_CALL)]
    .map((match) => match[2] ?? "")
    .filter((name) => !actions.has(name))
    .map((name) => ({ rule: 36, message: `app.call names "${name.slice(0, 40)}", which the manifest does not declare as an action` }));
}

function kvProblems(source: string, prefixes: readonly string[]): Found[] {
  const keys = [...[...source.matchAll(KV_WRITE)].map((match) => match[2]), ...[...source.matchAll(CALL_KV_WRITE)].map((match) => match[3])];
  return keys.flatMap((key): Found[] => {
    if (key === undefined) {
      return [{ rule: 37, message: "a kv write whose key is not a plain quoted text; Sylo cannot see what it covers" }];
    }
    return prefixes.some((prefix) => key.startsWith(prefix))
      ? []
      : [{ rule: 37, message: `a kv write to "${key.slice(0, 40)}" that no uiOnly prefix in app.kv covers` }];
  });
}

function tableProblems(source: string, tables: ReadonlySet<string>): Found[] {
  const names = [...[...source.matchAll(DB_TABLE)].map((match) => match[2]), ...[...source.matchAll(CALL_DB)].map((match) => match[3])];
  return names
    .filter((table) => !tables.has(table ?? ""))
    .map((table) => ({ rule: 37, message: `the screen uses table "${(table ?? "").slice(0, 40)}", which the manifest does not declare` }));
}

const TABLE_ALIAS = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\w+\s*\.\s*)*db\s*\.\s*table\s*\(\s*(["'`])([^"'`$\\\n]*)\2\s*\)/g;
const TABLE_WRITE = /(?:\b([A-Za-z_$][\w$]*)|\bdb\s*\.\s*table\s*\(\s*(["'`])([^"'`$\\\n]*)\2\s*\))\s*\.\s*(add|update)\s*\(/g;

/** The top-level keys of the object literal that starts at `at` (a `{`), or undefined when it is not one that can be read (a spread, a computed key). */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one scan of a literal, each branch a character class
function literalKeys(source: string, at: number): string[] | undefined {
  const keys: string[] = [];
  let depth = 0;
  let quote = "";
  let expectKey = true;
  for (let i = at; i < source.length; i++) {
    const c = source[i] as string;
    if (quote !== "") {
      if (c === "\\") {
        i++;
      } else if (c === quote) {
        quote = "";
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{" || c === "[" || c === "(") {
      depth++;
      if (depth === 1 && c !== "{") {
        return undefined;
      }
      continue;
    }
    if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) {
        return keys;
      }
      continue;
    }
    if (depth !== 1) {
      continue;
    }
    if (c === ",") {
      expectKey = true;
      continue;
    }
    if (expectKey && !/\s/.test(c)) {
      const key = /^(?:\.\.\.|\[)/.test(source.slice(i, i + 3))
        ? undefined
        : /^(?:([A-Za-z_$][\w$]*)|"([^"\n]*)"|'([^'\n]*)')\s*(:|,|\})/.exec(source.slice(i, i + 80));
      if (key === undefined || key === null) {
        return undefined;
      }
      keys.push(key[1] ?? key[2] ?? key[3] ?? "");
      i += key[0].length - 1 - (key[4] === ":" ? 0 : 1);
      expectKey = false;
    }
  }
  return undefined;
}

/**
 * A write the table's own schema refuses: `add({...})` or `update(id, {...})` on a declared table with a field the table does not declare. The pod refuses such a write with `invalid`, and a
 * screen that does not look at that sees a tick that never sticks. Only a literal object whose keys can be read is checked, through the table's name or a variable made from `db.table("name")`.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the writes, a short guard for each shape
function fieldProblems(source: string, tables: AppManifest["app"]["tables"]): Found[] {
  const alias = new Map<string, string>();
  for (const match of source.matchAll(TABLE_ALIAS)) {
    alias.set(match[1] as string, match[3] as string);
  }
  const out: Found[] = [];
  for (const match of source.matchAll(TABLE_WRITE)) {
    const name = match[3] ?? alias.get(match[1] ?? "");
    const table = name === undefined ? undefined : tables[name];
    if (table === undefined) {
      continue;
    }
    let at = (match.index ?? 0) + match[0].length;
    if (match[4] === "update") {
      // the object is the second argument: skip the id expression up to its comma at this level
      let depth = 0;
      let i = at;
      for (; i < source.length; i++) {
        const c = source[i] as string;
        if (c === "(" || c === "[" || c === "{") {
          depth++;
        } else if (c === ")" || c === "]" || c === "}") {
          if (depth === 0) {
            break;
          }
          depth--;
        } else if (c === "," && depth === 0) {
          break;
        }
      }
      at = i + 1;
    }
    while (/\s/.test(source[at] ?? "")) {
      at++;
    }
    if (source[at] !== "{") {
      continue;
    }
    for (const key of literalKeys(source, at) ?? []) {
      if (table.fields[key] === undefined) {
        out.push({
          rule: 37,
          message: `the screen writes field "${key.slice(0, 40)}" of table "${(name ?? "").slice(0, 40)}", which the table does not declare`,
        });
      }
    }
  }
  return out;
}
