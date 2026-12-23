// The install's pin (./install-pin.ts): never read where the feature isn't offered, read once where it is, a refusal never taken for "no pin", and
// known from the start where the store answers at once (the desktop window's page storage).
import { describe, expect, it } from "vitest";
import type { DeviceStore } from "../platform/device-store.ts";
import { PIN_READS, pinState } from "./install-pin.ts";
import { PIN_KEY, pinText } from "./pin.ts";
import { SAMPLE_PIN } from "./test-rig.ts";

const noPause = async () => undefined;

function watched(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  const asked: string[] = [];
  const refusing = { get: 0 };
  const store: DeviceStore = {
    get: async (key) => {
      asked.push(`get ${key}`);
      if (refusing.get > 0) {
        refusing.get -= 1;
        throw new Error("refused");
      }
      return values.get(key);
    },
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
  return { store, asked, refusing };
}

describe("the install's pin", () => {
  it("is never read where the feature isn't offered: known at once to be none, whatever the phone keeps", async () => {
    const phone = watched({ [PIN_KEY]: pinText(SAMPLE_PIN) });
    const pins = pinState({ offered: false, environment: "production", raw: () => phone.store });
    expect(pins.now()).toEqual({ known: true, pin: undefined });
    expect(await pins.read()).toBeUndefined();
    expect(phone.asked).toEqual([]);
    expect(() => pins.adopt(SAMPLE_PIN)).toThrow();
  });

  it("is read once where it is offered, however many ask", async () => {
    const phone = watched({ [PIN_KEY]: pinText(SAMPLE_PIN) });
    const pins = pinState({ offered: true, environment: "production", raw: () => phone.store, pause: noPause });
    const now = pins.now();
    expect(now.known).toBe(false);
    const [a, b] = await Promise.all([pins.read(), pins.read()]);
    expect(a).toEqual(SAMPLE_PIN);
    expect(b).toEqual(SAMPLE_PIN);
    expect(pins.now()).toEqual({ known: true, pin: SAMPLE_PIN });
    expect(phone.asked).toEqual([`get ${PIN_KEY}`]);
  });

  it("is none where nothing is pinned, and none for a pin of another environment", async () => {
    expect(await pinState({ offered: true, environment: "production", raw: () => watched().store }).read()).toBeUndefined();
    const staging = watched({ [PIN_KEY]: pinText({ ...SAMPLE_PIN, env: "staging" }) });
    expect(await pinState({ offered: true, environment: "production", raw: () => staging.store }).read()).toBeUndefined();
  });

  it("asks a store that refuses again before it gives up, and a later read asks once more: a refusal is never no pin", async () => {
    const phone = watched({ [PIN_KEY]: pinText(SAMPLE_PIN) });
    phone.refusing.get = PIN_READS;
    const pins = pinState({ offered: true, environment: "production", raw: () => phone.store, pause: noPause });
    await expect(pins.read()).rejects.toThrow("refused");
    expect(phone.asked).toHaveLength(PIN_READS);
    expect(await pins.read()).toEqual(SAMPLE_PIN);
  });

  it("takes what the person chose or left without asking the store again", async () => {
    const phone = watched();
    const pins = pinState({ offered: true, environment: "production", raw: () => phone.store, pause: noPause });
    expect(await pins.read()).toBeUndefined();
    pins.adopt(SAMPLE_PIN);
    expect(await pins.read()).toEqual(SAMPLE_PIN);
    pins.adopt(undefined);
    expect(pins.now()).toEqual({ known: true, pin: undefined });
    expect(phone.asked).toEqual([`get ${PIN_KEY}`]);
  });
});

describe("the pin of a store that answers at once", () => {
  it("is known from the start, told once, and never read again", async () => {
    const told: unknown[] = [];
    const page = watched();
    const pins = pinState({
      offered: true,
      environment: "staging",
      raw: () => page.store,
      readNow: () => pinText({ ...SAMPLE_PIN, env: "staging" }),
      onPin: (pin) => told.push(pin),
    });
    expect(pins.now()).toEqual({ known: true, pin: { ...SAMPLE_PIN, env: "staging" } });
    expect(await pins.read()).toEqual({ ...SAMPLE_PIN, env: "staging" });
    expect(told).toEqual([{ ...SAMPLE_PIN, env: "staging" }]);
    expect(page.asked).toEqual([]);
  });

  it("is none for nothing kept, for a pin of another environment and for text that is no pin, known at once all the same", () => {
    for (const text of [undefined, pinText({ ...SAMPLE_PIN, env: "production" }), "not a pin"]) {
      const pins = pinState({ offered: true, environment: "staging", raw: () => watched().store, readNow: () => text });
      expect(pins.now()).toEqual({ known: true, pin: undefined });
    }
  });

  it("is never asked where the feature isn't offered", () => {
    let asked = 0;
    const pins = pinState({
      offered: false,
      environment: "staging",
      raw: () => watched().store,
      readNow: () => {
        asked += 1;
        return pinText(SAMPLE_PIN);
      },
    });
    expect(pins.now()).toEqual({ known: true, pin: undefined });
    expect(asked).toBe(0);
  });

  it("takes a read that throws for a refusal, and reads the store as any other install does", async () => {
    const page = watched({ [PIN_KEY]: pinText(SAMPLE_PIN) });
    const pins = pinState({
      offered: true,
      environment: "production",
      raw: () => page.store,
      pause: noPause,
      readNow: () => {
        throw new Error("refused");
      },
    });
    expect(pins.now().known).toBe(false);
    expect(await pins.read()).toEqual(SAMPLE_PIN);
  });
});
