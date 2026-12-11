// The marker of the environment a phone's store belongs to (./environment-store.ts): each row of its table, and that another environment's
// state is left exactly as found.
import { describe, expect, it, vi } from "vitest";
import { forgetCredential, loadCredential, saveCredential } from "../auth/credentials.ts";
import { savePendingSignIn } from "../auth/pending-sign-in.ts";
import { savePhoneChecked } from "../auth/phone-step.ts";
import { ENVIRONMENTS, type Environment } from "../config/endpoints.ts";
import { DEVICE_KEY, SPARE_KEY, shelve } from "../device/shelf.ts";
import { saveProfile } from "../onboarding/profile.ts";
import { keepStanding } from "../recovery/standing.ts";
import type { DeviceStore } from "./device-store.ts";
import { environmentStore, judge, KEPT_SIGNS, KEPT_UNMARKED, MARKER_KEY, MARKER_READS, StoreClosed } from "./environment-store.ts";

const SESSION = { kind: "session", session: "A".repeat(43), user: "user-1" } as const;
const noPause = async () => undefined;

/** A store in memory that says what was asked of it, and can be made to refuse. */
function watched(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  const asked: string[] = [];
  const refusing: { get: number; set: boolean } = { get: 0, set: false };
  const store: DeviceStore = {
    get: async (key) => {
      asked.push(`get ${key}`);
      if (refusing.get > 0) {
        refusing.get -= 1;
        throw new Error("refused");
      }
      return values.get(key);
    },
    set: async (key, value) => {
      asked.push(`set ${key}`);
      if (refusing.set) {
        throw new Error("refused");
      }
      values.set(key, value);
    },
    delete: async (key) => {
      asked.push(`delete ${key}`);
      values.delete(key);
    },
  };
  return { store, asked, refusing, values, kept: () => Object.fromEntries([...values].sort()) };
}

/** What a build from before the marker leaves: a sign-in and a device record, and no marker. */
const UNMARKED = { "sylo.credential": JSON.stringify(SESSION), "sylo.device": '{"platform":"tag","heads":[]}' };

