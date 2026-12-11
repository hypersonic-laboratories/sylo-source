import { describe, expect, test } from "vitest";

import { MORE_SYMBOL, menuSymbol, moreAnchor, moreApps } from "./more-menu";
import { systemBarItems, systemBarRow } from "./systemBar";

// On a phone, with a full bar, opening Mepedia put "More" in the last spot, and tapping it opened UIKit's own black page of rows.
// A menu of ours belongs there, above the spot, with the other apps. So More is the shell's own item (never UIKit's: the bar never holds a sixth).
describe("the bar's More: the last spot while an app that isn't docked is in front on a full dock", () => {
  const docked = ["chat", "ideas", "feed", "things", "library"];

  test("the app in front takes the last spot as More, and gives it back when you leave", () => {
    const open = systemBarItems(docked, "mepedia", null);
    expect(open).toEqual({ items: ["chat", "ideas", "feed", "things", "mepedia"], slot: "mepedia", more: "mepedia" });
    expect(systemBarItems(docked, "chat", open.slot)).toEqual({ items: docked, slot: "mepedia", more: null });
  });

  test("no More while the dock has room (the app has a spot of its own), nor on a docked app", () => {
    expect(systemBarItems(docked.slice(0, 4), "mepedia", null).more).toBeNull();
    expect(systemBarItems(docked, "feed", null).more).toBeNull();
  });

  test("it lists the docked app whose place was taken, then the sidebar's apps, never the app in front, none twice", () => {
    const drawn = ["chat", "ideas", "feed", "things"];
    expect(moreApps({ docked, drawn, sidebar: ["mepedia"], front: "mepedia" })).toEqual(["library"]);
    expect(moreApps({ docked, drawn, sidebar: ["mepedia", "hub"], front: "code" })).toEqual(["library", "mepedia", "hub"]);
    expect(moreApps({ docked, drawn, sidebar: ["mepedia", "library"], front: "hub" })).toEqual(["library", "mepedia"]);
    // the phone's case: Drive is always there to go back to
    expect(moreApps({ docked, drawn, sidebar: [], front: "mepedia" })).toEqual(["library"]);
  });

  test("the menu hangs over the last of the bar's places", () => {
    const row = systemBarRow({ safeBottom: 34, width: 402, inset: 21 });
    const at = moreAnchor(row, 874, 5);
    expect(at.width).toBeCloseTo(row.rowW / 5, 6);
    expect(at.x + at.width).toBeCloseTo(402 - 21, 6);
    expect(at.y).toBe(874 - row.bottom - row.bar);
    expect(at.height).toBe(row.bar);
  });

  test("three dots, and a symbol for every app the build has (a pod app takes the fallback)", () => {
    expect(MORE_SYMBOL).toBe("ellipsis");
    for (const id of ["chat", "ideas", "feed", "things", "library", "mepedia", "code", "remote", "hub"]) expect(menuSymbol(id, "app")).not.toBe("app");
    expect(menuSymbol("a-notes", "app")).toBe("app");
  });

  // What the shell does with it (read from its source: the bar is UIKit's, so only a device shows the rest).
  test("the shell draws More itself, takes its press without switching tabs, and opens our menu", () => {
    // the app's tests have no Node types: the one call this makes, typed here (as layout-source.guard.test.ts does)
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const shell = fs.readFileSync(new URL("./NativeShell.ios.tsx", import.meta.url), "utf8");
    expect(shell).toContain("if (name === bar.more)");
    // a press on it selects, pops and scrolls nothing, and comes to the listener, which opens the menu
    expect(shell).toMatch(/hidden=\{false\}\s+disabled\s+disablePopToTop\s+disableScrollToTop\s/);
    expect(shell).toContain("<NativeTabs.Trigger.Icon sf={MORE_SYMBOL} />");
    expect(shell).toContain("screenListeners={({ route }) => ({ tabPress: () => (route.name === bar.more ? setMoreOpen(route.name) : undefined) })}");
    expect(shell).toContain("<MoreMenu");
    // and it closes when the route in front changes
    expect(shell).toContain("if (moreOpen !== null && moreOpen !== bar.more) setMoreOpen(null);");
  });
});
