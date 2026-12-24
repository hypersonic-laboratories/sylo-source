// A Hub app's saved items in the sealed store (the apps spec, rules 17 and 18): where they live, what the object keeps in the clear, what a wipe takes, what two commits
// do to each other, and what the Drive counts.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { describe, expect, it } from "vitest";
import { withAppData } from "./files/drive-usage.ts";
import { AppSeal } from "./hub-apps/app-seal.ts";
import { APP_KV_KIND, BUCKETS, bucketOf, itemBytes, type KvChange, KvUnavailable, SealedAppKv } from "./sealed-app-kv.ts";
import { inKvWorld } from "./test-app-kv.ts";

const ROOM = { keys: 1000, bytes: 1_000_000 };

async function set(entries: Record<string, string>): Promise<Map<string, KvChange>> {
  const changes = new Map<string, KvChange>();
  for (const [key, value] of Object.entries(entries)) {
    changes.set(key, { bucket: await bucketOf(key), value });
  }
  return changes;
}

async function gone(...keys: string[]): Promise<Map<string, KvChange>> {
  const changes = new Map<string, KvChange>();
  for (const key of keys) {
    changes.set(key, { bucket: await bucketOf(key), value: undefined });
  }
  return changes;
}

describe("where an app's items are kept", () => {
  it("store.cross-app: two apps with one key keep their own value, and one app's address never reaches the other's record", async () => {
    await inKvWorld(async ({ kv }) => {
      const key = "shared";
      const bucket = await bucketOf(key);
      expect(kv.apply("alpha", await set({ [key]: '"a"' }), ROOM).outcome).toBe("done");
      expect(kv.apply("beta", await set({ [key]: '"b"' }), ROOM).outcome).toBe("done");
      expect(kv.get("alpha", bucket, key)).toBe('"a"');
      expect(kv.get("beta", bucket, key)).toBe('"b"');
      expect(kv.get("gamma", bucket, key)).toBeUndefined();
      expect(kv.keys("alpha")).toEqual([key]);
      // Deleting one app's item leaves the other's.
      kv.apply("alpha", await gone(key), ROOM);
      expect(kv.get("alpha", bucket, key)).toBeUndefined();
      expect(kv.get("beta", bucket, key)).toBe('"b"');
    });
  });

  it("falls in 16 buckets by a digest of the key, the same key always in the same one", async () => {
    const seen = new Set<number>();
    for (let index = 0; index < 200; index++) {
      const bucket = await bucketOf(`key-${index}`);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(BUCKETS);
      expect(await bucketOf(`key-${index}`)).toBe(bucket);
      seen.add(bucket);
    }
    expect(seen.size).toBe(BUCKETS);
  });

  it("store.sealed: no key, no value and no app id is in a record id, an envelope, a table, the key-value storage or the outbox, and ids are random", async () => {
    await inKvWorld(async ({ kv, outbox, everything }) => {
      const marker = "MARKER-7f3a9c-zz";
      const appId = "price-watch-x9";
      for (let index = 0; index < 6; index++) {
        kv.apply(appId, await set({ [`${marker}-key-${index}`]: JSON.stringify({ note: `${marker}-value-${index}` }) }), ROOM);
      }
      const all = await everything();
      expect(all).not.toContain(marker);
      expect(all).not.toContain("key-0");
      // The app's id is in the clear in its own row (a number and an id, as Drive's rows hold), never inside a record id or an outbox change's address.
      const changes = outbox();
      expect(changes.length).toBeGreaterThan(0);
      for (const change of changes) {
        expect(change.kind).toBe(APP_KV_KIND);
        expect(change.record).not.toContain(appId);
        expect(change.record).not.toContain("MARKER");
        expect(change.record).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      }
      // A second object's ids for the same keys differ: nothing is derived from the key.
      const first = new Set(changes.map((change) => change.record));
      await inKvWorld(async (other) => {
        other.kv.apply(appId, await set({ [`${marker}-key-0`]: "1" }), ROOM);
        for (const change of other.outbox()) {
          expect(first.has(change.record)).toBe(false);
        }
      });
    });
  });

  it("pads what it seals to whole steps, so a short and a long value of a bucket do not show as different sizes", async () => {
    await inKvWorld(async ({ kv, storage }) => {
      kv.apply("alpha", await set({ one: '"x"' }), ROOM);
      const small = Number(storage.sql.exec("SELECT bytes FROM app_kv").one().bytes);
      kv.apply("alpha", await set({ one: JSON.stringify("y".repeat(1500)) }), ROOM);
      const larger = Number(storage.sql.exec("SELECT bytes FROM app_kv").one().bytes);
      expect(small).toBe(larger);
    });
  });
});

