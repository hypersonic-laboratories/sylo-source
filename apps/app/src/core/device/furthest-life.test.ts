// What this device noted of the pins of an account's contacts (../people/furthest-pins.ts) is one note for all that signs a pin here, and goes with the account:
// when that is deleted, and when this device leaves it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { FurthestPins } from "../people/furthest-pins.ts";
import { accountOf, FakePinsDevice, fakePin } from "../people/test-contacts.ts";
import { memoryStore } from "../platform/device-store.ts";
import { thisDevice } from "./this-device.ts";

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));

const ORIGIN = "https://api.example.com";
const SAM = accountOf(1);
const token = async (): Promise<string> => "token";
const device = new FakePinsDevice();
const ME = encodeBase64url(device.account());

/** This device over a store that keeps a note of Sam's; and whether it still does. */
async function noted() {
  const store = memoryStore();
  await new FurthestPins(store).from(device, new Uint8Array(32).fill(1), { kept: fakePin({ contact: SAM, n: 3, own: 0, by: "phone" }) });
  const names = [`sylo.people.furthest.${ME}`, `sylo.people.furthest.${ME}.${SAM}`];
  const here = thisDevice(store, "staging", ORIGIN, { peers: true });
  return { store, here, left: async () => (await Promise.all(names.map((name) => store.get(name)))).filter((text) => text !== undefined).length };
}

describe("the note of the contacts' furthest pins", () => {
  it("is one for the pin keeper and for the links", async () => {
    const { here } = await noted();
    const furthest = here.pins?.(token)?.furthest;
    expect(furthest).toBeInstanceOf(FurthestPins);
    expect(here.links?.(token)?.furthest).toBe(furthest);
    // whoever asks, and when
    expect(here.pins?.(token)?.furthest).toBe(furthest);
  });

  it("goes when the account is deleted, and when this device is removed from it", async () => {
    const deleted = await noted();
    expect(await deleted.left()).toBe(2);
    await deleted.here.deletion(token, () => undefined)?.erase(ME);
    expect(await deleted.left()).toBe(0);
    const removed = await noted();
    await removed.here.devices(token, "https://edge.example.com")?.erase(ME);
    expect(await removed.left()).toBe(0);
    // another account's stays
    const other = await noted();
    await other.here.deletion(token, () => undefined)?.erase(SAM);
    expect(await other.left()).toBe(2);
  });
});
