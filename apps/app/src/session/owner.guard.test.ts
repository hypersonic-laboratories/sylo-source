// What keeps the session in one place (./owner.ts): a component that builds a session again would bring the remount's restart back, and a "resume faster"
// cache would put the session in storage in the clear.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string | URL, encoding: "utf8"): string;
  readdirSync(path: string | URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};
const SRC = new URL("../", import.meta.url);
const read = (file: string) => fs.readFileSync(new URL(file, SRC), "utf8");

/** Every source file under src (not tests), by its path from src. */
function sources(dir = ""): string[] {
  return fs.readdirSync(new URL(dir, SRC), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(`${file}/`);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

const filesWith = (needle: RegExp): string[] => sources().filter((file) => needle.test(read(file)));

/** Development fixtures that draw a pretend session or chat for a screen's state: none of them is in a build's session. */
const FIXTURES =
  /^(features\/[^/]+\/(dev|dev-[\w-]+|pretend)\.ts|features\/(chat|mepedia|things|background)\/[\w/-]*(dev|dev-[\w-]+|pretend)\.ts|features\/chat\/dev\/[\w-]+\.ts|core\/chat\/fake-edge\.ts)$/;

describe("no component builds a session", () => {
  it("keeps the session's tokens, this device, the kept read and the published session in the owner and what it calls", () => {
    expect(filesWith(/\bsessionTokens\(/).sort()).toEqual(["core/auth/credentials.ts", "session/owner.ts"]);
    expect(filesWith(/import\s*\{[^}]*\bthisDevice\b[^}]*\}\s*from\s*"[^"]*core\/device\/this-device"/)).toEqual(["session/owner.ts"]);
    const readsKept = (file: string) =>
      [...read(file).matchAll(/import\s*\{[^}]*\breadKept\b[^}]*\}\s*from\s*"([^"]*)"/g)].some(
        (match) => (match[1] === "./kept" && file.startsWith("session/")) || /session\/kept$/.test(match[1] ?? ""),
      );
    expect(sources().filter(readsKept)).toEqual(["session/owner.ts"]);
    // the published session is the owner's alone; a screen's own state for a pretend session is a named fixture
    const publishers = filesWith(/\buseSession\.setState\(/).filter((file) => file !== "session/owner.ts");
    expect(publishers.sort()).toEqual([
      "features/chat/dev/browser-run.ts",
      "features/chat/dev/browser.ts",
      "features/chat/dev/card-perf.ts",
      "features/settings/DeletionNotice.tsx",
    ]);
  });

  it("makes a chat store in the one builder and in development fixtures", () => {
    const makers = filesWith(/\bnew ChatStore\(/).filter((file) => file !== "core/chat/use-chat.ts" && file !== "core/chat/fake-edge.ts");
    expect(makers.filter((file) => !FIXTURES.test(file))).toEqual([]);
  });

  it("leaves the layout's bridge to draw: it imports none of what builds a session", () => {
    const bridge = read("session/SessionBridge.tsx");
    for (const name of ["sessionTokens", "thisDevice", "ChatStore", "readKept", "deviceStore", "SignInClient", "useChatStore", "chatStore"]) {
      expect(bridge, name).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
    expect(bridge).not.toMatch(/useSession\.setState\(/);
    expect(bridge.split("\n").length).toBeLessThan(120);
  });

  it("is started once, at module scope in the root layout", () => {
    expect(read("app/_layout.tsx")).toMatch(/\nif \(!MOCK\) sessionOwner\.start\(\);\n/);
    expect(filesWith(/sessionOwner\.start\(\)/).sort()).toEqual(["app/_layout.tsx"]);
  });
});

describe("the owner keeps nothing", () => {
  const storageImports = (file: string) =>
    [...read(file).matchAll(/from "([^"]*)"/g)]
      .map((match) => match[1] as string)
      .filter((from) => /storage|\/cache\/|secure-store|async-storage|mmkv|sqlite|keychain/i.test(from));

  it("opens no storage the moved body did not: the kept sign-in's own store, the sealed cache, and the notices' records", () => {
    expect(storageImports("session/owner.ts").sort()).toEqual(["@/core/cache/cache", "@/core/companion/storage-notice", "@/core/platform/storage"].sort());
  });

  it("is a host that imports nothing, and the adapter imports React alone", () => {
    expect(storageImports("session/host.ts")).toEqual([]);
    expect([...read("session/host.ts").matchAll(/^import .* from "([^"]*)"/gm)]).toEqual([]);
    expect([...read("session/react-hooks.ts").matchAll(/^import .* from "([^"]*)"/gm)].map((match) => match[1]).sort()).toEqual(["./host", "react"]);
  });

  it("writes to the store only what the moved body did, and the pin of a server the person chose, outside every namespace", () => {
    const owner = read("session/owner.ts");
    const names = new Set([...owner.matchAll(/\b(save[A-Z]\w*|forget[A-Z]\w*|writeCached)\(/g)].map((match) => match[1]));
    expect([...names].sort()).toEqual(
      [
        "forgetCredential",
        // the devices a server's namespace keeps, erased when the person leaves that server (this-device.ts), or leaves it anyway
        "forgetHere",
        "forgetHereAnyway",
        "forgetPendingSignIn",
        "forgetPersonsDetail",
        "forgetPhoneChecked",
        "forgetPin",
        "forgetProfile",
        "forgetTaskStills",
        "saveCredential",
        "saveLeft",
        "savePhoneChecked",
        "savePin",
        "saveProfile",
        "writeCached",
      ].sort(),
    );
  });
});
