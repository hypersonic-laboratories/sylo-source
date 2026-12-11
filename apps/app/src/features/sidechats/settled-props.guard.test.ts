/**
 * An open drawer must stay open while the JS thread is busy. Reanimated 4.3 to 4.5 hand an animated view's settled place back to React from a
 * 500 ms JS timer (FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS) and the native registry drops any place older than 2 s before that timer has
 * handed it over, so a JS stall of a second after a spring settles loses the place and the next React commit puts the view at its first
 * render's (an open drawer snaps shut). Upstream: software-mansion/react-native-reanimated#10805. The flag is a build setting, compiled into
 * Reanimated's native library, and @expo/fingerprint does not hash it, so the fingerprint config carries it too (otherwise a changed flag
 * would reach no build). Remove the flag, the fingerprint entry and this file when Reanimated is 4.6 or later.
 */

import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

/** These read files with TypeScript's own reader (the app's type check has no Node types), as ./SidebarBody.guard.test.ts does. */
const read = (file: string) => {
  const text = ts.sys.readFile(file);
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};
const appDir = filePathOf(new URL("../../../", import.meta.url));
const pkg = JSON.parse(read(`${appDir}package.json`)) as { reanimated?: { staticFeatureFlags?: Record<string, unknown> } };
const FLAG = "FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS";

/** The installed Reanimated, found the way Node finds it: up the tree from the app, in node_modules. */
const reanimatedDir = (() => {
  for (let dir = appDir.replace(/\/$/, ""); dir.length > 1; dir = dir.slice(0, dir.lastIndexOf("/"))) {
    if (ts.sys.fileExists(`${dir}/node_modules/react-native-reanimated/package.json`)) return `${dir}/node_modules/react-native-reanimated`;
  }
  throw new Error("react-native-reanimated is not installed");
})();
const reanimatedFile = (rel: string) => read(`${reanimatedDir}/${rel}`);
const reanimatedVersion = (JSON.parse(reanimatedFile("package.json")) as { version: string }).version;
const [major = 0, minor = 0] = reanimatedVersion.split(".").map(Number);
const fixedUpstream = major > 4 || (major === 4 && minor >= 6);

describe("the settled-props flag (G1)", () => {
  test("the app turns the settled-animation re-render off", () => {
    expect(pkg.reanimated?.staticFeatureFlags?.[FLAG]).toBe(false);
  });

  test("the installed Reanimated still reads the flag from package.json on both platforms", () => {
    // an upgrade that drops the knob must fail here, not silently turn the eviction back on
    expect(reanimatedFile("android/build.gradle.kts")).toMatch(/packageJson\["reanimated"\]/);
    expect(reanimatedFile("android/build.gradle.kts")).toContain("staticFeatureFlags");
    expect(reanimatedFile("scripts/reanimated_utils.rb")).toContain("package_json['reanimated']['staticFeatureFlags']");
  });

  test("the bug path the flag works around is still in the installed Reanimated, or the flag goes", () => {
    if (fixedUpstream) {
      throw new Error(
        `Reanimated ${reanimatedVersion}: fixed upstream in #9527, so remove the ${FLAG} flag in package.json, its fingerprint entry and this guard`,
      );
    }
    expect(reanimatedFile("src/PropsRegistryGarbageCollector.ts")).toContain("getSettledUpdates");
    expect(reanimatedFile("src/featureFlags/staticFlags.json")).toContain(FLAG);
  });
});

describe("the fingerprint carries the flag (G2)", () => {
  test("one extraSources entry holds package.json's reanimated key, so a changed flag changes the runtime version", () => {
    // the config is a CommonJS file (@expo/fingerprint loads it with require): run it with the one require it makes, for package.json
    const module = { exports: {} as { extraSources: { type: string; contents?: string }[] } };
    new Function("module", "require", read(`${appDir}fingerprint.config.js`))(module, (id: string) => {
      if (id !== "./package.json") throw new Error(`fingerprint.config.js requires ${id}`);
      return pkg;
    });
    const config = module.exports;
    const entries = config.extraSources.filter((s) => s.type === "contents");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.contents).toBe(JSON.stringify(pkg.reanimated));
  });
});
