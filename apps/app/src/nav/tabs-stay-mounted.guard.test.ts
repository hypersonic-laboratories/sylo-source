import { describe, expect, it } from "vitest";

import { SYSTEM_BAR, systemBarItems, tabOrder } from "./systemBar";

// Staging build 11 on an iPhone: a Mepedia page's "In Tasks" row opened Tasks on its list, never the task. Mepedia had the bar's More spot; leaving it gave
// the last docked app its place back, the tabs drawn changed, and the navigator's view, keyed by them, remounted every tab: the task's sheet was lost on the
// way. The view keeps no such key now (patches/expo-router: build/native-tabs/NativeBottomTabsNavigator.js), and the shell hands the tabs over in one order
// whatever app has the slot (./systemBar.ts tabOrder), so a change of slot only shows one tab and hides another.
// the app's tests have no Node types: the one call this makes, typed here (as bar-five-cap.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const patch = fs.readFileSync(new URL("../../../../patches/expo-router@57.0.24.patch", import.meta.url), "utf8");
const shell = fs.readFileSync(new URL("./NativeShell.ios.tsx", import.meta.url), "utf8");

describe("the iPhone's tabs stay mounted when the bar's slot changes hands", () => {
  it("has the navigator's view drawn without a key from the tabs drawn, in the router's patch", () => {
    const at = patch.indexOf("diff --git a/build/native-tabs/NativeBottomTabsNavigator.js");
    expect(at).toBeGreaterThan(-1);
    const section = patch.slice(at);
    expect(section).toMatch(/\n-.*createElement\)\(NativeTabsView_1\.NativeTabsView, \{ \.\.\.rest, key: visibleTabsKeys, focusedIndex/);
    expect(section).toMatch(/\n\+.*createElement\)\(NativeTabsView_1\.NativeTabsView, \{ \.\.\.rest, focusedIndex/);
    expect(section).not.toMatch(/\n\+.*key: visibleTabsKeys/);
  });

  it("has the shell hand its tabs over in the dock's order, not the bar's items'", () => {
    expect(shell).toMatch(/tabOrder\(\s*docked\.map\(\(s\) => s\.segment\),\s*ROUTE_NAMES,?\s*\)/);
    expect(shell).not.toContain("[...bar.items,");
  });
});

describe("the order the shell hands the tabs over in", () => {
  const known = ["chat", "ideas", "feed", "things", "library", "mepedia", "code", "remote", "hub"];
  const docks = [[], ["chat"], ["chat", "ideas", "feed"], ["chat", "ideas", "feed", "things"], ["chat", "ideas", "feed", "things", "library"]];

  it("draws the bar's items in the bar's order, whichever app is in front and whichever held the slot", () => {
    for (const docked of docks) {
      const order = tabOrder(docked, known);
      for (const front of [null, ...known])
        for (const held of [null, ...known]) {
          const { items } = systemBarItems(docked, front, held);
          expect(
            order.filter((name) => items.includes(name)),
            `${docked.join(",")} front ${front} held ${held}`,
          ).toEqual(items);
        }
    }
  });

  it("is every route once: the docked apps the bar can draw first, then the rest as the table has them", () => {
    const docked = ["things", "chat", "mepedia", "ideas", "feed", "library"];
    const order = tabOrder(docked, known);
    expect(order.slice(0, SYSTEM_BAR.maxTabs)).toEqual(docked.slice(0, SYSTEM_BAR.maxTabs));
    expect([...order].sort()).toEqual([...known].sort());
  });
});
