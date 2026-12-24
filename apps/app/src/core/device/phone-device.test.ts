// A phone's device as the phone builds it: the crypto core through its native seam (crypto.native.ts), its binding stood in for by the
// WebAssembly module, which takes the same calls, and the phone's keys through theirs (platform-keys.native.ts), the key module stood in for
// by Node's P-256 keys. What the phone keeps in expo-secure-store (the Keychain or Keystore; a map here) holds no key: only the tag its
// platform keys are named by and the heads of its chain. Its vault is the key module's to keep.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { deviceStore } from "../platform/storage.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { AppDevice } from "./app-device.ts";
import { openCrypto } from "./crypto.native.ts";
import { platformKeys } from "./platform-keys.native.ts";
import { fakeBackend } from "./test-backend.ts";
import { fakeKeys } from "./test-keys.ts";
import { appendIntent } from "./unlock-log.ts";

const phone = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  instances: [] as InstanceOptions[],
  module: undefined as object | undefined,
  native: undefined as object | null | undefined,
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string): Promise<string | null> => phone.keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string): Promise<void> => {
    phone.keychain.set(key, value);
  },
  deleteItemAsync: async (key: string): Promise<void> => {
    phone.keychain.delete(key);
  },
}));

vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => {
    phone.instances.push(options);
    const module = phone.module;
    if (module === undefined) {
      throw new Error("no module");
    }
    return withWebCrypto(() => SyloCrypto.instantiate(module, options));
  },
}));

vi.mock("../../../modules/sylo-keys/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the key module's own export.
  get SyloKeys() {
    return phone.native;
  },
}));

const NOW = Date.UTC(2026, 9, 12, 12, 0, 0);
phone.module = await loadModule();

/** The key module as the native side answers: a presence key's check rejects with the module's codes. */
function nativeModule(failure?: string) {
  const keys = fakeKeys();
  return {
    keys,
    native: {
      generate: (alias: string, purpose: "background" | "biometric" | "passcode" | "vault") => keys.generate(alias, purpose),
      publicKey: (alias: string) => keys.publicKey(alias) ?? null,
      signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
      sign: async (alias: string, message: Uint8Array) => {
        if (failure !== undefined) {
          throw Object.assign(new Error("the check didn't pass"), { code: failure });
        }
        return keys.signNow(alias, message);
      },
      agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
      remove: (alias: string) => keys.remove(alias),
      store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
      load: (name: string) => keys.load(name) ?? null,
      erase: (name: string) => keys.erase(name),
      biometrics: () => "available",
      softwareFallback: () => false,
    },
  };
}

beforeEach(() => {
  phone.keychain.clear();
  phone.instances.length = 0;
  phone.native = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a phone's device", () => {
  it("keeps no key in the secure store: the tag of its platform keys, where they are and its heads, as soon as it's made", async () => {
    phone.native = nativeModule().native;
    const device = await AppDevice.open(deviceStore(), "staging", { now: () => NOW, crypto: openCrypto, keys: platformKeys() });
    // beside it only the marker of the build's environment (../platform/environment-store.ts), which is a name
    expect([...phone.keychain.keys()]).toEqual(["sylo.environment", "sylo.device"]);
    expect(phone.keychain.get("sylo.environment")).toBe("local");
    const kept = JSON.parse(phone.keychain.get("sylo.device") ?? "{}");
    expect(Object.keys(kept).sort()).toEqual(["heads", "level", "platform"]);
    expect(kept.heads).toHaveLength(1);
    expect(device.movable).toBe(false);
    expect(phone.instances).toEqual([{ environment: "staging" }]);
  });

  it("comes back as the same device at the next launch, opened from its vault in a new instance of the core", async () => {
    phone.native = nativeModule().native;
    const first = await AppDevice.open(deviceStore(), "staging", { now: () => NOW, crypto: openCrypto, keys: platformKeys() });
    const relaunched = await AppDevice.open(deviceStore(), "staging", { now: () => NOW + 60_000, crypto: openCrypto, keys: platformKeys() });
    expect(phone.instances).toHaveLength(2);
    expect(relaunched.id).toEqual(first.id);
    expect(relaunched.identity).toEqual(first.identity);
  });

  it("hears the key module's codes as typed outcomes: a dismissed check, none set up, a key that stopped opening, anything else", async () => {
    for (const [code, reason] of [
      ["ERR_CANCELLED", "cancelled"],
      ["ERR_UNAVAILABLE", "unavailable"],
      ["ERR_INVALIDATED", "invalidated"],
      ["ERR_NO_KEY", "invalidated"],
      ["ERR_KEY_FAILURE", "failed"],
    ] as const) {
      phone.native = nativeModule(code).native;
      expect(await platformKeys()?.sign("alias", new Uint8Array(1), "prompt")).toEqual({ ok: false, reason });
    }
  });

  it("keeps the dev device of a phone build made before the key module, whose binding still exports its file", async () => {
    phone.native = null;
    expect(platformKeys()).toBeUndefined();
    await AppDevice.open(deviceStore(), "staging", { now: () => NOW, crypto: openCrypto, keys: platformKeys() });
    expect(Object.keys(JSON.parse(phone.keychain.get("sylo.device") ?? "{}")).sort()).toEqual(["file", "heads"]);
  });
});