describe("what a commit does to the state it finds", () => {
  it("kv.concurrent-merge: two commits that changed different keys both stay, and the last commit wins for a key they both changed", async () => {
    await inKvWorld(async ({ kv }) => {
      const first = await set({ a: "1", b: "1" });
      const second = await set({ c: "2", b: "2" });
      expect(kv.apply("alpha", first, ROOM).outcome).toBe("done");
      expect(kv.apply("alpha", second, ROOM).outcome).toBe("done");
      expect(kv.keys("alpha").sort()).toEqual(["a", "b", "c"]);
      expect(kv.get("alpha", await bucketOf("b"), "b")).toBe("2");
      expect(kv.get("alpha", await bucketOf("a"), "a")).toBe("1");
    });
  });

  it("writes nothing when the result would pass the app's room, and counts what it keeps", async () => {
    await inKvWorld(async ({ kv, outbox }) => {
      expect(kv.apply("alpha", await set({ a: '"x"' }), { keys: 1, bytes: 1000 }).outcome).toBe("done");
      const before = outbox().length;
      expect(kv.apply("alpha", await set({ b: '"y"' }), { keys: 1, bytes: 1000 }).outcome).toBe("full");
      expect(kv.apply("alpha", await set({ a: `"${"z".repeat(2000)}"` }), { keys: 5, bytes: 1000 }).outcome).toBe("full");
      expect(outbox()).toHaveLength(before);
      expect(kv.stats("alpha")).toEqual({ keys: 1, bytes: itemBytes("a", '"x"') });
      // An item counts as its bucket encodes it: the value's own quotes are escaped again there.
      expect(itemBytes("a", '"x"')).toBe(JSON.stringify(["a", '"x"']).length + 1);
    });
  });

  it("collapses a put still unsent into the next, so the backend is sent a bucket's latest, and sends a delete for a bucket it already holds", async () => {
    await inKvWorld(async ({ kv, outbox, storage }) => {
      kv.apply("alpha", await set({ a: "1" }), ROOM);
      kv.apply("alpha", await set({ a: "2" }), ROOM);
      expect(outbox().filter((change) => change.op === "put")).toHaveLength(1);
      // As if the backend took the first changeset.
      storage.sql.exec("DELETE FROM outbox");
      kv.apply("alpha", await set({ a: "3" }), ROOM);
      expect(outbox()).toEqual([expect.objectContaining({ op: "put", version: 2 })]);
      kv.apply("alpha", await gone("a"), ROOM);
      expect(outbox().map((change) => change.op)).toEqual(["delete"]);
    });
  });

  it("deletes the version the backend holds when a later one still waits unsent, and that later one is never sent", async () => {
    await inKvWorld(async ({ kv, outbox, storage }) => {
      for (const erase of [async () => kv.apply("alpha", await gone("a"), ROOM), async () => kv.wipe("alpha")]) {
        storage.sql.exec("DELETE FROM outbox");
        kv.apply("alpha", await set({ a: "1" }), ROOM);
        // The backend took the first version.
        storage.sql.exec("DELETE FROM outbox");
        kv.apply("alpha", await set({ a: "2" }), ROOM);
        expect(outbox()).toEqual([expect.objectContaining({ op: "put", version: 2 })]);
        await erase();
        expect(outbox()).toEqual([expect.objectContaining({ op: "delete", version: 2 })]);
      }
    });
  });
});

