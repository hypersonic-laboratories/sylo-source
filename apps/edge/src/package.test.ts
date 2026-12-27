// The package in workerd, with a real crypto core: a storage filled with a row in every table goes out as sealed parts and a signed manifest
// and comes back whole into another storage; no part shows any of it in the clear; and every refusal is by name, with the storage left as it
// was. The importer checks the account and the version against its own chain and its own code, never the package's word.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalIntents } from "./at-home/intents.ts";
import { OWN_CHAT_TABLES, OwnChatStore } from "./chat/own-store.ts";
import {
  activationSigner,
  EXPORT_TABLE,
  type ExpectedPackage,
  exportPackage,
  importPackage,
  LISTED_DEVICES_KEY,
  type ManifestSigner,
  PACKAGE_SEQ_KEY,
  type PackageLimits,
  PackageSinkError,
  packageBlobId,
  ROTATIONS_ENDED_KEY,
  STORAGE_VERSION,
  storageFailure,
  writePackage,
} from "./package.ts";
import { fixtureKv, fixtureRows } from "./package-fixtures/rows.ts";
import { PEER_TABLES } from "./peer-store.ts";
import { makePeerTables } from "./peers.ts";
import { SealedStore } from "./sealed-store.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import type { TestPerson } from "./test-backend.ts";
import {
  anyName,
  anyStub,
  Blobs,
  dump,
  fill,
  homePerson,
  homeSigner,
  keysFor,
  latin1,
  makeEveryTable,
  packagedTables,
  packageKeys,
  partSums,
  restart,
} from "./test-package.ts";

/** Small parts, so a package of the fixture is cut into several, as a large storage is into 32 MiB ones. */
const LIMITS: PackageLimits = { part: 16_384, segment: 4096 };
const BACKUP: ExpectedPackage = { purpose: "backup" };

/** The parts still in the holding table as part `part` of `count` is sent: it and every part after it. */
function stillHeld(part: number, count: number): number[] {
  return Array.from({ length: count - part }, (_, later) => part + later);
}

const used: DurableObjectStub<Sylo>[] = [];

afterEach(async () => {
  for (const each of used.splice(0)) {
    await restart(each);
  }
});

function stub(): DurableObjectStub<Sylo> {
  const made = anyStub();
  used.push(made);
  return made;
}

interface Side {
  readonly stub: DurableObjectStub<Sylo>;
  readonly person: TestPerson;
}

/** Runs `run` in a storage holding the person's keys and every table, filled unless `empty`. */
function inStorage<T>(
  side: Side,
  run: (storage: DurableObjectStorage, keys: SyloKeys) => Promise<T> | T,
  options: { readonly empty?: boolean } = {},
): Promise<T> {
  return runInDurableObject(side.stub, async (_instance, state) => {
    const keys = await keysFor(state.storage, side.person);
    makeEveryTable(state.storage);
    if (options.empty !== true && state.storage.kv.get("fixture.text") === undefined) {
      fill(state.storage);
    }
    return run(state.storage, keys);
  });
}

/** A filled storage's package, at home: a backup the home device signs. */
async function exported(
  side: Side,
  options: { readonly signer?: ManifestSigner; readonly purpose?: "backup" | "move"; readonly move?: Uint8Array } = {},
): Promise<{
  readonly blobs: Blobs;
  readonly manifest: Uint8Array;
  readonly pkg: Uint8Array;
  readonly parts: number;
  readonly before: ReturnType<typeof dump>;
}> {
  const blobs = new Blobs();
  return inStorage(side, async (storage, keys) => {
    const done = await exportPackage({
      storage,
      keys: packageKeys(keys, side.person),
      signer: options.signer ?? homeSigner(side.person),
      sink: blobs,
      purpose: options.purpose ?? "backup",
      ...(options.move === undefined ? {} : { move: options.move }),
      now: () => Date.now(),
      limits: LIMITS,
    });
    if (!done.ok) {
      throw new Error(`the export was refused: ${done.code}`);
    }
    return { blobs, manifest: done.manifest, pkg: done.package, parts: done.parts, before: dump(storage) };
  });
}

/** Imports into `side`'s storage (empty of the fixture), and says what came of it and whether the storage changed. */
function imported(side: Side, input: { readonly manifest: Uint8Array; readonly blobs: Blobs; readonly expected?: ExpectedPackage }) {
  return inStorage(
    side,
    async (storage, keys) => {
      const before = dump(storage);
      const outcome = await importPackage({
        storage,
        keys: packageKeys(keys, side.person),
        source: input.blobs,
        manifest: input.manifest,
        expected: input.expected ?? BACKUP,
      });
      return { outcome, before, after: dump(storage) };
    },
    { empty: true },
  );
}

/** What the export's holding table holds, by part: how many rows of each, for the package being written. */
function heldByPart(storage: DurableObjectStorage): Record<number, number> {
  if (storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", EXPORT_TABLE).toArray().length === 0) {
    return {};
  }
  const rows = storage.sql.exec(`SELECT part, count(*) AS n FROM ${EXPORT_TABLE} GROUP BY part ORDER BY part`).toArray();
  return Object.fromEntries(rows.map((row) => [Number(row.part), Number(row.n)]));
}

function hasExportTable(storage: DurableObjectStorage): boolean {
  return storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", EXPORT_TABLE).toArray().length > 0;
}

/** A sink that keeps each blob, and lets the test look at the storage as each one arrives, or refuse one. */
class WatchedSink extends Blobs {
  readonly #each: (id: string) => void;

  constructor(each: (id: string) => void) {
    super();
    this.#each = each;
  }

  override put(id: string, bytes: Uint8Array): Promise<void> {
    this.#each(id);
    return super.put(id, bytes);
  }
}

