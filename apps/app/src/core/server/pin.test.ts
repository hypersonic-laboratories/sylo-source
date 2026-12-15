// The pin an install keeps (./pin.ts): read back exactly as written, and nothing of any other shape taken for one.
import { describe, expect, it } from "vitest";
import type { DeviceStore } from "../platform/device-store.ts";
import { forgetPin, LEFT_KEY, loadLeft, loadPin, PIN_KEY, pinText, readPinText, saveLeft, savePin } from "./pin.ts";
import { SAMPLE_PIN } from "./test-rig.ts";

function memory(seed: Record<string, string> = {}): DeviceStore & { readonly values: Map<string, string> } {
  const values = new Map(Object.entries(seed));
  return {
    values,
    get: async (key) => values.get(key),
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
}

describe("the pin", () => {
  it("is read back exactly as it was written, under its one name", async () => {
    const raw = memory();
    await savePin(raw, SAMPLE_PIN);
    expect([...raw.values.keys()]).toEqual([PIN_KEY]);
    expect(await loadPin(raw)).toEqual(SAMPLE_PIN);
    await forgetPin(raw);
    expect(await loadPin(raw)).toBeUndefined();
  });

  it("takes an IPv4 or IPv6 address and a port as the core writes them", () => {
    for (const host of ["203.0.113.5", "[2001:db8::5]", "203.0.113.5:8443"]) {
      const bare = host.replace(/:\d+$/, "");
      const pin = { ...SAMPLE_PIN, origin: `https://${host}`, connect: `wss://${host}/connect`, api: `https://${bare}:9443` };
      expect(readPinText(pinText(pin))).toEqual(pin);
    }
  });

  it("is no pin when any member is missing, of another form, or names another host", () => {
    const broken: readonly Record<string, unknown>[] = [
      { env: "elsewhere" },
      { identity: "short" },
      { keyId: `${SAMPLE_PIN.keyId}=` },
      { fingerprint: "K7MPQ-9WX4J-3HDRT" },
      { fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8E1" },
      { origin: "http://sylo.example.com" },
      { origin: "https://sylo.example.com/path" },
      { origin: "https://user@sylo.example.com" },
      { connect: "ws://sylo.example.com/connect" },
      { connect: "wss://sylo.example.com/elsewhere" },
      { connect: "wss://other.example.com/connect" },
      { api: "https://other.example.com" },
      { release: "" },
      { release: "x".repeat(65) },
      { apiVersion: "1" },
      { code: "sms" },
    ];
    for (const change of broken) {
      expect(readPinText(JSON.stringify({ ...SAMPLE_PIN, ...change }))).toBeUndefined();
    }
    for (const text of [undefined, "", "null", "[]", "{", '"pin"']) {
      expect(readPinText(text)).toBeUndefined();
    }
  });

  it("a store that refuses throws, never reads as no pin", async () => {
    const raw: DeviceStore = {
      get: () => Promise.reject(new Error("locked")),
      set: async () => undefined,
      delete: async () => undefined,
    };
    await expect(loadPin(raw)).rejects.toThrow("locked");
  });
});

describe("the server left behind", () => {
  it("keeps its address and fingerprint, and nothing else", async () => {
    const raw = memory();
    await saveLeft(raw, { origin: SAMPLE_PIN.origin, fingerprint: SAMPLE_PIN.fingerprint });
    expect(JSON.parse(raw.values.get(LEFT_KEY) ?? "")).toEqual({ origin: SAMPLE_PIN.origin, fingerprint: SAMPLE_PIN.fingerprint });
    expect(await loadLeft(raw)).toEqual({ origin: SAMPLE_PIN.origin, fingerprint: SAMPLE_PIN.fingerprint });
    expect(await loadLeft(memory({ [LEFT_KEY]: '{"origin":"ftp://x"}' }))).toBeUndefined();
  });
});
