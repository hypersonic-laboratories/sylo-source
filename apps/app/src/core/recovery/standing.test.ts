import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { createHost } from "../../session/host.ts";
import { memoryStore } from "../platform/device-store.ts";
import { checkStanding, hasKeptStanding, knownStanding, type StandingHere, type StandingSources, standingOf } from "./standing.ts";

const NOW = Date.UTC(2026, 9, 9, 12, 0, 0);
const MINE = new Uint8Array(32).fill(9);
const OTHER = new Uint8Array(32).fill(4);

/** An edge token in the backend's format, naming `account` when given; its signature is filler, since the app never checks one. */
function edgeToken(account?: Uint8Array): string {
  const claims = {
    sid: encodeBase64url(new Uint8Array(16).fill(1)),
    sub: "user-1",
    ...(account === undefined ? {} : { acct: encodeBase64url(account), slot: "main" as const }),
    aud: "edge" as const,
    env: "staging",
    iat: NOW,
    exp: NOW + 15 * 60_000,
  };
  return joinSessionToken("k1", encodeSessionClaims(claims), new Uint8Array(64).fill(3));
}

const sources = (own: Uint8Array | undefined, named: Uint8Array | undefined | Error) => ({
  account: async () => own,
  edgeToken: vi.fn(async () => {
    if (named instanceof Error) {
      throw named;
    }
    return edgeToken(named);
  }),
});

describe("this device's standing on the signed-in account", () => {
  it("is on when its chain's account is the one the edge token names, and off when it's another", async () => {
    expect(await checkStanding(sources(MINE, MINE))).toBe("on");
    expect(await checkStanding(sources(MINE, OTHER))).toBe("off");
  });

  it("is unknown without a token, an account in it, or a device that runs the core", async () => {
    expect(await checkStanding(sources(MINE, new Error("offline")))).toBe("unknown");
    expect(await checkStanding(sources(MINE, undefined))).toBe("unknown");
    expect(await checkStanding(sources(undefined, MINE))).toBe("unknown");
  });

  it("is kept once on, for that user and that account, so the next launch asks the backend nothing", async () => {
    const store = memoryStore();
    expect(await knownStanding(store, "user-1", sources(MINE, MINE))).toBe("on");
    const relaunch = sources(MINE, new Error("never asked"));
    expect(await knownStanding(store, "user-1", relaunch)).toBe("on");
    expect(relaunch.edgeToken).not.toHaveBeenCalled();
    expect(await knownStanding(store, "user-2", sources(MINE, OTHER))).toBe("off");
    // A device whose account changed (it joined another) is checked again.
    expect(await knownStanding(store, "user-1", sources(OTHER, MINE))).toBe("off");
  });

  it("isn't kept while off, so the device is asked again until it joins", async () => {
    const store = memoryStore();
    expect(await knownStanding(store, "user-1", sources(MINE, OTHER))).toBe("off");
    const again = sources(MINE, OTHER);
    expect(await knownStanding(store, "user-1", again)).toBe("off");
    expect(again.edgeToken).toHaveBeenCalledOnce();
  });

  it("is known to have been kept once the device was on an account, and not before, without anything being written", async () => {
    const store = memoryStore();
    expect(await hasKeptStanding(store)).toBe(false);
    await knownStanding(store, "user-1", sources(MINE, OTHER));
    expect(await hasKeptStanding(store)).toBe(false);
    await knownStanding(store, "user-1", sources(MINE, MINE));
    const set = vi.spyOn(store, "set");
    expect(await hasKeptStanding(store)).toBe(true);
    expect(set).not.toHaveBeenCalled();
    // a store that can't be read says no rather than failing the launch
    expect(await hasKeptStanding({ ...store, get: () => Promise.reject(new Error("locked")) })).toBe(false);
  });
});

describe("a device another one removed", () => {
  const removed = (own: Uint8Array, named: Uint8Array | Error) => ({ ...sources(own, named), isRemoved: async () => true });

  it("is off the account its chain names, whatever was kept of it", async () => {
    const store = memoryStore();
    expect(await knownStanding(store, "user-1", sources(MINE, MINE))).toBe("on");
    expect(await knownStanding(store, "user-1", removed(MINE, MINE))).toBe("off");
    expect(await checkStanding(removed(MINE, MINE))).toBe("off");
  });

  it("is unknown while the session gives no token, as it couldn't join with it", async () => {
    const store = memoryStore();
    await knownStanding(store, "user-1", sources(MINE, MINE));
    expect(await knownStanding(store, "user-1", removed(MINE, new Error("offline")))).toBe("unknown");
  });

  it("gives way to another device the phone keeps for the account", async () => {
    let isRemoved = true;
    const useAccount = vi.fn(async () => {
      isRemoved = false;
      return true;
    });
    expect(await checkStanding({ ...sources(MINE, MINE), isRemoved: async () => isRemoved, useAccount })).toBe("on");
    expect(useAccount).toHaveBeenCalledWith(encodeBase64url(MINE));
  });

  it("is none that can't be read: a store that fails leaves the device on, and asks nothing", async () => {
    const store = memoryStore();
    await knownStanding(store, "user-1", sources(MINE, MINE));
    const unread = { ...sources(MINE, new Error("never asked")), isRemoved: () => Promise.reject(new Error("the store won't be read now")) };
    expect(await knownStanding(store, "user-1", unread)).toBe("on");
    expect(unread.edgeToken).not.toHaveBeenCalled();
  });
});

