// The Hub apps' folder keys and the inner layer (`app-seal.ts`; the apps spec, rule 18; crypto objects spec, rule 302), end to end over the real crypto core: that data of one app never
// opens for another, that Clear and Remove make a copy taken before them unreadable, that an epoch's turn and a restore from the backend's records strand nothing, and that the key is
// found in no log, frame, stored byte or request.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { decodeFileRecord, fileBlobContext, fileContext } from "../files/file-record.ts";
import type { FileRow } from "../files/file-rows.ts";
import { inWorld } from "../files/test-files-world.ts";
import { bucketOf, type KvChange, KvUnavailable, SealedAppKv } from "../sealed-app-kv.ts";
import { type RecordContext, SealedStore, type Sealer, type SealingContext } from "../sealed-store.ts";
import { syloStub } from "../sylo.ts";
import { FakeSealer } from "../test-app-kv.ts";
import { APP_KEY_KIND, AppSeal, AppSealRefused, appSealFor, appSealOn } from "./app-seal.ts";

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);
const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const latin1 = (bytes: Uint8Array): string => Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");

const ROOM = { keys: 1000, bytes: 1_000_000 };
const encoder = new TextEncoder();

async function set(entries: Record<string, string>): Promise<Map<string, KvChange>> {
  const changes = new Map<string, KvChange>();
  for (const [key, value] of Object.entries(entries)) {
    changes.set(key, { bucket: await bucketOf(key), value });
  }
  return changes;
}

/** A sealer whose keys can be turned, as an epoch's turn does: the one in use seals, and what it sealed opens only while it is in use. */
class Turning implements Sealer {
  inner = new FakeSealer();
  get unlocked(): boolean {
    return this.inner.unlocked;
  }
  seal(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    return this.inner.seal(ctx, plaintext);
  }
  open(ctx: SealingContext, envelope: Uint8Array): Uint8Array {
    return this.inner.open(ctx, envelope);
  }
  sealToWait(): Uint8Array {
    throw new Error("not in these tests");
  }
  sealWaiting(): never {
    throw new Error("not in these tests");
  }
}

interface KvWorld {
  readonly storage: DurableObjectStorage;
  readonly sealer: Turning;
  readonly store: SealedStore;
  readonly seal: AppSeal;
  readonly kv: SealedAppKv;
  readonly logs: string[];
  /** Makes a put of the folder key's record fail, as a crash or a refusal in its write would. */
  failKeyPuts: boolean;
}

/** A fresh object's storage with the saved items and the folder keys over a real crypto core and a sealer of the tests' own for the outer layer. */
async function inKv(
  use: (world: KvWorld) => Promise<void>,
  options: { readonly sealer?: Turning; readonly random?: (bytes: Uint8Array) => void } = {},
): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const sealer = options.sealer ?? new Turning();
    const store = new SealedStore(state.storage, sealer);
    const logs: string[] = [];
    const keys = {
      holds: () => sealer.unlocked,
      seal: (ctx: SealingContext, plain: Uint8Array) => sealer.seal(ctx, plain),
      open: (ctx: SealingContext, envelope: Uint8Array) => sealer.open(ctx, envelope),
    };
    const world: { -readonly [K in keyof KvWorld]: KvWorld[K] } = {
      storage: state.storage,
      sealer,
      store,
      seal: undefined as unknown as AppSeal,
      kv: undefined as unknown as SealedAppKv,
      logs,
      failKeyPuts: false,
    };
    const copies = {
      put: (ctx: RecordContext, envelope: Uint8Array) => {
        if (world.failKeyPuts && ctx.kind === APP_KEY_KIND) {
          throw new Error("the copy of the key record failed");
        }
        store.copies.put(ctx, envelope);
      },
      drop: (ctx: RecordContext) => store.copies.drop(ctx),
    };
    const log = (event: string, fields: unknown) => logs.push(`${event} ${JSON.stringify(fields)}`);
    const seal = new AppSeal({
      storage: state.storage,
      keys,
      crypto: SyloCrypto.instantiate(cryptoModule, { environment: "local" }),
      copies,
      sent: () => undefined,
      log,
      ...(options.random === undefined ? {} : { random: options.random }),
    });
    const kv = new SealedAppKv({ storage: state.storage, keys, appSeal: seal, copies, sent: () => undefined, log });
    world.seal = seal;
    world.kv = kv;
    await use(world);
  });
}

