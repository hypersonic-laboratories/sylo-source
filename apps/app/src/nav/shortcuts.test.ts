// A shortcut's label on each system: ⌘ and ⇧ on a Mac, as its menus write them; Ctrl and Shift on Windows and Linux, whose keyboards have no ⌘.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("./use-tabs", () => ({ useTabs: () => [] }));

/** The module as a page on `platform` reads it: the system is read once, as the page loads. */
async function on(platform: string) {
  vi.resetModules();
  vi.stubGlobal("navigator", { platform });
  return await import("./shortcuts");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a shortcut's label", () => {
  // breaks if a label is written with the Mac's glyphs whatever the system
  it("says Ctrl and Shift on Windows and Linux", async () => {
    for (const platform of ["Win32", "Linux x86_64"]) {
      const keys = await on(platform);
      expect([keys.MOD, keys.chord("J"), keys.shiftChord("D")], platform).toEqual(["Ctrl", "Ctrl+J", "Ctrl+Shift+D"]);
    }
  });

  it("says ⌘ and ⇧ on a Mac", async () => {
    const keys = await on("MacIntel");
    expect([keys.MOD, keys.chord("J"), keys.shiftChord("D")]).toEqual(["⌘", "⌘J", "⇧⌘D"]);
  });
});
