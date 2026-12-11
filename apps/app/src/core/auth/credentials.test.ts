import { afterEach, describe, expect, it, vi } from "vitest";
import { NoCredentials } from "../chat/connection.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { TURN_MS } from "../platform/ordered-key.ts";
import { devTokenProblem, forgetCredential, loadCredential, saveCredential, tokenSource } from "./credentials.ts";

const TOKEN = "d".repeat(32);

describe("dev tokens", () => {
  it("takes what the edge takes: 32 to 256 letters, digits, - and _", () => {
    expect(devTokenProblem(TOKEN)).toBeUndefined();
    expect(devTokenProblem(` ${TOKEN}\n`)).toBeUndefined();
    expect(devTokenProblem("")).toBe("empty");
    expect(devTokenProblem("short")).toBe("malformed");
    expect(devTokenProblem(`${TOKEN}.payload`)).toBe("malformed");
    expect(devTokenProblem("d".repeat(257))).toBe("malformed");
  });
});

describe("the stored credential", () => {
  it("is kept, read back and forgotten", async () => {
    const store = memoryStore();
    expect(await loadCredential(store)).toBeUndefined();
    await saveCredential(store, { kind: "dev", token: TOKEN });
    expect(await loadCredential(store)).toEqual({ kind: "dev", token: TOKEN });
    await forgetCredential(store);
    expect(await loadCredential(store)).toBeUndefined();
  });

  it("reads anything else the store holds as none", async () => {
    const store = memoryStore();
    for (const text of ["not json", "null", '{"kind":"dev","token":"short"}', '{"kind":"other"}', "[]"]) {
      await store.set("sylo.credential", text);
      expect(await loadCredential(store)).toBeUndefined();
    }
  });
});

describe("tokenSource", () => {
  it("gives the dev token, or says there is no credential", async () => {
    await expect(tokenSource({ kind: "dev", token: TOKEN }, undefined)()).resolves.toBe(TOKEN);
    await expect(tokenSource(undefined, undefined)()).rejects.toBeInstanceOf(NoCredentials);
  });
});

// A session kept as the code is right may still be on its way to a slow store when the person signs out: the delete waits for it, so the
// save can't land after it and sign them back in at the next launch.
describe("a save and a sign-out", () => {
  const session = { kind: "session", session: "A".repeat(43), user: "user-1" } as const;

  /** `store`, whose first set waits until `land()` is called; the ones after it go through. */
  function slowStore() {
    const store = memoryStore();
    let land: () => void = () => {};
    let held = false;
    const slow: DeviceStore = {
      ...store,
      set: async (key, value) => {
        if (!held) {
          held = true;
          await new Promise<void>((resolve) => (land = resolve));
        }
        await store.set(key, value);
      },
    };
    return { slow, store, land: () => land() };
  }

  it("signs out for good when the sign-out comes while the save is still on its way", async () => {
    const { slow, store, land } = slowStore();
    const saving = saveCredential(slow, session);
    // the sign-out opens the store on its own, as SessionBridge does
    const forgetting = forgetCredential(store);
    await Promise.resolve();
    land();
    await Promise.all([saving, forgetting]);
    expect(await loadCredential(store)).toBeUndefined();
  });

  it("keeps the order asked for: a save after a sign-out stands", async () => {
    const store = memoryStore();
    await Promise.all([forgetCredential(store), saveCredential(store, session)]);
    expect(await loadCredential(store)).toEqual(session);
  });

  it("goes on after a save the store refused", async () => {
    const store = memoryStore();
    const refusing: DeviceStore = { ...store, set: () => Promise.reject(new Error("the Keystore refused")) };
    await expect(saveCredential(refusing, session)).rejects.toThrow("the Keystore refused");
    await saveCredential(store, session);
    expect(await loadCredential(store)).toEqual(session);
  });
});

// A save the secure store never answers holds the sign-out after it only TURN_MS, not for the rest of the app's run; when it lands at last it
// puts back what was asked for since, so the person stays signed out, or signed in as whoever signed in after.
describe("a save the store holds on to", () => {
  const first = { kind: "session", session: "A".repeat(43), user: "user-1" } as const;
  const second = { kind: "session", session: `${"B".repeat(42)}A`, user: "user-2" } as const;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** `store`, whose first set waits until `land()` is called; the ones after it go through. */
  function holdingStore() {
    const store = memoryStore();
    let land: () => void = () => {};
    let held = false;
    const holding: DeviceStore = {
      ...store,
      set: async (key, value) => {
        if (!held) {
          held = true;
          await new Promise<void>((resolve) => (land = resolve));
        }
        await store.set(key, value);
      },
    };
    return { holding, store, land: () => land() };
  }

  it("holds a sign-out only TURN_MS, and stays signed out when the save lands after it", async () => {
    vi.useFakeTimers();
    const { holding, store, land } = holdingStore();
    const saving = saveCredential(holding, first);
    let forgot = false;
    const forgetting = forgetCredential(store).then(() => (forgot = true));
    await vi.advanceTimersByTimeAsync(TURN_MS - 1);
    expect(forgot).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await forgetting;
    expect(forgot).toBe(true);
    land();
    await saving;
    expect(await loadCredential(store)).toBeUndefined();
  });

  it("keeps the sign-in after the sign-out when the held save lands last", async () => {
    vi.useFakeTimers();
    const { holding, store, land } = holdingStore();
    const saving = saveCredential(holding, first);
    const forgetting = forgetCredential(store);
    await vi.advanceTimersByTimeAsync(TURN_MS);
    await forgetting;
    await saveCredential(store, second);
    expect(await loadCredential(store)).toEqual(second);
    land();
    await saving;
    expect(await loadCredential(store)).toEqual(second);
  });
});