function rowsOf(storage: DurableObjectStorage, table: "app_kv" | "app_keys"): Record<string, SqlStorageValue>[] {
  return storage.sql.exec(`SELECT * FROM ${table}`).toArray();
}

const kvContext = (record: string, version: number): RecordContext => ({ use: "record", scope: "core", kind: "app-kv", id: record, version });

describe("the gate: where the app seal is made", () => {
  it("is made on staging and locally, and at a home of either, and never in production, at a home of production or where the deployment is not known", () => {
    expect(appSealOn({ SYLO_ENV: "local" })).toBe(true);
    expect(appSealOn({ SYLO_ENV: "staging" })).toBe(true);
    expect(appSealOn({ SYLO_ENV: "home", HOME_ENVIRONMENT: "staging" })).toBe(true);
    expect(appSealOn({ SYLO_ENV: "home", HOME_ENVIRONMENT: "local" })).toBe(true);
    for (const each of [
      { SYLO_ENV: "production" },
      { SYLO_ENV: "home", HOME_ENVIRONMENT: "production" },
      { SYLO_ENV: "home" },
      { SYLO_ENV: "Production" },
      { SYLO_ENV: "" },
      {},
    ]) {
      expect(appSealOn(each), JSON.stringify(each)).toBe(false);
    }
  });
});

describe("one app's data never opens for another", () => {
  it("store.cross-app: a bucket of another app, handed to this app's read as if the query had no app filter, is not served, and is opened only under the loaded app", async () => {
    await inKv(async ({ storage, sealer, kv, seal }) => {
      const key = "shared";
      const bucket = await bucketOf(key);
      expect(kv.apply("alpha", await set({ other: '"a"' }), ROOM).outcome).toBe("done");
      expect(kv.apply("beta", await set({ [key]: '"the secret of beta"' }), ROOM).outcome).toBe("done");
      // The test double: the query asks for beta's rows whenever the app is alpha, as a store would if its `WHERE app = ?` were removed.
      const leaky = {
        sql: { exec: (query: string, ...args: SqlStorageValue[]) => storage.sql.exec(query, ...args.map((arg) => (arg === "alpha" ? "beta" : arg))) },
        transactionSync: <T>(task: () => T): T => storage.transactionSync(task),
      } as unknown as DurableObjectStorage;
      const opened = vi.spyOn(seal, "open");
      const through = new SealedAppKv({
        storage: leaky,
        keys: { holds: () => true, seal: () => new Uint8Array(0), open: (ctx, envelope) => sealer.open(ctx, envelope) },
        appSeal: seal,
        sent: () => undefined,
        log: () => undefined,
      });
      expect(() => through.get("alpha", bucket, key)).toThrow(KvUnavailable);
      expect(opened).toHaveBeenCalled();
      // The key is chosen from the app the isolate was loaded for, whatever the row says.
      expect(opened.mock.calls.every((call) => call[0] === "alpha")).toBe(true);
      expect(kv.get("beta", bucket, key)).toBe('"the secret of beta"');
    });
  });

  it("refuses bytes that name another app, a key that is not the app's, and an app with no key, each by its own word", async () => {
    await inKv(async ({ seal }) => {
      const ctx = { use: "blob", scope: "files", id: "b1" } as const;
      const a = seal.seal("alpha", ctx, encoder.encode("a's bytes"));
      seal.seal("beta", ctx, encoder.encode("warm up beta's key"));
      expect(new TextDecoder().decode(seal.open("alpha", ctx, a.sealed))).toBe("a's bytes");
      expect(() => seal.open("beta", ctx, a.sealed)).toThrowError(expect.objectContaining({ code: "wrong_app" }));
      expect(() => seal.open("gamma", ctx, a.sealed)).toThrowError(expect.objectContaining({ code: "app_unknown_key" }));
      // Moved under another envelope's context, the bytes open nowhere.
      expect(() => seal.open("alpha", { ...ctx, id: "b2" }, a.sealed)).toThrowError(expect.objectContaining({ code: "unreadable" }));
      const flipped = a.sealed.slice();
      flipped[flipped.length - 1] = (flipped.at(-1) ?? 0) ^ 1;
      expect(() => seal.open("alpha", ctx, flipped)).toThrow(AppSealRefused);
    });
  });
});