describe("the package", () => {
  it("carries a filled storage out and back whole: every table's rows with their classes, the marks and the KV, across several parts", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    const out = await exported(from);
    expect(out.parts).toBeGreaterThan(1);
    expect(Object.keys(out.before).length).toBeGreaterThan(100);
    for (const table of Object.keys(fixtureRows())) {
      expect(out.before[table], table).toHaveLength(1);
    }
    expect(out.before.kv?.length).toBeGreaterThanOrEqual(Object.keys(fixtureKv()).length);
    const into = { stub: stub(), person };
    const { outcome, after } = await imported(into, out);
    expect(outcome).toMatchObject({ ok: true, storage: STORAGE_VERSION, parts: out.parts });
    expect(after).toEqual(out.before);
    // What the KV gives back is the value that was put, of each kind structured clone keeps.
    await runInDurableObject(into.stub, (_instance, state) => {
      for (const [key, value] of Object.entries(fixtureKv())) {
        expect(state.storage.kv.get(key), key).toEqual(value);
      }
    });
  });

  it("carries the sealed store's own rows, written with keys, so a device of the account reads them after", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    const blobs = new Blobs();
    const manifest = await inStorage(
      from,
      async (storage, keys) => {
        const store = new SealedStore(storage, keys);
        await store.transcript.admit({ from: "person", text: "Dinner at eight, canary-5c1e", clientMessageId: "msg-1" }, 1000);
        await store.notes.add("Allergic to canary-5c1e peanuts", 2000, { outside: false });
        const done = await exportPackage({
          storage,
          keys: packageKeys(keys, person),
          signer: homeSigner(person),
          sink: blobs,
          purpose: "backup",
          now: Date.now,
        });
        return done.ok ? done.manifest : new Uint8Array();
      },
      { empty: true },
    );
    const into = { stub: stub(), person };
    await inStorage(
      into,
      async (storage, keys) => {
        expect(await importPackage({ storage, keys: packageKeys(keys, person), source: blobs, manifest, expected: BACKUP })).toMatchObject({ ok: true });
        const store = new SealedStore(storage, keys);
        expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toContain("Dinner at eight, canary-5c1e");
        expect((await store.notes.list({ limit: 10 })).map((note) => note.text)).toContain("Allergic to canary-5c1e peanuts");
      },
      { empty: true },
    );
    for (const part of blobs.held.values()) {
      expect(latin1(part)).not.toContain("canary-5c1e");
    }
  });

  it("shows nothing of the storage in any part or the manifest: no value, table name or key in the clear", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    const tables = await inStorage({ stub: stub(), person }, (storage) => packagedTables(storage));
    expect(out.blobs.held.size).toBe(out.parts + 1);
    for (const [id, bytes] of out.blobs.held) {
      const text = latin1(bytes);
      expect(text, id).not.toContain("canary");
      expect(text, id).not.toContain("CREATE");
      for (const table of tables.filter((name) => name.length > 5)) {
        expect(text.includes(table), `${id} shows ${table}`).toBe(false);
      }
      for (const key of Object.keys(fixtureKv())) {
        expect(text.includes(key), `${id} shows ${key}`).toBe(false);
      }
    }
  });

  it("stores each part under its blob id, then the manifest, and counts its packages in a key no package carries", async () => {
    const person = homePerson();
    const side = { stub: stub(), person };
    const first = await exported(side);
    expect([...first.blobs.held.keys()]).toEqual([
      ...Array.from({ length: first.parts }, (_, i) => packageBlobId(first.pkg, i)),
      packageBlobId(first.pkg, "m"),
    ]);
    await exported(side);
    await inStorage(side, (storage) => expect(storage.kv.get(PACKAGE_SEQ_KEY)).toBe(2));
    const crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    const decoded = crypto.decodeObject("home-manifest", first.manifest);
    expect(decoded.ok && decoded.object.seq).toBe(1);
  });

  it("keeps the importer's own chain, package count and name, and what the caller keeps, whatever the package held", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    const into = { stub: stub(), person };
    await inStorage(
      into,
      async (storage, keys) => {
        storage.kv.put(PACKAGE_SEQ_KEY, 9);
        storage.kv.put("userId", "the-importers-own");
        storage.kv.put("relay.ledger", "kept");
        storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('task', 'kept-task')");
        const heads = storage.sql.exec("SELECT seq, hex(head) AS head FROM chain_heads ORDER BY seq").toArray();
        const outcome = await importPackage({
          storage,
          keys: packageKeys(keys, person),
          source: out.blobs,
          manifest: out.manifest,
          expected: BACKUP,
          keep: { tables: ["cancel_records"], kv: ["relay.ledger"] },
        });
        expect(outcome.ok).toBe(true);
        expect(storage.sql.exec("SELECT seq, hex(head) AS head FROM chain_heads ORDER BY seq").toArray()).toEqual(heads);
        expect(storage.kv.get(PACKAGE_SEQ_KEY)).toBe(9);
        expect(storage.kv.get("userId")).toBe("the-importers-own");
        expect(storage.kv.get("relay.ledger")).toBe("kept");
        expect(storage.sql.exec("SELECT target FROM cancel_records").toArray()).toEqual([{ target: "kept-task" }]);
      },
      { empty: true },
    );
  });

  it("carries no count of rotations ended, takes none a package holds, and drops the importer's own: what came in owes every rotation", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    // Whoever makes a package writes what they like into the storage it is made from: counts far above any chain's.
    await inStorage(from, (storage) => {
      storage.kv.put(ROTATIONS_ENDED_KEY, 1_000_000);
      storage.kv.put("chain.rotations", 1_000_000);
      storage.kv.put("rotations.later", 7);
      // and a list of devices that leaves one out, so that its removal by the next head would look like nothing
      storage.kv.put(LISTED_DEVICES_KEY, ["someone-else"]);
    });
    const out = await exported(from);
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        storage.kv.put(ROTATIONS_ENDED_KEY, 3);
        // The importer's own record of its chain's rotations stays its own: nothing a package holds under `chain.` or `rotations.` is taken.
        storage.kv.put("chain.rotations", 2);
        storage.kv.put(LISTED_DEVICES_KEY, ["its-own"]);
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        expect(storage.kv.get(ROTATIONS_ENDED_KEY)).toBeUndefined();
        expect(storage.kv.get("chain.rotations")).toBe(2);
        expect(storage.kv.get("rotations.later")).toBeUndefined();
        // neither the package's list nor an older one of its own: the next look goes by the chain and by who is here
        expect(storage.kv.get(LISTED_DEVICES_KEY)).toBeUndefined();
      },
      { empty: true },
    );
    // Kept by name across an import, it goes all the same: the links and grants that came in were ended for nothing here.
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        storage.kv.put(ROTATIONS_ENDED_KEY, 3);
        const keep = { kv: [ROTATIONS_ENDED_KEY] };
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP, keep });
        expect(outcome.ok).toBe(true);
        expect(storage.kv.get(ROTATIONS_ENDED_KEY)).toBeUndefined();
      },
      { empty: true },
    );
    // An import of named tables alone brings no link or grant: the count it was ended for stays, and so does the record.
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        storage.kv.put(ROTATIONS_ENDED_KEY, 3);
        storage.kv.put("chain.rotations", 3);
        const keep = { only: ["cancel_records"] };
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP, keep });
        expect(outcome.ok).toBe(true);
        expect(storage.kv.get(ROTATIONS_ENDED_KEY)).toBe(3);
        expect(storage.kv.get("chain.rotations")).toBe(3);
      },
      { empty: true },
    );
  });

  it("carries none of the route's lists, items and counts, takes none a package holds, and leaves the importer's own as they were", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    const filled = (byte: number): ArrayBuffer => new Uint8Array(32).fill(byte).buffer as ArrayBuffer;
    const day = Math.floor(Date.now() / 86_400_000);
    /** What the route between two people's Sylos keeps (./peers.ts), written as whoever makes a package could write it. */
    const write = (storage: DurableObjectStorage, mark: number): void => {
      makePeerTables(storage.sql);
      const sql = storage.sql;
      const id = new Uint8Array(16).fill(mark).buffer as ArrayBuffer;
      sql.exec("INSERT INTO peer_lists (list, account) VALUES ('blocked', ?), ('muted', ?)", filled(mark), filled(mark));
      sql.exec(
        "INSERT INTO peer_contacts (account, pin, state, first, n, line, rotations, identity, floor, epoch, walked_n, walked_line) VALUES (?, ?, 'ok', ?, 0, ?, 0, ?, 0, 1, 0, ?)",
        filled(mark),
        id,
        filled(mark),
        filled(mark),
        filled(mark),
        filled(mark),
      );
      sql.exec("INSERT INTO peer_items (sender, id, at, exp, size, kid, stored, envelope) VALUES (?, ?, 1, 2, 3, ?, 4, ?)", filled(mark), id, filled(mark), id);
      sql.exec("INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) VALUES (?, ?, 2, ?, 1, 1, 1)", filled(mark), id, filled(mark));
      sql.exec("INSERT INTO peer_senders (account, calls, day, items, charged, heard) VALUES (?, '[]', ?, ?, 0, 1)", filled(mark), day, mark);
      sql.exec("INSERT INTO peer_opened (sender, id, exp) VALUES (?, ?, 2)", filled(mark), id);
      sql.exec("INSERT INTO peer_hellos (sender, id, at, opened) VALUES (?, ?, 1, 2)", filled(mark), id);
      sql.exec(
        "INSERT INTO peer_cards (record, version, way, account, item, kept, state, size, noted) VALUES (?, 1, 'out', ?, ?, 1, 'sent', 1, 1)",
        `record-${mark}`,
        filled(mark),
        id,
      );
      sql.exec(
        "INSERT INTO peer_outbox (id, record, account, kept, envelope, put, counted, waited, clock, after) VALUES (?, ?, ?, 1, ?, 0, 0, 0, 0, 0)",
        id,
        `record-${mark}`,
        filled(mark),
        id,
      );
      sql.exec("INSERT INTO peer_waits (account, step, until, shortest) VALUES (?, 1, 2, 3)", filled(mark));
      sql.exec("INSERT INTO peer_withdrawn (sender, id, exp) VALUES (?, ?, ?)", filled(mark), id, mark);
      sql.exec("INSERT INTO peer_forgotten (account, how, at) VALUES (?, 'close', ?)", filled(mark), mark);
      sql.exec("INSERT INTO peer_from_cloud (kind, account) VALUES ('contact', ?)", filled(mark));
      storage.kv.put("peers.self", { at: mark, restricted: false, termsOk: true, testPeers: [`pair-${mark}`] });
      storage.kv.put("peers.totals", { day, items: mark });
      storage.kv.put("peers.reach", { day, items: mark, calls: mark });
      storage.kv.put("peers.not_opened", mark);
      storage.kv.put("peers.rotations", mark);
      storage.kv.put("peers.unlinked", true);
    };
    const read = (storage: DurableObjectStorage): unknown[] => [
      ...PEER_TABLES.map((table) => storage.sql.exec(`SELECT * FROM ${table}`).toArray()),
      ...["self", "totals", "reach", "not_opened", "rotations"].map((key) => storage.kv.get(`peers.${key}`)),
    ];
    // The package's maker admits a sender of its choosing, unblocks everyone, and sets every count to nothing or to its limit.
    await inStorage(from, (storage) => write(storage, 9));
    const out = await exported(from);
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        write(storage, 4);
        const own = read(storage);
        const whole = dump(storage);
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        // The import did replace the storage, and the importer's own lists, pins, held items, taken and opened ids and counts are what they were around
        // it: nothing a package holds is taken.
        expect(dump(storage)).not.toEqual(whole);
        expect(read(storage)).toEqual(own);
        // But that no list holds a card's id: the lists that came in may, so they are looked at again.
        expect(storage.kv.get("peers.unlinked")).toBeUndefined();
      },
      { empty: true },
    );
    // An importer that holds none takes none: no list, no admitted sender and no count comes in with a package.
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        const tables = storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'peer_%'").toArray();
        expect(tables).toEqual([]);
        expect([...storage.kv.list()].filter(([key]) => key.startsWith("peers."))).toEqual([]);
        // Nor the counters of the tables' own row numbers.
        expect(storage.sql.exec("SELECT name FROM sqlite_sequence WHERE name LIKE 'peer_%'").toArray()).toEqual([]);
      },
      { empty: true },
    );
  });

  it("carries nothing of the person's chats with other people, takes none a package holds, and leaves the importer's own as it was", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    /** A row in every table of the list (./chat/own-store.ts), written as whoever makes a package could write it, and a key beside them. */
    const write = (storage: DurableObjectStorage, mark: number): void => {
      new OwnChatStore(storage).make();
      for (const table of OWN_CHAT_TABLES) {
        const columns = storage.sql.exec(`SELECT name, type FROM pragma_table_info('${table}')`).toArray();
        const values = columns.map(({ name, type }) => {
          // own_chat_revs holds one row, id 1 (its CHECK), beside the highest rev let go
          if (table === "own_chat_revs" && name === "id") {
            return 1;
          }
          return type === "INTEGER" ? mark : `mark ${mark}`;
        });
        storage.sql.exec(`INSERT INTO ${table} (${columns.map(({ name }) => name).join(", ")}) VALUES (${values.map(() => "?").join(", ")})`, ...values);
      }
      storage.kv.put("chats.pause", mark);
    };
    const read = (storage: DurableObjectStorage): unknown[] => [
      ...OWN_CHAT_TABLES.map((table) => storage.sql.exec(`SELECT * FROM ${table}`).toArray()),
      storage.kv.get("chats.pause"),
    ];
    await inStorage(from, (storage) => write(storage, 9));
    const out = await exported(from);
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        write(storage, 4);
        const own = read(storage);
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        expect(read(storage)).toEqual(own);
      },
      { empty: true },
    );
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        expect(storage.sql.exec("SELECT name FROM sqlite_master WHERE name LIKE 'own_chat%'").toArray()).toEqual([]);
        expect(storage.kv.get("chats.pause")).toBeUndefined();
      },
      { empty: true },
    );
  });

  it("carries none of the roots a home registered, and leaves the importer's own as they were", async () => {
    const person = homePerson();
    const root = (n: number) => ({ id: new Uint8Array(32).fill(n), kind: "routine", bytes: new Uint8Array([n]), reads: n, exp: Date.now() + 3_600_000 });
    const from = { stub: stub(), person };
    await inStorage(from, (storage) => new LocalIntents(storage).keep(root(1)));
    const out = await exported(from);
    await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        new LocalIntents(storage).keep(root(2));
        const outcome = await importPackage({ storage, keys: packageKeys(keys, person), source: out.blobs, manifest: out.manifest, expected: BACKUP });
        expect(outcome.ok).toBe(true);
        expect(storage.sql.exec("SELECT reads FROM home_intents").toArray()).toEqual([{ reads: 2 }]);
      },
      { empty: true },
    );
  });

  it("reads the storage once into its holding table, then sends the parts one at a time from it, so writes meanwhile aren't carried", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    const seen: { readonly id: string; readonly held: Record<number, number> }[] = [];
    const made = await inStorage(from, async (storage, keys) => {
      const before = dump(storage);
      const sink = new WatchedSink((id) => {
        seen.push({ id, held: heldByPart(storage) });
        // Writes while the parts go out: the package is of the moment it was read, so none of these is in it.
        storage.kv.put(`written.during.${seen.length}`, seen.length);
        storage.kv.put("fixture.text", `changed ${seen.length}`);
      });
      const done = await exportPackage({
        storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink,
        purpose: "backup",
        now: Date.now,
        limits: LIMITS,
      });
      if (!done.ok) {
        throw new Error(`the export was refused: ${done.code}`);
      }
      return { done, sink, before, table: hasExportTable(storage) };
    });
    const { done, sink, before, table } = made;
    expect(done.parts).toBeGreaterThan(2);
    expect(table).toBe(false);
    // Every part was sealed into the holding table before the first was sent, and each part's rows go once it is sent.
    const parts = seen.filter((each) => /-\d+$/.test(each.id));
    expect(parts.map((each) => each.id)).toEqual(Array.from({ length: done.parts }, (_, index) => packageBlobId(done.package, index)));
    expect(parts.map((each) => Object.keys(each.held).map(Number))).toEqual(Array.from({ length: done.parts }, (_, part) => stillHeld(part, done.parts)));
    // A part holds whole segments of the limit's size, each a row of its own, beside its header's row.
    expect(parts[0]?.held[0]).toBe(1 + LIMITS.part / LIMITS.segment);
    expect(seen.at(-1)?.id).toBe(packageBlobId(done.package, "m"));
    const into = { stub: stub(), person };
    const { outcome, after } = await imported(into, { manifest: done.manifest, blobs: sink });
    expect(outcome).toMatchObject({ ok: true, parts: done.parts });
    expect(after).toEqual(before);
  });

  it("stops at a part the sink refuses, by its code, with no manifest stored and no holding table left", async () => {
    const person = homePerson();
    const outcome = await inStorage({ stub: stub(), person }, async (storage, keys) => {
      let sent = 0;
      const sink = new WatchedSink(() => {
        sent += 1;
        if (sent === 2) {
          throw new PackageSinkError("quota_exceeded");
        }
      });
      const done = await exportPackage({
        storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink,
        purpose: "backup",
        now: Date.now,
        limits: LIMITS,
      });
      return { done, held: [...sink.held.keys()].length, table: hasExportTable(storage) };
    });
    expect(outcome).toEqual({ done: { ok: false, code: "quota_exceeded" }, held: 1, table: false });
  });

  it("drops what an export stopped partway left as the object starts again", async () => {
    const person = homePerson();
    const name = anyName();
    const at = syloStub(env, name);
    used.push(at);
    await inStorage({ stub: at, person }, (storage) => {
      // An export stopped partway (the object evicted mid-upload) left its rows.
      storage.sql.exec(`CREATE TABLE ${EXPORT_TABLE} (n INTEGER PRIMARY KEY, package TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL)`);
      storage.sql.exec(`INSERT INTO ${EXPORT_TABLE} (package, part, bytes) VALUES ('left', 0, ?)`, new Uint8Array([9, 9, 9]));
    });
    await restart(at);
    // A stub of the ended instance fails its calls: the object starts again behind a new one.
    const again = syloStub(env, name);
    used.push(again);
    expect(await runInDurableObject(again, (_instance, state) => hasExportTable(state.storage))).toBe(false);
  });

  it("runs two exports of one storage at once, each with its own rows, and leaves no holding table", async () => {
    const person = homePerson();
    const made = await inStorage({ stub: stub(), person }, async (storage, keys) => {
      const before = dump(storage);
      const run = (blobs: Blobs) =>
        exportPackage({ storage, keys: packageKeys(keys, person), signer: homeSigner(person), sink: blobs, purpose: "backup", now: Date.now, limits: LIMITS });
      const one = new Blobs();
      const two = new Blobs();
      const [first, second] = await Promise.all([run(one), run(two)]);
      return { first, second, one, two, before, table: hasExportTable(storage) };
    });
    expect(made.table).toBe(false);
    for (const [done, blobs] of [
      [made.first, made.one],
      [made.second, made.two],
    ] as const) {
      if (!done.ok) {
        throw new Error(`the export was refused: ${done.code}`);
      }
      const { outcome, after } = await imported({ stub: stub(), person }, { manifest: done.manifest, blobs });
      expect(outcome).toMatchObject({ ok: true, parts: done.parts });
      expect(after).toEqual(made.before);
    }
  });

  it("refuses a move while a bucket holds files, makes a backup, and carries no row of the places table either way", async () => {
    const person = homePerson();
    const side = { stub: stub(), person };
    const move = crypto.getRandomValues(new Uint8Array(32));
    const attempt = (purpose: "backup" | "move", held: Blobs) =>
      inStorage(side, async (storage, keys) => {
        storage.sql.exec("CREATE TABLE IF NOT EXISTS home_blob_places (id TEXT PRIMARY KEY, place TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0)");
        return exportPackage({
          storage,
          keys: packageKeys(keys, person),
          signer: purpose === "move" ? activationSigner(keys) : homeSigner(person),
          sink: held,
          purpose,
          ...(purpose === "move" ? { move } : {}),
          now: Date.now,
          limits: LIMITS,
        });
      });
    // No row: a move goes.
    expect((await attempt("move", new Blobs())).ok).toBe(true);
    await inStorage(side, (storage) => {
      storage.sql.exec("INSERT INTO home_blob_places (id, place, gone) VALUES ('blob-1', 'AAAAAAAAAAAAAAAAAAAAAA', 0)");
    });
    const blobs = new Blobs();
    expect(await attempt("move", blobs)).toEqual({ ok: false, code: "places_in_use" });
    expect([...blobs.held.keys()]).toEqual([]);
    // A row that is only a stray (gone) still holds the move until the bucket is told it is emptied.
    await inStorage(side, (storage) => storage.sql.exec("UPDATE home_blob_places SET gone = 1"));
    expect(await attempt("move", new Blobs())).toEqual({ ok: false, code: "places_in_use" });
    // A backup holds no bucket's file and is not refused, and its parts never name the places table.
    const backup = new Blobs();
    const made = await attempt("backup", backup);
    expect(made.ok).toBe(true);
    for (const bytes of backup.held.values()) {
      expect(new TextDecoder("latin1").decode(bytes)).not.toContain("home_blob_places");
    }
    // Empty again: a move goes.
    await inStorage(side, (storage) => storage.sql.exec("DELETE FROM home_blob_places"));
    expect((await attempt("move", new Blobs())).ok).toBe(true);
  });

  it("signs a move to a computer with the exporting activation, which the importer checks against the activation it proved", async () => {
    const person = homePerson();
    const from = { stub: stub(), person };
    const move = crypto.getRandomValues(new Uint8Array(32));
    // Another activation of the same account, as another object's start makes one.
    const another = await runInDurableObject(stub(), async (_instance, state) => (await keysFor(state.storage, person)).activationKeyObject);
    const blobs = new Blobs();
    const manifest = await inStorage(from, async (storage, keys) => {
      const done = await exportPackage({
        storage,
        keys: packageKeys(keys, person),
        signer: activationSigner(keys),
        sink: blobs,
        purpose: "move",
        move,
        now: Date.now,
        limits: LIMITS,
      });
      return { manifest: done.ok ? done.manifest : new Uint8Array(), activation: keys.activationKeyObject };
    });
    const into = { stub: stub(), person };
    expect(
      (await imported(into, { manifest: manifest.manifest, blobs, expected: { purpose: "move", move, signer: manifest.activation } })).outcome,
    ).toMatchObject({
      ok: true,
    });
    // Another activation, another statement, or a backup's purpose: refused.
    const other = { purpose: "move", move, signer: another } as const;
    expect((await imported(into, { manifest: manifest.manifest, blobs, expected: other })).outcome).toEqual({ ok: false, code: "unknown_key" });
    const elsewhere = { purpose: "move", move: new Uint8Array(32), signer: manifest.activation } as const;
    expect((await imported(into, { manifest: manifest.manifest, blobs, expected: elsewhere })).outcome).toEqual({ ok: false, code: "wrong_package" });
    expect((await imported(into, { manifest: manifest.manifest, blobs, expected: BACKUP })).outcome).toMatchObject({ ok: false });
    // No activation signs a backup.
    await inStorage(from, async (_storage, keys) => {
      const draft = {
        account: person.account,
        bundle: new Uint8Array(32),
        package: new Uint8Array(16),
        purpose: "backup",
        seq: 1,
        storage: 1,
        parts: [{ size: 1, hash: new Uint8Array(32) }],
        at: 1,
      } as const;
      expect(await activationSigner(keys).sign(draft)).toEqual({ ok: false, code: "invalid_object" });
    });
  });
});

