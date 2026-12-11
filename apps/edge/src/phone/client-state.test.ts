// The routing tag, the stream secret and the listen secret: what they name, and that none can be forged, altered, moved to another call or taken
// for another.

import { mintCallToken } from "@sylo/call/token";
import { describe, expect, it } from "vitest";
import { checkListenSecret, checkStreamSecret, isFeedId, listenSecret, mintClientState, readClientState, streamSecret } from "./client-state.ts";

const KEY = new Uint8Array(32).fill(3);
const OTHER_KEY = new Uint8Array(32).fill(4);
const CALL = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER_CALL = "BBBBBBBBBBBBBBBBBBBBBB";

describe("the routing tag", () => {
  it("is base64 and names its call and slot back under the same key only", async () => {
    const state = await mintClientState(KEY, { call: CALL, slot: "slot-1" });
    expect(state).toMatch(/^[A-Za-z0-9+/]+={0,2}$/u);
    expect(await readClientState(KEY, state)).toEqual({ call: CALL, slot: "slot-1" });
    expect(await readClientState(OTHER_KEY, state)).toBeUndefined();
  });

  it("refuses an altered call or slot, a stray value and a per-call token", async () => {
    const [version, , slot, mac] = atob(await mintClientState(KEY, { call: CALL, slot: "slot-1" })).split(".");
    expect(await readClientState(KEY, btoa(`${version}.${OTHER_CALL}.${slot}.${mac}`))).toBeUndefined();
    expect(await readClientState(KEY, btoa(`${version}.${CALL}.slot-2.${mac}`))).toBeUndefined();
    for (const value of [undefined, 7, "", "!!", btoa("s1.x.y.z")]) {
      expect(await readClientState(KEY, value)).toBeUndefined();
    }
    expect(await readClientState(KEY, btoa(await mintCallToken(KEY, CALL, "slot-1", Date.now())))).toBeUndefined();
  });

  it("throws on an id or slot of the wrong shape", async () => {
    await expect(mintClientState(KEY, { call: "short", slot: "slot-1" })).rejects.toThrow();
    await expect(mintClientState(KEY, { call: CALL, slot: "a.b" })).rejects.toThrow();
  });
});

describe("the stream secret", () => {
  it("checks for its own call under its own key, and isn't the routing tag's MAC", async () => {
    const secret = await streamSecret(KEY, CALL);
    expect(await checkStreamSecret(KEY, CALL, secret)).toBe(true);
    expect(await checkStreamSecret(KEY, OTHER_CALL, secret)).toBe(false);
    expect(await checkStreamSecret(OTHER_KEY, CALL, secret)).toBe(false);
    expect(await checkStreamSecret(KEY, "short", secret)).toBe(false);
    const [, , , mac = ""] = atob(await mintClientState(KEY, { call: CALL, slot: "s" })).split(".");
    expect(await checkStreamSecret(KEY, CALL, mac)).toBe(false);
  });
});

describe("the listen secret", () => {
  const Feed = "CCCCCCCCCCCCCCCCCCCCCC";
  const OtherFeed = "DDDDDDDDDDDDDDDDDDDDDD";

  it("checks for its own call and feed under its own key, and isn't the stream secret", async () => {
    const secret = await listenSecret(KEY, CALL, Feed);
    expect(isFeedId(Feed)).toBe(true);
    expect(await checkListenSecret(KEY, CALL, Feed, secret)).toBe(true);
    expect(await checkListenSecret(KEY, CALL, OtherFeed, secret)).toBe(false);
    expect(await checkListenSecret(KEY, OTHER_CALL, Feed, secret)).toBe(false);
    expect(await checkListenSecret(OTHER_KEY, CALL, Feed, secret)).toBe(false);
    expect(await checkListenSecret(KEY, CALL, "short", secret)).toBe(false);
    expect(await checkListenSecret(KEY, CALL, Feed, await streamSecret(KEY, CALL))).toBe(false);
    expect(await checkStreamSecret(KEY, CALL, secret)).toBe(false);
  });

  it("throws on a feed id of the wrong shape", async () => {
    await expect(listenSecret(KEY, CALL, "feed")).rejects.toThrow();
  });
});
