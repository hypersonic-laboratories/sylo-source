import { describe, expect, test } from "vitest";

import { type TabScreenInputs, tabScreenUnchanged } from "./tab-screen-memo";

const screen = { built: "for the route and the stack inside it" };
const tab: TabScreenInputs = { screen, name: "mepedia", focused: true, ready: true, detach: true, top: 47, left: 0, right: 0, bottom: 34 };

describe("a tab's screen draws again only when it must", () => {
  test("a page pushed inside the tab is a new screen: the tab draws it (the list stayed on screen under a new address)", () => {
    // the navigator builds a new element when the stack inside the tab moves, though the tab's own route object is the same
    expect(tabScreenUnchanged(tab, { ...tab, screen: { built: "for the route and the stack with a page on it" } })).toBe(false);
  });

  test("the same screen, focus and insets: left alone", () => {
    expect(tabScreenUnchanged(tab, { ...tab })).toBe(true);
  });

  test("a focus change or a first mount draws", () => {
    expect(tabScreenUnchanged(tab, { ...tab, focused: false })).toBe(false);
    expect(tabScreenUnchanged({ ...tab, ready: false }, tab)).toBe(false);
  });

  test("new insets draw the tab in front, and a hidden tab waits until it is in front", () => {
    expect(tabScreenUnchanged(tab, { ...tab, bottom: 90 })).toBe(false);
    const hidden = { ...tab, focused: false };
    expect(tabScreenUnchanged(hidden, { ...hidden, bottom: 90 })).toBe(true);
    expect(tabScreenUnchanged(hidden, { ...hidden, focused: true, bottom: 90 })).toBe(false);
  });
});
