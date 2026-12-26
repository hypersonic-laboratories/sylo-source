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

const SHELVES = /(?:shelfNamed|prepareShelfNamed)\(("[^"]+"|[A-Z_]+)[,)]/g;
const PRIVATE_SHELVES = /privateShelfNamed\(("[^"]+"|[A-Z_]+)[,)]/g;

/** The shelves a file opens by name (core/cache/shelf.ts `shelfNamed`, which makes an MMKV store of the name on a phone, or `privateShelfNamed`). */
function shelfIds(text: string, constants: ReadonlyMap<string, string>, opens = SHELVES): string[] {
  return [...text.matchAll(opens)].map(([, id = ""]) => (id.startsWith('"') ? id.slice(1, -1) : (constants.get(id) ?? "?")));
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
      // which notices and chat alerts were seen (message ids alone, never words), the previews switch, and whether chats were on at the last start
      // (the alert keys item is wiped on a first run and once chats turn off)
      "sylo-push (core/notifications/alert-seen.ts)",
      "sylo-push (core/notifications/alert-seen.ts)",
      "sylo-push (core/notifications/notice-seen.ts)",
      "sylo-push (core/notifications/notice-seen.ts)",
      "sylo-push (core/notifications/push-module.native.ts)",
      "sylo-push (core/notifications/push-module.native.ts)",
      "sylo-push (core/notifications/push-module.native.ts)",
      // the cloud browser's screen size
      "sylo-screen (core/browser/screen.ts)",
    ]);
  });

  const constants = new Map(
    sources.flatMap((file) => [...file.text.matchAll(/const ([A-Z_]+) = "(sylo-[a-z-]+)"/g)].map(([, name = "", id = ""]) => [name, id] as const)),
  );

  // sylo-chats-owed is the one that isn't sealed: it holds one word, that a wipe of the chats is owed, and nothing of anyone's (core/chats/chat-shelf.test.ts)
  it("and the shelves are the ones listed: sealed by a device's keys, and another device's is wiped before anything is read", () => {
    const shelves = [...new Set(sources.flatMap((file) => shelfIds(file.text, constants)))].sort();
    expect(shelves).toEqual([
      "sylo-cache",
      "sylo-cache-sample",
      "sylo-cache-stress",
      "sylo-chats-owed",
      "sylo-people-photos",
      "sylo-remote",
      "sylo-vault-copy",
    ]);
  });

  it("and those that no backup of the phone may hold lie in the folder the phone leaves out of them, on both systems", () => {
    const shelves = [...new Set(sources.flatMap((file) => shelfIds(file.text, constants, PRIVATE_SHELVES)))].sort();
    expect(shelves).toEqual(["sylo-chats"]);
    const native = (file: string): string => ts.sys.readFile(`${SRC}../modules/sylo-keys/${file}`) ?? "";
    // an iPhone's folder is marked before its path is given to anyone, and a mark that fails gives none
    const swift = native("ios/SyloKeysModule.swift");
    const made = swift.slice(swift.indexOf("private func privateFolder("));
    const body = made.slice(0, made.indexOf("\n}\n"));
    expect(body).toMatch(/isExcludedFromBackup = true\s+try folder\.setResourceValues\(values\)\s+return folder\.path$/);
    const kotlin = native("android/src/main/java/expo/modules/sylo/keys/SyloKeysModule.kt");
    const folder = kotlin.slice(kotlin.indexOf("private fun privateFolder("));
    expect(folder.slice(0, folder.indexOf("\n  }\n"))).toContain('File(File(context.noBackupFilesDir, "sylo-private"), name)');
  });
});