describe("what a wipe takes", () => {
  it("store.uninstall-wipes: deletes every record of that app, none of another's, here and at the backend, and the Drive's count goes to 0", async () => {
    await inKvWorld(async ({ kv, outbox, storage }) => {
      for (let index = 0; index < 40; index++) {
        kv.apply("alpha", await set({ [`k${index}`]: "1" }), ROOM);
      }
      kv.apply("beta", await set({ keep: "1" }), ROOM);
      // The backend holds what was sent so far.
      storage.sql.exec("DELETE FROM outbox");
      const held = kv.usage().find((row) => row.app === "alpha");
      expect(held?.count).toBe(40);
      expect(held?.bytes).toBeGreaterThan(0);
      const records = Number(storage.sql.exec("SELECT count(*) AS n FROM app_kv WHERE app = 'alpha'").one().n);
      expect(records).toBeGreaterThan(1);
      expect(kv.wipe("alpha")).toBe(records);
      expect(kv.keys("alpha")).toEqual([]);
      expect(kv.keys("beta")).toEqual(["keep"]);
      expect(kv.usage().map((row) => row.app)).toEqual(["beta"]);
      const deletes = outbox();
      expect(deletes).toHaveLength(records);
      expect(deletes.every((change) => change.op === "delete" && change.kind === APP_KV_KIND)).toBe(true);
    });
  });

  it("takes a put still unsent back, so the backend never sees it, and needs no key", async () => {
    await inKvWorld(async ({ kv, sealer, outbox }) => {
      kv.apply("alpha", await set({ a: "1" }), ROOM);
      sealer.unlocked = false;
      expect(kv.wipe("alpha")).toBe(1);
      expect(outbox()).toEqual([]);
    });
  });
});

describe("without the keys", () => {
  it("kv.no-keys: serves nothing and writes nothing, in the clear or sealed", async () => {
    await inKvWorld(async ({ kv, sealer, outbox, everything }) => {
      kv.apply("alpha", await set({ a: "1" }), ROOM);
      const stored = await everything();
      const waiting = outbox().length;
      sealer.unlocked = false;
      const bucket = await bucketOf("a");
      expect(kv.ready()).toBe(false);
      expect(() => kv.get("alpha", bucket, "a")).toThrow(KvUnavailable);
      expect(() => kv.keys("alpha")).toThrow(KvUnavailable);
      expect(() => kv.stats("alpha")).toThrow(KvUnavailable);
      await set({ b: "2" }).then((changes) => expect(() => kv.apply("alpha", changes, ROOM)).toThrow(KvUnavailable));
      expect(await everything()).toBe(stored);
      expect(outbox()).toHaveLength(waiting);
    });
  });

  it("does not serve a record that is not the app's or the bucket's it sits under", async () => {
    await inKvWorld(async ({ kv, storage }) => {
      kv.apply("alpha", await set({ a: "1" }), ROOM);
      kv.apply("beta", await set({ a: "2" }), ROOM);
      // A row moved under another app, as a bug or an attacker with the object's storage would: it opens, and says it is not that app's.
      storage.sql.exec("UPDATE app_kv SET app = 'gamma' WHERE app = 'alpha'");
      expect(() => kv.keys("gamma")).toThrow(KvUnavailable);
    });
  });
});

describe("what the Drive counts", () => {
  it("drive.usage-app-data: an app's data is the bytes of its records and each item is a count, from the rows, and 0 after a wipe", async () => {
    await inKvWorld(async ({ kv, storage }) => {
      kv.apply("alpha", await set({ a: "1", b: "2", c: "3" }), ROOM);
      const bytes = Number(storage.sql.exec("SELECT sum(bytes) AS b FROM app_kv").one().b);
      expect(kv.usage()).toEqual([{ app: "alpha", bytes, count: 3 }]);
      const rows = withAppData(
        [
          { app: "alpha", files: 100, data: 0, count: 2 },
          { app: "gamma", files: 5, data: 0, count: 1 },
        ],
        kv.usage(),
      );
      expect(rows).toEqual([
        { app: "alpha", files: 100, data: bytes, count: 5 },
        { app: "gamma", files: 5, data: 0, count: 1 },
      ]);
      kv.wipe("alpha");
      expect(withAppData([], kv.usage())).toEqual([]);
    });
  });
});

