// A new phone joining by pairing as the app holds its device: this device built as on a phone (the crypto core's binding stood in for by the
// WebAssembly module, the key module by Node's keys), as SessionBridge hands it to the joining core. The device the phone made at the
// sign-in screen is set aside as its spare, never written over, and the joined device is this phone's from then on, its keys the platform's.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { KeyPurpose } from "../device/key-store.ts";
import { DEVICE_KEY, SPARE_KEY } from "../device/shelf.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { ApproveCore } from "./approver.ts";
import type { ClaimedSession } from "./backend.ts";
import { JoinCore } from "./joiner.ts";
import { relay } from "./test-relay.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined, native: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => import("../device/platform-keys.native.ts"));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
vi.mock("../../../modules/sylo-keys/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the key module's own export.
  get SyloKeys() {
    return phone.native;
  },
}));

const ORIGIN = "https://api.example.com";
const START = Date.UTC(2026, 9, 15, 12, 0, 0);
phone.module = await loadModule();

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The key module as an Android phone answers it. */
function keyModule() {
  const keys = fakeKeys();
  return {
    made: keys.made,
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    sign: async (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
    remove: (alias: string) => keys.remove(alias),
    store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
    load: (name: string) => keys.load(name) ?? null,
    erase: (name: string) => keys.erase(name),
    biometrics: () => "available",
    softwareFallback: () => false,
  };
}

async function until(ready: () => boolean, turns = 400): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

describe("a new phone joining by pairing, as the app holds its device", () => {
  it("sets aside the device it made at sign-in as its spare, and is the account's device with the platform's keys from then on", async () => {
    let at = START;
    const now = () => at;
    const wait = async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const approverDevice = await AppDevice.open(memoryStore(), "staging", {
      now,
      crypto: async (environment) => SyloCrypto.instantiate(phone.module ?? {}, { environment }),
      keys: fakeKeys(),
    });
    const between = relay(SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" }), approverDevice.genesis, now);

    asOnPhone();
    const native = keyModule();
    phone.native = native;
    const store = memoryStore();
    const device = thisDevice(store, "staging", ORIGIN);
    // The sign-in screen named this phone's identity: a device of its own, made and kept, on no account.
    expect(await device.identity()).toBeDefined();
    const before = await device.account();
    const devices = device.pairing();
    if (devices === undefined) {
      throw new Error("a build with a backend pairs");
    }
    const signedIn: ClaimedSession[] = [];
    const join = new JoinCore({
      device: () => devices.joiner(),
      backend: between.joiner,
      label: () => "Pixel 9 on Android 17",
      platform: () => devices.platform,
      keep: (joining) => devices.joined(joining),
      signIn: (session) => signedIn.push(session),
      now,
      wait,
    });
    const approve = new ApproveCore({ device: async () => approverDevice.approver(), backend: between.approver, now, wait });

    join.show();
    await until(() => join.getSnapshot().step === "showing");
    approve.type();
    approve.setTyped(join.getSnapshot().code ?? "");
    approve.submit();
    await until(() => approve.getSnapshot().step === "asking");
    approve.approve();
    await until(() => join.getSnapshot().step === "joined");

    expect(signedIn).toHaveLength(1);
    expect(await device.account()).toEqual(approverDevice.account());
    expect(between.registered).toHaveLength(1);
    expect(devices.platform).toBe("android");
    // The device from the sign-in screen waits as the spare; the joined one is kept by its platform keys' tag, with the account's chain.
    const spare = JSON.parse((await store.get(SPARE_KEY)) ?? "{}");
    expect(spare.heads).toHaveLength(1);
    const kept = JSON.parse((await store.get(DEVICE_KEY)) ?? "{}");
    expect(Object.keys(kept).sort()).toEqual(["heads", "level", "platform"]);
    expect(kept.heads).toEqual(between.heads.map(encodeBase64url));
    expect(before).not.toEqual(await device.account());
    expect([...native.made.values()].filter((purpose) => purpose === "vault")).toHaveLength(2);
  });
});