describe("a move there and back", () => {
  it("takes a filled storage from the cloud to a computer and back to the cloud as it was (the client protocol, rules 958 to 961 and 995)", async () => {
    const person = homePerson();
    const cloud = { stub: stub(), person };
    // The cloud's move to the computer: its activation signs the package of the statement the computer signed.
    const there = crypto.getRandomValues(new Uint8Array(32));
    const blobs = new Blobs();
    const out = await inStorage(cloud, async (storage, keys) => {
      const done = await exportPackage({
        storage,
        keys: packageKeys(keys, person),
        signer: activationSigner(keys),
        sink: blobs,
        purpose: "move",
        move: there,
        now: Date.now,
        limits: LIMITS,
      });
      return { manifest: done.ok ? done.manifest : new Uint8Array(), activation: keys.activationKeyObject, before: dump(storage) };
    });
    const home = { stub: stub(), person };
    const moved = await imported(home, { manifest: out.manifest, blobs, expected: { purpose: "move", move: there, signer: out.activation } });
    expect(moved.outcome).toMatchObject({ ok: true });
    expect(moved.after).toEqual(out.before);
    // The computer leaves under a statement to the cloud the cloud never sees: the home device signs the move's package (the home spec, rule 66).
    const back = await exported(home, { purpose: "move", move: crypto.getRandomValues(new Uint8Array(32)) });
    const again = { stub: stub(), person };
    const returned = await imported(again, { manifest: back.manifest, blobs: back.blobs, expected: { purpose: "back" } });
    expect(returned.outcome).toMatchObject({ ok: true, storage: STORAGE_VERSION });
    expect(returned.after).toEqual(out.before);
    // A backup the home made comes back the same way; a package an activation signed never does (crypto objects rule 283, step 6).
    const backup = await exported(home);
    expect((await imported(again, { manifest: backup.manifest, blobs: backup.blobs, expected: { purpose: "back" } })).outcome).toMatchObject({ ok: true });
    expect((await imported(again, { manifest: out.manifest, blobs, expected: { purpose: "back" } })).outcome).toEqual({ ok: false, code: "unknown_key" });
  });
});

