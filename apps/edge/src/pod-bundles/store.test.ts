// The pod bundles' sealed store (client protocol rule 1087; invariant 7): a bundle's files and the registry are sealed in values of the object's storage, nothing of a manifest
// is in a stored value in the clear, chunks are bounded and bound to their place, and a store without keys writes nothing.
import { describe, expect, it } from "vitest";
import { CountingSealer } from "../test-sealer.ts";
import { CHUNK_BYTES, emptyRegistry, PodLocked, PodStore, PodUnreadable, pack, REGISTRY_KEY, unpack } from "./store.ts";
import { bundleOf, holds, MapKv, ScramblingSealer } from "./test-rig.ts";

const TITLE = "Quietly distinctive title 7Q";

function rig(sealed = true) {
  const kv = new MapKv();
  const sealer = sealed ? new ScramblingSealer() : undefined;
  return { kv, sealer, store: new PodStore({ kv, sealer, failed: (error) => void error }) };
}

describe("the packed files", () => {
  it("give back exactly the files that went in, empty ones and odd names included", () => {
    const files = { "sylo.json": new TextEncoder().encode("{}"), "view/ünï.html": new Uint8Array(), "icon.png": Uint8Array.of(0, 1, 2, 255) };
    expect(unpack(pack(files))).toEqual(files);
  });

  it("refuse a byte string cut short or with a length that runs past its end", () => {
    const packed = pack({ "a.md": new TextEncoder().encode("hello") });
    expect(unpack(packed.subarray(0, packed.length - 1))).toBeUndefined();
    expect(unpack(packed.subarray(0, 3))).toBeUndefined();
  });
});

describe("the sealed store", () => {
  it("keeps no byte of a manifest's title, a file or the registry in the clear", () => {
    const { kv, store } = rig();
    const files = bundleOf("skill", { title: TITLE });
    store.putFiles("b.abc", files);
    store.keepRegistry({
      ...emptyRegistry(),
      items: [
        {
          kind: "skill",
          id: "weekly-review",
          version: 1,
          title: TITLE,
          subtitle: "s",
          source: { from: "made" },
          hash: "abc",
          installed: 1,
          updated: 1,
          outside: false,
          chunks: 1,
          bytes: 1,
        },
      ],
    });
    expect([...kv.map.values()].some((value) => holds(value, TITLE))).toBe(false);
    expect([...kv.map.values()].some((value) => holds(value, "weekly-review"))).toBe(false);
    expect(store.files("b.abc", 1)?.["sylo.json"]).toEqual(files["sylo.json"]);
    expect(store.registry().items[0]?.title).toBe(TITLE);
  });

  it("without a sealer keeps them in the clear, as the other records of a plaintext Sylo are", () => {
    const { kv, store } = rig(false);
    store.putFiles("b.abc", bundleOf("soul", { title: TITLE }));
    expect([...kv.map.values()].some((value) => holds(value, TITLE))).toBe(true);
  });

  it("cuts a bundle into chunks of at most 128 KiB and reads them back whole", () => {
    const { kv, store } = rig();
    const big = new Uint8Array(CHUNK_BYTES * 2 + 5).map((_, at) => at % 251);
    const { chunks } = store.putFiles("b.big", { "view/index.html": big });
    expect(chunks).toBe(3);
    expect(store.files("b.big", chunks)?.["view/index.html"]).toEqual(big);
    for (const [, value] of kv.list({ prefix: "podb.f." })) {
      expect((value as Uint8Array).length).toBeLessThanOrEqual(CHUNK_BYTES + 64);
    }
  });

  it("refuses a chunk moved to another place, and drops what is no longer named", () => {
    const { kv, store } = rig();
    store.putFiles("b.one", bundleOf("skill"));
    store.putFiles("b.two", bundleOf("soul"));
    kv.put("podb.f.b.two.0", kv.get("podb.f.b.one.0"));
    expect(() => store.files("b.two", 1)).toThrow(PodUnreadable);
    expect(store.refs().sort()).toEqual(["b.one", "b.two"]);
    expect(store.dropFiles("b.one")).toBe(true);
    expect(store.refs()).toEqual(["b.two"]);
    expect(store.dropFiles("b.one")).toBe(false);
  });

  it("writes nothing and says so while no key is held, and reads nothing", () => {
    const { kv, sealer, store } = rig();
    store.putFiles("b.abc", bundleOf("skill"));
    store.keepRegistry(emptyRegistry());
    const before = JSON.stringify([...kv.map.keys()]);
    if (sealer !== undefined) {
      sealer.unlocked = false;
    }
    expect(() => store.putFiles("b.def", bundleOf("soul"))).toThrow(PodLocked);
    expect(() => store.keepRegistry(emptyRegistry())).toThrow(PodLocked);
    expect(() => store.registry()).toThrow(PodLocked);
    expect(() => store.files("b.abc", 1)).toThrow(PodLocked);
    expect(JSON.stringify([...kv.map.keys()])).toBe(before);
  });

  it("is the empty registry before any is kept, and erases to nothing", () => {
    const { kv, store } = rig();
    expect(store.registry()).toEqual(emptyRegistry());
    store.putFiles("b.abc", bundleOf("skill"));
    store.keepRegistry(emptyRegistry());
    store.erase();
    expect([...kv.map.keys()]).toEqual([]);
    expect(kv.get(REGISTRY_KEY)).toBeUndefined();
  });
});