describe("Clear and Remove make a copy taken before them unreadable", () => {
  it("store.clear-shreds: saved items, copied before a Clear and put back after it as a lagging delete would, open the outer layer and fail the inner, and the bytes are gone", async () => {
    await inKv(async ({ storage, sealer, kv, seal, logs }) => {
      const key = "k1";
      const bucket = await bucketOf(key);
      kv.apply("alpha", await set({ [key]: '"old"' }), ROOM);
      const before = rowsOf(storage, "app_kv");
      expect(before).toHaveLength(1);
      const copy = before[0] as Record<string, SqlStorageValue>;
      const kid = seal.kid("alpha");
      expect(kid).toBeDefined();
      expect(kv.usage()[0]?.bytes).toBeGreaterThan(0);
      expect(kv.wipe("alpha", { mode: "replace", held: () => false })).toBe(1);
      expect(kv.usage()).toEqual([]);
      expect(kv.get("alpha", bucket, key)).toBeUndefined();
      // The key is a new one: the record lives on, at its next version.
      const after = seal.kid("alpha");
      expect(after).toBeDefined();
      expect(same(after as Uint8Array, kid as Uint8Array)).toBe(false);
      // The copy: its outer layer still opens, which is what a backend or a package that kept it would give, and its inner layer fails.
      const ctx = kvContext(String(copy.record), Number(copy.version));
      const inner = sealer.open(ctx, new Uint8Array(copy.sealed as ArrayBuffer));
      expect(() => seal.open("alpha", ctx, inner)).toThrowError(expect.objectContaining({ code: "app_unknown_key" }));
      // Put back into the object as a delete that lagged would leave it: the app sees nothing and the host says so.
      storage.sql.exec(
        "INSERT INTO app_kv (record, app, bucket, version, n, bytes, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
        copy.record as string,
        "alpha",
        bucket,
        copy.version as number,
        copy.n as number,
        copy.bytes as number,
        copy.sealed as ArrayBuffer,
      );
      expect(() => kv.get("alpha", bucket, key)).toThrow(KvUnavailable);
      expect(logs.some((line) => line.startsWith("hubapp.seal") && line.includes("app_unknown_key"))).toBe(true);
      // A write of the app after the Clear starts from nothing but what the lagging row still holds: Clear again deletes it too.
      kv.wipe("alpha", { mode: "replace", held: () => false });
      expect(rowsOf(storage, "app_kv")).toEqual([]);
    });
  });

  it("store.clear-shreds: the key goes in the transaction that deletes the rows, so a failure in it leaves the rows readable under the key they had", async () => {
    await inKv(async (world) => {
      const { storage, kv, seal } = world;
      const bucket = await bucketOf("k");
      kv.apply("alpha", await set({ k: '"kept"' }), ROOM);
      const kid = seal.kid("alpha") as Uint8Array;
      world.failKeyPuts = true;
      expect(() => kv.wipe("alpha", { mode: "replace", held: () => false })).toThrow();
      world.failKeyPuts = false;
      expect(rowsOf(storage, "app_kv")).toHaveLength(1);
      expect(same(seal.kid("alpha") as Uint8Array, kid)).toBe(true);
      expect(kv.get("alpha", bucket, "k")).toBe('"kept"');
    });
  });

  it("store.clear-shreds: a Remove deletes the key record and queues its delete, and no key is made for an app that stores nothing", async () => {
    await inKv(async ({ storage, kv, seal, store }) => {
      kv.apply("alpha", await set({ k: "1" }), ROOM);
      expect(rowsOf(storage, "app_keys")).toHaveLength(1);
      kv.wipe("alpha", { mode: "delete", held: () => false });
      expect(rowsOf(storage, "app_keys")).toEqual([]);
      const queued = storage.sql.exec("SELECT op, kind FROM outbox ORDER BY id").toArray();
      // The first versions of both records were never sent: nothing of them goes to the backend, and nothing is left to replay.
      expect(queued).toEqual([]);
      expect(seal.hasKey("alpha")).toBe(false);
      void store;
      expect(kv.wipe("never", { mode: "delete", held: () => false })).toBe(0);
      expect(rowsOf(storage, "app_keys")).toEqual([]);
    });
  });

  it("store.clear-shreds: a sent key record is followed by its delete, and a Clear that finds files still standing keeps the key", async () => {
    await inKv(async ({ storage, kv, seal }) => {
      kv.apply("alpha", await set({ k: "1" }), ROOM);
      // The backend took both and answered: nothing of them is left to send.
      storage.sql.exec("DELETE FROM outbox");
      const kid = seal.kid("alpha") as Uint8Array;
      kv.wipe("alpha", { mode: "delete", held: () => true });
      // Rows of the app stand elsewhere: the key stays, so none is left under a key that is gone.
      expect(same(seal.kid("alpha") as Uint8Array, kid)).toBe(true);
      kv.wipe("alpha", { mode: "delete", held: () => false });
      expect(rowsOf(storage, "app_keys")).toEqual([]);
      const queued = storage.sql.exec("SELECT op, kind FROM outbox WHERE batch IS NULL ORDER BY id").toArray();
      expect(queued).toEqual([
        { op: "delete", kind: "app-kv" },
        { op: "delete", kind: APP_KEY_KIND },
      ]);
    });
  });

  it("store.clear-shreds: an app's files, copied at the backend before a Clear, open their outer layer after it and fail the inner, and the usage drops by their size", async () => {
    await inWorld(
      async (world) => {
        const app = "price-watch";
        const store = world.desk.filesForApp(app);
        const put = await store.put(encoder.encode("the old bytes of the folder"), "old.txt", "text/plain");
        expect(put.ok).toBe(true);
        const rowBefore = world.rows.ownedBy(`app:${app}`)[0] as FileRow;
        expect(rowBefore).toBeDefined();
        // What the backend keeps of the file: its record and its pieces, as the object sealed them.
        const sealer = world.appSeal as AppSeal;
        const recordCtx = fileContext(rowBefore.id, rowBefore.version);
        const record = decodeFileRecord(sealer.open(app, recordCtx, world.keys.open(recordCtx, rowBefore.sealed)));
        expect(record?.pieces.length).toBe(1);
        const pieceId = record?.pieces[0] as string;
        const piece = [...world.backend.blobs].find(([key]) => key.endsWith(pieceId))?.[1].envelope.slice() as Uint8Array;
        const recordCopy = rowBefore.sealed.slice();
        expect((await store.wipe()).left).toBe(0);
        expect(world.rows.ownedBy(`app:${app}`)).toEqual([]);
        // Files only: the key goes with the saved items' step, which finds no file standing.
        (world.appKv as SealedAppKv).wipe(app, { mode: "replace", held: () => world.desk.appsWithFiles().includes(app) });
        expect(world.backend.blobs.size).toBe(0);
        // The copies still open their outer layer, as a lagging delete or a package would give them, and fail the inner.
        for (const [ctx, envelope] of [
          [fileBlobContext(pieceId), piece],
          [recordCtx, recordCopy],
        ] as const) {
          const plain = world.keys.open(ctx, envelope);
          expect(() => sealer.open(app, ctx, plain)).toThrowError(expect.objectContaining({ code: "app_unknown_key" }));
        }
      },
      { appSealed: true },
    );
  });
});

