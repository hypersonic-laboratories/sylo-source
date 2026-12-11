import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { checkStanding, hasKeptStanding, knownStanding } from "./standing.ts";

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
