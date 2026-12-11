import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { codesMatching, loginsMatching, rowEnters } from "./logins-search.ts";
import { MANY_CHUNK, MANY_LOGINS, manyLoginChunks } from "./samples.ts";
import type { VaultLogin } from "./types.ts";

// the app's tests have no Node types: the one call this makes, typed here (as ui/list-place/list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
/** Code only: comments that explain what is absent may name it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const login = (id: string, domain: string, account: string, find?: string): VaultLogin =>
  ({ id, site: { domain }, account, ...(find === undefined ? {} : { find }) }) as unknown as VaultLogin;

const logins = [
  login("a", "github.com", "Ada@Example.com", "github.com ada@example.com work"),
  login("b", "bank.example", "ada", "bank.example ada"),
  login("c", "news.test", "grace"),
];

describe("searching the logins", () => {
  it("an empty query is every login, the list itself", () => {
    expect(loginsMatching(logins, "")).toBe(logins);
    expect(loginsMatching(logins, "   ")).toBe(logins);
  });

  it("holds the logins whose labels have every word, in the list's order", () => {
    expect(loginsMatching(logins, "ada").map((each) => each.id)).toEqual(["a", "b"]);
    expect(loginsMatching(logins, "ADA github").map((each) => each.id)).toEqual(["a"]);
    expect(loginsMatching(logins, "zzz")).toEqual([]);
  });

  it("finds a login that came without its label text by its site and account", () => {
    expect(loginsMatching(logins, "news grace").map((each) => each.id)).toEqual(["c"]);
  });
});

describe("the page's list", () => {
  it("animates in only the rows added since it was shown, and only for a short list", () => {
    const known = new Set(["a"]);
    expect(rowEnters(true, known, "a")).toBe(false);
    expect(rowEnters(true, known, "b")).toBe(true);
    expect(rowEnters(false, known, "b")).toBe(false);
  });
});

describe("searching the codes", () => {
  const codes = [
    { id: "c1", kind: "code", site: { domain: "github.com" }, account: "a···@example.com", savedAt: 1 },
    { id: "c2", kind: "code", site: { domain: "example.org" }, account: "bob", title: "Work", savedAt: 2 },
  ] as const;

  it("an empty query is every code; a query keeps those whose site, account or title hold every word", () => {
    expect(codesMatching(codes as never, " ")).toBe(codes);
    expect(codesMatching(codes as never, "git").map((each) => each.id)).toEqual(["c1"]);
    expect(codesMatching(codes as never, "work ORG").map((each) => each.id)).toEqual(["c2"]);
    expect(codesMatching(codes as never, "zzz")).toEqual([]);
  });
});

describe("the Logins page wiring, for a Vault of thousands", () => {
  const screen = code(fs.readFileSync(filePathOf(new URL("./VaultScreen.tsx", import.meta.url)), "utf8"));
  const parts = code(fs.readFileSync(filePathOf(new URL("./parts.tsx", import.meta.url)), "utf8"));

  it("filters on the deferred query, so a keystroke never waits on the whole list", () => {
    expect(screen).toMatch(/const asked = useDeferredValue\(query\);/);
    expect(screen).toMatch(/loginsMatching\(logins, asked\)/);
  });

  it("draws the rows through the page's windowed list with stable keys, each a memoised row given one shared open function", () => {
    expect(screen).toMatch(/list=\{pageList\(\{/);
    expect(screen).toMatch(/keyExtractor: \(login: VaultLogin\) => login\.id/);
    expect(screen).toMatch(/onOpen=\{open\}/);
    expect(parts).toMatch(/export const LoginRow = memo\(/);
  });
});

describe("the dev `many` seed", () => {
  const chunks = manyLoginChunks(Date.UTC(2026, 10, 9));
  const ALLOWED = new Set(["id", "kind", "site", "account", "savedAt", "method", "provider", "hasPassword", "lastUsed", "find"]);

  it("is 1,601 logins in chunks of a hundred, the oldest chunk first, each later one newer", () => {
    expect(chunks.flat()).toHaveLength(MANY_LOGINS);
    expect(chunks.slice(0, -1).every((chunk) => chunk.length === MANY_CHUNK)).toBe(true);
    expect(chunks[0]?.at(-1)?.site.domain).toBe("site1601.example.com");
    expect(chunks.at(-1)?.[0]?.site.domain).toBe("site0001.example.com");
    expect(chunks.at(-1)).toHaveLength(MANY_LOGINS % MANY_CHUNK);
  });

  it("holds labels only: a seed sample carries no key beyond the row type's", () => {
    for (const each of chunks.flat()) {
      for (const key of Object.keys(each)) expect(ALLOWED.has(key), key).toBe(true);
    }
    expect(new Set(chunks.flat().map((each) => each.id)).size).toBe(MANY_LOGINS);
  });
});
