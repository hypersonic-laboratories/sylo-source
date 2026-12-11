// The tab preload's memory (./tab-preload, used by ./TabScreens): which tabs it still mounts, and that a sign-out forgets it all.
import { beforeEach, describe, expect, it } from "vitest";

import { forgetTabPreload, isPreloaded, sawTab, tabPreload, toPreload } from "./tab-preload";

const TABS = ["chat", "feed", "ideas", "things", "mepedia"];

beforeEach(() => forgetTabPreload());

describe("the tab preload", () => {
  it("still mounts every tab but the one you're on, though TabSlot renders a screen for each route (the bug: it preloaded none)", () => {
    for (const id of TABS) sawTab(id, id === "chat");
    expect(toPreload(TABS)).toEqual(["feed", "ideas", "things", "mepedia"]);
  });

  it("never preloads a tab already there, visited or preloaded (a preload would reset its params)", () => {
    sawTab("chat", true);
    sawTab("things", true);
    expect(toPreload(TABS)).toEqual(["feed", "ideas", "mepedia"]);
  });

  it("reads a preloaded route from the router's state, as the route itself carries no flag", () => {
    expect(isPreloaded({ preloadedRouteKeys: ["feed-1", "ideas-2"] }, "ideas-2")).toBe(true);
    expect(isPreloaded({ preloadedRouteKeys: ["feed-1"] }, "ideas-2")).toBe(false);
    expect(isPreloaded({}, "feed-1")).toBe(false);
  });

  it("is forgotten at sign-out: the next session preloads again, and a preload under way is no longer current", () => {
    const run = tabPreload.run;
    for (const id of TABS) sawTab(id, true);
    forgetTabPreload();
    expect(tabPreload.run).not.toBe(run);
    expect(toPreload(TABS)).toEqual(TABS);
  });
});
