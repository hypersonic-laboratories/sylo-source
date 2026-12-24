// The guard over the export's map: every kind of record your Sylo seals anywhere in the edge's sources is named by the map, exported or left
// out on purpose, and the map names nothing the edge doesn't write. Read from the sources themselves, so a kind added there fails here until
// the export says what it does with it. The blobs the edge writes are the browser's logins, which the export leaves out, and a file's pieces,
// which it doesn't take yet; another fails here too, as the export reads none.
import { describe, expect, it } from "vitest";
import { BACKEND_KINDS, mapped, NOT_YET_KINDS, RECORD_MAP, SYLO_ONLY_KINDS } from "./record-map.ts";

interface NodeFs {
  readdirSync(path: URL, options: { readonly recursive: true }): string[];
  readFileSync(path: URL, encoding: "utf8"): string;
}

const process = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = process.getBuiltinModule("node:fs") as NodeFs;
const EDGE = new URL("../../../../edge/src/", import.meta.url);

/** Every source file of the edge but its tests, by its path under src. */
function sources(): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of fs.readdirSync(EDGE, { recursive: true })) {
    if (path.endsWith(".ts") && !path.endsWith(".test.ts") && !path.includes("test-")) {
      files.set(path, fs.readFileSync(new URL(path, EDGE), "utf8"));
    }
  }
  return files;
}

/** The members of `recordKinds` in sealed-store.ts, by name. */
function recordKinds(store: string): Map<string, string> {
  const body = store.match(/export const recordKinds = \{([^}]*)\}/)?.at(1) ?? "";
  return new Map([...body.matchAll(/(\w+): "([a-z_-]+)"/g)].map(([, name = "", kind = ""]) => [name, kind]));
}

/** A string constant of `file`, as `const NAME = "value"`. */
function constant(file: string, name: string): string | undefined {
  return file.match(new RegExp(`const ${name} = "([^"]+)"`))?.at(1);
}

/** The kinds a `kind` expression in a record's context can be, or undefined when this guard can't tell (and fails). */
function kindsOf(expression: string, file: string, before: string, kinds: Map<string, string>): string[] | undefined {
  const literal = expression.match(/^"([a-z_-]+)"$/)?.at(1);
  if (literal !== undefined) {
    return [literal];
  }
  const member = expression.match(/^recordKinds\.(\w+)$/)?.at(1);
  if (member !== undefined) {
    const kind = kinds.get(member);
    return kind === undefined ? undefined : [kind];
  }
  // a choice of two literals, as a locked item's record is a folder's or a file's by its id
  const either = expression.match(/\?\s*"([a-z_-]+)"\s*:\s*"([a-z_-]+)"$/);
  if (either !== null) {
    return [either[1] ?? "", either[2] ?? ""];
  }
  if (/^[A-Z_]+$/.test(expression)) {
    const kind = constant(file, expression);
    return kind === undefined ? undefined : [kind];
  }
  if (expression === "REACTION_KEEPING[from].kind") {
    const table = file.match(/const REACTION_KEEPING = \{([\s\S]*?)\} as const/)?.at(1) ?? "";
    return [...table.matchAll(/kind: recordKinds\.(\w+)/g)].flatMap(([, name = ""]) => (kinds.has(name) ? [kinds.get(name) ?? ""] : []));
  }
  if (expression === "kind") {
    // a context made for a kind its function's parameter names, as a union of literals
    const union = [...before.matchAll(/\(kind: ((?:"[a-z_-]+"(?: \| )?)+)\)/g)].at(-1)?.[1];
    return union === undefined ? undefined : [...union.matchAll(/"([a-z_-]+)"/g)].map(([, kind = ""]) => kind);
  }
  return undefined;
}

/** The scope a `scope` expression names. */
function scopeOf(expression: string, file: string): string | undefined {
  return expression.match(/^"([a-z]+)"$/)?.at(1) ?? (/^[A-Z_]+$/.test(expression) ? constant(file, expression) : undefined);
}

/**
 * Every scope and kind the edge seals a record under, and each place it does so that this guard couldn't read. Every `use:` in the sources
 * is looked at, whatever its object's shape: one that says `"record"` must name its scope and kind in a way read here, and one whose value
 * this guard can't tell (a constant that is "record", or any other name) fails too. Type members (`use: "record";`), function parameters
 * and comments are not contexts.
 */
