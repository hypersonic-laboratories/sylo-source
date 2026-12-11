import { describe, expect, it } from "vitest";

import {
  BANNER_HOLD,
  type BannerFacts,
  bannerMayStartAt,
  celebrationHeld,
  GAP_MS,
  isTasksList,
  releaseAfter,
  suppressedBecause,
  type TopOfScreen,
  taskPageOf,
} from "./arbiter";

const NOW = 1_800_000_000_000;
const here: BannerFacts = { foreground: true, pathname: "/chat", call: false, holds: [], onboarding: false };
const top = (over: Partial<TopOfScreen> = {}): TopOfScreen => ({
  now: NOW,
  cardShowing: false,
  cardEndedAt: 0,
  bannerShowing: false,
  bannerEndedAt: 0,
  ...over,
});

describe("where a banner is suppressed", () => {
  it("shows in Chat, Today, Memory, the library and Settings", () => {
    for (const pathname of ["/chat", "/today", "/mepedia", "/library", "/settings/connectors"])
      expect(suppressedBecause({ ...here, pathname }, ["run-1"])).toBeNull();
  });

  it("is dropped on Tasks, whichever task it is about", () => {
    expect(suppressedBecause({ ...here, pathname: "/things" }, ["run-1"])).toBe("tasks");
    expect(suppressedBecause({ ...here, pathname: "/things/" }, ["run-1"])).toBe("tasks");
    expect(suppressedBecause({ ...here, pathname: "/things?runs=done" }, ["run-1"])).toBe("tasks");
  });

  it("is dropped on that task's own page, and only that task's", () => {
    expect(suppressedBecause({ ...here, pathname: "/things/run-1" }, ["run-1"])).toBe("task-page");
    expect(suppressedBecause({ ...here, pathname: "/things/run%201" }, ["run 1"])).toBe("task-page");
    expect(suppressedBecause({ ...here, pathname: "/things/run-2" }, ["run-1"])).toBeNull();
    // a collapsed banner for several tasks is dropped where any of them is the page
    expect(suppressedBecause({ ...here, pathname: "/things/run-2" }, ["run-1", "run-2", "run-3"])).toBe("task-page");
  });

  it("is dropped in the background, during a call and during onboarding", () => {
    expect(suppressedBecause({ ...here, foreground: false }, ["a"])).toBe("background");
    expect(suppressedBecause({ ...here, call: true }, ["a"])).toBe("call");
    expect(suppressedBecause({ ...here, onboarding: true }, ["a"])).toBe("onboarding");
  });

  it("is dropped under every hold the celebration gate knows, but not its own", () => {
    for (const hold of ["slide", "hold-to-confirm", "side-chats", "undo", "globe-birth"])
      expect(suppressedBecause({ ...here, holds: [hold] }, ["a"])).toBe("hold");
    expect(suppressedBecause({ ...here, holds: [BANNER_HOLD] }, ["a"])).toBeNull();
    expect(suppressedBecause({ ...here, holds: [BANNER_HOLD, "undo"] }, ["a"])).toBe("hold");
  });

  it("reads the route", () => {
    expect(isTasksList("/things")).toBe(true);
    expect(isTasksList("/things/run-1")).toBe(false);
    expect(isTasksList("/chat")).toBe(false);
    expect(taskPageOf("/things/run-1")).toBe("run-1");
    expect(taskPageOf("/things")).toBeNull();
    expect(taskPageOf("/chat/things")).toBeNull();
  });
});

describe("the top of the screen: never overlapping, 600 ms apart both ways", () => {
  it("starts a banner at once when nothing has been on the top lately", () => {
    expect(bannerMayStartAt(top())).toBe(NOW);
  });

  it("waits for a card on show, and says so by not saying when", () => {
    expect(bannerMayStartAt(top({ cardShowing: true }))).toBeNull();
    expect(bannerMayStartAt(top({ bannerShowing: true }))).toBeNull();
  });

  it("starts 600 ms after the last card went", () => {
    expect(bannerMayStartAt(top({ cardEndedAt: NOW - 100 }))).toBe(NOW - 100 + GAP_MS);
    expect(bannerMayStartAt(top({ cardEndedAt: NOW - 5000 }))).toBe(NOW);
  });

  it("starts 600 ms after the last banner went", () => {
    expect(bannerMayStartAt(top({ bannerEndedAt: NOW - 200 }))).toBe(NOW - 200 + GAP_MS);
  });

  it("never holds a banner longer than the gap when the clock was set back", () => {
    expect(bannerMayStartAt(top({ cardEndedAt: NOW + 3_600_000 }))).toBe(NOW + GAP_MS);
  });

  it("holds the celebration while a banner is queued, on screen, and the rest of the gap after it went", () => {
    expect(celebrationHeld(top(), false)).toBe(false);
    expect(celebrationHeld(top(), true)).toBe(true);
    expect(celebrationHeld(top({ bannerShowing: true }), false)).toBe(true);
    expect(celebrationHeld(top({ bannerEndedAt: NOW - 599 }), false)).toBe(true);
    expect(celebrationHeld(top({ bannerEndedAt: NOW - 600 }), false)).toBe(false);
    expect(celebrationHeld(top({ bannerEndedAt: NOW - 60_000 }), false)).toBe(false);
  });

  it("says how long until the celebration is let go", () => {
    expect(releaseAfter(NOW - 100, NOW)).toBe(GAP_MS - 100);
    expect(releaseAfter(NOW - GAP_MS, NOW)).toBe(0);
    expect(releaseAfter(0, NOW)).toBe(0);
    expect(releaseAfter(NOW + 10_000, NOW)).toBe(GAP_MS);
  });

  it("holds the celebration under the name the gate reads, so the card begins no sooner than the gap after the banner", () => {
    expect(BANNER_HOLD).toBe("banner");
  });
});