describe("the package's refusals", () => {
  /** A refusal leaves the importer's storage exactly as it was. */
  async function refusedWith(side: Side, input: Parameters<typeof imported>[1], code: string): Promise<void> {
    const { outcome, before, after } = await imported(side, input);
    expect(outcome).toEqual({ ok: false, code });
    expect(after).toEqual(before);
  }

  it("another account's package: wrong_account", async () => {
    const out = await exported({ stub: stub(), person: homePerson() });
    await refusedWith({ stub: stub(), person: homePerson() }, out, "wrong_account");
  });

  it("a newer storage version than this code's: refused, by the signed manifest's word", async () => {
    const person = homePerson();
    const blobs = new Blobs();
    const manifest = await inStorage({ stub: stub(), person }, async (storage, keys) => {
      const pkg = crypto.getRandomValues(new Uint8Array(16));
      const { parts } = writePackage(storage, keys, { storage: STORAGE_VERSION + 1, package: pkg }, LIMITS);
      for (const [index, part] of parts.entries()) {
        await blobs.put(packageBlobId(pkg, index), part);
      }
      const bundle = keys.pinnedHead() as Uint8Array;
      const signed = await homeSigner(person).sign({
        account: person.account,
        bundle,
        package: pkg,
        purpose: "backup",
        seq: 1,
        storage: STORAGE_VERSION + 1,
        parts: await partSums(parts),
        at: Date.now(),
      });
      return signed.ok ? signed.manifest : new Uint8Array();
    });
    await refusedWith({ stub: stub(), person }, { manifest, blobs }, "refused");
  });

  it("a part missing: truncated; a part too many: wrong_package", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    const missing = new Blobs();
    for (const [id, bytes] of out.blobs.held) {
      if (id !== packageBlobId(out.pkg, 1)) {
        missing.held.set(id, bytes);
      }
    }
    await refusedWith({ stub: stub(), person }, { manifest: out.manifest, blobs: missing }, "truncated");
    const extra = new Blobs();
    for (const [id, bytes] of out.blobs.held) {
      extra.held.set(id, bytes);
    }
    extra.held.set(packageBlobId(out.pkg, out.parts), out.blobs.held.get(packageBlobId(out.pkg, 0)) as Uint8Array);
    await refusedWith({ stub: stub(), person }, { manifest: out.manifest, blobs: extra }, "wrong_package");
  });

  it("a tampered manifest, a tampered part, a part of another package: bad_signature, wrong_package, wrong_package", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    // One bit of the signature turned.
    const decoded = SyloCrypto.instantiate(cryptoModule, { environment: "local" }).decodeObject("home-manifest", out.manifest);
    const sig = decoded.ok ? decoded.sig : null;
    const at = sig === null ? -1 : latin1(out.manifest).indexOf(latin1(sig));
    expect(at).toBeGreaterThan(0);
    const tampered = out.manifest.slice();
    tampered[at] = (tampered[at] as number) ^ 1;
    await refusedWith({ stub: stub(), person }, { manifest: tampered, blobs: out.blobs }, "bad_signature");
    const flipped = new Blobs();
    for (const [id, bytes] of out.blobs.held) {
      flipped.held.set(id, bytes);
    }
    const part = (out.blobs.held.get(packageBlobId(out.pkg, 0)) as Uint8Array).slice();
    part[part.length - 20] = (part[part.length - 20] as number) ^ 1;
    flipped.held.set(packageBlobId(out.pkg, 0), part);
    await refusedWith({ stub: stub(), person }, { manifest: out.manifest, blobs: flipped }, "wrong_package");
    const second = await exported({ stub: stub(), person });
    const swapped = new Blobs();
    for (const [id, bytes] of out.blobs.held) {
      swapped.held.set(id, bytes);
    }
    swapped.held.set(packageBlobId(out.pkg, 0), second.blobs.held.get(packageBlobId(second.pkg, 0)) as Uint8Array);
    await refusedWith({ stub: stub(), person }, { manifest: out.manifest, blobs: swapped }, "wrong_package");
  });

  it("a backup imported as a move: wrong_package", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    await refusedWith({ stub: stub(), person }, { ...out, expected: { purpose: "move", move: new Uint8Array(32) } }, "wrong_package");
  });

  it("data out of the package's format, under a manifest its home signed: invalid_object", async () => {
    const person = homePerson();
    const blobs = new Blobs();
    const manifest = await inStorage({ stub: stub(), person }, async (_storage, keys) => {
      const pkg = crypto.getRandomValues(new Uint8Array(16));
      const begun = keys.beginPackagePart({ package: pkg, part: 0 });
      const sealed = begun.ok ? begun.backupSealer.finish(new TextEncoder().encode("not frames at all")) : begun;
      if (!begun.ok || !sealed.ok) {
        throw new Error("the part wasn't sealed");
      }
      const part = new Uint8Array([...begun.header, ...sealed.segment]);
      await blobs.put(packageBlobId(pkg, 0), part);
      const bundle = keys.pinnedHead() as Uint8Array;
      const signed = await homeSigner(person).sign({
        account: person.account,
        bundle,
        package: pkg,
        purpose: "backup",
        seq: 1,
        storage: STORAGE_VERSION,
        parts: await partSums([part]),
        at: Date.now(),
      });
      return signed.ok ? signed.manifest : new Uint8Array();
    });
    await refusedWith({ stub: stub(), person }, { manifest, blobs }, "invalid_object");
  });

  it("holds nothing of the core's once it ends or fails, so the idle tail after it gives the memory back", async () => {
    const side = { stub: stub(), person: homePerson() };
    const idleTail = (keys: SyloKeys): boolean => {
      keys.seal({ use: "record", scope: "core", kind: "memory", id: "m1", version: 1 }, new Uint8Array(2_000_000));
      keys.dropKeys();
      return keys.giveBackMemory();
    };
    await inStorage(side, async (storage, keys) => {
      const [signer, sink] = [homeSigner(side.person), new Blobs()];
      const input = { storage, keys: packageKeys(keys, side.person), signer, sink, purpose: "backup", now: () => Date.now(), limits: LIMITS } as const;
      const done = await exportPackage(input);
      expect(done.ok && done.parts).toBeGreaterThan(1);
      expect(idleTail(keys)).toBe(true);
    });
    // One that stops with a part open.
    await inStorage(side, (storage, keys) => {
      const failing: Parameters<typeof writePackage>[1] = {
        beginPackagePart: (input) => {
          const begun = keys.beginPackagePart(input);
          if (begun.ok) {
            const { backupSealer } = begun;
            vi.spyOn(Object.getPrototypeOf(backupSealer), "seal").mockImplementationOnce(() => ({ ok: false, code: "invalid_object" }));
          }
          return begun;
        },
      };
      const header = { package: crypto.getRandomValues(new Uint8Array(16)), storage: STORAGE_VERSION };
      expect(() => writePackage(storage, failing, header, LIMITS)).toThrow();
      expect(idleTail(keys)).toBe(true);
    });
  });

  it("a part that can't be fetched: unavailable; an export before any head is pinned: no_chain", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    const down = { get: () => Promise.reject(new Error("offline")), put: () => Promise.resolve() } as unknown as Blobs;
    await refusedWith({ stub: stub(), person }, { manifest: out.manifest, blobs: down }, "unavailable");
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const done = await exportPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink: new Blobs(),
        purpose: "backup",
        now: Date.now,
      });
      expect(done).toEqual({ ok: false, code: "no_chain" });
    });
  });
});

