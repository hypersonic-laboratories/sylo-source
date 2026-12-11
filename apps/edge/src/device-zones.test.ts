// The zone each device reported when the person last acted from it (`DeviceZones`): a device is compared only with itself, its first report only records, the map
// is sealed and read back after a wake, a report made before a key opened it is compared with it then, and the map keeps the most recent devices only.
import { describe, expect, it } from "vitest";
import { DEVICE_ZONES_KEPT, DEVICE_ZONES_KEY, DeviceZones } from "./device-zones.ts";
import { CountingSealer } from "./test-sealer.ts";

const UTC = "UTC";
const VANCOUVER = "America/Vancouver";
const TOKYO = "Asia/Tokyo";

function storage() {
  const values = new Map<string, unknown>();
  return {
    values,
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => {
        values.set(key, value);
      },
      delete: (key: string) => {
        values.delete(key);
      },
    },
  };
}

const zonesOn = (kept: ReturnType<typeof storage>, sealer: CountingSealer | undefined): DeviceZones => new DeviceZones({ kv: kept.kv, keys: () => sealer });

describe("the zones of the person's devices", () => {
  it("compares each device with its own last zone only, and records its first report as nothing more", () => {
    const zones = zonesOn(storage(), new CountingSealer());
    expect(zones.report("phone", VANCOUVER)).toBe("first");
    expect(zones.report("laptop", UTC)).toBe("first");
    expect(zones.report("laptop", UTC)).toBe("same");
    expect(zones.report("phone", VANCOUVER)).toBe("same");
    expect(zones.report("laptop", TOKYO)).toBe("moved");
    expect(zones.report("laptop", TOKYO)).toBe("same");
  });

  it("seals the map, never in the clear, and reads it back after a wake", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    zonesOn(kept, sealer).report("laptop", UTC);
    const sealed = kept.values.get(DEVICE_ZONES_KEY);
    expect(sealed).toBeInstanceOf(Uint8Array);
    // The test sealer leaves its plaintext in front; the real one's is ciphertext. What matters here is that nothing else is written.
    expect([...kept.values.keys()]).toEqual([DEVICE_ZONES_KEY]);
    expect(zonesOn(kept, sealer).report("laptop", TOKYO)).toBe("moved");
  });

  it("writes nothing while no key opens the map, and compares what was reported meanwhile with it once one does", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    zonesOn(kept, sealer).report("laptop", UTC);
    zonesOn(kept, sealer).report("phone", VANCOUVER);
    const before = kept.values.get(DEVICE_ZONES_KEY);
    // A wake with no keys: the laptop's report reads as its first, and nothing is written.
    sealer.lock();
    const zones = zonesOn(kept, sealer);
    expect(zones.report("laptop", TOKYO)).toBe("first");
    expect(zones.report("phone", VANCOUVER)).toBe("first");
    expect(kept.values.get(DEVICE_ZONES_KEY)).toBe(before);
    expect(zones.takeMove()).toBeUndefined();
    // Keys come: the laptop's own zone changed, the phone's didn't.
    sealer.unlock();
    zones.load();
    expect(zones.takeMove()).toBe(TOKYO);
    expect(zones.takeMove()).toBeUndefined();
    expect(zonesOn(kept, sealer).report("laptop", TOKYO)).toBe("same");
    expect(zonesOn(kept, sealer).report("phone", VANCOUVER)).toBe("same");
  });

  it("reads no move when what was reported without keys matches the map", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    zonesOn(kept, sealer).report("laptop", UTC);
    sealer.lock();
    const zones = zonesOn(kept, sealer);
    zones.report("laptop", UTC);
    zones.report("tablet", TOKYO);
    sealer.unlock();
    zones.load();
    expect(zones.takeMove()).toBeUndefined();
    expect(zonesOn(kept, sealer).report("tablet", TOKYO)).toBe("same");
  });

  it("forgets a removed device, with keys or without", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const zones = zonesOn(kept, sealer);
    zones.report("laptop", UTC);
    zones.report("phone", VANCOUVER);
    zones.drop(["laptop"]);
    expect(zonesOn(kept, sealer).report("laptop", TOKYO)).toBe("first");
    zonesOn(kept, sealer).report("phone", VANCOUVER);
    sealer.lock();
    const locked = zonesOn(kept, sealer);
    locked.drop(["phone"]);
    sealer.unlock();
    locked.load();
    expect(zonesOn(kept, sealer).report("phone", TOKYO)).toBe("first");
  });

  it("keeps the most recently reported devices, and reads one past them as new", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const zones = zonesOn(kept, sealer);
    for (let device = 0; device <= DEVICE_ZONES_KEPT; device += 1) {
      zones.report(`device-${device}`, UTC);
    }
    const back = zonesOn(kept, sealer);
    expect(back.report("device-0", TOKYO)).toBe("first");
    expect(back.report(`device-${DEVICE_ZONES_KEPT}`, TOKYO)).toBe("moved");
  });

  it("goes from memory with the keys, while its sealed copy stays", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const zones = zonesOn(kept, sealer);
    zones.report("laptop", UTC);
    sealer.lock();
    zones.forget();
    expect(zones.report("laptop", UTC)).toBe("first");
    sealer.unlock();
    zones.load();
    expect(zones.takeMove()).toBeUndefined();
    expect(zones.report("laptop", TOKYO)).toBe("moved");
  });
});
