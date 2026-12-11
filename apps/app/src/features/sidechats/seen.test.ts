import { describe, expect, test } from "vitest";

import { RepliesSeen, seenPatch } from "./seen";
import type { SideChat } from "./store";

const chat = (id: string, unread: boolean): SideChat => ({
  id,
  title: id,
  named: true,
  createdAt: 1,
  updatedAt: 1,
  pinned: false,
  archived: false,
  unread,
  parked: { items: [], conversationId: null, draft: "" },
});

describe("seenPatch", () => {
  test("the main chat is read once Chat is in front and the sidebar is shut", () => {
    expect(seenPatch({ drawer: false, current: null, mainUnread: true, threads: [] }, "chat")).toEqual({ mainUnread: false });
  });

  test("a side chat on screen loses its dot, and only its own", () => {
    const threads = [chat("a", true), chat("b", true)];
    const patch = seenPatch({ drawer: false, current: "a", mainUnread: true, threads }, "chat");
    expect(patch?.threads?.map((t) => [t.id, t.unread])).toEqual([
      ["a", false],
      ["b", true],
    ]);
    expect(patch).not.toHaveProperty("mainUnread");
  });

  test("nothing is read with the sidebar open or another tab in front", () => {
    const st = { drawer: false, current: null, mainUnread: true, threads: [chat("a", true)] };
    expect(seenPatch({ ...st, drawer: true }, "chat")).toBeNull();
    expect(seenPatch(st, "things")).toBeNull();
    expect(seenPatch(st, null)).toBeNull();
  });

  test("no dot, no change", () => {
    expect(seenPatch({ drawer: false, current: null, mainUnread: false, threads: [chat("a", true)] }, "chat")).toBeNull();
    expect(seenPatch({ drawer: false, current: "a", mainUnread: true, threads: [chat("a", false)] }, "chat")).toBeNull();
  });
});

describe("RepliesSeen: nothing is new until the sync has said what was already there", () => {
  const summaries = [{ id: "a", lastReplySeq: 7 }];

  test("a mirror before the sync (the device's own copy, or nothing yet) marks nothing and seeds nothing", () => {
    const seen = new RepliesSeen();
    seen.settle(false, [], 0, 0);
    // the kept copy brings a chat's reply in before the sync: not new
    expect(seen.isNew("a", 7, true)).toBe(false);
    seen.settle(false, summaries, 3, 7);
    expect(seen.isNew("a", 8, true)).toBe(false);
  });

  test("the first sync's replies are seen; a later one is new, unless the person is looking at that chat", () => {
    const seen = new RepliesSeen();
    seen.settle(false, [], 0, 0);
    seen.settle(true, summaries, 3, 7);
    expect(seen.isNew("a", 7, true)).toBe(false);
    expect(seen.isNew(null, 3, true)).toBe(false);
    expect(seen.isNew("a", 8, true)).toBe(true);
    expect(seen.isNew("a", 8, false)).toBe(false);
    expect(seen.isNew("b", 1, true)).toBe(false);
    expect(seen.isNew("b", 9, true)).toBe(true);
    seen.know("a", 8);
    expect(seen.isNew("a", 8, true)).toBe(false);
  });

  test("a read of older history after the sync (a side thread's newest page) is not new; a reply heard live above it is", () => {
    const seen = new RepliesSeen();
    seen.settle(true, summaries, 3, 7);
    // a chat the sync held nothing of: its page, read a moment later, holds replies below the newest the sync held
    expect(seen.isNew("old", 5, true)).toBe(false);
    expect(seen.isNew("old", 7, true)).toBe(false);
    expect(seen.isNew("old", 8, true)).toBe(true);
  });

  test("a second sync does not seed again, and a sign-out starts over", () => {
    const seen = new RepliesSeen();
    seen.settle(true, summaries, 3, 7);
    seen.settle(true, [{ id: "a", lastReplySeq: 9 }], 3, 9);
    expect(seen.isNew("a", 9, true)).toBe(true);
    seen.clear();
    expect(seen.isNew("a", 9, true)).toBe(false);
  });
});