describe("an epoch's turn and a restore from the backend strand nothing", () => {
  it("rotation-survives: items and the key record re-wrapped under a new epoch's key, and a fresh object given the backend's two records, read back", async () => {
    const first = new Turning();
    let sent: { readonly kind: string; readonly record: string; readonly version: number; readonly envelope: Uint8Array }[] = [];
    const bucketRows = new Map<string, Record<string, SqlStorageValue>>();
    // The new epoch's key: the sealer a restored object is made with.
    const next = new FakeSealer();
    const second = new Turning();
    second.inner = next;
    await inKv(
      async ({ storage, kv, seal }) => {
        kv.apply("alpha", await set({ one: '"1"', two: '"2"' }), ROOM);
        // What the outbox holds is what the backend would: the folder key's record and the buckets.
        const outbox = storage.sql.exec("SELECT kind, record, version, envelope FROM outbox WHERE op = 'put' ORDER BY id").toArray();
        expect(new Set(outbox.map((row) => String(row.kind)))).toEqual(new Set([APP_KEY_KIND, "app-kv"]));
        // The turn: every record's outer layer is opened and sealed again to the new epoch's key (crypto objects spec, rule 40); the payload inside it is not touched.
        const rewrap = (kind: string, record: string, version: number, envelope: ArrayBuffer): Uint8Array => {
          const ctx = { use: "record", scope: "core", kind, id: record, version } as const;
          return next.seal(ctx, first.open(ctx, new Uint8Array(envelope)));
        };
        sent = outbox.map((row) => ({
          kind: String(row.kind),
          record: String(row.record),
          version: Number(row.version),
          envelope: rewrap(String(row.kind), String(row.record), Number(row.version), row.envelope as ArrayBuffer),
        }));
        for (const row of rowsOf(storage, "app_keys")) {
          storage.sql.exec(
            "UPDATE app_keys SET sealed = ? WHERE app = ?",
            rewrap(APP_KEY_KIND, String(row.record), Number(row.version), row.sealed as ArrayBuffer).slice().buffer,
            "alpha",
          );
        }
        for (const row of rowsOf(storage, "app_kv")) {
          bucketRows.set(String(row.record), row);
          storage.sql.exec(
            "UPDATE app_kv SET sealed = ? WHERE record = ?",
            rewrap("app-kv", String(row.record), Number(row.version), row.sealed as ArrayBuffer).slice().buffer,
            String(row.record),
          );
        }
        // The first epoch's key goes: only the new one opens.
        first.inner = next;
        expect(kv.get("alpha", await bucketOf("one"), "one")).toBe('"1"');
        expect(kv.get("alpha", await bucketOf("two"), "two")).toBe('"2"');
        expect(seal.kid("alpha")).toBeDefined();
      },
      { sealer: first },
    );
    expect(new Set(sent.map((each) => each.kind))).toEqual(new Set([APP_KEY_KIND, "app-kv"]));
    // A fresh object, given the backend's records (the key's, and the bucket's as a restore reads it).
    await inKv(
      async ({ storage, kv, seal }) => {
        const keyRecord = sent.find((each) => each.kind === APP_KEY_KIND);
        expect(keyRecord).toBeDefined();
        expect(seal.restore(keyRecord?.record ?? "", keyRecord?.version ?? 0, keyRecord?.envelope ?? new Uint8Array(0))).toBe("kept");
        for (const bucket of sent.filter((each) => each.kind === "app-kv")) {
          const row = bucketRows.get(bucket.record) as Record<string, SqlStorageValue>;
          storage.sql.exec(
            "INSERT INTO app_kv (record, app, bucket, version, n, bytes, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
            bucket.record,
            "alpha",
            row.bucket as number,
            bucket.version,
            row.n as number,
            bucket.envelope.length,
            bucket.envelope.slice().buffer,
          );
        }
        expect(kv.get("alpha", await bucketOf("one"), "one")).toBe('"1"');
        expect(kv.keys("alpha").sort()).toEqual(["one", "two"]);
        // The same record again, or an older one, is not taken in its place: a record put back cannot lower the key's version.
        expect(seal.restore(keyRecord?.record ?? "", keyRecord?.version ?? 0, keyRecord?.envelope ?? new Uint8Array(0))).toBe("older");
      },
      { sealer: second },
    );
  });

  it("rotation-survives: a restore keeps the highest version of an app's key record, and never lets an older one, or a record of another id, take its place", async () => {
    const turning = new Turning();
    const records: { readonly record: string; readonly version: number; readonly envelope: Uint8Array }[] = [];
    await inKv(
      async ({ storage, kv, seal }) => {
        kv.apply("alpha", await set({ k: "1" }), ROOM);
        const first = storage.sql.exec("SELECT record, version, envelope FROM outbox WHERE kind = 'app-key'").toArray()[0] as Record<string, SqlStorageValue>;
        records.push({ record: String(first.record), version: Number(first.version), envelope: new Uint8Array(first.envelope as ArrayBuffer) });
        // Sent, so Clear replaces the record at its next version rather than the unsent first.
        storage.sql.exec("DELETE FROM outbox");
        kv.wipe("alpha", { mode: "replace", held: () => false });
        const next = storage.sql.exec("SELECT record, version, envelope FROM outbox WHERE kind = 'app-key' AND batch IS NULL").toArray()[0] as Record<
          string,
          SqlStorageValue
        >;
        records.push({ record: String(next.record), version: Number(next.version), envelope: new Uint8Array(next.envelope as ArrayBuffer) });
        expect(seal.kid("alpha")).toBeDefined();
      },
      { sealer: turning },
    );
    expect(records.map((each) => each.version)).toEqual([1, 2]);
    expect(records[0]?.record).toBe(records[1]?.record);
    await inKv(
      async ({ seal }) => {
        const [old, current] = records as [(typeof records)[number], (typeof records)[number]];
        // The new one, then the old one put back after: the old is refused.
        expect(seal.restore(current.record, current.version, current.envelope)).toBe("kept");
        const kid = seal.kid("alpha") as Uint8Array;
        expect(seal.restore(old.record, old.version, old.envelope)).toBe("older");
        expect(same(seal.kid("alpha") as Uint8Array, kid)).toBe(true);
        expect(seal.restore("no-such-record", 9, new Uint8Array(40))).toBe("refused");
      },
      { sealer: turning },
    );
  });
});