describe("the registry held in memory", () => {
  const item = (id: string) =>
    ({
      kind: "skill",
      id,
      version: 1,
      title: id,
      subtitle: "s",
      source: { from: "made" },
      hash: id,
      installed: 1,
      updated: 1,
      outside: false,
      chunks: 1,
      bytes: 1,
    }) as const;

  function counted() {
    const kv = new MapKv();
    const sealer = new CountingSealer();
    const store = new PodStore({ kv, sealer, failed: (error) => void error });
    const items = Array.from({ length: 20 }, (_, at) => item(`app-${at}`));
    store.keepRegistry({ ...emptyRegistry(), items });
    return { kv, sealer, store, items };
  }

  it("opens once for any number of reads while nothing changed, and again after a write", () => {
    const { sealer, store, items } = counted();
    // One list, then one read per app: the shape of `installedPodApps`.
    const opens = sealer.counted(() => {
      expect(store.registry().items).toHaveLength(20);
      for (const each of items) {
        expect(store.registry().items.find((one) => one.id === each.id)).toEqual(each);
      }
    });
    expect(opens).toBe(1);
    store.keepRegistry({ ...emptyRegistry(), items: items.slice(0, 5) });
    expect(sealer.counted(() => expect(store.registry().items).toHaveLength(5))).toBe(1);
    expect(sealer.counted(() => store.registry())).toBe(0);
  });

  it("is dropped when the keys change, and a locked store still refuses", () => {
    const { sealer, store } = counted();
    store.registry();
    sealer.lock();
    expect(() => store.registry()).toThrow(PodLocked);
    sealer.unlock();
    expect(sealer.counted(() => store.registry())).toBe(1);
    expect(sealer.counted(() => store.registry())).toBe(0);
  });

  it("opens again when the stored bytes changed behind the store, and after an erase", () => {
    const { kv, sealer, store, items } = counted();
    store.registry();
    const other = new PodStore({ kv, sealer, failed: (error) => void error });
    other.keepRegistry({ ...emptyRegistry(), items: items.slice(0, 2) });
    expect(store.registry().items).toHaveLength(2);
    store.erase();
    expect(store.registry().items).toHaveLength(0);
  });

  it("hands out a record no caller can change", () => {
    const { store } = counted();
    const record = store.registry();
    expect(() => (record.items as unknown as unknown[]).push(1)).toThrow(TypeError);
    expect(store.registry().items).toHaveLength(20);
  });
});
