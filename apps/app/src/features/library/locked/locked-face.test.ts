// The one answer for the card, the Add menu, the set-up sheet and the route (spec 2.3.10): set-up is offered on exactly one row of the grid.
import { describe, expect, it } from "vitest";
import type { LockWhy } from "@/core/device/app-device";
import { lockedFace } from "./locked-face";
import { type LockedWorld, noWorld } from "./locked-world";

type Row = { available: boolean; loaded: boolean | undefined; setUp: boolean; canSetUp: boolean | undefined; why: LockWhy | undefined };

function world(row: Row): LockedWorld {
  return {
    ...noWorld,
    available: () => row.available,
    isSetUp: () => row.setUp,
    ...(row.loaded === undefined ? { loaded: undefined } : { loaded: () => row.loaded as boolean }),
    ...(row.canSetUp === undefined ? { canSetUp: undefined } : { canSetUp: () => row.canSetUp as boolean }),
    checkWhy: () => row.why,
  };
}

const grid: Row[] = [];
for (const available of [true, false])
  for (const loaded of [true, false, undefined])
    for (const setUp of [true, false])
      for (const canSetUp of [true, false, undefined])
        for (const why of [undefined, "no_hardware" as const]) grid.push({ available, loaded, setUp, canSetUp, why });

describe("the face of Locked", () => {
  it("offers set-up only for an available, loaded, not-set-up world that answers canSetUp() true and has no reason it can't sign", () => {
    for (const row of grid) {
      const face = lockedFace(world(row), true);
      const offered = row.available && row.loaded === true && !row.setUp && row.canSetUp === true && row.why === undefined;
      expect(face === "setup", JSON.stringify(row)).toBe(offered);
    }
  });

  it("has no world say it is known or able: a screen that reads its members alone is told not loaded and cannot set up", () => {
    expect(noWorld.loaded?.()).toBe(false);
    expect(noWorld.canSetUp?.()).toBe(false);
    expect(noWorld.available()).toBe(false);
  });

  it("never offers set-up on no world, known or not, and tells 'not known yet' from 'none here'", () => {
    expect(lockedFace(noWorld, false)).toBe("starting");
    expect(lockedFace(noWorld, true)).toBe("none");
  });

  it("with no connection taking Locked, says waiting for it (not checking) before the host has registered, since the host needs the backend", () => {
    expect(lockedFace(noWorld, false, false)).toBe("waiting");
    expect(lockedFace(noWorld, false, true)).toBe("starting");
    expect(lockedFace(noWorld, true, false)).toBe("none");
  });

  it("says waiting while the connection does not take Locked, checking while the record is unread, then why, closed or elsewhere", () => {
    const base: Row = { available: true, loaded: true, setUp: false, canSetUp: false, why: undefined };
    expect(lockedFace(world({ ...base, available: false }), true)).toBe("waiting");
    expect(lockedFace(world({ ...base, loaded: false }), true)).toBe("checking");
    expect(lockedFace(world({ ...base, why: "no_hardware" }), true)).toBe("why");
    expect(lockedFace(world({ ...base, setUp: true }), true)).toBe("closed");
    expect(lockedFace(world(base), true)).toBe("elsewhere");
  });
});