describe("the key is found nowhere it must not be", () => {
  it("no-key-leaks: a marker folder key is in no log line, frame, stored byte, request to the backend, or answer to the app, whole or in hex or base64", async () => {
    const marker = new Uint8Array(32).fill(0xa7);
    const random = (bytes: Uint8Array): void => {
      // The folder key is the only 32-byte draw; the key id and the record's id take the platform's.
      if (bytes.length === 32) {
        bytes.set(marker);
      } else {
        crypto.getRandomValues(bytes);
      }
    };
    await inWorld(
      async (world) => {
        const logSpy = vi.spyOn(console, "log");
        const infoSpy = vi.spyOn(console, "info");
        const store = world.desk.filesForApp("price-watch");
        const kv = world.appKv as SealedAppKv;
        const answers: string[] = [];
        const put = await store.put(encoder.encode("a file of the app, with enough bytes to cross the layers"), "a.txt", "text/plain");
        expect(put.ok).toBe(true);
        kv.apply("price-watch", await set({ k: '"v"' }), ROOM);
        answers.push(JSON.stringify(await store.list(10)));
        if (put.ok) {
          const read = await store.read(put.file.id, 1_000_000);
          answers.push(JSON.stringify(read.ok ? { ...read, bytes: Array.from(read.bytes) } : read));
        }
        answers.push(JSON.stringify(kv.keys("price-watch")), JSON.stringify(kv.stats("price-watch")));
        kv.wipe("price-watch", { mode: "replace", held: () => true });
        const shapes = (bytes: Uint8Array): string[] => [hex(bytes), btoa(latin1(bytes)), encodeBase64url(bytes), latin1(bytes)];
        const seen = [
          ...world.logged,
          ...logSpy.mock.calls.flat().map(String),
          ...infoSpy.mock.calls.flat().map(String),
          JSON.stringify(world.broadcast),
          JSON.stringify(world.sent),
          ...answers,
          ...world.requests.flatMap((body) => [latin1(body), hex(body)]),
          ...[...world.backend.blobs.values()].flatMap((blob) => [latin1(blob.envelope), hex(blob.envelope)]),
          ...[
            ...world.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray(),
          ].flatMap((table) =>
            world.storage.sql
              .exec(`SELECT * FROM "${String(table.name)}"`)
              .toArray()
              .flatMap((row) =>
                Object.values(row).flatMap((cell) =>
                  cell instanceof ArrayBuffer ? [latin1(new Uint8Array(cell)), hex(new Uint8Array(cell))] : [String(cell)],
                ),
              ),
          ),
        ].join("\n");
        for (const shape of shapes(marker)) {
          expect(seen).not.toContain(shape);
        }
        // The scan can find what it looks for: the marker key is the key the app was given, so its record is in the object as a sealed row and not in the clear.
        expect(world.appSeal?.hasKey("price-watch")).toBe(true);
        expect(world.requests.length).toBeGreaterThan(0);
        logSpy.mockRestore();
        infoSpy.mockRestore();
      },
      { appSealed: { random } },
    );
  });
});