describe("saved items written before the inner layer", () => {
  it("legacy-then-sealed: a version 1 bucket reads, its next write is version 2 inside the app's key, and a Clear leaves no row of either", async () => {
    await inKvWorld(async ({ kv, sealer, storage, store }) => {
      // Written as it was before the app seal: a version 1 bucket, JSON in the envelope.
      expect(kv.apply("alpha", await set({ one: '"1"', two: '"2"' }), ROOM).outcome).toBe("done");
      expect(kv.apply("beta", await set({ one: '"b"' }), ROOM).outcome).toBe("done");
      const legacy = storage.sql.exec("SELECT record, app, bucket, version FROM app_kv ORDER BY app, bucket").toArray();
      const plainOf = (record: string, version: number): Uint8Array => {
        const row = storage.sql.exec("SELECT sealed FROM app_kv WHERE record = ?", record).one();
        return sealer.open({ use: "record", scope: "core", kind: APP_KV_KIND, id: record, version }, new Uint8Array(row.sealed as ArrayBuffer));
      };
      expect(JSON.parse(new TextDecoder().decode(plainOf(String(legacy[0]?.record), Number(legacy[0]?.version)))).v).toBe(1);
      // The same storage, now with the app seal made.
      const seal = new AppSeal({
        storage,
        keys: { holds: () => sealer.unlocked, seal: (ctx, plain) => sealer.seal(ctx, plain), open: (ctx, envelope) => sealer.open(ctx, envelope) },
        crypto: SyloCrypto.instantiate(cryptoModule, { environment: "local" }),
        copies: store.copies,
        sent: () => undefined,
        log: () => undefined,
      });
      const sealed = new SealedAppKv({
        storage,
        keys: { holds: () => sealer.unlocked, seal: (ctx, plain) => sealer.seal(ctx, plain), open: (ctx, envelope) => sealer.open(ctx, envelope) },
        appSeal: seal,
        copies: store.copies,
        sent: () => undefined,
        log: () => undefined,
      });
      const bucket = await bucketOf("one");
      expect(sealed.get("alpha", bucket, "one")).toBe('"1"');
      expect(sealed.get("beta", bucket, "one")).toBe('"b"');
      expect(seal.hasKey("alpha")).toBe(false);
      // A write of one bucket writes it app-sealed, under a key made now, and the app's other legacy bucket still reads.
      expect(sealed.apply("alpha", await set({ one: '"1b"' }), ROOM).outcome).toBe("done");
      expect(seal.hasKey("alpha")).toBe(true);
      const after = storage.sql.exec("SELECT record, bucket, version, sealed FROM app_kv WHERE app = 'alpha' ORDER BY bucket").toArray();
      const wrote = after.find((row) => Number(row.bucket) === bucket) as Record<string, SqlStorageValue>;
      const outer = sealer.open(
        { use: "record", scope: "core", kind: APP_KV_KIND, id: String(wrote.record), version: Number(wrote.version) },
        new Uint8Array(wrote.sealed as ArrayBuffer),
      );
      // The bytes in the envelope are no JSON now: they are the inner layer, a header and a payload.
      expect(outer[0]).not.toBe(0x7b);
      expect(sealed.get("alpha", bucket, "one")).toBe('"1b"');
      expect(sealed.get("alpha", await bucketOf("two"), "two")).toBe('"2"');
      // A store that has no app seal does not serve what the inner layer holds, and serves the legacy bucket as before.
      expect(() => kv.get("alpha", bucket, "one")).toThrow(KvUnavailable);
      expect(kv.get("beta", bucket, "one")).toBe('"b"');
      // Clear: no row of either version stays, of this app, and the other app's legacy bucket is untouched.
      expect(sealed.wipe("alpha", { mode: "replace", held: () => false })).toBe(after.length);
      expect(storage.sql.exec("SELECT count(*) AS n FROM app_kv WHERE app = 'alpha'").one().n).toBe(0);
      expect(sealed.get("beta", bucket, "one")).toBe('"b"');
    });
  });
});
