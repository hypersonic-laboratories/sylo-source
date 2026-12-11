import { describe, expect, it } from "vitest";

import { barBottom, GESTURE_STRIP_MAX } from "./bar-bottom";

describe("what the bar clears at the bottom", () => {
  it("is the safe area when the system's gesture strip is no taller (three-button navigation, no strip, no module)", () => {
    expect(barBottom(48, 0)).toBe(48);
    expect(barBottom(24, 24)).toBe(24);
    expect(barBottom(0, 0)).toBe(0);
  });

  it("is the gesture strip when it is taller than the navigation bar's inset: gesture navigation's 24 dp bar over a 32 dp strip", () => {
    expect(barBottom(24, 32)).toBe(32);
  });

  it("keeps whole numbers, so a pixel is never split", () => {
    expect(barBottom(24, 31.2)).toBe(32);
    expect(barBottom(48, 0, 47.2)).toBe(48);
  });

  // A Xiaomi phone, gesture navigation on Android 15: the bar floated about 60 dp over the handle. A window can report a bottom inset or a gesture zone far
  // taller than the handle it draws (a maker's own zone; the navigation bar's inset left standing under hidden buttons), and the bar stood on all of it.
  it("never stands on more than the tallest strip a gesture can be: a taller reading is not a taller handle", () => {
    expect(GESTURE_STRIP_MAX).toBe(32);
    expect(barBottom(24, 60)).toBe(GESTURE_STRIP_MAX);
    expect(barBottom(55, 32, 0)).toBe(GESTURE_STRIP_MAX);
    expect(barBottom(48, 0, 0)).toBe(GESTURE_STRIP_MAX);
    expect(barBottom(55, 60, -1)).toBe(GESTURE_STRIP_MAX);
  });

  it("stands on the strip or the safe area, whichever is taller, up to that, with gesture navigation", () => {
    expect(barBottom(24, 32, 0)).toBe(32);
    expect(barBottom(24, 0, 0)).toBe(24);
    expect(barBottom(16, 24, 0)).toBe(24);
    expect(barBottom(0, 0, 0)).toBe(0);
  });

  it("clears three-button navigation's buttons whole, whatever strip is also reported", () => {
    expect(barBottom(48, 0, 48)).toBe(48);
    expect(barBottom(48, 48, 48)).toBe(48);
    expect(barBottom(48, 80, 48)).toBe(48);
    expect(barBottom(0, 0, 48)).toBe(48);
  });

  it("leaves iOS, the web and a window that cannot say as the safe area alone", () => {
    expect(barBottom(34, 0)).toBe(34);
    expect(barBottom(34, 0, -1)).toBe(34);
    expect(barBottom(0, 0, -1)).toBe(0);
  });
});

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
type Entry = { name: string; isDirectory(): boolean };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { withFileTypes: true }): Entry[];
};
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = new URL("../../", import.meta.url);

/** Every source file of the app (not its tests), as [path under src, text]. */
function sources(dir = SRC, prefix = ""): [string, string][] {
  const out: [string, string][] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...sources(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push([`${prefix}${e.name}`, fs.readFileSync(new URL(e.name, dir), "utf8")]);
  }
  return out;
}
const comments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const OWN = ["nav/sylonav/gesture-inset.ts"];

describe("the bar's place is read in one spot", () => {
  it("lets nothing but gesture-inset.ts name navBottom or navInset (they are private there), so no caller can hand them the plain safe area", () => {
    const calls = sources()
      .filter(([path]) => !OWN.includes(path))
      .filter(([, text]) => /\bnav(Bottom|Inset)\b/.test(comments(text)))
      .map(([path]) => path);
    expect(calls).toEqual([]);
  });

  it("keeps navBottom and navInset out of the module's exports, so TypeScript refuses an import of them (a scan can be dodged by an alias, a missing export cannot)", () => {
    const hook = read("./gesture-inset.ts");
    expect(hook).toMatch(/\nfunction navBottom\(/);
    expect(hook).toMatch(/\nfunction navInset\(/);
    expect(hook).not.toMatch(/export (function|const) nav(Bottom|Inset)\b/);
    expect(hook).not.toMatch(/export \{[^}]*\bnav(Bottom|Inset)\b/);
    const layout = read("./layout.ts");
    expect(layout).not.toMatch(/\bnav(Bottom|Inset)\b/);
  });

  it("keeps the raw safe area out of the bar's files: gesture-inset.ts is the one that reads it, and hands out the bar's bottom and the system's insets", () => {
    const readers = sources()
      .filter(([path]) => path.startsWith("nav/sylonav/") && path !== "nav/sylonav/gesture-inset.ts")
      .filter(([, text]) => /react-native-safe-area-context/.test(comments(text)))
      .map(([path]) => path);
    expect(readers).toEqual([]);
  });

  it("keeps raw bottom private: useBarBottom is not exported, so a caller has only useNavBottom and useNavInset", () => {
    const hook = read("./gesture-inset.ts");
    expect(hook).toMatch(/\nfunction useBarBottom\(\)/);
    expect(hook).not.toMatch(/export (function|const) useBarBottom/);
    const users = sources()
      .filter(([path]) => path !== "nav/sylonav/gesture-inset.ts")
      .filter(([, text]) => /\buseBarBottom\b/.test(comments(text)))
      .map(([path]) => path);
    expect(users).toEqual([]);
  });

  it("builds both hooks on the gesture-aware bottom, never on the safe area alone", () => {
    const hook = read("./gesture-inset.ts");
    expect(hook).toMatch(/return barBottom\(safe, gesture, buttons\)/);
    // the tappable bar is read from the window as the strip is, so the bar knows buttons from a gesture's strip
    expect(hook).toMatch(/SyloInsets\?\.bottomButtons\?\.\(\)/);
    expect(hook).toMatch(/export function useNavBottom\(\): number \{\s*return navBottom\(useBarBottom\(\)\);/);
    expect(hook).toMatch(/const bottom = useBarBottom\(\);\s*return \(showsAccessory, bar = true\) => navInset\(bottom, showsAccessory, bar\)/);
  });

  it("reaches every consumer through them: the shell, the native and web bars and their toast, the rail, the aside toggle, the call dock", () => {
    const uses: [string, RegExp][] = [
      ["../../app/(app)/_layout.tsx", /useNavInset\(\)/],
      ["./SyloNav.tsx", /useNavBottom\(\)/],
      ["./SyloNav.tsx", /useNavInset\(\)/],
      ["./SyloNav.web.tsx", /useNavBottom\(\)/],
      ["./SyloNav.web.tsx", /useNavInset\(\)/],
      ["./Rail.web.tsx", /useNavInset\(\)/],
      ["../../features/call/dock.ts", /useNavBottom\(\)/],
    ];
    for (const [file, pattern] of uses) expect(read(file), `${file} ${pattern}`).toMatch(pattern);
  });
});
