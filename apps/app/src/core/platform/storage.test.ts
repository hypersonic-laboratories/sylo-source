// The store the app is handed (./storage.ts): on a phone its build's environment's alone, read from the build's own settings; on the web the
// page's storage as it is, and in the desktop window pinned to a server that server's names apart in it. And where SessionBridge holds its wipes
// for it, kept in the source.
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetCredential, loadCredential, saveCredential } from "../auth/credentials.ts";
import { forgetPendingSignIn } from "../auth/pending-sign-in.ts";
import { PIN_KEY, pinText } from "../server/pin.ts";
import { SAMPLE_PIN } from "../server/test-rig.ts";
import type { DeviceStore } from "./device-store.ts";
import { MARKER_KEY } from "./environment-store.ts";

const phone = vi.hoisted(() => ({ os: "ios", keychain: new Map<string, string>(), asked: [] as string[], offers: false as boolean | "switch" }));

// whether the build offers a server of the person's own: as a test says, or as the switch itself says for the build's environment (core/server/switch.ts)
vi.mock("../server/switch.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../server/switch.ts")>();
  return { ...real, ownServerOn: (env: string | undefined) => (phone.offers === "switch" ? real.ownServerOn(env) : phone.offers) };
});

vi.mock("react-native", () => ({
  // biome-ignore lint/style/useNamingConvention: React Native's own names.
  Platform: {
    // biome-ignore lint/style/useNamingConvention: React Native's own names.
    get OS() {
      return phone.os;
    },
  },
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string): Promise<string | null> => {
    phone.asked.push(`get ${key}`);
    return phone.keychain.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string): Promise<void> => {
    phone.asked.push(`set ${key}`);
    phone.keychain.set(key, value);
  },
  deleteItemAsync: async (key: string): Promise<void> => {
    phone.asked.push(`delete ${key}`);
    phone.keychain.delete(key);
  },
}));

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const STAGING_STATE = { "sylo.credential": '{"kind":"session"}', "sylo.device": "{}" };

