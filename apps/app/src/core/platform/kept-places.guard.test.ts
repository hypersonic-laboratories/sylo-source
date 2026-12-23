// Where the app keeps things on a device, held in its source. The secure store is reached through ./storage.ts alone, which hands a phone build
// its own environment's names (./environment-store.ts): a module that imported the store itself would read and write another environment's.
// MMKV has no such view, so every store in it is shared by the environments that have the phone's app id: the ones in use are listed here, and
// a new one is a change to this list, made knowing that.
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** A file URL's path as TypeScript's file system names it: `B:/…` on Windows, `/…` elsewhere. */
function pathOf(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

const SRC = pathOf(new URL("../../", import.meta.url));
const sources = ts.sys
  .readDirectory(SRC, [".ts", ".tsx"])
  .map((file) => ({ name: file.slice(SRC.length), text: ts.sys.readFile(file) ?? "" }))
  .filter((file) => !/\.test\.tsx?$/.test(file.name));

/** The ids a file opens MMKV stores under, where each is written out; `?` for any other (one it is handed). */
function mmkvIds(text: string): string[] {
  const written = '{ id: "';
  return [...text.matchAll(/createMMKV\(([^)]*)\)/g)].map(([, given = ""]) =>
    given.startsWith(written) && given.endsWith('" }') ? given.slice(written.length, -3) : "?",
  );
}

/** The shelves a file opens by name (core/cache/shelf.ts `shelfNamed`, which makes an MMKV store of the name on a phone). */
function shelfIds(text: string, constants: ReadonlyMap<string, string>): string[] {
  return [...text.matchAll(/(?:shelfNamed|prepareShelfNamed)\(("[^"]+"|[A-Z_]+)[,)]/g)].map(([, id = ""]) =>
    id.startsWith('"') ? id.slice(1, -1) : (constants.get(id) ?? "?"),
  );
}

describe("the secure store", () => {
  it("is imported by the store module alone", () => {
    const importers = sources.filter((file) => /["']expo-secure-store["']/.test(file.text)).map((file) => file.name);
    expect(importers).toEqual(["core/platform/storage.ts"]);
  });

  it("is seen (the check can fail)", () => {
    expect(sources.length).toBeGreaterThan(500);
    expect(sources.find((file) => file.name === "core/platform/storage.ts")?.text).toContain('from "expo-secure-store"');
  });
});

describe("the MMKV stores", () => {
  it("are the ones listed: each is shared by every environment's build on one phone", () => {
    const opened = sources.flatMap((file) => mmkvIds(file.text).map((id) => `${id} (${file.name})`)).sort();
    expect(opened).toEqual([
      // a shelf's store, of the name it is asked for: the shelves are below
      "? (core/cache/shelf.ts)",
      // the app's settings and what its stores persist unsealed
      "sylo (state/storage.ts)",
      // the app's log, its sent marks and the build's remembered profile: the log is cleared at the sign-in that takes a shared phone
      "sylo-diagnostics (core/diagnostics/local-store.ts)",
      // which notices were seen and the previews switch
      "sylo-push (core/notifications/notice-seen.ts)",
      "sylo-push (core/notifications/notice-seen.ts)",
      "sylo-push (core/notifications/push-module.native.ts)",
      "sylo-push (core/notifications/push-module.native.ts)",
      // the cloud browser's screen size
      "sylo-screen (core/browser/screen.ts)",
    ]);
  });

  it("and the shelves are the ones listed: sealed by a device's keys, and another device's is wiped before anything is read", () => {
    const constants = new Map(
      sources.flatMap((file) => [...file.text.matchAll(/const ([A-Z_]+) = "(sylo-[a-z-]+)"/g)].map(([, name = "", id = ""]) => [name, id] as const)),
    );
    const shelves = [...new Set(sources.flatMap((file) => shelfIds(file.text, constants)))].sort();
    expect(shelves).toEqual(["sylo-cache", "sylo-cache-sample", "sylo-cache-stress", "sylo-people-photos", "sylo-remote", "sylo-vault-copy"]);
  });
});
