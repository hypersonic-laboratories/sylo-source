// Where this Mac's activity lives: on Computer use, reached from the sidebar's This Mac row and ⌘⇧A, and nowhere else (no panel beside Chat, no page of its own).
import { describe, expect, it } from "vitest";

import { isActivityChord } from "./activity-chord";
import { macRow } from "./macState";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string; existsSync(path: URL): boolean };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

describe("the sidebar's This Mac row", () => {
  it("opens Computer use in Settings, not a panel, and still opens setup when the Mac is not set up", () => {
    const row = read("./ThisMac.tsx");
    expect(row).toContain('router.push(row.opens === "setup" ? MAC_SETUP_ROUTE : SETTINGS_ROUTE)');
    expect(row).toContain('const SETTINGS_ROUTE = "/settings/computer" as Href');
    expect(row).not.toContain("toggleActivity");
    expect(macRow(undefined)).toBeNull();
  });
});

describe("the activity list", () => {
  it("is drawn on the Computer use page, once", () => {
    const page = read("./ComputerUseScreen.tsx");
    expect(page.match(/<ComputerActivity \/>/g)).toHaveLength(1);
    expect(read("./ComputerActivity.tsx")).toContain("Show all activity");
  });

  it("has no panel and no page of its own any more", () => {
    for (const gone of ["./ActivityPanel.tsx", "./ActivityScreen.tsx", "./activity-room.ts", "../../screens/settings/computer-activity.tsx"]) {
      expect(fs.existsSync(new URL(gone, import.meta.url)), gone).toBe(false);
    }
  });

  it("is what ⌘⇧A opens, with the whole log showing", () => {
    expect(read("./ActivityShortcut.tsx")).toContain('"/settings/computer?show=activity"');
    expect(read("./ComputerActivity.tsx")).toContain('useLocalSearchParams<{ show?: string }>().show === "activity"');
    const chord = { key: "a", code: "KeyA", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true };
    expect(isActivityChord(chord)).toBe(true);
    expect(isActivityChord({ ...chord, shiftKey: false })).toBe(false);
  });
});
