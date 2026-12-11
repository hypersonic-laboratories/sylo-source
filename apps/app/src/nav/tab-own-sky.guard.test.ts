// On the iPhone's system tabs, on the Sylo sky, a tab draws the sky under its own pages (./TabStack `tabOwnsSky`). UIKit keeps the tab being left on screen for a
// moment as the next one comes in, and a page on the sky is clear: with the one sky behind them both, the two pages were read through each other on every switch
// (and the bar's glass flipped to its light look over the doubled words). Filmed on a simulator, 2026-11-25.
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";

vi.mock("expo-router", () => ({ Redirect: () => null, Stack: Object.assign(() => null, { Screen: () => null }) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, StyleSheet: { create: (s: unknown) => s }, View: () => null }));
vi.mock("@/design", () => ({ useTheme: () => ({ colors: { bg: { canvas: "transparent" } }, sky: true }) }));
vi.mock("@/ui/SkyBackdrop", () => ({ SkyBackdrop: () => null }));
vi.mock("./TabInsets", () => ({ TabInsets: () => null }));
vi.mock("./tabs", () => ({ TabContext: () => null, tabReachable: () => true }));

const { tabOwnsSky } = await import("./TabStack");

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const stack = fs.readFileSync(filePathOf(new URL("./TabStack.tsx", import.meta.url)), "utf8");

describe("a tab's own sky", () => {
  it("is drawn on the iPhone on the Sylo sky, and nowhere else", () => {
    expect(tabOwnsSky("ios", true)).toBe(true);
    expect(tabOwnsSky("ios", false)).toBe(false);
    expect(tabOwnsSky("android", true)).toBe(false);
    expect(tabOwnsSky("web", true)).toBe(false);
  });

  it("lies under the tab's stack, for every tab (Chat too), with gradients named for the tab", () => {
    expect(stack).toMatch(
      /tabOwnsSky\(Platform\.OS, sky\) \? \(\s*<View style=\{styles\.fill\}>\s*<SkyBackdrop id=\{`tab-sky-\$\{tab\}`\} \/>\s*\{stack\}\s*<\/View>/,
    );
    expect(stack).toContain('{tab === "chat" ? page : <TabInsets>{page}</TabInsets>}');
  });
});
