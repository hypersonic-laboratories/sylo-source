// Where in Settings a person was when a row sent them out of it (./place): kept in memory, taken once, and only for a while.
import { beforeEach, describe, expect, it } from "vitest";

import { keepPlace, PLACE_MS, takePlace } from "./place";

const T = 1_700_000_000_000;

beforeEach(() => {
  // whatever an earlier test kept is let go
  takePlace(T);
});

describe("the place a row left Settings from", () => {
  it("is none until a row has left", () => {
    expect(takePlace(T)).toBeUndefined();
  });

  it("is handed back when Settings opens again soon", () => {
    keepPlace("/settings/data", T);
    expect(takePlace(T + 30_000)).toBe("/settings/data");
  });

  it("is taken once: the next opening starts at Settings' first page", () => {
    keepPlace("/settings/data", T);
    expect(takePlace(T + 1_000)).toBe("/settings/data");
    expect(takePlace(T + 2_000)).toBeUndefined();
  });

  it("is kept only for a while, and is let go by the opening that came too late", () => {
    keepPlace("/settings/data", T);
    expect(takePlace(T + PLACE_MS - 1)).toBe("/settings/data");
    keepPlace("/settings/data", T);
    expect(takePlace(T + PLACE_MS)).toBeUndefined();
    // the late opening took it: an earlier clock afterwards finds nothing
    expect(takePlace(T + 1)).toBeUndefined();
  });

  it("is not handed back by a clock that ran backwards", () => {
    keepPlace("/settings/data", T);
    expect(takePlace(T - 1)).toBeUndefined();
    expect(takePlace(T)).toBeUndefined();
  });

  it("the newest leaving is the one kept", () => {
    keepPlace("/settings/data", T);
    keepPlace("/settings/data", T + PLACE_MS);
    expect(takePlace(T + PLACE_MS + 5)).toBe("/settings/data");
  });

  it("is minutes, not a session: long enough to look at the page it opened, short enough that a later visit starts afresh", () => {
    expect(PLACE_MS).toBeGreaterThanOrEqual(60_000);
    expect(PLACE_MS).toBeLessThanOrEqual(15 * 60_000);
  });
});
