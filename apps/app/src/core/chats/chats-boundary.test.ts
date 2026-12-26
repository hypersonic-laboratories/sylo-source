// A chat between two people is theirs: no text of it reaches a Sylo, a tool or a package of the person's home (the chats spec, rule 34). What this phone keeps
// of its chats (./chat-shelf.ts) is reached from this folder alone, and from the device where it wipes it, and lies under a scope that no session, task,
// browser login or home is ever handed the keys of. A web device may hold it, but what is kept here never leaves the phone.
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
/** An import or a require of anything in this folder, by any path that names it. */
const REACHES_CHATS = /(?:from\s+|import\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*(?:core|\.\.)\/chats(?:\/|["'])/;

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
/** The names in the list `name` of a source file, as it is written there. */
function listed(file: string, name: string): string[] {
  const list = readFileSync(join(ROOT, file), "utf8").split(`const ${name}`)[1]?.split(";")[0] ?? "";
  return [...list.matchAll(/"([a-z]+)"/g)].map(([, scope = ""]) => scope);
}

describe("this phone's chats", () => {
  it("are reached from their own folder, and from the device where it wipes them", () => {
    const all = ["apps", "packages", "tools", "crypto/wasm/ts"].flatMap((folder) => sources(join(ROOT, folder)));
    expect(all.some((path) => named(path).startsWith("apps/edge/src/"))).toBe(true);
    // the app's own tests may look at what is kept
    const outside = all.filter((path) => !(named(path).startsWith("apps/app/src/core/chats/") || /^apps\/app\/.*\.test\.tsx?$/.test(named(path))));
    expect(outside.filter((path) => REACHES_CHATS.test(readFileSync(path, "utf8"))).map(named)).toEqual(["apps/app/src/core/device/this-device.ts"]);
    expect(readFileSync(join(ROOT, "apps/app/src/core/device/this-device.ts"), "utf8")).toContain('import { wipeChatsOf } from "../chats/chat-shelf.ts";');
  });

  it("would be seen to be reached", () => {
    expect(REACHES_CHATS.test('import { openKeptChats } from "@/core/chats/chat-shelf";')).toBe(true);
    expect(REACHES_CHATS.test('const c = await import("../chats/kept-chats.ts");')).toBe(true);
    expect(REACHES_CHATS.test('import "../../app/src/core/chats/chat-shelf.ts";')).toBe(true);
    expect(REACHES_CHATS.test('import { x } from "../chat/kept-outbox.ts";')).toBe(false);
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
