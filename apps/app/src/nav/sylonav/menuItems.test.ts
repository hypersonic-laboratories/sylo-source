import { describe, expect, it, vi } from "vitest";

import { barMenuItems } from "./menuItems";

describe("the bar's menu", () => {
  it("offers what the app's actions are, in words that name the app, each running its own action", () => {
    const run = vi.fn();
    const items = barMenuItems(["pin", "close"], "Library", run);
    expect(items.map((i) => i.label)).toEqual(["Pin Library", "Close Library"]);
    items[0]?.onPress();
    items[1]?.onPress();
    expect(run.mock.calls).toEqual([["pin"], ["close"]]);
  });

  it("gives a docked app Unpin alone, and an app with no actions no menu", () => {
    expect(barMenuItems(["unpin"], "Tasks", () => {}).map((i) => i.label)).toEqual(["Unpin Tasks"]);
    expect(barMenuItems([], "Chat", () => {})).toEqual([]);
  });
});
