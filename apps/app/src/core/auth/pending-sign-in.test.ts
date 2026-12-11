// The code on its way outlives an app restart for as long as the code lives, and no longer; anything damaged reads as none.
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { forgetPendingSignIn, loadPendingSignIn, PENDING_MS, savePendingSignIn } from "./pending-sign-in.ts";

const ASKED = 1_000_000;
const PENDING = { email: "someone@example.com", challenge: "challenge-1", expires: ASKED + PENDING_MS };

describe("a pending sign-in", () => {
  it("comes back as it was kept, while the code lives", async () => {
    const store = memoryStore();
    await savePendingSignIn(store, PENDING);
    expect(await loadPendingSignIn(store, ASKED + 5_000)).toEqual(PENDING);
    expect(await loadPendingSignIn(store, PENDING.expires - 1)).toEqual(PENDING);
  });

  it("is dropped once the code's life is over, and stays gone", async () => {
    const store = memoryStore();
    await savePendingSignIn(store, PENDING);
    expect(await loadPendingSignIn(store, PENDING.expires)).toBeUndefined();
    // and gone from the store, not just unread
    expect(await store.get("sylo.sign-in-pending")).toBeUndefined();
  });

  it("is dropped when its expiry is further off than a code lives (a clock gone wrong)", async () => {
    const store = memoryStore();
    await savePendingSignIn(store, PENDING);
    expect(await loadPendingSignIn(store, ASKED - 1)).toBeUndefined();
  });

  it("keeps only what is needed to go on: the address, the challenge and the expiry", async () => {
    const store = memoryStore();
    await savePendingSignIn(store, PENDING);
    expect(JSON.parse((await store.get("sylo.sign-in-pending")) ?? "null")).toEqual(PENDING);
  });

  it("reads as none when nothing was kept, or what was kept is damaged", async () => {
    const store = memoryStore();
    expect(await loadPendingSignIn(store)).toBeUndefined();
    for (const damaged of [
      "not json",
      "null",
      "[]",
      JSON.stringify({ ...PENDING, challenge: "" }),
      JSON.stringify({ ...PENDING, expires: "soon" }),
      JSON.stringify({ email: "a@b.co" }),
    ]) {
      await store.set("sylo.sign-in-pending", damaged);
      expect(await loadPendingSignIn(store, ASKED)).toBeUndefined();
      expect(await store.get("sylo.sign-in-pending")).toBeUndefined();
    }
  });

  it("goes when it is forgotten", async () => {
    const store = memoryStore();
    await savePendingSignIn(store, PENDING);
    await forgetPendingSignIn(store);
    expect(await loadPendingSignIn(store, ASKED)).toBeUndefined();
  });
});
