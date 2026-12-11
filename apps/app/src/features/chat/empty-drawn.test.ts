import { describe, expect, test } from "vitest";

import { emptyDrawnAfter } from "./empty-drawn";

describe("the empty chat that leaves as rows arrive", () => {
  test("a chat still loading its history never drew it, so a long history arriving at once does not show it", () => {
    let drawn = emptyDrawnAfter(false, 0, false, false);
    expect(drawn).toBe(false);
    drawn = emptyDrawnAfter(drawn, 80, false, true);
    expect(drawn).toBe(false);
  });

  test("an empty account that has synced draws it, and keeps it for its first message to leave", () => {
    let drawn = emptyDrawnAfter(false, 0, false, true);
    expect(drawn).toBe(true);
    drawn = emptyDrawnAfter(drawn, 1, false, true);
    expect(drawn).toBe(true);
  });

  test("going back to loading, and side chats, draw none", () => {
    expect(emptyDrawnAfter(true, 0, false, false)).toBe(false);
    expect(emptyDrawnAfter(false, 0, true, true)).toBe(false);
  });
});
