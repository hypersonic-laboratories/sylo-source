// A chat between two people is theirs: no text of it reaches a Sylo, a tool or a package of the person's home (the chats spec, rule 34). What this phone keeps
// of its chats (./chat-shelf.ts) is reached from this folder alone, and from the device where it wipes it, and lies under a scope that no session, task,
// browser login or home is ever handed the keys of. A web device may hold it, but what is kept here never leaves the phone. The session holds the chats for the
// screens, which reach what ./face.ts names through the hooks, and nothing else.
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
    const outside = all.filter((path) => !(named(path).startsWith("apps/app/src/core/chats/") || /^apps\/app\/.*\.test\.tsx?$/.test(named(path))));
    const reaching = outside.flatMap((path) => reached(named(path), readFileSync(path, "utf8")));
    expect(reaching.sort()).toEqual([
      "apps/app/src/core/device/this-device.ts: chat-shelf.ts",
      "apps/app/src/session/owner.ts: chats",
      "apps/app/src/session/owner.ts: phone-socket",
    ]);
    expect(readFileSync(join(ROOT, "apps/app/src/core/device/this-device.ts"), "utf8")).toContain('import { wipeChatsOf } from "../chats/chat-shelf.ts";');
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
