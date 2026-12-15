// Leaving a server the person chose erases every device its namespace keeps, with their keys (./this-device.ts `forgetHere`), or stops: a device
// that won't open or won't go keeps the leave from erasing anything after it, since the names erased after hold the key tags.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { withWebCrypto } from "../platform/test-hermes.ts";
import { DEVICE_KEY, SPARE_KEY } from "./shelf.ts";
import { thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("../platform/storage.ts", () => ({ installPin: async () => undefined }));
vi.mock("./crypto", () => import("./crypto.native.ts"));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
phone.module = await loadModule();

const SHELF = "sylo.devices";
const SET_ASIDE = "sylo.device.q1w2e3r4t5y6";

describe("erasing the devices a server's namespace keeps", () => {
  it("erases nothing more when a device set aside won't open, and says so", async () => {
    const store = memoryStore();
    await store.set(SHELF, JSON.stringify([{ slot: SET_ASIDE, account: "a".repeat(43) }]));
    await store.set(SET_ASIDE, "not a device's record");
    const device = thisDevice(store, "staging", undefined, {});
    await expect(device.forgetHere()).rejects.toThrow();
    expect(await store.get(SET_ASIDE)).toBe("not a device's record");
    expect(await store.get(SHELF)).toBeDefined();
  });

  it("erases nothing more when the spare won't open", async () => {
    const store = memoryStore();
    await store.set(SPARE_KEY, "not a device's record");
    await expect(thisDevice(store, "staging", undefined, {}).forgetHere()).rejects.toThrow();
    expect(await store.get(SPARE_KEY)).toBe("not a device's record");
  });

  it("is done at once where the namespace keeps no device", async () => {
    const store = memoryStore();
    await expect(thisDevice(store, "staging", undefined, {}).forgetHere()).resolves.toBeUndefined();
  });
});

describe("leaving anyway, after a leave stopped", () => {
  it("erases each device the leave stopped at, by the tag its record names or as a record that doesn't read, current, set aside and spare", async () => {
    const store = memoryStore();
    await store.set(DEVICE_KEY, "not a device's record");
    await store.set(SHELF, JSON.stringify([{ slot: SET_ASIDE, account: "a".repeat(43) }]));
    await store.set(SET_ASIDE, "not a device's record");
    await store.set(SPARE_KEY, "not a device's record");
    const device = thisDevice(store, "staging", undefined, {});
    await expect(device.forgetHere()).rejects.toThrow();
    await device.forgetHereAnyway();
    for (const name of [DEVICE_KEY, SET_ASIDE, SPARE_KEY]) {
      expect(await store.get(name)).toBeUndefined();
    }
    expect(JSON.parse((await store.get(SHELF)) ?? "[]")).toEqual([]);
  });

  it("stops where a record can't be erased: that device and every one after it are kept, with nothing after them erased", async () => {
    const store = memoryStore();
    await store.set(DEVICE_KEY, "not a device's record");
    await store.set(SPARE_KEY, "not a device's record");
    const remove = store.delete.bind(store);
    vi.spyOn(store, "delete").mockImplementation(async (name: string) => {
      if (name === DEVICE_KEY) {
        throw new Error("the store stopped");
      }
      return remove(name);
    });
    await expect(thisDevice(store, "staging", undefined, {}).forgetHereAnyway()).rejects.toThrow();
    expect(await store.get(DEVICE_KEY)).toBeDefined();
    expect(await store.get(SPARE_KEY)).toBeDefined();
  });

  it("is done at once where the namespace keeps no device", async () => {
    await expect(thisDevice(memoryStore(), "staging", undefined, {}).forgetHereAnyway()).resolves.toBeUndefined();
  });

  it("stops at a failure that may pass (a crypto core that won't start): nothing is erased, and the next try erases", async () => {
    const store = memoryStore();
    await store.set(DEVICE_KEY, "not a device's record");
    await store.set(SPARE_KEY, "not a device's record");
    const was = phone.module;
    phone.module = {};
    try {
      await expect(thisDevice(store, "staging", undefined, {}).forgetHereAnyway()).rejects.toThrow();
    } finally {
      phone.module = was;
    }
    expect(await store.get(DEVICE_KEY)).toBeDefined();
    expect(await store.get(SPARE_KEY)).toBeDefined();
    await thisDevice(store, "staging", undefined, {}).forgetHereAnyway();
    expect(await store.get(DEVICE_KEY)).toBeUndefined();
    expect(await store.get(SPARE_KEY)).toBeUndefined();
  });

  it("says no rotation is at stake where no device keeps one", async () => {
    const store = memoryStore();
    await store.set(DEVICE_KEY, "not a device's record");
    expect(await thisDevice(store, "staging", undefined, {}).rotationStake()).toBe("none");
  });
});