/** The app's storage module as a build for `environment` loads it on `os`, over what the phone keeps. */
async function built(environment: string | undefined, os: string, kept: Record<string, string>, offers: boolean | "switch" = false) {
  vi.resetModules();
  phone.offers = offers;
  phone.os = os;
  phone.asked.length = 0;
  phone.keychain.clear();
  for (const [key, value] of Object.entries(kept)) {
    phone.keychain.set(key, value);
  }
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", environment ?? "");
  return import("./storage.ts");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the store a phone build hands the app", () => {
  it("is the phone's own for a staging build over what staging kept, every caller's the same one", async () => {
    const storage = await built("staging", "ios", STAGING_STATE);
    expect(storage.deviceStore()).toBe(storage.deviceStore());
    expect(await storage.deviceStore().get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(await storage.leavesKept()).toBe(false);
    expect(await storage.sharesPhone()).toBe(false);
    await storage.signedInHere();
    await storage.deviceStore().get("sylo.device");
    expect(phone.asked).toEqual([`get ${MARKER_KEY}`, `set ${MARKER_KEY}`, "get sylo.credential", "get sylo.device"]);
  });

  it("gives a production build nothing of what staging kept, on either phone, and leaves it whole", async () => {
    for (const os of ["ios", "android"]) {
      const storage = await built("production", os, STAGING_STATE);
      expect(await storage.deviceStore().get("sylo.credential")).toBeUndefined();
      expect(await storage.leavesKept()).toBe(true);
      expect(await storage.sharesPhone()).toBe(true);
      await storage.deviceStore().delete("sylo.credential");
      expect(Object.fromEntries(phone.keychain)).toEqual(STAGING_STATE);
      await storage.signedInHere();
      expect(await storage.leavesKept()).toBe(false);
      expect(Object.fromEntries(phone.keychain)).toEqual({ ...STAGING_STATE, [`production.${MARKER_KEY}`]: "production" });
    }
  });

  it("a build that names no environment is a local one, which takes unmarked state as local builds always did", async () => {
    const storage = await built(undefined, "android", STAGING_STATE);
    expect(await storage.deviceStore().get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(phone.keychain.get(MARKER_KEY)).toBe("local");
  });

  it("a build whose settings name no environment there is gets the phone's store as it is, and writes no marker", async () => {
    const storage = await built("elsewhere", "ios", STAGING_STATE);
    expect(await storage.deviceStore().get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(await storage.leavesKept()).toBe(false);
    expect(phone.asked).toEqual(["get sylo.credential"]);
  });
});

describe("the store of a build that offers a server of the person's own", () => {
  const pinned = { ...SAMPLE_PIN, env: "staging" as const };
  const prefix = `staging_${pinned.keyId}.`;

  it("is not read for a pin in a build that doesn't offer it: every read is as it was", async () => {
    const storage = await built("staging", "ios", { ...STAGING_STATE, [PIN_KEY]: pinText(pinned) });
    expect(await storage.deviceStore().get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(phone.asked).toEqual([`get ${MARKER_KEY}`, `set ${MARKER_KEY}`, "get sylo.credential"]);
  });

  it("with no pin reads the pin's one name first, then the environment's own store as ever", async () => {
    const storage = await built("staging", "android", STAGING_STATE, true);
    expect(await storage.deviceStore().get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(phone.asked).toEqual([`get ${PIN_KEY}`, `get ${MARKER_KEY}`, `set ${MARKER_KEY}`, "get sylo.credential"]);
  });

  it("with a pin keeps the server's state in its own namespace, reading and writing nothing of the cloud's", async () => {
    const storage = await built("staging", "ios", { ...STAGING_STATE, [MARKER_KEY]: "staging", [PIN_KEY]: pinText(pinned) }, true);
    expect(await storage.deviceStore().get("sylo.credential")).toBeUndefined();
    await storage.deviceStore().set("sylo.credential", "server's");
    await storage.deviceStore().delete("sylo.device");
    expect(phone.keychain.get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    expect(phone.keychain.get("sylo.device")).toBe(STAGING_STATE["sylo.device"]);
    expect(phone.keychain.get(`${prefix}sylo.credential`)).toBe("server's");
    expect(phone.asked.filter((line) => /sylo\.(credential|device)$/.test(line) && !line.includes(prefix))).toEqual([]);
  });

  it("a build that knows nothing of servers finds none of a pinned install's state on the same phone", async () => {
    const kept = { [MARKER_KEY]: `staging@${pinned.keyId}`, [PIN_KEY]: pinText(pinned), "sylo.credential": "server's", "sylo.device": "{}" };
    const storage = await built("staging", "ios", kept);
    expect(await storage.deviceStore().get("sylo.credential")).toBeUndefined();
    expect(await storage.deviceStore().get("sylo.device")).toBeUndefined();
    await storage.deviceStore().set("sylo.credential", "cloud's");
    expect(phone.keychain.get("sylo.credential")).toBe("server's");
    expect(phone.keychain.get("staging.sylo.credential")).toBe("cloud's");
  });

  it("is a new store once the install is rebuilt for the pin the person chose, and erases only what the server's namespace wrote", async () => {
    const storage = await built("staging", "ios", { ...STAGING_STATE, [MARKER_KEY]: "staging" }, true);
    const cloud = storage.deviceStore();
    expect(await cloud.get("sylo.credential")).toBe(STAGING_STATE["sylo.credential"]);
    await expect(storage.eraseServerNamespace()).rejects.toThrow();
    phone.keychain.set(PIN_KEY, pinText(pinned));
    storage.installPins.adopt(pinned);
    storage.replaceStore();
    const server = storage.deviceStore();
    expect(server).not.toBe(cloud);
    await server.set("sylo.credential", "server's");
    await storage.signedInHere();
    await storage.eraseServerNamespace();
    expect(Object.fromEntries(phone.keychain)).toEqual({ ...STAGING_STATE, [MARKER_KEY]: "staging", [PIN_KEY]: pinText(pinned) });
  });

  it("after a server is left, takes nothing more from a page that still holds its store: the cloud's sign-in is never found there again", async () => {
    const credential = { kind: "session", session: "A".repeat(43), user: "cloud-person" } as const;
    const storage = await built("staging", "ios", { [MARKER_KEY]: "staging", [PIN_KEY]: pinText(pinned) }, true);
    // the sign-in page took its store while the install was on the server, and stays open through the leave
    const page = storage.deviceStore();
    await saveCredential(page, { ...credential, user: "server-person" });
    await storage.eraseServerNamespace();
    storage.installPins.adopt(undefined);
    storage.leaveStore();
    // signed in to the cloud, kept by that page and by the session, then signed out where the install keeps it
    await saveCredential(page, credential).catch(() => undefined);
    await saveCredential(storage.deviceStore(), credential);
    await forgetCredential(storage.deviceStore());
    expect([...phone.keychain.keys()].filter((key) => key.startsWith(prefix))).toEqual([]);
    // the same server set up again: nobody is signed in there
    storage.installPins.adopt(pinned);
    storage.replaceStore();
    expect(await loadCredential(storage.deviceStore())).toBeUndefined();
  });

  it("names the namespace each store keeps, the one it was made for through every later move", async () => {
    const storage = await built("staging", "ios", { ...STAGING_STATE, [MARKER_KEY]: "staging" }, true);
    const cloud = storage.deviceStore();
    expect(cloud.space).toBeUndefined();
    await cloud.get("sylo.credential");
    expect(cloud.space).toBe("staging");
    storage.installPins.adopt(pinned);
    storage.replaceStore();
    const server = storage.deviceStore();
    expect([cloud.space, server.space, storage.serverStore(pinned.keyId).space]).toEqual(["staging", `staging@${pinned.keyId}`, `staging@${pinned.keyId}`]);
    await server.get("sylo.credential");
    storage.installPins.adopt(undefined);
    storage.leaveStore();
    expect([server.space, storage.deviceStore().space]).toEqual([`staging@${pinned.keyId}`, "staging"]);
  });

  it("a sign-in left under a server's name goes by that server's store alone: its device stays, and all of the cloud's", async () => {
    const names = { [`${prefix}sylo.device`]: "the server's device", [`${prefix}sylo.names`]: '["sylo.credential","sylo.device"]' };
    const storage = await built("staging", "ios", { ...STAGING_STATE, [MARKER_KEY]: "staging", ...names, [`${prefix}sylo.credential`]: "the cloud's" }, true);
    await forgetCredential(storage.serverStore(pinned.keyId));
    expect(Object.fromEntries(phone.keychain)).toEqual({ ...STAGING_STATE, [MARKER_KEY]: "staging", ...names });
  });

  it("says whether the install is pinned to whoever asks: unknown until the pin is read, then as read or adopted", async () => {
    const storage = await built("staging", "ios", { ...STAGING_STATE, [PIN_KEY]: pinText(pinned) }, true);
    const pinnedNow = await import("../server/pinned.ts");
    expect(pinnedNow.pinnedState()).toBe("unknown");
    await storage.installPin();
    expect(pinnedNow.pinnedState()).toBe("yes");
    expect(pinnedNow.pinnedEdge()).toBe(new URL(pinned.connect).origin.replace("wss:", "https:"));
    storage.installPins.adopt(undefined);
    expect(pinnedNow.pinnedState()).toBe("no");
    await built("staging", "ios", STAGING_STATE);
    expect((await import("../server/pinned.ts")).pinnedState()).toBe("no");
  });

  it("keeps nothing and reads nothing while the pin can't be read", async () => {
    const storage = await built("staging", "ios", STAGING_STATE, true);
    const refusing = vi.spyOn(await import("expo-secure-store"), "getItemAsync").mockRejectedValue(new Error("locked"));
    expect(await storage.deviceStore().get("sylo.credential")).toBeUndefined();
    await expect(storage.deviceStore().set("sylo.credential", "x")).rejects.toThrow();
    expect(await storage.leavesKept()).toBe(true);
    refusing.mockRestore();
  });
});

describe("the store a page is handed", () => {
  it("is the page's own storage, with no marker read or written, whatever the build's environment", async () => {
    for (const environment of ["staging", "production", undefined]) {
      const values = new Map<string, string>([["sylo.credential", "kept"]]);
      const storage = await built(environment, "web", {});
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
      });
      expect(await storage.deviceStore().get("sylo.credential")).toBe("kept");
      await storage.deviceStore().set("sylo.profile", "p");
      expect(await storage.leavesKept()).toBe(false);
      expect(await storage.sharesPhone()).toBe(false);
      await storage.signedInHere();
      expect([...values.keys()].sort()).toEqual(["sylo.credential", "sylo.profile"]);
      expect(phone.asked).toEqual([]);
    }
  });
});

/** A page's storage, its every call logged: a browser tab's or the desktop window's, as the address says. */
function pageStorage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  const asked: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      asked.push(`get ${key}`);
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      asked.push(`set ${key}`);
      values.set(key, value);
    },
    removeItem: (key: string) => {
      asked.push(`delete ${key}`);
      values.delete(key);
    },
  });
  return { values, asked };
}

