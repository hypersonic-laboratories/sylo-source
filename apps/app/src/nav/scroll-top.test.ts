// Pressing the tab you are on at its own page scrolls it to the top (./scroll-top.ts); the registry the screens fill and the bar reads.
import { describe, expect, test, vi } from "vitest";

import { registerScrollTop, retapAction, scrollTabToTop } from "./scroll-top.ts";
import { ALL_TABS } from "./tab-table.ts";

describe("what a press on the tab you are on does", () => {
  test("on its own page: scrolls to the top, on every tab", () => {
    for (const tab of ALL_TABS) expect(retapAction(String(tab.href), String(tab.href))).toEqual({ kind: "top" });
  });

  test("with one of its pages open: back to its own page, not up", () => {
    expect(retapAction("/things", "/things/t-abcdefghij")).toEqual({ kind: "pop", to: "/things" });
    expect(retapAction("/mepedia", "/mepedia/maya/history")).toEqual({ kind: "pop", to: "/mepedia" });
  });

  test("with something else over the app (Settings) or another tab's page: nothing", () => {
    expect(retapAction("/feed", "/settings/autonomy")).toEqual({ kind: "none" });
    expect(retapAction("/feed", "/feedback")).toEqual({ kind: "none" });
    expect(retapAction("/feed", "/things")).toEqual({ kind: "none" });
  });
});

describe("the scroll-to-top registry", () => {
  test("a registered tab scrolls; a tab with none (Chat) says so and does nothing", () => {
    const feed = vi.fn();
    const off = registerScrollTop("feed", feed);
    expect(scrollTabToTop("feed")).toBe(true);
    expect(feed).toHaveBeenCalledTimes(1);
    expect(scrollTabToTop("chat")).toBe(false);
    off();
    expect(scrollTabToTop("feed")).toBe(false);
    expect(feed).toHaveBeenCalledTimes(1);
  });

  test("a screen that remounts replaces its entry, and the old one's undo leaves the new one alone", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = registerScrollTop("today", first);
    const offSecond = registerScrollTop("today", second);
    offFirst();
    scrollTabToTop("today");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    offSecond();
  });
});
