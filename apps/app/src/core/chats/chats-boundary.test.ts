// A chat between two people is theirs: no text of it reaches a Sylo, a tool or a package of the person's home (the chats spec, rule 34). What this phone keeps
// of its chats (./chat-shelf.ts) is reached from this folder alone, and from the device where it wipes it, and lies under a scope that no session, task,
// browser login or home is ever handed the keys of. A web device may hold it, but what is kept here never leaves the phone. The session holds the chats for the
// screens, which reach what ./face.ts names through the hooks, and nothing else. A browser given its chats (rule 55) keeps them in the app origin's IndexedDB,
// sealed by its key page, which the private shelf alone hands out, and reaches its keys through ./web-chats.ts alone, which the session makes it with.
import { describe, expect, it } from "vitest";
import { CHATS_SCOPE } from "../cache/device-sealer.ts";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readdirSync, readFileSync, statSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const { join, relative } = node.getBuiltinModule("node:path") as { join(...parts: string[]): string; relative(from: string, to: string): string };

// read by name, since the naming rule refuses the property in a type of our own
const pathOfUrl = Reflect.get(node.getBuiltinModule("node:url") as object, "fileURLToPath") as (url: URL) => string;
const ROOT = pathOfUrl(new URL("../../../../../", import.meta.url));
const SKIPPED: ReadonlySet<string> = new Set(["node_modules", "dist", "target", ".wrangler", ".expo", ".git", "build", "coverage"]);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
/** An import or a require of anything in this folder, by any path that names it, and which file of it. */
const REACHES_CHATS = /(?:from\s+|import\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*(?:core|\.\.)\/chats(?:\/([\w.-]*)|["'])/g;
/** What the screens may import, from where they are. */
const FACE: ReadonlySet<string> = new Set(["face", "face.ts", "use-chats", "use-chats.ts"]);
const SCREENS = /^apps\/app\/src\/(?:app|features|session)\//;
/**
 * A dev run that drives the app's own group client on scripted phones, for dev test accounts alone, carries this line. It refuses production's addresses,
 * isn't deployed and is left out of the public copy: no tool of a person's home or Sylo. A sibling test that stays in this repository pins which files may
 * carry it, file by file; here, nothing but another marked file may import one, so another script in tools/ is still caught.
 */
const DEV_RUN_MARK = "// chats-boundary: a dev run of the app's own client, for dev test accounts alone";
/** A request to the desktop app's store of the chats: a route of its scheme's `shelf/`, written in a string. */
const SPEAKS_TO_THE_STORE = /["'`]shelf\//;
/** An import of `file` by its name, bare imports included. */
const importsFile = (text: string, file: string): boolean => {
  const stem = file.replace(/\.[cm]?[jt]sx?$/, "").replaceAll(".", "\\.");
  return new RegExp(`(?:from\\s+|import\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)["'][^"']*/${stem}(?:\\.[cm]?[jt]sx?)?["']`).test(text);
};

function sources(folder: string, found: string[] = []): string[] {
  for (const name of readdirSync(folder)) {
    if (SKIPPED.has(name)) {
      continue;
    }
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      sources(path, found);
    } else if (SOURCE.test(name)) {
      found.push(path);
    }
  }
  return found;
}

const named = (path: string): string => relative(ROOT, path).replaceAll("\\", "/");
/** What the file `path` imports of this folder that it may not. */
const reached = (path: string, text: string): string[] =>
  [...text.matchAll(REACHES_CHATS)].flatMap(([, file = ""]) => (SCREENS.test(path) && FACE.has(file) ? [] : [`${path}: ${file}`]));
/** The names in the list `name` of a source file, as it is written there. */
function listed(file: string, name: string): string[] {
  const list = readFileSync(join(ROOT, file), "utf8").split(`const ${name}`)[1]?.split(";")[0] ?? "";
  return [...list.matchAll(/"([a-z]+)"/g)].map(([, scope = ""]) => scope);
}

describe("this phone's chats", () => {
  it("are reached from their own folder, from the device where it wipes them, from the session that makes them, and by the screens through their face alone", () => {
    const all = ["apps", "packages", "tools", "crypto/wasm/ts"].flatMap((folder) => sources(join(ROOT, folder)));
    expect(all.some((path) => named(path).startsWith("apps/edge/src/"))).toBe(true);
    // the app's own tests may look at what is kept
    const marked = new Set(all.filter((path) => readFileSync(path, "utf8").split("\n").includes(DEV_RUN_MARK)).map(named));
    const outside = all.filter(
      (path) => !(named(path).startsWith("apps/app/src/core/chats/") || /^apps\/app\/.*\.test\.tsx?$/.test(named(path)) || marked.has(named(path))),
    );
    // a dev run is a script in tools/, never code that is deployed
    expect([...marked].filter((path) => path.split("/")[0] !== "tools")).toEqual([]);
    // nothing but another dev run imports one: through it a script would hold the client and what is kept
    const names = [...marked].map((path) => path.split("/").at(-1) ?? path);
    expect(all.filter((path) => !marked.has(named(path)) && names.some((file) => importsFile(readFileSync(path, "utf8"), file))).map(named)).toEqual([]);
    const reaching = outside.flatMap((path) => reached(named(path), readFileSync(path, "utf8")));
    expect(reaching.sort()).toEqual([
      "apps/app/src/core/device/this-device.ts: chat-shelf.ts",
      "apps/app/src/session/owner.ts: chats",
      "apps/app/src/session/owner.ts: phone-socket",
      "apps/app/src/session/owner.ts: web-chats",
    ]);
    expect(readFileSync(join(ROOT, "apps/app/src/core/device/this-device.ts"), "utf8")).toContain('import { wipeChatsOf } from "../chats/chat-shelf.ts";');
  });

  // In the desktop window the store is the app's own (core/cache/window-shelf.ts over the scheme's `shelf/` routes; the chats spec, rule 54.1). It is
  // handed out by the private shelf alone, which only this folder asks for (core/platform/kept-places.guard.test.ts), and no other code, here or in a
  // package or a tool, speaks to those routes. Its Rust twin is apps/desktop/src-tauri/src/chats/tests.rs.
  it("lie, in the desktop window, in the app's own store, which the private shelf alone hands out", () => {
    const all = ["apps", "packages", "tools", "crypto/wasm/ts"].flatMap((folder) => sources(join(ROOT, folder)));
    const code = all.filter((path) => !/\.test\.tsx?$/.test(named(path)));
    expect(code.filter((path) => importsFile(readFileSync(path, "utf8"), "window-shelf.ts")).map(named)).toEqual(["apps/app/src/core/cache/shelf.ts"]);
    expect(code.filter((path) => SPEAKS_TO_THE_STORE.test(readFileSync(path, "utf8"))).map(named)).toEqual(["apps/app/src/core/cache/window-shelf.ts"]);
    // a way in would be seen
    expect(importsFile('import { windowShelf } from "../cache/window-shelf.ts";', "window-shelf.ts")).toBe(true);
    expect(importsFile('import { windowShelf } from "@/core/cache/window-shelf";', "window-shelf.ts")).toBe(true);
    expect(SPEAKS_TO_THE_STORE.test('door("shelf/get/sylo-chats/owner", "")')).toBe(true);
    expect(SPEAKS_TO_THE_STORE.test("const path = `shelf/open/sylo-chats`;")).toBe(true);
    expect(SPEAKS_TO_THE_STORE.test('import { shelfNamed } from "../cache/shelf.ts";')).toBe(false);
  });

  // The window has chats only where the build turns them on there too (`RELEASE.chatsDesktop`, the chats spec, rule 54), and a browser only behind a switch of
  // its own (`RELEASE.chatsWeb`, rule 55): the session alone reads them, and hands them to `chatsHere` with the window's socket, which a browser's chats open
  // too, the pass or proof offered as a subprotocol (rules 37 and 55.7).
  it("are made in the desktop window behind a switch of their own, which the session alone reads, with the window's own socket", () => {
    const all = ["apps", "packages", "tools", "crypto/wasm/ts"].flatMap((folder) => sources(join(ROOT, folder)));
    const code = all.filter((path) => !/\.test\.tsx?$/.test(named(path)));
    // what the code says, its comments left out
    const said = (path: string): string =>
      readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
        .join("\n");
    const reads = code.filter((path) => /\bchatsDesktop\b/.test(said(path))).map(named);
    expect(reads.sort()).toEqual(["apps/app/src/release.ts", "apps/app/src/session/owner.ts"]);
    const readsWeb = code.filter((path) => /\bchatsWeb\b/.test(said(path))).map(named);
    expect(readsWeb.sort()).toEqual(["apps/app/src/release.ts", "apps/app/src/session/owner.ts"]);
    const owner = readFileSync(join(ROOT, "apps/app/src/session/owner.ts"), "utf8");
    const made = owner.split("chatsHere({")[1]?.split("})")[0] ?? "";
    expect(made).toContain("enabled: RELEASE.chats &&");
    // and on a Mac only from macOS 26 (release.ts `chatsDesktopHolds`), the app's facts asked only in a build that has them in the window at all
    expect(made).toContain("desktop: RELEASE.chatsDesktop && WINDOW_HOLDS_CHATS,");
    expect(owner).toMatch(
      /const WINDOW_HOLDS_CHATS: boolean = DESKTOP && RELEASE\.chatsDesktop && chatsDesktopHolds\(askHostFacts\(windowNative\(\)\?\.door\)\);/,
    );
    expect(made).toContain("web: RELEASE.chatsWeb,");
    expect(made).toContain("open: DESKTOP || isWebChats ? openWindowSocket : openPhoneSocket,");
    // a browser's source is made only behind its switch, from its key page
    expect(owner).toMatch(/if \(!RELEASE\.chatsWeb \|\| !isWebPaired \|\| webKeyPage === undefined/);
    expect(
      code
        .filter((path) => /\bopenWindowSocket\b/.test(said(path)))
        .map(named)
        .sort(),
    ).toEqual(["apps/app/src/core/chats/phone-socket.ts", "apps/app/src/session/owner.ts"]);
    // the switch needs chats, and a build asks for it in a local build alone
    const release = readFileSync(join(ROOT, "apps/app/src/release.ts"), "utf8");
    expect(release).toMatch(/chatsDesktop: chatsDesktopOn\(CHATS, /);
    expect(release).toMatch(/chatsWeb: chatsWebOn\(CHATS, process\.env\.EXPO_PUBLIC_SYLO_ENV \?\? "", process\.env\.EXPO_PUBLIC_SYLO_CHATS_WEB\)/);
    // on in staging's build and in a local one that asks, the two alike, and never past what `chats` allows
    expect(release.split('return chats && (environment === "staging" || (environment === "local" && asked === "on"));')).toHaveLength(3);
    // a browser's store is read from its IndexedDB by the chats' own shelf alone
    expect(
      code
        .filter((path) => /\bpreparePrivateShelf\b/.test(said(path)))
        .map(named)
        .sort(),
    ).toEqual(["apps/app/src/core/cache/shelf.ts", "apps/app/src/core/chats/chat-shelf.ts"]);
  });

  it("would be seen to be reached", () => {
    const page = "apps/app/src/features/people/ContactScreen.tsx";
    expect(reached(page, 'import { openKeptChats } from "@/core/chats/chat-shelf";')).toEqual([`${page}: chat-shelf`]);
    expect(reached(page, 'const c = await import("../../core/chats/kept-chats.ts");')).toEqual([`${page}: kept-chats.ts`]);
    expect(reached(page, 'import { ExampleChats } from "@/core/chats/example-chats";')).toEqual([`${page}: example-chats`]);
    expect(reached("tools/src/x.ts", 'import "../../app/src/core/chats/chat-shelf.ts";\nimport "../../app/src/core/chats/face.ts";')).toHaveLength(2);
    // the screens' way in, and Sylo's own chat beside it, which has none
    expect(reached(page, 'import type { Chats } from "@/core/chats/face";\nimport { useChatList } from "@/core/chats/use-chats";')).toEqual([]);
    expect(reached("apps/app/src/core/chat/store.ts", 'import type { Chats } from "../chats/face.ts";')).toHaveLength(1);
    expect(reached(page, 'import { x } from "../chat/kept-outbox.ts";')).toEqual([]);
  });

  it("lie under a scope that no session, task, browser login or home is given", () => {
    const device = "apps/app/src/core/device/app-device.ts";
    const given = [
      listed(device, "SESSION_SCOPES"),
      listed(device, "SILENT_SCOPES"),
      listed(device, "TASK_SCOPES"),
      listed(device, "WEB_SCOPES"),
      listed("apps/edge/src/home/back.ts", "SESSION_SCOPES"),
      listed("packages/protocol/src/client/home.ts", "homeBackAskedScopes"),
    ];
    for (const scopes of given) {
      expect(scopes.length).toBeGreaterThan(0);
      expect(scopes).not.toContain(CHATS_SCOPE);
    }
  });
});