function written(files: ReadonlyMap<string, string> = sources()): { readonly found: Set<string>; readonly unread: string[] } {
  const kinds = recordKinds(files.get("sealed-store.ts") ?? "");
  const found = new Set<string>();
  const unread: string[] = [];
  for (const [path, file] of files) {
    for (const match of file.matchAll(/\buse\s*:\s*([^,;}\n]+)([,;}\n])/g)) {
      const what = usageOf(match, file);
      const read = what === "record" ? contextOf(file, match.index ?? 0, kinds) : undefined;
      unread.push(...(what !== "none" && read === undefined ? [`${path}: ${match[0].trim()}`] : []));
      read?.forEach((key) => {
        found.add(key);
      });
    }
  }
  const sealed = [...kinds.values()].filter((kind) => [...found].some((key) => key.endsWith(`/${kind}`)));
  unread.push(...[...kinds.values()].filter((kind) => !sealed.includes(kind)).map((kind) => `recordKinds.${kind}: sealed nowhere this guard can see`));
  return { found, unread };
}

/** Whether the context around `index` is one handed to `reseal`: a record already sealed under a kind named where it was made, sealed again as it is. */
function resealed(file: string, index: number): boolean {
  return /\breseal(?:\?\.)?\($/.test(file.slice(0, Math.max(0, openingOf(file, index))));
}

/** What one `use:` in the sources is: a record's context, no context of a record, or one this guard can't tell. */
function usageOf(match: RegExpMatchArray, file: string): "record" | "none" | "unknown" {
  const value = (match[1] ?? "").trim();
  const line = file.slice(file.lastIndexOf("\n", match.index) + 1, match.index).trim();
  const comment = line.startsWith("//") || line.startsWith("*") || line.startsWith("/*");
  if (comment || match[2] === ";" || value.startsWith("(") || resealed(file, match.index ?? 0)) {
    return "none";
  }
  const literal = value.match(/^"([^"]*)"$/)?.at(1);
  if (literal !== undefined) {
    return literal === "record" ? "record" : "none";
  }
  const named = /^[A-Za-z_$][\w$.]*$/.test(value) ? constant(file, value) : undefined;
  return named !== undefined && named !== "record" ? "none" : "unknown";
}

const DEPTH: Readonly<Record<string, number>> = { "{": 1, "(": 1, "[": 1, "}": -1, ")": -1, "]": -1 };

/** Where the `{` of the object literal around `index` is, or -1. */
function openingOf(file: string, index: number): number {
  let depth = 0;
  for (let at = index; at >= 0; at -= 1) {
    if (file[at] === "{" && depth === 0) {
      return at;
    }
    depth -= file[at] === "{" || file[at] === "}" ? (DEPTH[file[at] ?? ""] ?? 0) : 0;
  }
  return -1;
}

/** The body of the object literal around `index`: from its `{` to the `}` that closes it. */
function objectAround(file: string, index: number): string | undefined {
  const start = openingOf(file, index);
  for (let at = start + 1, open = 1; start >= 0 && at < file.length; at += 1) {
    open += file[at] === "{" || file[at] === "}" ? (DEPTH[file[at] ?? ""] ?? 0) : 0;
    if (open === 0) {
      return file.slice(start + 1, at);
    }
  }
  return undefined;
}

/** An object literal's own members, `name: expression`, a shorthand `name` standing for itself. */
function members(body: string): Map<string, string> {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of body) {
    depth += DEPTH[char] ?? 0;
    if (char === "," && depth === 0) {
      parts.push(part);
      part = "";
    } else {
      part += char;
    }
  }
  parts.push(part);
  return new Map(
    parts.flatMap((each) => {
      const member = each.trim().match(/^(\w+)(?:\s*:\s*([\s\S]+))?$/);
      return member === null ? [] : [[member[1] ?? "", (member[2] ?? member[1] ?? "").trim()] as const];
    }),
  );
}

/** The `scope/kind` keys the record context around `index` names, or undefined when this guard can't read it. */
function contextOf(file: string, index: number, kinds: Map<string, string>): string[] | undefined {
  const body = objectAround(file, index);
  const named = body === undefined ? undefined : members(body);
  const scope = scopeOf(named?.get("scope") ?? "", file);
  const kind = named?.get("kind");
  const each = kind === undefined ? undefined : kindsOf(kind, file, file.slice(0, index), kinds);
  return scope === undefined || each === undefined || each.length === 0 ? undefined : each.map((one) => `${scope}/${one}`);
}

