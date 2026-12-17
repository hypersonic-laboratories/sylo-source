// The store the app is handed (./storage.ts): on a phone its build's environment's alone, read from the build's own settings; on the web the
// page's storage as it is. And where SessionBridge holds its wipes for it, kept in the source.
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetCredential, loadCredential, saveCredential } from "../auth/credentials.ts";
import { PIN_KEY, pinText } from "../server/pin.ts";
import { SAMPLE_PIN } from "../server/test-rig.ts";
import { MARKER_KEY } from "./environment-store.ts";

const phone = vi.hoisted(() => ({ os: "ios", keychain: new Map<string, string>(), asked: [] as string[], offers: false }));

// whether the build offers a server of the person's own: off in every build until its switch lists the build's environment (core/server/switch.ts)
vi.mock("../server/switch.ts", () => ({ ownServerOn: () => phone.offers }));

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
async function built(environment: string | undefined, os: string, kept: Record<string, string>, offers = false) {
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
    expect(bridge).toContain("if (signedOut) wipes.signedOut();");
    // and nowhere else at a launch
    expect(bridge.match(/shell\.adopt\(shellOwnerOf\(kept\.credential\)\)/g)).toHaveLength(1);
    expect(bridge.match(/if \(signedOut[^)]*\) /g)).toHaveLength(1);
    expect(bridge).toContain("wipeCache: () => closeCache({ wipe: true }),");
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
