/**
 * A screen under a push is never `display: none` on the web. `display: none` zeroes its layout, so every list under it measured each row at 0 x 0 and lost its scroll
 * the moment a page was pushed over the Mepedia tab. The tabs already hold this rule (./TabScreens.tsx: transparent and `inert`, still laid out); the stacks inside
 * them and the root stack get it from the patch to expo-router (patches/expo-router@57.0.24.patch), whose own copy of the native stack's view
 * (build/react-navigation/native-stack/views/NativeStackView.js: the app's `Stack` runs this copy, not @react-navigation/native-stack's) is the file read here.
 * The phone's view (NativeStackView.native.js) is the system's and is not touched.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): { resolve(id: string): string } }).createRequire(import.meta.url);

/** Comments that explain what is absent may name it: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the stack on the web keeps the screen under a push laid out", () => {
  // expo-router's entry is build/index.js; its stack's web view sits under build/react-navigation (Metro takes NativeStackView.js, the phone's NativeStackView.native.js)
  const entry = require.resolve("expo-router");
  const root = entry.slice(0, entry.indexOf("/build/"));
  const dir = `${root}/build/react-navigation/native-stack/views`;
  const view = code(fs.readFileSync(`${dir}/NativeStackView.js`, "utf8"));

  it("never styles a screen that is not shown display: none", () => {
    expect(view).not.toMatch(/display\s*:[^,}]*['"]none['"]/);
  });

  it("holds a hidden screen transparent, out of the pointer's way and inert (out of the tab order and the accessibility tree), absolutely filling its slot", () => {
    expect(view).toMatch(/hidden:\s*\{[^}]*absoluteFillObject[^}]*opacity:\s*0[^}]*pointerEvents:\s*'none'/);
    expect(view).toMatch(/el\.inert = !shown/);
    expect(view).toMatch(/"aria-hidden":\s*shown \? undefined : true/);
  });

  it("keeps a screen under a transparent modal shown, and a preloaded one hidden, as the stack decided before", () => {
    expect(view).toMatch(
      /const shown = \(isFocused \|\|\s*\(nextPresentation != null &&\s*TRANSPARENT_PRESENTATIONS\.includes\(nextPresentation\)\)\) &&\s*!isPreloaded;/,
    );
  });

  it("is carried by the expo-router patch the workspace lists, for the version installed", () => {
    const version = (JSON.parse(fs.readFileSync(`${root}/package.json`, "utf8")) as { version: string }).version;
    expect(version).toBe("57.0.24");
    const workspace = fs.readFileSync(filePathOf(new URL("../../../../pnpm-workspace.yaml", import.meta.url)), "utf8");
    expect(workspace).toContain("expo-router@57.0.24: patches/expo-router@57.0.24.patch");
    const patch = fs.readFileSync(filePathOf(new URL("../../../../patches/expo-router@57.0.24.patch", import.meta.url)), "utf8");
    expect(patch).toContain(
      "diff --git a/build/react-navigation/native-stack/views/NativeStackView.js b/build/react-navigation/native-stack/views/NativeStackView.js",
    );
  });
});