const WINDOW = { protocol: "https:", hostname: "tauri.localhost" };
const TAB = { protocol: "https:", hostname: "app.example.com" };

/** The storage module as a web build for `environment` loads it at `address`: the desktop window's or a browser tab's. */
async function loadPage(environment: string, address: { protocol: string; hostname: string }, seed: Record<string, string> = {}) {
  const storage = pageStorage(seed);
  vi.stubGlobal("location", address);
  return { ...storage, module: await built(environment, "web", {}, "switch") };
}

/** What one walk through the store leaves and asks, for an install with no pin: the app's reads and writes at a launch and a sign-in. */
async function walk(store: () => DeviceStore, signedIn: () => Promise<void>): Promise<void> {
  await store().get("sylo.credential");
  await store().set("sylo.credential", "kept");
  await store().set("sylo.profile", "p");
  await signedIn();
  await store().delete("sylo.profile");
}

describe("the store the desktop window is handed", () => {
  const pinned = { ...SAMPLE_PIN, env: "staging" as const };
  const prefix = `staging_${pinned.keyId}.`;

  it("can keep a pin in the window and on a phone, never in a browser tab", async () => {
    expect((await loadPage("staging", WINDOW)).module.keepsPin()).toBe(true);
    expect((await loadPage("staging", TAB)).module.keepsPin()).toBe(false);
    expect((await built("staging", "android", {})).keepsPin()).toBe(true);
  });

  it("offers a server in a staging or local build's window, never in a production build's, and never in a browser tab", async () => {
    expect((await loadPage("staging", WINDOW)).module.installPins.offered).toBe(true);
    expect((await loadPage("", WINDOW)).module.installPins.offered).toBe(true);
    expect((await loadPage("production", WINDOW)).module.installPins.offered).toBe(false);
    const tab = await loadPage("staging", TAB, { [PIN_KEY]: pinText(pinned) });
    expect(tab.module.installPins.offered).toBe(false);
    expect(tab.module.installPins.now()).toEqual({ known: true, pin: undefined });
    expect(tab.asked).toEqual([]);
  });

  it("with no pin keeps the page's storage exactly as a browser tab does: the same names, the same calls, and only the pin's name read first", async () => {
    const tab = await loadPage("staging", TAB);
    await walk(
      () => tab.module.deviceStore(),
      () => tab.module.signedInHere(),
    );
    expect(await tab.module.leavesKept()).toBe(false);
    expect(await tab.module.sharesPhone()).toBe(false);
    const window = await loadPage("staging", WINDOW);
    expect(window.asked).toEqual([`get ${PIN_KEY}`]);
    await walk(
      () => window.module.deviceStore(),
      () => window.module.signedInHere(),
    );
    expect(await window.module.leavesKept()).toBe(false);
    expect(await window.module.sharesPhone()).toBe(false);
    expect(window.asked.slice(1)).toEqual(tab.asked);
    expect(Object.fromEntries(window.values)).toEqual(Object.fromEntries(tab.values));
    expect([...window.values.keys()]).toEqual(["sylo.credential"]);
    // a fresh object each time, with no namespace, as the page's store always was
    expect(window.module.deviceStore()).not.toBe(window.module.deviceStore());
    expect(window.module.deviceStore().space).toBeUndefined();
  });

  it("with no pin, in a build that offers none, reads not even the pin's name", async () => {
    const window = await loadPage("production", WINDOW);
    await walk(
      () => window.module.deviceStore(),
      () => window.module.signedInHere(),
    );
    expect(window.asked).toEqual(["get sylo.credential", "set sylo.credential", "set sylo.profile", "delete sylo.profile"]);
  });

  it("knows its pin before anything starts, read once from the page's storage, and says so to whoever asks", async () => {
    const window = await loadPage("staging", WINDOW, { [PIN_KEY]: pinText(pinned) });
    expect(window.module.installPins.now()).toEqual({ known: true, pin: pinned });
    const pinnedNow = await import("../server/pinned.ts");
    expect(pinnedNow.pinnedState()).toBe("yes");
    expect(pinnedNow.pinnedServer()).toEqual(pinned);
    expect(await window.module.installPin()).toEqual(pinned);
    expect(window.asked).toEqual([`get ${PIN_KEY}`]);
    const none = await loadPage("staging", WINDOW);
    expect(none.module.installPins.now()).toEqual({ known: true, pin: undefined });
    expect((await import("../server/pinned.ts")).pinnedState()).toBe("no");
  });

  it("takes no pin of another environment, nor one that isn't one", async () => {
    for (const text of [pinText({ ...pinned, env: "production" }), "{", JSON.stringify({ ...pinned, connect: "wss://elsewhere.example/connect" })]) {
      const window = await loadPage("staging", WINDOW, { [PIN_KEY]: text });
      expect(window.module.installPins.now()).toEqual({ known: true, pin: undefined });
    }
  });

  it("pinned, keeps the server's state under its own names, apart from the window's, and never writes the phone's marker", async () => {
    const plain = { "sylo.credential": "the cloud's", "sylo.device": "the cloud's device" };
    const window = await loadPage("staging", WINDOW, { ...plain, [PIN_KEY]: pinText(pinned) });
    const store = window.module.deviceStore();
    expect(store).toBe(window.module.deviceStore());
    expect(store.space).toBe(`staging@${pinned.keyId}`);
    expect(await store.get("sylo.credential")).toBeUndefined();
    await store.set("sylo.credential", "the server's");
    await store.delete("sylo.device");
    expect(window.values.get("sylo.credential")).toBe("the cloud's");
    expect(window.values.get("sylo.device")).toBe("the cloud's device");
    expect(window.values.get(`${prefix}sylo.credential`)).toBe("the server's");
    expect(window.values.has(MARKER_KEY)).toBe(false);
    expect(window.asked.filter((line) => /sylo\.(credential|device)$/.test(line) && !line.includes(prefix))).toEqual([]);
  });

  it("pinned, holds the launch's wipes until someone signs in to the server here, and leaves the window's lock copy alone", async () => {
    const window = await loadPage("staging", WINDOW, { [PIN_KEY]: pinText(pinned) });
    expect(await window.module.leavesKept()).toBe(true);
    expect(await window.module.sharesPhone()).toBe(true);
    await window.module.signedInHere();
    expect(await window.module.leavesKept()).toBe(false);
    expect(window.values.get(`${prefix}${MARKER_KEY}`)).toBe(`staging@${pinned.keyId}`);
  });

  it("is a new store once the window is pinned, and its leave erases only what the server's names held", async () => {
    const plain = { "sylo.credential": "the cloud's", "sylo.device": "the cloud's device" };
    const window = await loadPage("staging", WINDOW, plain);
    const cloud = window.module.deviceStore();
    await expect(window.module.eraseServerNamespace()).rejects.toThrow();
    // what session/owner.ts `chooseServer` does: the server's sign-in cleared, the pin written, the install rebuilt
    await forgetCredential(window.module.serverStore(pinned.keyId));
    window.values.set(PIN_KEY, pinText(pinned));
    window.module.installPins.adopt(pinned);
    window.module.replaceStore();
    const server = window.module.deviceStore();
    expect(server).not.toBe(cloud);
    await server.set("sylo.credential", "the server's");
    await server.set("sylo.device", "the server's device");
    await window.module.signedInHere();
    await window.module.eraseServerNamespace();
    window.values.delete(PIN_KEY);
    window.module.installPins.adopt(undefined);
    window.module.leaveStore();
    expect(Object.fromEntries(window.values)).toEqual(plain);
    expect(await window.module.deviceStore().get("sylo.credential")).toBe("the cloud's");
    // a page that kept the server's store through the leave writes nothing more there
    await expect(server.set("sylo.credential", "late")).rejects.toThrow();
  });

  // Breaks if the store a server is chosen with judges the page's marker, as a phone's does: with nothing kept it would write one and take the plain names,
  // so the forgets made through it before the pin is written (session/owner.ts `chooseServer`) would reach the window's own sign-in
  it("chooses a server through a store that reads and writes no marker and reaches none of the window's plain names", async () => {
    for (const environment of ["staging", ""]) {
      const own = `${environment === "" ? "local" : environment}_${pinned.keyId}.`;
      const seeds: readonly Record<string, string>[] = [{}, { "sylo.credential": "the window's", "sylo.sign-in-pending": "the window's code" }];
      for (const seed of seeds) {
        const window = await loadPage(environment, WINDOW, seed);
        const chosen = window.module.serverStore(pinned.keyId);
        await forgetCredential(chosen);
        await forgetPendingSignIn(chosen);
        expect(Object.fromEntries(window.values), environment).toEqual(seed);
        // every name it asked for is the server's, under its own prefix; the pin's own name is the window's first read at its start
        expect(window.asked.filter((line) => line !== `get ${PIN_KEY}` && !line.includes(` ${own}`))).toEqual([]);
      }
    }
  });

  it("names the server's namespace to the store a server is chosen with, apart from the window's names", async () => {
    const window = await loadPage("staging", WINDOW, { "sylo.credential": "the cloud's" });
    const chosen = window.module.serverStore(pinned.keyId);
    expect(chosen.space).toBe(`staging@${pinned.keyId}`);
    expect(await chosen.get("sylo.credential")).toBeUndefined();
    await chosen.set("sylo.credential", "the server's");
    expect(window.values.get(`${prefix}sylo.credential`)).toBe("the server's");
    expect(window.values.get("sylo.credential")).toBe("the cloud's");
  });

  // Breaks if choosing a server keeps the window's store from before: one made while the pin couldn't be read judged it as none, and would go on
  // writing the server's sign-in and device under the window's own plain names
  it("is the chosen server's store once a server is chosen, also where the window's store was made while its pin couldn't be read", async () => {
    vi.stubGlobal("location", WINDOW);
    const page = { refusing: true as boolean };
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (page.refusing) {
          throw new Error("refused");
        }
        return values.get(key) ?? null;
      },
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    });
    const storage = await built("staging", "web", {}, "switch");
    const early = storage.deviceStore();
    page.refusing = false;
    expect(await storage.installPin()).toBeUndefined();
    expect(await early.get("sylo.credential")).toBeUndefined();
    // what session/owner.ts `chooseServer` does once the pin is written
    values.set(PIN_KEY, pinText(pinned));
    storage.installPins.adopt(pinned);
    storage.replaceStore();
    await storage.deviceStore().set("sylo.credential", "the server's");
    expect(values.get(`${prefix}sylo.credential`)).toBe("the server's");
    expect(values.has("sylo.credential")).toBe(false);
  });

  // A browser tab and a window whose build offers no server never wait on a pin: the crypto opener's read (core/device/crypto.ts) is answered at once,
  // with none, and asks nothing of the page's storage, however that storage answers
  it("is never read for the crypto opener in a browser tab, or in a window whose build offers none, whatever the page's storage does", async () => {
    for (const [environment, address] of [
      ["staging", TAB],
      ["production", WINDOW],
    ] as const) {
      vi.stubGlobal("location", address);
      let reads = 0;
      vi.stubGlobal("localStorage", {
        getItem: () => {
          reads += 1;
          throw new Error("refused");
        },
        setItem: () => undefined,
        removeItem: () => undefined,
      });
      await built(environment, "web", {}, "switch");
      const { installedPin } = await import("../server/install-pin.ts");
      await expect(installedPin()).resolves.toBeUndefined();
      expect(reads, environment).toBe(0);
    }
  });

  it("keeps nothing and reads nothing while a page storage that refuses won't give the pin", async () => {
    vi.stubGlobal("location", WINDOW);
    const page = { refusing: true as boolean };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (page.refusing) {
          throw new Error("refused");
        }
        return key === PIN_KEY ? pinText(pinned) : null;
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    const storage = await built("staging", "web", {}, "switch");
    expect(storage.installPins.now().known).toBe(false);
    expect((await import("../server/pinned.ts")).pinnedState()).toBe("unknown");
    expect(await storage.deviceStore().get("sylo.credential")).toBeUndefined();
    await expect(storage.deviceStore().set("sylo.credential", "x")).rejects.toThrow();
    page.refusing = false;
    expect(await storage.installPin()).toEqual(pinned);
  });
});