describe("a phone's device, where the engine has no Web Crypto", () => {
  const target = (fetch: ReturnType<typeof fakeBackend>["fetch"]) => ({ origin: "https://api.example.com", backendToken: async () => "token", fetch });
  const open = () => AppDevice.open(deviceStore(), "staging", { now: () => NOW, crypto: openCrypto, keys: platformKeys() });

  it("makes its platform keys and its genesis, as a new phone signing up does", async () => {
    phone.native = nativeModule().native;
    asOnPhone();
    const device = await open();
    expect(device.custody()).toMatchObject({ keys: { kind: "platform" }, movable: false });
    expect(Object.keys(JSON.parse(phone.keychain.get("sylo.device") ?? "{}")).sort()).toEqual(["heads", "level", "platform"]);
  });

  it("moves a dev device it kept to the platform's keys", async () => {
    phone.native = null;
    await open();
    phone.native = nativeModule().native;
    const device = await open();
    const server = fakeBackend(SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" }), device.genesis);
    asOnPhone();
    expect(await AppDevice.move(device, target(server.fetch), "ios")).toMatchObject({ ok: true });
    expect(server.heads).toHaveLength(2);
  });

  it("joins an account with the recovery words", async () => {
    const first = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: openCrypto, keys: fakeKeys() });
    const made = first.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    phone.native = nativeModule().native;
    asOnPhone();
    const joined = await AppDevice.join(
      deviceStore(),
      "staging",
      { heads: [first.genesis], words: made.words, wrap: made.wrap },
      { now: () => NOW, crypto: openCrypto, keys: platformKeys() },
    );
    expect(joined).toMatchObject({ ok: true });
  });

  it("signs a new routine's intent, naming the routine by 16 random bytes", async () => {
    phone.native = nativeModule().native;
    const device = await open();
    asOnPhone();
    const signed = await device.signRoutine({ schedule: { tz: "Europe/Lisbon", at: [420] }, scopes: ["core"] });
    expect(signed.ok && decodeBase64url(signed.routine)).toHaveLength(16);
  });

  it("appends an intent to the Unlock Log under a random entry id", async () => {
    asOnPhone();
    const bodies: string[] = [];
    const device = { account: () => new Uint8Array(32), logEntry: async () => new Uint8Array([1]), requestProof: () => new Uint8Array([2]) };
    const fetch = async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return Response.json({ error: "unavailable" }, { status: 503 });
    };
    expect(await appendIntent({ origin: "https://api.example.com", backendToken: async () => "token", fetch }, device, new Uint8Array(3))).toBe(503);
    expect(decodeBase64url(JSON.parse(bodies[0] ?? "{}").id)).toHaveLength(16);
  });
});
