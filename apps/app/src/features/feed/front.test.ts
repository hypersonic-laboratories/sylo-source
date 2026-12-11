import { describe, expect, it, vi } from "vitest";

import { OPEN_FLOOR_MS, OPEN_REPEAT_MS } from "./edition";
import { forgetFeedEdition, heardOpen, lookToOpen, memory } from "./memory";

/** The chat as the open update looks at it: whether it takes the feed now, what the edge last said, and the ask. */
function chat(over: { takes?: boolean; lastAt?: number } = {}) {
  const asked: string[] = [];
  return {
    asked,
    chat: {
      takesFeed: over.takes ?? true,
      feed: { lastAt: over.lastAt } as { lastAt: number | undefined },
      refreshFeed: vi.fn((_id: string, trigger: "open" | "pull") => void asked.push(trigger)),
    },
  };
}

const NOW = Date.UTC(2026, 9, 21, 14, 30);

describe("the open update, asked by the app as it comes to the front (not by the Feed tab)", () => {
  it("asks once the connection takes the feed, with no Feed screen anywhere", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 14 * 3_600_000 });
    const look = lookToOpen(c, "dana", NOW);
    expect(look.asked).toBe(true);
    expect(asked).toEqual(["open"]);
    // the timer for the next one is the edge's quarter of an hour, so a window left open asks again when it falls due
    expect(look.again).toBe(OPEN_REPEAT_MS);
    forgetFeedEdition();
  });

  it("asks nothing for a person whose feed has never had an update, or before the edge has said: their first edition waits for the Feed (rule 330)", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({});
    expect(lookToOpen(c, "dana", NOW)).toEqual({ asked: false, again: undefined });
    expect(asked).toEqual([]);
    // the marker comes: now there is an edition, an old one
    (c.feed as { lastAt: number | undefined }).lastAt = NOW - 14 * 3_600_000;
    expect(lookToOpen(c, "dana", NOW + 400).asked).toBe(true);
    forgetFeedEdition();
  });

  it("asks nothing while the connection is down: the ask would only come back offline", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ takes: false });
    expect(lookToOpen(c, "dana", NOW)).toEqual({ asked: false, again: undefined });
    expect(asked).toEqual([]);
    forgetFeedEdition();
  });

  it("asks again each time the app comes back to the front once the floor has passed, and the edge decides: a minute later is the floor, not an hour", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 5 * 3_600_000 });
    expect(lookToOpen(c, "dana", NOW).asked).toBe(true);
    // a reconnect a few seconds on, a notification: the floor holds
    expect(lookToOpen(c, "dana", NOW + 5_000).asked).toBe(false);
    expect(lookToOpen(c, "dana", NOW + OPEN_FLOOR_MS - 1).asked).toBe(false);
    expect(asked).toEqual(["open"]);
    // back to the front a minute on: asked, though the edge's marker is only 5 hours old and the old hour has not passed since
    expect(lookToOpen(c, "dana", NOW + OPEN_FLOOR_MS).asked).toBe(true);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });

  it("waits for the time the edge named when it held the ask back, then asks again on the next look", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 5 * 3_600_000 });
    lookToOpen(c, "dana", NOW);
    memory.openAsker.answered("dana", { started: false, why: "fresh", nextAt: NOW + 9 * 60_000 }, NOW + 300);
    expect(lookToOpen(c, "dana", NOW + 3 * 60_000)).toEqual({ asked: false, again: 6 * 60_000 });
    expect(lookToOpen(c, "dana", NOW + 9 * 60_000).asked).toBe(true);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });

  it("shares what was asked with the Feed tab: a visit right after asks nothing more", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 20 * 3_600_000 });
    lookToOpen(c, "dana", NOW);
    // the Feed screen's own look (./live.ts) goes through the same asker
    const view = { status: "ready" as const, lastAt: undefined };
    expect(memory.openAsker.check(c, view, NOW + 5_000, "dana")).toBe(false);
    expect(asked).toEqual(["open"]);
    forgetFeedEdition();
  });

  it("does not ask for another account's edition, and asks again for a new one", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 3_600_000 * 20 });
    lookToOpen(c, "dana", NOW);
    lookToOpen(c, "sam", NOW + 1_000);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });

  it("asks again at once when the ask never left (the connection dropped first)", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 3_600_000 * 20 });
    lookToOpen(c, "dana", NOW);
    memory.openAsker.unsent(c, "dana");
    lookToOpen(c, "dana", NOW + 2_000);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });
});

describe("the edge's answer to the open update, heard by the Feed tab and the app's front door", () => {
  it("is taken once whichever hears it first, and the other is told what it was, so a hold is never lost to the order they listen in", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 5 * 3_600_000 });
    lookToOpen(c, "dana", NOW);
    const opId = memory.openOp ?? "";
    const held = { opId, outcome: "done", started: false, why: "fresh", nextAt: NOW + 9 * 60_000 };
    // the Feed tab's listener hears it first, the front door's second
    expect(heardOpen(c, "dana", held, NOW + 300)).toBe("answered");
    expect(heardOpen(c, "dana", held, NOW + 301)).toBe("answered");
    // the hold stands: a look after the floor asks nothing until the named time
    expect(lookToOpen(c, "dana", NOW + 3 * 60_000)).toEqual({ asked: false, again: 6 * 60_000 });
    expect(lookToOpen(c, "dana", NOW + 9 * 60_000).asked).toBe(true);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });

  it("lets an ask that went nowhere be asked again, for both listeners, and ignores another op", () => {
    forgetFeedEdition();
    const { chat: c, asked } = chat({ lastAt: NOW - 5 * 3_600_000 });
    lookToOpen(c, "dana", NOW);
    const opId = memory.openOp ?? "";
    expect(heardOpen(c, "dana", { opId: "someone-else", outcome: "done" }, NOW)).toBeUndefined();
    expect(heardOpen(c, "dana", { opId, outcome: "offline" }, NOW + 100)).toBe("unsent");
    expect(heardOpen(c, "dana", { opId, outcome: "offline" }, NOW + 101)).toBe("unsent");
    expect(lookToOpen(c, "dana", NOW + 200).asked).toBe(true);
    expect(asked).toEqual(["open", "open"]);
    forgetFeedEdition();
  });
});