describe("a look at whether the device was removed since", () => {
  /** An answer given when the test says. */
  const later = <T>() => {
    let give: (value: T) => void = () => undefined;
    const answer = new Promise<T>((resolve) => {
      give = resolve;
    });
    return { answer, give };
  };
  const settle = async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const here = (from: StandingSources) => {
    const store = memoryStore();
    const seen = {} as { now: StandingHere };
    const host = createHost((h) => {
      seen.now = standingOf(h, { user: "user-1", store, sources: from });
    });
    host.run();
    return seen;
  };

  it("takes a removed one off the account", async () => {
    let isRemoved = false;
    const seen = here({ ...sources(MINE, MINE), isRemoved: async () => isRemoved });
    await settle();
    expect(seen.now.standing).toBe("on");
    isRemoved = true;
    seen.now.lookAgain();
    await settle();
    expect(seen.now.standing).toBe("off");
  });

  it("waits for the first read, whose late answer would otherwise stand over it", async () => {
    const first = later<boolean>();
    const isRemoved = vi.fn<() => Promise<boolean>>(async () => true).mockImplementationOnce(() => first.answer);
    const seen = here({ ...sources(MINE, MINE), isRemoved });
    await settle();
    seen.now.lookAgain();
    await settle();
    expect(seen.now.standing).toBe("checking");
    first.give(false);
    await settle();
    expect(seen.now.standing).toBe("off");
  });

  it("says nothing of the device that joined while it was under way", async () => {
    let answer: () => Promise<boolean> = async () => false;
    const seen = here({ ...sources(MINE, MINE), isRemoved: () => answer() });
    await settle();
    // the look finds the removed device, and its last read of the removal comes back only once another device has joined
    const last = later<boolean>();
    let reads = 0;
    answer = () => {
      reads += 1;
      return reads < 3 ? Promise.resolve(true) : last.answer;
    };
    seen.now.lookAgain();
    await settle();
    expect(reads).toBe(3);
    seen.now.joined();
    last.give(true);
    await settle();
    expect(seen.now.standing).toBe("on");
  });

  it("asks nothing of a device nobody removed, and moves it nowhere, whatever account its session names", async () => {
    const named = { now: MINE };
    const asked = vi.fn(async () => edgeToken(named.now));
    const seen = here({ account: async () => MINE, edgeToken: asked, isRemoved: async () => false });
    await settle();
    expect(seen.now.standing).toBe("on");
    named.now = OTHER;
    asked.mockClear();
    seen.now.lookAgain();
    await settle();
    expect(seen.now.standing).toBe("on");
    expect(asked).not.toHaveBeenCalled();
  });

  it("leaves the standing as it was where the session gives no token: a removed one couldn't join with it", async () => {
    let isRemoved = false;
    let asked = async () => edgeToken(MINE);
    const seen = here({ account: async () => MINE, edgeToken: () => asked(), isRemoved: async () => isRemoved });
    await settle();
    isRemoved = true;
    asked = () => Promise.reject(new Error("offline"));
    seen.now.lookAgain();
    await settle();
    expect(seen.now.standing).toBe("on");
  });
});

describe("the kept standing's read", () => {
  it("starts with the account's, so the two waits overlap", async () => {
    const store = memoryStore();
    const order: string[] = [];
    const get = store.get.bind(store);
    store.get = async (key) => {
      order.push("store");
      return get(key);
    };
    let release: (account: Uint8Array) => void = () => undefined;
    const account = new Promise<Uint8Array>((resolve) => {
      release = resolve;
    });
    const pending = knownStanding(store, "user-1", {
      account: () => {
        order.push("account");
        return account;
      },
      edgeToken: async () => edgeToken(MINE),
    });
    expect([...order].sort()).toEqual(["account", "store"]);
    release(MINE);
    expect(await pending).toBe("on");
  });
});
