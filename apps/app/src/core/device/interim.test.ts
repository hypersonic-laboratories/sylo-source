// The switch's other side: a browser that logs in through a phone drops the interim device it made before (the dev device's file, which holds
// the account's root key and the device's keys in the clear, a spare, one set aside) and the session it signed in with, against the real
// crypto core making that device as the web build does. What a companion keeps (its login, its profile) is never touched.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { loadCredential, saveCredential } from "../auth/credentials.ts";
import { loadPhoneChecked, savePhoneChecked } from "../auth/phone-step.ts";
import { loadLogin, saveLogin } from "../companion/login.ts";
import { loadProfile, saveProfile } from "../onboarding/profile.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { retireInterimDevice } from "./interim.ts";
import { DEVICE_KEY, SPARE_KEY, shelve, shelved } from "./shelf.ts";

const NOW = Date.UTC(2026, 9, 15, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const bytes = (fill: number, length = 32) => encodeBase64url(new Uint8Array(length).fill(fill));
const SESSION = bytes(1);
const LOGIN = { account: bytes(2), grant: bytes(3, 200), id: bytes(4), exp: NOW + 43_200_000, session: bytes(5), user: "user-1" };

/** A browser's local storage: what it holds, every key and value, as a page script could read it. */
function pageStorage(): DeviceStore & { readonly entries: () => [string, string][] } {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
    entries: () => [...values],
  };
}

/** A browser that made the interim device, a spare and one set aside, and signed in with a session: as the web build left it before. */
async function interimBrowser() {
  const store = pageStorage();
  const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
  await AppDevice.open(store, "staging", { now: () => NOW, crypto, slot: SPARE_KEY });
  const aside = await store.get(DEVICE_KEY);
  await shelve(store, "account-before", (slot) => store.set(slot, aside ?? ""));
  await saveCredential(store, { kind: "session", session: SESSION, user: "user-0" });
  await saveProfile(store, { name: "Pip", character: "hedgehog", isHeld: true });
  await savePhoneChecked(store, "user-0");
  const files = store
    .entries()
    .filter(([key]) => key === DEVICE_KEY || key.startsWith(`${DEVICE_KEY}.`))
    .map(([, value]) => JSON.parse(value).file as string);
  return { store, device, files };
}

describe("the interim web device, retired", () => {
  it("drops every device the browser kept, with their keys, and the session it signed in with", async () => {
    const { store, files } = await interimBrowser();
    expect(files).toHaveLength(3);
    const signedOut: string[] = [];
    expect(await retireInterimDevice(store, async (session) => void signedOut.push(session))).toBe(true);
    expect(signedOut).toEqual([SESSION]);
    expect(await store.get(DEVICE_KEY)).toBeUndefined();
    expect(await store.get(SPARE_KEY)).toBeUndefined();
    expect(await shelved(store)).toEqual([]);
    expect(await loadCredential(store)).toBeUndefined();
    expect(await loadProfile(store)).toBeUndefined();
    expect(await loadPhoneChecked(store)).toBeUndefined();
    // nothing the page can read holds a device file, or any of a device's keys
    const held = store
      .entries()
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    for (const file of files) {
      expect(held).not.toContain(file);
    }
    expect(store.entries()).toEqual([]);
  });

  it("leaves a companion's login and profile as they are, and drops nothing twice", async () => {
    const { store } = await interimBrowser();
    await saveLogin(store, LOGIN);
    await retireInterimDevice(store);
    expect(await loadLogin(store)).toEqual(LOGIN);
    await saveProfile(store, { name: "Pip", character: "hedgehog", isHeld: true });
    expect(await retireInterimDevice(store)).toBe(false);
    expect(await loadProfile(store)).toMatchObject({ name: "Pip" });
    expect(await loadLogin(store)).toEqual(LOGIN);
  });

  it("finds nothing to drop in a browser that never made a device", async () => {
    const store = pageStorage();
    await saveProfile(store, { name: "Pip", character: "hedgehog", isHeld: true });
    expect(await retireInterimDevice(store)).toBe(false);
    expect(await loadProfile(store)).toMatchObject({ name: "Pip" });
  });

  it("drops a session kept without a device, signed out the same way", async () => {
    const store = pageStorage();
    await saveCredential(store, { kind: "session", session: SESSION, user: "user-0" });
    const signedOut: string[] = [];
    expect(await retireInterimDevice(store, async (session) => void signedOut.push(session))).toBe(true);
    expect(signedOut).toEqual([SESSION]);
    expect(store.entries()).toEqual([]);
  });

  it("finishes even when the backend can't be reached to sign the session out", async () => {
    const { store } = await interimBrowser();
    const never = () => new Promise<void>(() => undefined);
    expect(await retireInterimDevice(store, never)).toBe(true);
    expect(store.entries()).toEqual([]);
  });
});
