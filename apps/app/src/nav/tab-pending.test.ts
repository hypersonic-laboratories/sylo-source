import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dropPendingTab, frontApp, PENDING_MS, pendTab, routerReached, usePendingTab } from "./tab-pending";
import { forgetTabPreload, sawTab } from "./tab-preload";

const pending = () => usePendingTab.getState().id;

describe("the tab a press has put in front before the router has caught up", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    forgetTabPreload();
    dropPendingTab();
  });
  afterEach(() => {
    dropPendingTab();
    vi.useRealTimers();
  });

  it("is only for a tab that has already rendered", () => {
    expect(pendTab("feed")).toBe(false);
    expect(pending()).toBeNull();
    sawTab("feed", true);
    expect(pendTab("feed")).toBe(true);
    expect(pending()).toBe("feed");
  });

  it("ends when the router reaches that tab, not before", () => {
    sawTab("feed", true);
    pendTab("feed");
    routerReached("chat");
    expect(pending()).toBe("feed");
    routerReached("feed");
    expect(pending()).toBeNull();
  });

  it("a second press replaces the first, and the router passing through the first does not end it", () => {
    sawTab("feed", true);
    sawTab("ideas", true);
    pendTab("feed");
    pendTab("ideas");
    routerReached("feed");
    expect(pending()).toBe("ideas");
    routerReached("ideas");
    expect(pending()).toBeNull();
  });

  it("gives up after PENDING_MS if the router never gets there", () => {
    sawTab("things", true);
    pendTab("things");
    vi.advanceTimersByTime(PENDING_MS - 1);
    expect(pending()).toBe("things");
    vi.advanceTimersByTime(2);
    expect(pending()).toBeNull();
  });

  it("the front tab is the pending one, else the router's", () => {
    expect(frontApp("chat", null)).toBe("chat");
    expect(frontApp("chat", "feed")).toBe("feed");
    expect(frontApp(null, null)).toBeNull();
  });
});