describe("the folder keys held in memory go with the keys that opened them", () => {
  it("a key opened plaintext is dropped the moment core is forgotten, not at the next use, so the record is opened again after the keys come back (N3)", async () => {
    await inKv(async ({ storage, sealer, kv }) => {
      expect(kv.apply("alpha", await set({ k: "1" }), ROOM).outcome).toBe("done");
      let opened = 0;
      let forgotten: () => void = () => undefined;
      const seal = new AppSeal({
        storage,
        keys: {
          holds: () => sealer.unlocked,
          seal: (ctx, plain) => sealer.seal(ctx, plain),
          open: (ctx, envelope) => {
            opened += 1;
            return sealer.open(ctx, envelope);
          },
          onKeysChanged: (listener) => {
            forgotten = listener;
          },
        },
        crypto: SyloCrypto.instantiate(cryptoModule, { environment: "local" }),
        sent: () => undefined,
      });
      expect(seal.kid("alpha")).toBeDefined();
      expect(seal.kid("alpha")).toBeDefined();
      // Held once for as long as the row says the same.
      expect(opened).toBe(1);
      // The keys are forgotten and come back before anything is asked of the seal: nothing was ever called while they were gone.
      sealer.inner.unlocked = false;
      forgotten();
      sealer.inner.unlocked = true;
      expect(seal.kid("alpha")).toBeDefined();
      expect(opened).toBe(2);
    });
  });
});

describe("the one factory", () => {
  it("app-seal.production-off: appSealFor makes none for production, where a store then reads and writes as it did", async () => {
    await inKv(async ({ storage, sealer, store }) => {
      const host = {
        storage,
        keys: {
          holds: () => true,
          seal: (ctx: SealingContext, plain: Uint8Array) => sealer.seal(ctx, plain),
          open: (ctx: SealingContext, envelope: Uint8Array) => sealer.open(ctx, envelope),
        },
        crypto: SyloCrypto.instantiate(cryptoModule, { environment: "local" }),
        copies: store.copies,
        sent: () => undefined,
      };
      expect(appSealFor({ SYLO_ENV: "production" }, host)).toBeUndefined();
      expect(appSealFor({ SYLO_ENV: "staging" }, host)).toBeInstanceOf(AppSeal);
    });
  });
});
