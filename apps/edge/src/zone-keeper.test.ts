// The zone the person said they live in (`ZoneKeeper`): sealed at once, read back from the sealed value after the memory is gone, never kept in the clear, and
// taken away once a device reports a zone of its own.
import { describe, expect, it } from "vitest";
import { CountingSealer } from "./test-sealer.ts";
import { STATED_ZONE_KEY, ZoneKeeper } from "./zone-keeper.ts";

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

const keeperOn = (kept: ReturnType<typeof storage>, sealer: CountingSealer | undefined): ZoneKeeper => new ZoneKeeper({ kv: kept.kv, keys: () => sealer });

describe("the stated zone keeper", () => {
  it("seals the zone at once, never in the clear, and reads it back after the memory is gone", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    expect(keeperOn(kept, sealer).state("America/Vancouver")).toBe(true);
    const sealed = kept.values.get(STATED_ZONE_KEY);
    expect(sealed).toBeInstanceOf(Uint8Array);
    expect(sealer.seals).toBe(1);
    // A fresh keeper, as after a wake, opens what was sealed.
    expect(keeperOn(kept, sealer).read()).toEqual({ zone: "America/Vancouver" });
  });

  it("reads a value sealed beside one device's zone as the zone alone", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const context = { use: "record", scope: "core", kind: "zone", id: "stated", version: 1 } as const;
    kept.kv.put(STATED_ZONE_KEY, sealer.seal(context, new TextEncoder().encode(JSON.stringify({ zone: "America/Vancouver", device: "Europe/London" }))));
    expect(keeperOn(kept, sealer).read()).toEqual({ zone: "America/Vancouver" });
  });

  it("keeps nothing while no key opens the value, or for a zone that is no IANA name", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    sealer.lock();
    expect(keeperOn(kept, sealer).state("America/Vancouver")).toBe(false);
    expect(keeperOn(kept, undefined).state("America/Vancouver")).toBe(false);
    sealer.unlock();
    expect(keeperOn(kept, sealer).state("Vancouver")).toBe(false);
    expect(keeperOn(kept, sealer).state("Mars/Olympus")).toBe(false);
    expect(kept.values.has(STATED_ZONE_KEY)).toBe(false);
  });

  it("is taken away once a device reports a zone of its own, and goes from memory with the keys while its sealed value stays", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    keeper.state("America/Vancouver");
    sealer.lock();
    keeper.forget();
    expect(keeper.read()).toBeUndefined();
    sealer.unlock();
    expect(keeper.read()).toEqual({ zone: "America/Vancouver" });
    keeper.clear();
    expect(keeper.read()).toBeUndefined();
    expect(kept.values.has(STATED_ZONE_KEY)).toBe(false);
  });
});
