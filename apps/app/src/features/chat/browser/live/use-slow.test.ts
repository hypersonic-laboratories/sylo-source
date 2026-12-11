// The "Still connecting" words are timed from the person's tap, not from the view's last change of state (a 15 s wait said
// so only after about 90 s, since each new peer and each moment between states started the timer again).
import { describe, expect, it } from "vitest";

import { SLOW_CONNECT_MS, slowIn, waitSince } from "./use-slow";

describe("the slow-connect timer", () => {
  it("keeps the time of the tap through a new peer and the moments between states, so the words come 15 s after the tap", () => {
    // tapped at 0: the stage waits
    let since = waitSince(undefined, false, 0);
    expect(since).toBe(0);
    // 6 s on, the peer failed and a new one is asked for (the stage's wait flipped and came back): still timed from the tap
    since = waitSince(since, false, 6_000);
    expect(since).toBe(0);
    expect(slowIn(since ?? Number.NaN, 6_000)).toBe(SLOW_CONNECT_MS - 6_000);
    // and at 17 s, again: the words are due at once, not 15 s later
    since = waitSince(since, false, 17_000);
    expect(slowIn(since ?? Number.NaN, 17_000)).toBe(0);
  });

  it("ends with real frames on screen, and a stream that drops after them is a new wait, timed from then", () => {
    let since = waitSince(0, true, 20_000);
    expect(since).toBeUndefined();
    since = waitSince(since, false, 30_000);
    expect(since).toBe(30_000);
    expect(slowIn(since ?? Number.NaN, 31_000)).toBe(SLOW_CONNECT_MS - 1_000);
  });
});