/** The window's native side as the page reaches it (core/desktop/native-window.ts), each command it is sent logged; `answer` is what it answers. */
function nativeSide(answer: () => unknown = () => Promise.resolve({ ok: true })) {
  const sent: { readonly command: string; readonly args: unknown }[] = [];
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: (command: string, args: unknown) => {
      sent.push({ command, args });
      return answer();
    },
  });
  vi.stubGlobal("XMLHttpRequest", class {});
  return { sent };
}

describe("what the desktop window tells its native side of its server", () => {
  const pinned = { ...SAMPLE_PIN, env: "staging" as const };
  const told = { command: "window_server", args: { server: { origin: pinned.origin, group: "K7MPQ" } } };

  it("tells a pinned window's server as its pin is read at load, before anything starts, and nothing more for the same server", async () => {
    const side = nativeSide();
    const window = await loadPage("staging", WINDOW, { [PIN_KEY]: pinText(pinned) });
    expect(side.sent).toEqual([told]);
    window.module.installPins.adopt({ ...pinned, release: "2027.1.1" });
    expect(side.sent).toEqual([told]);
  });

  it("tells each change from the one pin state, a choice, a move and a leave, whoever made it", async () => {
    const side = nativeSide();
    const window = await loadPage("staging", WINDOW);
    const moved = { ...pinned, origin: "https://moved.example.com", connect: "wss://moved.example.com/connect", api: "https://moved.example.com" };
    for (const pin of [pinned, moved, undefined]) {
      window.module.installPins.adopt(pin);
      // each after the native side answered the last, as a choice, a move and a leave come
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(side.sent).toEqual([
      told,
      { command: "window_server", args: { server: { origin: moved.origin, group: "K7MPQ" } } },
      { command: "window_server", args: { server: null } },
    ]);
  });

  it("tells it once a page storage that refused gives the pin", async () => {
    const side = nativeSide();
    vi.stubGlobal("location", WINDOW);
    const page = { refusing: true as boolean };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (page.refusing) {
          throw new Error("refused");
        }
        return key === PIN_KEY ? pinText(pinned) : null;
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    const storage = await built("staging", "web", {}, "switch");
    expect(side.sent).toEqual([]);
    page.refusing = false;
    expect(await storage.installPin()).toEqual(pinned);
    expect(side.sent).toEqual([told]);
  });

  it("with no pin sends nothing at all: not at load, not through a launch and a sign-in, not in a build that offers no server", async () => {
    for (const environment of ["staging", "production"]) {
      const side = nativeSide();
      const window = await loadPage(environment, WINDOW);
      await walk(
        () => window.module.deviceStore(),
        () => window.module.signedInHere(),
      );
      expect(window.module.installPins.now()).toEqual({ known: true, pin: undefined });
      expect(side.sent).toEqual([]);
    }
  });

  it("is never sent from a browser tab or a phone, pinned or not", async () => {
    const side = nativeSide();
    await loadPage("staging", TAB, { [PIN_KEY]: pinText(pinned) });
    const android = await built("staging", "android", { [PIN_KEY]: pinText(pinned) }, true);
    expect(await android.installPin()).toEqual(pinned);
    android.installPins.adopt(undefined);
    android.installPins.adopt(pinned);
    expect(side.sent).toEqual([]);
  });

  it("starts a pinned window as ever whatever its native side answers, or if it throws", async () => {
    for (const answer of [
      () => Promise.reject(new Error("not granted")),
      () => Promise.resolve({ ok: false, code: "ERR_INVALID" }),
      () => {
        throw new Error("no window");
      },
    ]) {
      const side = nativeSide(answer);
      const window = await loadPage("staging", WINDOW, { [PIN_KEY]: pinText(pinned) });
      expect(window.module.installPins.now()).toEqual({ known: true, pin: pinned });
      expect((await import("../server/pinned.ts")).pinnedState()).toBe("yes");
      expect(side.sent).toHaveLength(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe("error reporting in the desktop window", () => {
  it("starts none in a pinned window, and starts at once in a window with no pin, in the same turn", async () => {
    vi.doMock("../errors/client.ts", () => ({ init: () => undefined, captureException: () => undefined }));
    const dsn = "https://testkey@errors.sylo.im/7";
    try {
      const pinnedWindow = await loadPage("staging", WINDOW, { [PIN_KEY]: pinText({ ...SAMPLE_PIN, env: "staging" }) });
      let reporting = await import("../errors/reporting.ts");
      reporting.startForPin(pinnedWindow.module.installPins, dsn, "staging", "abc1234");
      expect(reporting.reportingNow()).toBe("off");
      const window = await loadPage("staging", WINDOW);
      reporting = await import("../errors/reporting.ts");
      reporting.startForPin(window.module.installPins, dsn, "staging", "abc1234");
      expect(reporting.reportingNow()).toBe("on");
    } finally {
      vi.doUnmock("../errors/client.ts");
    }
  });
});

describe("what SessionBridge does with it", () => {
  // what the wipes do is session/launch-wipe.test.ts; this holds the three places the bridge hands them the launch, in its source
  const bridge = fs.readFileSync(new URL("../../session/owner.ts", import.meta.url), "utf8");

  it("reads the store's word with the kept sign-in, and tells the wipes before anything is published", () => {
    const read = bridge.indexOf("leaves: !isCompanion && (await leavesKept()");
    const told = bridge.indexOf("const isSettled = wipes.launched({ leaves, credential: kept.credential });");
    expect(read).toBeGreaterThan(-1);
    expect(told).toBeGreaterThan(read);
    expect(told).toBeLessThan(bridge.indexOf("o.loadKept(kept);"));
  });

  it("settles the bar's snapshot and wipes the cache at a launch only as the wipes say", () => {
    expect(bridge).toContain("if (isSettled) shell.adopt(shellOwnerOf(kept.credential));");
    expect(bridge).toContain("if (signedOut) wipes.signedOut(isUnsure);");
    // and nowhere else at a launch
    expect(bridge.match(/shell\.adopt\(shellOwnerOf\(kept\.credential\)\)/g)).toHaveLength(1);
    expect(bridge.match(/if \(signedOut[^)]*\) /g)).toHaveLength(1);
    expect(bridge).toContain("wipeCache: (isUnsure) => closeCache({ wipe: true, isUnsure }),");
    // and the app's log, which every environment's build on the phone writes to, is cleared with them
    const made = bridge.slice(bridge.indexOf("heldWipes({"), bridge.indexOf("// a sign-in that named no device"));
    expect(made).toContain("wipeNoticeKeys,");
    expect(made).toContain("appLog.clear();");
  });

  it("tells the wipes of a sign-in before the new session's bar is adopted or its sign-in kept", () => {
    const signIn = bridge.slice(bridge.indexOf("readonly signIn = "), bridge.indexOf("readonly learned = "));
    const wipe = signIn.indexOf("wipes.signedIn();");
    expect(wipe).toBeGreaterThan(-1);
    expect(signIn.indexOf("void signedInHere();")).toBeGreaterThan(wipe);
    expect(signIn.indexOf("shell.adopt(")).toBeGreaterThan(wipe);
    expect(signIn.indexOf("saveCredential(store, credential)")).toBeGreaterThan(wipe);
  });

  it("gives the Locked folder's host no custody of the phone's one native copy while another environment's state is on the phone", () => {
    expect(bridge).toContain("Promise.all([lockSource.device(), sharesPhone()]).then(");
    expect(bridge).toMatch(/custodyBeside\(platformLockCustody\(lockDevice\), shares\)/);
    expect(bridge.match(/platformLockCustody\(/g)).toHaveLength(1);
  });
});
