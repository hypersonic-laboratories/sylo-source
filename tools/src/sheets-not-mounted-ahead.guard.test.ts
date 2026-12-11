// Your Sylo's sheet and Settings mount when they are opened, never ahead of use (their code loads on the press-in, nothing mounts). Mounted out of sight after the first tab they held two fiber trees,
// the Settings modules and the 1.3 MB Hub seed (read, copied and verified by the hidden Journal) in memory on every phone that never opened them.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = () => files(SRC).map((path) => ({ path: relative(SRC, path), text: readFileSync(path, "utf8") }));

describe("the sheets mount on first open", () => {
  it("no code preloads the sheet or Settings through the router", () => {
    const prefetch = /\.prefetch\(\s*["'`]\/(sylo|settings)/;
    expect(
      sources()
        .filter((f) => prefetch.test(f.text))
        .map((f) => f.path),
    ).toEqual([]);
  });

  it("only the press-in prefetch evaluates the sheet's or Settings' screens ahead with a require", () => {
    const early = /require\(\s*["'`]@\/(features\/sylo\/YourSyloScreen|features\/settings\/SettingsScreen|screens\/settings)/;
    expect(
      sources()
        .filter((f) => early.test(f.text))
        .map((f) => f.path),
    ).toEqual(["nav/sheet-prefetch.ts"]);
  });

  it("the prefetch runs on the press-in of the openers, and is never called on its own", () => {
    const read = (file: string) => readFileSync(join(SRC, file), "utf8");
    expect(read("features/chat/ChatHeader.tsx")).toMatch(/onPressIn=\{prefetchOnPress\}/);
    expect(read("features/chat/ChatHeader.tsx")).toMatch(/onPressIn=\{prefetchSettings\}/);
    expect(read("features/today/TodayScreen.tsx")).toMatch(/onPressIn=\{prefetchYourSylo\}/);
    expect(read("features/sidechats/SidebarBody.tsx")).toMatch(/onPressIn=\{prefetchSettings\}/);
    const called = /\bprefetch(YourSylo|Settings)\(/;
    expect(
      sources()
        .filter((f) => !f.path.startsWith("nav/sheet-prefetch.") && called.test(f.text))
        .map((f) => f.path),
    ).toEqual([]);
  });

  it("the web has its own prefetch with no require, so the screens stay in the late chunk", () => {
    const web = join(SRC, "nav/sheet-prefetch.web.ts");
    expect(existsSync(web)).toBe(true);
    expect(readFileSync(web, "utf8")).not.toMatch(/\brequire\(|\bimport\(|^import .* from "@\//m);
  });

  it("the warm-ahead modules are gone", () => {
    for (const gone of ["features/settings/warm.ts", "features/sylo/warm-module.native.ts", "features/sylo/warm-module.web.ts"]) {
      expect(existsSync(join(SRC, gone))).toBe(false);
    }
  });

  it("the tab shell imports nothing from the sheets", () => {
    for (const file of ["nav/TabScreens.tsx", "nav/tab-preload.ts"]) {
      const text = readFileSync(join(SRC, file), "utf8");
      expect(text, file).not.toMatch(/from "@\/features\/(sylo|settings)\//);
    }
  });
});
