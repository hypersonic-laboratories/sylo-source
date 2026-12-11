// The store the app is handed (./storage.ts): on a phone its build's environment's alone, read from the build's own settings; on the web the
// page's storage as it is. And where SessionBridge holds its wipes for it, kept in the source.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MARKER_KEY } from "./environment-store.ts";

const phone = vi.hoisted(() => ({ os: "ios", keychain: new Map<string, string>(), asked: [] as string[] }));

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
async function built(environment: string | undefined, os: string, kept: Record<string, string>) {
  vi.resetModules();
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