/** `storage` whose statements that start with `opening` fail as workerd's SQLite fails them, ending with `code`, from the `after`th such statement on. */
function failingStorage(storage: DurableObjectStorage, opening: RegExp, code: string, after = 1): DurableObjectStorage {
  let seen = 0;
  const sql = new Proxy(storage.sql, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (key !== "exec" || typeof member !== "function") {
        return typeof member === "function" ? member.bind(target) : member;
      }
      return (query: string, ...args: unknown[]) => {
        seen += opening.test(query) ? 1 : 0;
        if (seen >= after && opening.test(query)) {
          throw new Error(`the storage failed: ${code}`);
        }
        return member.call(target, query, ...args);
      };
    },
  });
  return new Proxy(storage, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (key === "sql") {
        return sql;
      }
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
}

describe("an import whose own storage fails", () => {
  /** Imports `out` into a fresh storage of `person`'s that fails as `failing` makes it: it is refused with `refusal`, and the storage is as it was. */
  async function refusedFor(
    person: TestPerson,
    out: { readonly manifest: Uint8Array; readonly blobs: Blobs },
    failing: (storage: DurableObjectStorage) => DurableObjectStorage,
    refusal: { readonly code: string; readonly storage: string },
  ): Promise<void> {
    const { outcome, before, after } = await inStorage(
      { stub: stub(), person },
      async (storage, keys) => {
        const held = dump(storage);
        const done = await importPackage({
          storage: failing(storage),
          keys: packageKeys(keys, person),
          source: out.blobs,
          manifest: out.manifest,
          expected: BACKUP,
        });
        return { outcome: done, before: held, after: dump(storage) };
      },
      { empty: true },
    );
    expect(outcome).toEqual({ ok: false, ...refusal });
    expect(after).toEqual(before);
  }

  it("is refused disk_full when the disk fills as the parts are held, and storage_failed or disk_full as the storage is replaced, left as it was", async () => {
    const person = homePerson();
    const out = await exported({ stub: stub(), person });
    await refusedFor(person, out, (storage) => failingStorage(storage, /^INSERT INTO package_import/, "SQLITE_FULL", 2), {
      code: "disk_full",
      storage: "full",
    });
    const io = "SQLITE_IOERR (extended: SQLITE_IOERR_WRITE)";
    await refusedFor(person, out, (storage) => failingStorage(storage, /^INSERT INTO "/, io, 3), { code: "storage_failed", storage: "ioerr" });
    const making = /^CREATE TABLE (?!package_import)/;
    await refusedFor(person, out, (storage) => failingStorage(storage, making, "SQLITE_CANTOPEN"), { code: "storage_failed", storage: "cantopen" });
    await refusedFor(person, out, (storage) => failingStorage(storage, /^INSERT INTO "/, "SQLITE_FULL", 5), { code: "disk_full", storage: "full" });
  });

  it("tells the storage's own failures by their code alone, and a package's rows that don't fit its statements from them", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const sql = state.storage.sql;
      const failure = (run: () => unknown): unknown => {
        try {
          run();
        } catch (error) {
          return error;
        }
        throw new Error("it didn't fail");
      };
      sql.exec("CREATE TABLE probe_rows (id TEXT PRIMARY KEY)");
      sql.exec("INSERT INTO probe_rows VALUES ('a')");
      // What workerd itself throws for a row twice, a table that isn't there and a value past SQLite's size: the package's, not the storage's.
      for (const run of [
        () => sql.exec("INSERT INTO probe_rows VALUES ('a')"),
        () => sql.exec("SELECT * FROM no_such_table").toArray(),
        () => sql.exec("SELECT zeroblob(3000000000)").toArray(),
      ]) {
        const error = failure(run);
        expect(String(error)).toMatch(/: SQLITE_[A-Z]+/);
        expect(storageFailure(error)).toBeUndefined();
      }
    });
    expect(storageFailure(new Error("database or disk is full: SQLITE_FULL"))).toBe("full");
    expect(storageFailure(new Error("unable to open database file: SQLITE_CANTOPEN"))).toBe("cantopen");
    expect(storageFailure(new Error("disk I/O error: SQLITE_IOERR (extended: SQLITE_IOERR_FSYNC)"))).toBe("ioerr");
    expect(storageFailure(new Error("attempt to write a readonly database: SQLITE_READONLY"))).toBe("readonly");
    // A code anywhere but at the end is a value the message quotes, never the storage's word.
    expect(storageFailure(new Error("UNIQUE constraint failed: SQLITE_FULL: SQLITE_CONSTRAINT"))).toBeUndefined();
    expect(storageFailure(new Error("SQLITE_FULL"))).toBeUndefined();
    expect(storageFailure("database or disk is full: SQLITE_FULL")).toBeUndefined();
  });
});

describe("what an importer never takes from the package", () => {
  it("the version: a manifest newer than its data says is refused, data newer than its manifest says is wrong_package", async () => {
    const person = homePerson();
    for (const [manifestSays, dataSays, code] of [
      [STORAGE_VERSION + 1, STORAGE_VERSION, "refused"],
      [STORAGE_VERSION, STORAGE_VERSION + 1, "wrong_package"],
    ] as const) {
      const blobs = new Blobs();
      const manifest = await inStorage({ stub: stub(), person }, async (storage, keys) => {
        const pkg = crypto.getRandomValues(new Uint8Array(16));
        const { parts } = writePackage(storage, keys, { storage: dataSays, package: pkg }, LIMITS);
        for (const [index, part] of parts.entries()) {
          await blobs.put(packageBlobId(pkg, index), part);
        }
        const draft = {
          account: person.account,
          bundle: keys.pinnedHead() as Uint8Array,
          package: pkg,
          purpose: "backup",
          seq: 1,
          storage: manifestSays,
          parts: await partSums(parts),
          at: Date.now(),
        } as const;
        const signed = await homeSigner(person).sign(draft);
        return signed.ok ? signed.manifest : new Uint8Array();
      });
      const { outcome, before, after } = await imported({ stub: stub(), person }, { manifest, blobs });
      expect(outcome).toEqual({ ok: false, code });
      expect(after).toEqual(before);
    }
  });

  it("the account: a manifest naming this account over another's chain is refused by the importer's own chain", async () => {
    const person = homePerson();
    const stranger = homePerson();
    // The stranger's home device signs a manifest that says it is the person's, over a head of the stranger's chain.
    const out = await exported({ stub: stub(), person: stranger }, { signer: homeSigner(stranger, { account: person.account }) });
    const { outcome, before, after } = await imported({ stub: stub(), person }, out);
    expect(outcome).toEqual({ ok: false, code: "unknown_bundle_head" });
    expect(after).toEqual(before);
  });
});
