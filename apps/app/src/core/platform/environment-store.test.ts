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
import {
  environmentStore,
  isServerNamespace,
  judge,
  KEPT_SIGNS,
  KEPT_UNMARKED,
  MARKER_KEY,
  MARKER_READS,
  NAMES_KEY,
  namespaceName,
  namespacePrefix,
  StoreClosed,
} from "./environment-store.ts";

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

// A server the person chose keeps its state in a namespace of its own: the environment and the server's key id.
const KEY_ID = "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ";
const PINNED = `production@${KEY_ID}`;
const PINNED_PREFIX = `production_${KEY_ID}.`;

describe("a namespace's name", () => {
  it("is the environment's name byte for byte with no server, and its prefix is the environment and a dot, as it always was", () => {
    for (const environment of ENVIRONMENTS) {
      expect(namespaceName(environment)).toBe(environment);
      expect(namespacePrefix(namespaceName(environment))).toBe(`${environment}.`);
      expect(isServerNamespace(namespaceName(environment))).toBe(false);
    }
  });

  it("with a server is the environment and its key id, written in a name the phone's store takes", () => {
    expect(namespaceName("production", KEY_ID)).toBe(PINNED);
    expect(namespacePrefix(PINNED)).toBe(PINNED_PREFIX);
    expect(/^[\w.-]+$/.test(`${PINNED_PREFIX}sylo.credential`)).toBe(true);
    expect(isServerNamespace(PINNED)).toBe(true);
  });

  it("is never made from a key id of another form", () => {
    for (const bad of ["", "short", `${KEY_ID}=`, `${KEY_ID.slice(1)}.`, `${KEY_ID.slice(1)}@`]) {
      expect(() => namespaceName("production", bad)).toThrow(TypeError);
    }
  });
});

describe("a server's namespace beside the cloud's", () => {
  it("a new install pinned first marks the store with the server's namespace, which every other namespace then leaves alone", async () => {
    const phone = watched();
    const pinned = environmentStore(phone.store, PINNED, { pause: noPause });
    await pinned.store.set("sylo.credential", "server's");
    expect(phone.values.get(MARKER_KEY)).toBe(PINNED);
    // the same build left that server, or a bundle from before servers could be chosen: the cloud's namespace is apart from it
    const cloud = environmentStore(phone.store, "production", { pause: noPause });
    expect(await cloud.store.get("sylo.credential")).toBeUndefined();
    await cloud.store.set("sylo.credential", "cloud's");
    expect(phone.values.get("sylo.credential")).toBe("server's");
    expect(phone.values.get("production.sylo.credential")).toBe("cloud's");
  });

  it("a server chosen on a phone the cloud marked keeps its state under its own names, and reads none of the cloud's", async () => {
    const phone = watched({ ...UNMARKED, [MARKER_KEY]: "production" });
    const pinned = environmentStore(phone.store, PINNED, { pause: noPause });
    expect(await pinned.store.get("sylo.credential")).toBeUndefined();
    expect(await pinned.keeping()).toEqual({ names: "apart", prefix: PINNED_PREFIX, isNew: true });
    await pinned.store.set("sylo.credential", "server's");
    await pinned.signedIn();
    expect(phone.kept()).toEqual({
      ...UNMARKED,
      [MARKER_KEY]: "production",
      [`${PINNED_PREFIX}${NAMES_KEY}`]: JSON.stringify(["sylo.credential"]),
      [`${PINNED_PREFIX}sylo.credential`]: "server's",
      [`${PINNED_PREFIX}${MARKER_KEY}`]: PINNED,
    });
    // and a build that knows nothing of servers finds the cloud's sign-in as it left it, and nothing of the server's
    const before = environmentStore(phone.store, "production", { pause: noPause });
    expect(await loadCredential(before.store)).toEqual(SESSION);
  });

  it("never takes unmarked state, in an environment whose builds do take it", async () => {
    for (const environment of KEPT_UNMARKED) {
      const phone = watched(UNMARKED);
      const pinned = environmentStore(phone.store, namespaceName(environment, KEY_ID), { pause: noPause });
      expect(await loadCredential(pinned.store)).toBeUndefined();
      await flushed();
      expect(phone.values.has(MARKER_KEY)).toBe(false);
    }
  });

  it("another server's namespace is apart from this one's", async () => {
    const other = `production@${"z".repeat(43)}`;
    const phone = watched({ [MARKER_KEY]: PINNED, "sylo.credential": "first server's" });
    const kept = environmentStore(phone.store, other, { pause: noPause });
    expect(await kept.store.get("sylo.credential")).toBeUndefined();
  });

  it("erasing it deletes every name it wrote and nothing else, and leaves the marker so nothing is taken for unmarked", async () => {
    const phone = watched({ ...UNMARKED, [MARKER_KEY]: "production" });
    const pinned = environmentStore(phone.store, PINNED, { pause: noPause });
    await Promise.all([pinned.store.set("sylo.credential", "c"), pinned.store.set("sylo.device", "d"), pinned.store.set("sylo.profile", "p")]);
    await pinned.store.set("sylo.credential", "c2");
    await pinned.signedIn();
    expect(JSON.parse(phone.values.get(`${PINNED_PREFIX}${NAMES_KEY}`) ?? "[]").sort()).toEqual(["sylo.credential", "sylo.device", "sylo.profile"]);
    await pinned.erase?.();
    expect(phone.kept()).toEqual({ ...UNMARKED, [MARKER_KEY]: "production" });
  });

  it("an environment's namespace lists nothing and has no erase", async () => {
    const phone = watched();
    const cloud = environmentStore(phone.store, "production", { pause: noPause });
    await cloud.store.set("sylo.credential", "c");
    expect(cloud.erase).toBeUndefined();
    expect(phone.kept()).toEqual({ [MARKER_KEY]: "production", "sylo.credential": "c" });
  });
});

describe("a server's namespace kept apart (the desktop window's page storage)", () => {
  // Breaks if a pinned window takes the page's plain names when nothing is kept, as a new phone does: they are the window's with no pin, which
  // reads no marker, so leaving the server would hand the window the server's sign-in and device as its own
  it("reads and writes no marker and takes none of the plain names, even where nothing is kept", async () => {
    for (const seed of [{}, UNMARKED]) {
      const page = watched(seed);
      const pinned = environmentStore(page.store, PINNED, { apart: true });
      expect(await pinned.store.get("sylo.credential")).toBeUndefined();
      await pinned.store.set("sylo.credential", "server's");
      expect(page.values.has(MARKER_KEY)).toBe(false);
      expect(page.asked.filter((line) => line.endsWith(` ${MARKER_KEY}`))).toEqual([]);
      expect(page.values.get(`${PINNED_PREFIX}sylo.credential`)).toBe("server's");
      expect(Object.fromEntries([...page.values].filter(([key]) => !key.startsWith(PINNED_PREFIX)))).toEqual(seed);
    }
  });

  it("is new until someone signs in there, and erasing it leaves the page as it found it", async () => {
    const page = watched(UNMARKED);
    const pinned = environmentStore(page.store, PINNED, { apart: true });
    expect(await pinned.keeping()).toEqual({ names: "apart", prefix: PINNED_PREFIX, isNew: true });
    expect(await pinned.leavesKept()).toBe(true);
    await pinned.store.set("sylo.device", "d");
    await pinned.signedIn();
    expect(await pinned.leavesKept()).toBe(false);
    await pinned.erase?.();
    expect(page.kept()).toEqual(UNMARKED);
  });
});
