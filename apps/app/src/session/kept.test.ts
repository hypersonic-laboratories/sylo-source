// What a device kept of its session is read at launch value by value: one that can't be read leaves the rest, and the sign-in is read again
// before it counts as gone. An update or a reload that meets a store slow to answer opens the app as it was, never signed out.
import { describe, expect, it } from "vitest";
import { type Credential, saveCredential } from "../core/auth/credentials.ts";
import { loadPendingSignIn, savePendingSignIn } from "../core/auth/pending-sign-in.ts";
import { savePhoneChecked } from "../core/auth/phone-step.ts";
import { saveProfile } from "../core/onboarding/profile.ts";
import { type DeviceStore, memoryStore } from "../core/platform/device-store.ts";
import { CREDENTIAL_READS, readKept, settleKept } from "./kept.ts";

const SESSION: Credential = { kind: "session", session: "A".repeat(43), user: "user-1" };
const PROFILE = { name: "Pip", character: "hedgehog", isHeld: true } as const;
const STANDING_KEY = "sylo.standing";
const CREDENTIAL_KEY = "sylo.credential";

async function keptStore(): Promise<DeviceStore> {
  const store = memoryStore();
  await saveCredential(store, SESSION);
  await saveProfile(store, PROFILE);
  await savePhoneChecked(store, "user-1");
  await store.set(STANDING_KEY, JSON.stringify({ user: "user-1", account: "AAAA" }));
  return store;
}

/** `store`, with reads of `key` refused the first `times` times (every time, by default). */
function refusing(store: DeviceStore, key: string, times = Number.POSITIVE_INFINITY) {
  let reads = 0;
  const refused: DeviceStore = {
    ...store,
    get: async (asked) => {
      if (asked === key) {
        reads += 1;
        if (reads <= times) throw new Error("the Keystore isn't ready");
      }
      return store.get(asked);
    },
  };
  return { store: refused, reads: () => reads };
}

const now = async () => {};

describe("what a device kept, read at launch", () => {
  it("reads all of it back", async () => {
    const kept = await readKept(await keptStore(), { isCompanion: false, pause: now });
    expect(kept).toEqual({ credential: SESSION, profile: expect.objectContaining({ name: "Pip" }), phoneCheckedFor: "user-1", hasStood: true });
  });

  it("keeps the person signed in when the profile can't be read", async () => {
    const { store } = refusing(await keptStore(), "sylo.profile");
    const kept = await readKept(store, { isCompanion: false, pause: now });
    expect(kept).toMatchObject({ credential: SESSION, profile: undefined, phoneCheckedFor: "user-1", hasStood: true });
  });

  it("keeps the person signed in when the phone check can't be read", async () => {
    const { store } = refusing(await keptStore(), "sylo.phone-checked");
    const kept = await readKept(store, { isCompanion: false, pause: now });
    expect(kept).toMatchObject({ credential: SESSION, phoneCheckedFor: undefined, hasStood: true });
  });

  it("reads the sign-in again when the store refuses it at first, and opens signed in", async () => {
    const refused = refusing(await keptStore(), CREDENTIAL_KEY, CREDENTIAL_READS - 1);
    const kept = await readKept(refused.store, { isCompanion: false, pause: now });
    expect(kept.credential).toEqual(SESSION);
    expect(refused.reads()).toBe(CREDENTIAL_READS);
  });

  it("counts the sign-in as gone only after every read is refused, keeping the rest and the stored value", async () => {
    const backing = await keptStore();
    const refused = refusing(backing, CREDENTIAL_KEY);
    const kept = await readKept(refused.store, { isCompanion: false, pause: now });
    expect(kept).toMatchObject({ credential: undefined, profile: expect.objectContaining({ name: "Pip" }), hasStood: true });
    expect(refused.reads()).toBe(CREDENTIAL_READS);
    // nothing was deleted: the next launch finds it
    expect(await backing.get(CREDENTIAL_KEY)).toBeDefined();
  });

  it("reads no sign-in or phone check in a browser that logs in through a phone", async () => {
    const kept = await readKept(await keptStore(), { isCompanion: true, pause: now });
    expect(kept).toMatchObject({ credential: undefined, phoneCheckedFor: undefined, profile: expect.objectContaining({ name: "Pip" }) });
  });
});

describe("a launch that found a session", () => {
  const PENDING = { email: "pip@example.com", challenge: "challenge-1", expires: Date.now() + 60_000 };

  it("forgets the code still on its way from that sign-in", async () => {
    const store = await keptStore();
    await savePendingSignIn(store, PENDING);
    await settleKept(store, await readKept(store, { isCompanion: false, pause: now }));
    expect(await loadPendingSignIn(store)).toBeUndefined();
  });

  it("keeps the code on its way when it found no sign-in: the sign-in page opens on it", async () => {
    const store = await keptStore();
    await store.delete(CREDENTIAL_KEY);
    await savePendingSignIn(store, PENDING);
    await settleKept(store, await readKept(store, { isCompanion: false, pause: now }));
    expect(await loadPendingSignIn(store)).toEqual(expect.objectContaining({ challenge: "challenge-1" }));
  });
});
