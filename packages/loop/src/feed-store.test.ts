import { FEED_KEEP_POSTS } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import { backfilledPlaces, checkedPost, checkedState, FeedRefused, freePlace, newFeedState, plannedMove, releasedIds } from "./feed-store.ts";

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 9, 1, 12);

describe("what retention lets go of", () => {
  it("releases a post after 90 days and a tombstone 30 days after its deletion, and nothing newer", () => {
    const places = [
      { id: "a", at: NOW - 91 * DAY, gone: undefined },
      { id: "b", at: NOW - 89 * DAY, gone: undefined },
      { id: "c", at: NOW - 5 * DAY, gone: NOW - 31 * DAY },
      { id: "d", at: NOW - 5 * DAY, gone: NOW - 29 * DAY },
    ];
    expect(releasedIds(places, NOW).sort()).toEqual(["a", "c"]);
  });

  it("keeps the newest 300 posts and releases the older ones, a tombstone not counting towards the 300", () => {
    const posts = Array.from({ length: FEED_KEEP_POSTS + 3 }, (_, n) => ({ id: `p${String(n).padStart(4, "0")}`, at: NOW - n * 60_000, gone: undefined }));
    const tombstone = { id: "t", at: NOW - 60_000, gone: NOW - DAY };
    expect(releasedIds([...posts, tombstone], NOW).sort()).toEqual(["p0300", "p0301", "p0302"]);
  });
});

describe("the records a store keeps", () => {
  it("starts a new person's feed from the starting brief with nothing seen or learned", () => {
    expect(newFeedState("2026-10-01T07:00:00.000Z")).toEqual({
      v: 1,
      brief: { text: "Useful global or local news and areas of interest for me", edited: false, updatedAt: "2026-10-01T07:00:00.000Z" },
      refreshesToday: 0,
      spentTodayUsd: 0,
      seen: { urls: [], stories: [] },
      taste: [],
    });
    expect(checkedState(newFeedState("2026-10-01T07:00:00.000Z"))).toBeDefined();
  });

  it("refuses a post that is not one, or a state with a brief past 2000 characters", () => {
    expect(() => checkedPost({ v: 1 })).toThrow(FeedRefused);
    expect(() =>
      checkedState({ ...newFeedState("2026-10-01T07:00:00.000Z"), brief: { text: "x".repeat(2001), edited: true, updatedAt: "2026-10-01T07:00:00.000Z" } }),
    ).toThrow(FeedRefused);
  });
});

describe("the person's order", () => {
  const slot = (id: string, place: number, gone = false) => ({ id, place, gone });
  const feed = [slot("d", 40), slot("c", 30), slot("b", 20, true), slot("a", 10)];

  it("swaps a post's place with the next one that is not deleted, or gives it the top", () => {
    expect(plannedMove(feed, "c", "up")).toEqual([
      { id: "c", place: 40 },
      { id: "d", place: 30 },
    ]);
    expect(plannedMove(feed, "c", "down")).toEqual([
      { id: "c", place: 10 },
      { id: "a", place: 30 },
    ]);
    expect(plannedMove(feed, "a", "top")).toEqual([{ id: "a", place: 41 }]);
    // The top is above a deleted post's place too, so a restore cannot come back above it.
    expect(plannedMove([slot("x", 5), slot("y", 9, true)], "x", "top")).toEqual([]);
    expect(plannedMove([slot("x", 5), slot("z", 4), slot("y", 9, true)], "z", "top")).toEqual([{ id: "z", place: 10 }]);
  });

  it("moves nothing for a post already there, and none for a post that is missing or deleted", () => {
    expect(plannedMove(feed, "d", "up")).toEqual([]);
    expect(plannedMove(feed, "d", "top")).toEqual([]);
    expect(plannedMove(feed, "a", "down")).toEqual([]);
    expect(plannedMove(feed, "b", "up")).toBeUndefined();
    expect(plannedMove(feed, "nope", "top")).toBeUndefined();
  });

  it("finds the nearest place above a wanted one that is free", () => {
    expect(freePlace(5, () => false)).toBe(5);
    expect(freePlace(5, (place) => place < 8)).toBe(8);
  });

  it("spreads posts that share a time downwards in the order they had, and changes only those", () => {
    const rows = [
      { id: "c", at: 100, place: undefined },
      { id: "b", at: 100, place: undefined },
      { id: "a", at: 100, place: undefined },
      { id: "z", at: 50, place: undefined },
    ];
    const changes = backfilledPlaces(rows);
    expect(Object.fromEntries(changes.map((each) => [each.id, each.place]))).toEqual({ c: 100, b: 99, a: 98, z: 50 });
    // Places that are unique already are the same ones.
    expect(
      backfilledPlaces([
        { id: "a", at: 7, place: 7 },
        { id: "b", at: 6, place: 6 },
      ]),
    ).toEqual([]);
  });
});
