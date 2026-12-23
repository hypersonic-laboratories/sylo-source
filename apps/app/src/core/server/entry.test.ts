// Whether the sign-in screen offers "Use your own server" (./entry.ts): never where the switch, the platform or a pin says no, and on a phone or
// in the desktop window only where its crypto core has the operations a check runs on, so an update that reaches an older binary never offers it.
import type { SyloCrypto } from "@sylo/crypto";
import { describe, expect, it, vi } from "vitest";
import { entryOffered, OPENING_WAITS_MS, openServerScreen, takeServerOpening } from "./entry.ts";

const core = (version: number | undefined) => {
  const dropAll = vi.fn();
  return { crypto: { coreVersion: version, dropAll } as unknown as SyloCrypto, dropAll };
};

describe("the hidden entry", () => {
  it("is offered on a phone of a build that has it, with no pin, on a core of version 4", async () => {
    const { crypto, dropAll } = core(4);
    expect(await entryOffered({ switchOn: true, keepsPin: true, pinned: false, environment: "staging", open: async () => crypto })).toBe(true);
    expect(dropAll).toHaveBeenCalled();
  });

  it("is not offered on an older core, and the core is never opened where anything else says no", async () => {
    expect(await entryOffered({ switchOn: true, keepsPin: true, pinned: false, environment: "staging", open: async () => core(3).crypto })).toBe(false);
    const open = vi.fn(async () => core(4).crypto);
    for (const facts of [
      { switchOn: false, keepsPin: true, pinned: false },
      { switchOn: true, keepsPin: false, pinned: false },
      { switchOn: true, keepsPin: true, pinned: true },
    ]) {
      expect(await entryOffered({ ...facts, environment: "staging", open })).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
    expect(
      await entryOffered({ switchOn: true, keepsPin: true, pinned: false, environment: "staging", open: () => Promise.reject(new Error("no core")) }),
    ).toBe(false);
  });
});

describe("how the server screen opens", () => {
  // Breaks if the desktop window's Leave opens the screen where there is nothing to leave, or a build with no server opens it at all
  it("opens on the leave step, the desktop window's Leave under the label, only on an install with a pin", () => {
    openServerScreen("leave");
    expect(takeServerOpening(true, true)).toBe("leave");
    openServerScreen("leave");
    expect(takeServerOpening(true, false)).toBeUndefined();
    openServerScreen("leave");
    expect(takeServerOpening(false, true)).toBeUndefined();
  });

  it("opens only as one of the person's own controls opened it, and only once", () => {
    openServerScreen("entry");
    expect(takeServerOpening(true, false)).toBe("entry");
    expect(takeServerOpening(true, false)).toBeUndefined();
  });

  it("gives a mount nobody opened nothing, as a link's", () => {
    expect(takeServerOpening(true, false)).toBeUndefined();
    expect(takeServerOpening(true, true)).toBeUndefined();
  });

  it("gives nothing where the build offers no server, whatever opened it", () => {
    for (const kind of ["entry", "change", "stop"] as const) {
      openServerScreen(kind);
      expect(takeServerOpening(false, kind !== "entry")).toBeUndefined();
    }
  });

  it("fits the opening to the install: the entry with no pin, Change and the stop screen with one", () => {
    openServerScreen("entry");
    expect(takeServerOpening(true, true)).toBeUndefined();
    openServerScreen("change");
    expect(takeServerOpening(true, false)).toBeUndefined();
    openServerScreen("stop");
    expect(takeServerOpening(true, false)).toBeUndefined();
    openServerScreen("change");
    expect(takeServerOpening(true, true)).toBe("change");
    openServerScreen("stop");
    expect(takeServerOpening(true, true)).toBe("stop");
  });

  it("drops an opening it refused, so a later mount gets nothing from it", () => {
    openServerScreen("change");
    expect(takeServerOpening(true, false)).toBeUndefined();
    expect(takeServerOpening(true, true)).toBeUndefined();
  });
});

describe("the confirmation of leaving anyway", () => {
  it("opens only on a pinned install whose leave stopped on this run, and only as the sign-in screen's Leave anyway opened it", () => {
    openServerScreen("leave-anyway");
    expect(takeServerOpening(true, true, true)).toBe("leave-anyway");
    expect(takeServerOpening(true, true, true)).toBeUndefined();
    for (const [pinned, stopped] of [
      [true, false],
      [false, true],
      [false, false],
    ] as const) {
      openServerScreen("leave-anyway");
      expect(takeServerOpening(true, pinned, stopped)).toBeUndefined();
    }
    openServerScreen("leave-anyway");
    expect(takeServerOpening(false, true, true)).toBeUndefined();
  });

  it("is no opening for any other reading: a stopped leave opens nothing by itself", () => {
    expect(takeServerOpening(true, true, true)).toBeUndefined();
    openServerScreen("change");
    expect(takeServerOpening(true, true, true)).toBe("change");
  });
});

describe("an opening nobody took", () => {
  it("is dropped once the screen's mount would have taken it, so a later mount gets nothing from a control that didn't navigate", () => {
    vi.useFakeTimers();
    try {
      openServerScreen("change");
      vi.advanceTimersByTime(OPENING_WAITS_MS);
      expect(takeServerOpening(true, true)).toBeUndefined();
      // a newer opening isn't dropped by an older one's timer
      openServerScreen("entry");
      vi.advanceTimersByTime(OPENING_WAITS_MS - 1);
      openServerScreen("change");
      vi.advanceTimersByTime(1);
      expect(takeServerOpening(true, true)).toBe("change");
      // one taken at once is the mount's
      openServerScreen("stop");
      expect(takeServerOpening(true, true)).toBe("stop");
    } finally {
      vi.useRealTimers();
    }
  });
});
