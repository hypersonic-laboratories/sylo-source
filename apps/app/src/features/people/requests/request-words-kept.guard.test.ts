// Another person's words, and a reply typed to them, are held in memory alone: nothing that holds or draws a card reaches a log, a count, a notice, the search, the
// composer's drafts or this device's storage. An import is how each of those is reached, so the imports are what this reads.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readdirSync, readFileSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL): string[];
  readFileSync(path: URL, encoding: "utf8"): string;
};
const sources = [
  ["./", /^/u],
  ["../../../core/people/", /^request/u],
].flatMap(([folder, named]) => {
  const at = new URL(folder as string, import.meta.url);
  const names = readdirSync(at).filter((name) => (named as RegExp).test(name) && !name.includes(".test."));
  return names.map((name) => [name, readFileSync(new URL(name, at), "utf8")] as const);
});
const KEEPS =
  /(?:from|import\()\s*["'][^"']*(?:state\/storage|mmkv|async-storage|secure-store|analytics|telemetry|\/diag|\/logs?\b|notif|notify|\/search\/|chat\/draft|\/cache\/|middleware)[^"']*["']/u;

describe("the words of a card", () => {
  it("are reached by nothing that keeps or sends them on", () => {
    expect(sources.length).toBeGreaterThan(12);
    expect(sources.filter(([, text]) => KEEPS.test(text) || /\bconsole\./u.test(text) || /\blocalStorage\b/u.test(text)).map(([path]) => path)).toEqual([]);
  });

  it("would be caught", () => {
    expect(KEEPS.test('import { kv } from "@/state/storage";')).toBe(true);
    expect(KEEPS.test('import { setDraft } from "@/features/chat/draft";')).toBe(true);
    expect(KEEPS.test('import { persist } from "zustand/middleware";')).toBe(true);
    expect(KEEPS.test('import { peopleTapped } from "./request-open";')).toBe(false);
  });
});