describe("the export's map of record kinds", () => {
  it("names every kind of record the edge seals, and each place it seals one reads", () => {
    const { found, unread } = written();
    expect(unread).toEqual([]);
    const unmapped = [...found].filter((key) => {
      const [scope = "", kind = ""] = key.split("/");
      return mapped(scope, kind) === undefined;
    });
    expect(unmapped).toEqual([]);
    expect(found.size).toBeGreaterThanOrEqual(15);
  });

  it("names nothing the edge doesn't seal, and each kind once", () => {
    const { found } = written();
    const keys = RECORD_MAP.map((entry) => `${entry.scope}/${entry.kind}`);
    expect(keys.filter((key) => !found.has(key))).toEqual([]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reads from the backend only kinds your Sylo sends it, and says what it does with the rest", () => {
    expect(BACKEND_KINDS.map((entry) => `${entry.scope}/${entry.kind}`)).toEqual([
      "conversation/erasure",
      "conversation/message",
      "core/note",
      "core/source",
      "core/source-body",
      "core/page",
      "core/profile",
      "core/keeping",
      "core/brief",
      "core/autonomy",
      "core/stickers",
      "core/journal-entry",
      "core/journal-day",
      "core/journal-item",
      "core/journal-period",
      "core/todos",
      "connectors/connection",
    ]);
    expect(SYLO_ONLY_KINDS.every((entry) => entry.disposition.how === "sylo-only")).toBe(true);
    expect(NOT_YET_KINDS.every((entry) => entry.disposition.how === "not-yet")).toBe(true);
  });

  it("sees a kind the edge seals in a context of any shape: keys in another order, across lines, or a use it can't read", () => {
    const edge = sources();
    const added = (path: string, source: string) => {
      const { found, unread } = written(new Map([...edge, [path, source]]));
      return unread.length > 0 || [...found].some((key) => mapped(key.split("/")[0] ?? "", key.split("/")[1] ?? "") === undefined);
    };
    expect(added("widgets.ts", 'const ctx = (id: string) => ({ use: "record", kind: "widget", scope: "core", id, version: 1 });\n')).toBe(true);
    expect(
      added(
        "gadgets.ts",
        'function ctx(id: string) {\n  return {\n    use: "record",\n    scope: "core",\n    kind: "gadget",\n    id,\n    version: 1,\n  };\n}\n',
      ),
    ).toBe(true);
    expect(added("things.ts", 'const ctx = { use: "record", scope: "core", kind: thingKind(), id, version: 1 };\n')).toBe(true);
    expect(added("held.ts", 'const USE = "record";\nconst ctx = { use: USE, scope: "core", kind: "held", id, version: 1 };\n')).toBe(true);
    // a record sealed again carries the kind it was made with; the same context handed to anything else is one this guard can't read
    const again = '{ use: "record", scope, kind, id: record, version }';
    expect(added("again.ts", `const sealed = this.#sealer?.reseal?.(${again}, envelope);\n`)).toBe(false);
    expect(added("again.ts", `const sealed = this.#sealer.seal(${again}, body);\n`)).toBe(true);
    expect(added("again.ts", `const sealed = sealer.reseal(row, seal(${again}, body));\n`)).toBe(true);
    // a kind the map already names, in another shape, passes
    expect(added("notes-again.ts", 'const ctx = {\n  kind: "note",\n  use: "record",\n  scope: "core",\n  id,\n  version: 1,\n};\n')).toBe(false);
  });

  // The browser's logins are sign-in sessions with sites, which only the person's box uses: an export would carry them as credentials in the
  // clear, so it leaves them out on purpose.
  it("finds no blob written in the edge but the browser's logins, which the export leaves out", () => {
    const writers = [...sources()].filter(([, file]) => /put_blob|putBlob|\/v1\/blobs/.test(file)).map(([path]) => path.replaceAll("\\", "/"));
    // A file's pieces and words are blobs too (an upload writes them as they arrive, files/uploads.ts; the Locked folder's, files/locked/lock-desk.ts), and a call's recording parts, which the export doesn't take yet. A home keeps the blobs those
    // write in its own folder (at-home/backend.ts), which writes none of its own, and sends its backups through its keeper (at-home/keeper.ts):
    // packages of its whole storage, sealed, which no export reads; and a device's own blobs through its channel (at-home/channel-records.ts).
    // A move to a computer writes its package the same way (sylo.ts), and the computer reads the backend's blobs and deletes them after
    // (at-home/move.ts), writing none. On staging a document's body and thumbnail are `core` blobs too (files/docs-move.ts), which the export doesn't take yet.
    expect(writers.sort()).toEqual([
      "at-home/backend.ts",
      "at-home/channel-records.ts",
      "at-home/keeper.ts",
      "at-home/move.ts",
      "box/logins.ts",
      "files/docs-move.ts",
      "files/files-desk.ts",
      "files/locked/lock-desk.ts",
      "files/uploads.ts",
      "phone/recordings.ts",
      "sylo-backend.ts",
      "sylo.ts",
    ]);
  });
});
