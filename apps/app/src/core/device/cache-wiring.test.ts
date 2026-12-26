// What this device answers for its cache (this-device.ts `cache`), over the real crypto core: a seal of its own, that another device removed it, or that nobody
// could say. What can't be had again is wiped only at the second (core/chats/chat-shelf.ts), so a store that won't be read just now is never taken for it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test, vi } from "vitest";
import { markRemoved } from "../devices/removed.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { DEVICE_KEY } from "./shelf.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { fakeKeys } from "./test-keys.ts";
import { thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({ keys: undefined as unknown }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("./crypto", () => ({ openCrypto: () => phoneCore() }));
vi.mock("./platform-keys", () => ({ platformKeys: () => phone.keys }));

/** A phone that holds a device, as a later start of the app finds it, and what its store refuses to read from here on. */
async function kept() {
  const [backing, keys, refused] = [memoryStore(), fakeKeys(), new Set<string>()];
  phone.keys = keys;
  const made = await AppDevice.open(backing, "staging", { crypto: () => phoneCore(), keys });
  const [id, owner] = [made.id, `${encodeBase64url(made.account())}.${encodeBase64url(made.id)}`];
  made.close();
  const store: DeviceStore = {
    ...backing,
    get: async (key) => {
      if (refused.has(key)) {
        throw new Error("the store won't be read now");
      }
      return backing.get(key);
    },
  };
  return { backing, refused, id, owner, device: thisDevice(store, "staging", "https://api.example.com") };
}

describe.skipIf(noPhoneCore)("what a device answers for its cache", () => {
  test("is a seal for its account and itself", async () => {
    const { device, owner } = await kept();
    expect(await device.cache()).toMatchObject({ owner });
  });

  test("is that it was removed, once another device removed it", async () => {
    const { device, backing, id } = await kept();
    await markRemoved(backing, id, 5);
    expect(await device.cache()).toBe("removed");
  });

  test("is nothing while the store won't say whether it was removed, or won't give the device", async () => {
    for (const key of ["sylo.devices.removed", DEVICE_KEY]) {
      const { device, refused, backing } = await kept();
      refused.add(key);
      expect(await device.cache()).toBeUndefined();
      refused.clear();
      // the next start finds it as it was
      expect(await thisDevice(backing, "staging", "https://api.example.com").cache()).toMatchObject({ owner: expect.any(String) });
    }
  });
});
