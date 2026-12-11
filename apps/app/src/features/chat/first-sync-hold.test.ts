import { describe, expect, test } from "vitest";

import { FIRST_SYNC_HOLD_MS, newFirstSyncHold } from "./first-sync-hold";

describe("a device's first sync is drawn once, when it ends", () => {
  test("holds every draw while the first sync goes on, and lets the end through", () => {
    const hold = newFirstSyncHold();
    expect([0, 10, 500, 3000].map((at) => hold.holds(false, 1000 + at))).toEqual([true, true, true, true]);
    expect(hold.holds(true, 4500)).toBe(false);
  });

  test("lets go after the limit, so a stalled sync does not leave the chat empty", () => {
    const hold = newFirstSyncHold();
    expect(hold.holds(false, 1000)).toBe(true);
    expect(hold.dueAt()).toBe(1000 + FIRST_SYNC_HOLD_MS);
    expect(hold.holds(false, 1000 + FIRST_SYNC_HOLD_MS - 1)).toBe(true);
    expect(hold.holds(false, 1000 + FIRST_SYNC_HOLD_MS)).toBe(false);
  });

  test("starts its clock at the first held draw, and starts over once reset", () => {
    const hold = newFirstSyncHold();
    expect(hold.dueAt()).toBeNull();
    hold.holds(false, 50);
    hold.reset();
    expect(hold.dueAt()).toBeNull();
    expect(hold.holds(false, 90_000)).toBe(true);
  });

  test("a held first sync also waits for its finished tasks read back, within the same limit", () => {
    const hold = newFirstSyncHold();
    expect(hold.holds(false, 1000, true)).toBe(true);
    expect(hold.holds(true, 3000, true)).toBe(true);
    expect(hold.holds(true, 3500, false)).toBe(false);
    expect(hold.holds(true, 1000 + FIRST_SYNC_HOLD_MS, true)).toBe(false);
  });

  test("a connection that had its history from the start never waits for the read back", () => {
    const hold = newFirstSyncHold();
    expect(hold.holds(true, 1000, true)).toBe(false);
    expect(hold.dueAt()).toBeNull();
  });
});