const flushed = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("whose a phone's store is", () => {
  it("a new install's is this build's, and says so before anything is kept", async () => {
    for (const environment of ENVIRONMENTS) {
      const phone = watched();
      const kept = environmentStore(phone.store, environment, { pause: noPause });
      await kept.store.set("sylo.credential", "x");
      expect(phone.kept()).toEqual({ [MARKER_KEY]: environment, "sylo.credential": "x" });
      expect(phone.asked.indexOf(`set ${MARKER_KEY}`)).toBeLessThan(phone.asked.indexOf("set sylo.credential"));
      expect(await kept.keeping()).toEqual({ names: "own" });
      expect(await kept.leavesKept()).toBe(false);
    }
  });

  it("the store its own environment marked is read and written as it always was, with one read of the marker and no write of it", async () => {
    for (const environment of ENVIRONMENTS) {
      const phone = watched({ ...UNMARKED, [MARKER_KEY]: environment });
      const kept = environmentStore(phone.store, environment, { pause: noPause });
      expect(await loadCredential(kept.store)).toEqual(SESSION);
      await kept.store.set("sylo.profile", "p");
      await kept.store.delete("sylo.profile");
      await kept.signedIn();
      expect(phone.asked).toEqual([`get ${MARKER_KEY}`, "get sylo.credential", "set sylo.profile", "delete sylo.profile"]);
    }
  });

  it("state with no marker is taken by the environments that kept state before there was one, which mark it without waiting", async () => {
    expect(KEPT_UNMARKED).toEqual(["local", "staging"]);
    for (const environment of KEPT_UNMARKED) {
      const phone = watched(UNMARKED);
      const kept = environmentStore(phone.store, environment, { pause: noPause });
      expect(await loadCredential(kept.store)).toEqual(SESSION);
      expect(await kept.leavesKept()).toBe(false);
      await flushed();
      expect(phone.kept()).toEqual({ ...UNMARKED, [MARKER_KEY]: environment });
      // the marker's read and write, and nothing else the launch didn't ask for itself
      expect(phone.asked).toEqual([`get ${MARKER_KEY}`, `set ${MARKER_KEY}`, "get sylo.credential"]);
    }
  });

  it("a marker write that fails changes nothing for those environments, and is made again at the next launch", async () => {
    const phone = watched(UNMARKED);
    phone.refusing.set = true;
    expect(await loadCredential(environmentStore(phone.store, "staging", { pause: noPause }).store)).toEqual(SESSION);
    await flushed();
    phone.refusing.set = false;
    expect(await loadCredential(environmentStore(phone.store, "staging", { pause: noPause }).store)).toEqual(SESSION);
    await flushed();
    expect(phone.values.get(MARKER_KEY)).toBe("staging");
  });

  it("state with no marker is another environment's to production: nothing of it is read back, written over or deleted", async () => {
    const phone = watched(UNMARKED);
    const before = phone.kept();
    const kept = environmentStore(phone.store, "production", { pause: noPause });
    expect(await kept.keeping()).toEqual({ names: "apart", prefix: "production.", isNew: true });
    expect(await loadCredential(kept.store)).toBeUndefined();
    expect(await kept.store.get("sylo.device")).toBeUndefined();
    await kept.store.delete("sylo.credential");
    await kept.store.delete("sylo.device");
    expect(phone.kept()).toEqual(before);
    expect(phone.asked.filter((line) => line.startsWith("set ") || line.startsWith("delete sylo."))).toEqual([]);
    expect(await kept.leavesKept()).toBe(true);
  });

  it("each sign of kept state alone makes an unmarked store another's to production", async () => {
    for (const sign of KEPT_SIGNS) {
      const phone = watched({ [sign]: "x" });
      expect((await judge(phone.store, "production", { pause: noPause })).names).toBe("apart");
      expect(phone.kept()).toEqual({ [sign]: "x" });
    }
  });

  it("the signs are the names the app keeps its state under", async () => {
    const phone = watched();
    await saveCredential(phone.store, SESSION);
    await saveProfile(phone.store, { name: "Mo", character: "hedgehog", isHeld: true });
    await savePendingSignIn(phone.store, { email: "a@example.com", challenge: "c", expires: 1 });
    await savePhoneChecked(phone.store, "user-1");
    await keepStanding(phone.store, "user-1", { account: async () => new Uint8Array(32) });
    await shelve(phone.store, undefined, async () => undefined);
    await phone.store.set(DEVICE_KEY, "x");
    await phone.store.set(SPARE_KEY, "x");
    expect(Object.keys(phone.kept()).sort()).toEqual([...KEPT_SIGNS].sort());
  });

  it("what this build keeps beside another environment's goes under its own names and is read back from them", async () => {
    const phone = watched(UNMARKED);
    const kept = environmentStore(phone.store, "production", { pause: noPause });
    const mine = { ...SESSION, user: "user-2" };
    await saveCredential(kept.store, mine);
    expect(await loadCredential(kept.store)).toEqual(mine);
    expect(phone.kept()).toEqual({ ...UNMARKED, "production.sylo.credential": JSON.stringify(mine) });
    await kept.store.delete("sylo.credential");
    expect(phone.kept()).toEqual(UNMARKED);
    // and the build the plain names belong to finds them as it left them
    expect(await loadCredential(environmentStore(phone.store, "staging", { pause: noPause }).store)).toEqual(SESSION);
  });

  it("a store marked by another environment is that environment's to every other, whatever it holds", async () => {
    for (const marked of ENVIRONMENTS) {
      for (const environment of ENVIRONMENTS.filter((name) => name !== marked)) {
        for (const state of [UNMARKED, {}]) {
          const phone = watched({ ...state, [MARKER_KEY]: marked });
          const before = phone.kept();
          const kept = environmentStore(phone.store, environment, { pause: noPause });
          expect(await kept.keeping()).toEqual({ names: "apart", prefix: `${environment}.`, isNew: true });
          expect(await loadCredential(kept.store)).toBeUndefined();
          expect(phone.kept()).toEqual(before);
        }
      }
    }
  });

  it("a marker that names no environment is not this build's", async () => {
    for (const environment of ENVIRONMENTS) {
      const phone = watched({ ...UNMARKED, [MARKER_KEY]: "" });
      expect((await judge(phone.store, environment, { pause: noPause })).names).toBe("apart");
      const other = watched({ ...UNMARKED, [MARKER_KEY]: `${environment} ` });
      expect((await judge(other.store, environment, { pause: noPause })).names).toBe("apart");
    }
  });

  it("is apart until someone signs in to this environment here, and that is kept under its own names", async () => {
    const phone = watched(UNMARKED);
    const kept = environmentStore(phone.store, "production", { pause: noPause });
    expect(await kept.leavesKept()).toBe(true);
    await kept.signedIn();
    expect(await kept.leavesKept()).toBe(false);
    // the phone still holds the other environment's state, signed in here or not
    expect(await kept.sharesPhone()).toBe(true);
    expect(await environmentStore(watched({ ...UNMARKED, [MARKER_KEY]: "production" }).store, "production", { pause: noPause }).sharesPhone()).toBe(false);
    expect(await environmentStore(watched(UNMARKED).store, "staging", { pause: noPause }).sharesPhone()).toBe(false);
    expect(phone.kept()).toEqual({ ...UNMARKED, [`production.${MARKER_KEY}`]: "production" });
    const next = environmentStore(phone.store, "production", { pause: noPause });
    expect(await next.keeping()).toEqual({ names: "apart", prefix: "production.", isNew: false });
    expect(await next.leavesKept()).toBe(false);
  });

  it("the marker is read again before a store that refuses counts as not saying", async () => {
    const phone = watched({ ...UNMARKED, [MARKER_KEY]: "production" });
    phone.refusing.get = MARKER_READS - 1;
    const pause = vi.fn(noPause);
    expect(await loadCredential(environmentStore(phone.store, "production", { pause }).store)).toEqual(SESSION);
    expect(pause).toHaveBeenCalledTimes(MARKER_READS - 1);
  });

  it("a store that won't say whose it is gives and keeps nothing, for any environment, until it says", async () => {
    for (const environment of ENVIRONMENTS) {
      const phone = watched({ ...UNMARKED, [MARKER_KEY]: environment });
      const before = phone.kept();
      phone.refusing.get = Number.POSITIVE_INFINITY;
      const kept = environmentStore(phone.store, environment, { pause: noPause });
      expect(await loadCredential(kept.store)).toBeUndefined();
      expect(await kept.leavesKept()).toBe(true);
      await expect(kept.store.set("sylo.credential", "x")).rejects.toBeInstanceOf(StoreClosed);
      // a delete fails as a write does: a sign-out or an erase is never told a sign-in is gone that was not reached
      await expect(kept.store.delete("sylo.credential")).rejects.toBeInstanceOf(StoreClosed);
      await expect(forgetCredential(kept.store)).rejects.toBeInstanceOf(StoreClosed);
      expect(await kept.sharesPhone()).toBe(true);
      expect(phone.kept()).toEqual(before);
      // the store answers again: the same launch reads on
      phone.refusing.get = 0;
      expect(await loadCredential(kept.store)).toEqual(SESSION);
      expect(await kept.leavesKept()).toBe(false);
    }
  });

  it("a new install whose marker can't be written keeps nothing under names that don't say whose they are", async () => {
    const phone = watched();
    phone.refusing.set = true;
    const kept = environmentStore(phone.store, "production", { pause: noPause });
    await expect(kept.store.set("sylo.credential", "x")).rejects.toThrow();
    expect(phone.kept()).toEqual({});
    phone.refusing.set = false;
    await kept.store.set("sylo.credential", "x");
    expect(phone.kept()).toEqual({ [MARKER_KEY]: "production", "sylo.credential": "x" });
  });

  it("a probe that fails leaves an unmarked store closed, never taken", async () => {
    const values = new Map(Object.entries(UNMARKED));
    const store: DeviceStore = {
      get: async (key) => {
        if (key === "sylo.device") {
          throw new Error("refused");
        }
        return values.get(key);
      },
      set: async (key, value) => void values.set(key, value),
      delete: async (key) => void values.delete(key),
    };
    expect(await judge(store, "production", { pause: noPause })).toEqual({ names: "closed" });
    expect(values.has(MARKER_KEY)).toBe(false);
  });

  it("judges once for a launch, whichever of the app's reads comes first", async () => {
    const phone = watched({ ...UNMARKED, [MARKER_KEY]: "staging" });
    const kept = environmentStore(phone.store, "staging" satisfies Environment, { pause: noPause });
    await Promise.all([kept.store.get("sylo.credential"), kept.store.get("sylo.device"), kept.keeping(), kept.leavesKept()]);
    expect(phone.asked.filter((line) => line === `get ${MARKER_KEY}`)).toHaveLength(1);
  });
});
