// A web login keeps the app's cache (core/companion/companion-cache.ts), read from source: the chat hook is a React hook and needs a renderer, so this pins its call
// sites. A gate that stops a web login's chat from reading or keeping its kept copy would bring back the blank chat until the sync, and one that lets a web login keep
// sign-in replies would put device-only material on a browser.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const code = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("a web login's chat and its cache", () => {
  const hook = code("apps/app/src/core/chat/use-chat.ts");

  it("reads its kept copy and keeps it, as every chat does", () => {
    expect(hook).not.toMatch(/companion === undefined \? readKeptChat/);
    expect(hook).not.toMatch(/isCompanion\) \{\s*return;\s*\}\s*const stopKeeping/);
    expect(hook).toMatch(/const kept = readKeptChat\(\)/);
  });

  it("keeps no sign-in replies: a web login answers no sign-ins and holds no vault", () => {
    expect(hook).toMatch(/isCompanion \? \(\) => undefined : keepSigninReplies\(store\)/);
  });

  it("opens its cache only through openCacheSealedAtRest, and the page makes no raw read of the shelf first", () => {
    const bridge = code("apps/app/src/session/owner.ts");
    expect(bridge).toMatch(/openCacheSealedAtRest\(opened\)/);
    expect(bridge).toMatch(/if \(thisPageLogin\(Platform\.OS\) !== "companion"\) void prepareShelf\(\)/);
  });
});
