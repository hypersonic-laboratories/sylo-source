import { describe, expect, it } from "vitest";

import { heldWait } from "./held-wait";

describe("heldWait", () => {
  const base = { shown: "a", next: "b", hold: 2000, now: 10_000 };

  it("waits out what is left of the hold since the last change", () => {
    expect(heldWait({ ...base, since: 9_000 })).toBe(1000);
    expect(heldWait({ ...base, since: 0 })).toBe(0);
  });

  it("skips the wait for a change named at once", () => {
    expect(heldWait({ ...base, since: 9_900, atOnce: () => true })).toBe(0);
    expect(heldWait({ ...base, since: 9_900, atOnce: () => false })).toBe(1900);
  });
});
