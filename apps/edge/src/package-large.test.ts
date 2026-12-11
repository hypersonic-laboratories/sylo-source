// A large Sylo's package in workerd, with a real crypto core: thirty thousand messages, made at test time, go out as one part of well over
// what one call to the core takes, or as several sent one at a time from the export's holding table, and come back whole, the parts opened
// piece by piece and held apart from the live storage until the import replaces it in one transaction. A refused import leaves the live
// storage as it was and no holding table, and no package carries a holding table, even one an import or an export stopped partway left.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { EXPORT_TABLE, type ExpectedPackage, exportPackage, IMPORT_TABLE, importPackage, type PackageLimits, packageBlobId } from "./package.ts";
import type { Sylo } from "./sylo.ts";
import type { TestPerson } from "./test-backend.ts";
import { anyStub, Blobs, dump, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys, restart } from "./test-package.ts";

const BACKUP: ExpectedPackage = { purpose: "backup" };
/** The crypto instance's default call limit: what the one call that opened every part at once was held to. */
const MAX_CALL_BYTES = 2_162_688;
const MESSAGES = 30_000;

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

/** A sealed message's bytes as the store keeps them: about the length of a short message's envelope, different for each. */
function sealedOf(seq: number): ArrayBuffer {
  const bytes = new Uint8Array(320 + (seq % 160));
  for (let at = 0; at < bytes.length; at += 1) {
    bytes[at] = (seq * 31 + at * 7) % 251;
  }
  return bytes.buffer;
}

/** The person's history: `count` messages, each way in turn, in one thread. */
function writeHistory(storage: DurableObjectStorage, count: number): void {
  storage.transactionSync(() => {
    for (let seq = 1; seq <= count; seq += 1) {
      storage.sql.exec(
        "INSERT INTO transcript (seq, at, author, client_message_id, message_id, record, sealed, waiting, thread) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'main')",
        seq,
        1_790_000_000_000 + seq * 1000,
        seq % 2 === 0 ? "sylo" : "person",
        `client-${seq}`,
        `message-${seq}`,
        `record-${seq}`,
        sealedOf(seq),
      );
    }
  });
}

function holdingTable(storage: DurableObjectStorage, table: string = IMPORT_TABLE): boolean {
  return storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;
}

/** A sink that notes, as each blob arrives, which parts the export's holding table still holds. */
class WatchedBlobs extends Blobs {
  readonly seen: { readonly id: string; readonly held: readonly number[] }[] = [];
  storage: DurableObjectStorage | undefined;

  override put(id: string, bytes: Uint8Array): Promise<void> {
    const storage = this.storage;
    const held =
      storage !== undefined && holdingTable(storage, EXPORT_TABLE) ? storage.sql.exec(`SELECT DISTINCT part FROM ${EXPORT_TABLE} ORDER BY part`).toArray() : [];
    this.seen.push({ id, held: held.map((row) => Number(row.part)) });
    return super.put(id, bytes);
  }
}

/** The person's Sylo with its history, exported as a backup the home device signs. */
async function exportedHistory(person: TestPerson, limits?: PackageLimits) {
  const blobs = new WatchedBlobs();
  return runInDurableObject(stub(), async (_instance, state) => {
    blobs.storage = state.storage;
    const keys = await keysFor(state.storage, person);
    makeEveryTable(state.storage);
    writeHistory(state.storage, MESSAGES);
    const done = await exportPackage({
      storage: state.storage,
      keys: packageKeys(keys, person),
      signer: homeSigner(person),
      sink: blobs,
      purpose: "backup",
      now: () => Date.now(),
      ...(limits === undefined ? {} : { limits }),
    });
    if (!done.ok) {
      throw new Error(`the export was refused: ${done.code}`);
    }
    const left = holdingTable(state.storage, EXPORT_TABLE);
    return { blobs, manifest: done.manifest, pkg: done.package, parts: done.parts, bytes: done.bytes, before: dump(state.storage), left };
  });
}

describe("a large Sylo's package", () => {
  it("of thirty thousand messages, far past one call to the core, imports whole and leaves no holding table", { timeout: 30_000 }, async () => {
    const person = homePerson();
    const out = await exportedHistory(person);
    expect(out.before.transcript).toHaveLength(MESSAGES);
    const first = out.blobs.held.get(packageBlobId(out.pkg, 0)) as Uint8Array;
    expect(first.length).toBeGreaterThan(4 * MAX_CALL_BYTES);
    const outcome = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: out.blobs,
        manifest: out.manifest,
        expected: BACKUP,
      });
      return { imported, after: dump(state.storage), holding: holdingTable(state.storage) };
    });
    expect(outcome.imported).toMatchObject({ ok: true, parts: out.parts, counts: { rows: expect.any(Number) } });
    expect(outcome.holding).toBe(false);
    expect(outcome.after).toEqual(out.before);
  });

  it("of thirty thousand messages in parts of 4 MiB, sends each part from its holding table in turn and imports whole", { timeout: 30_000 }, async () => {
    const person = homePerson();
    const out = await exportedHistory(person, { part: 4_194_304, segment: 1_048_576 });
    expect(out.parts).toBeGreaterThanOrEqual(3);
    expect(out.left).toBe(false);
    // Each part is sent with only itself and the parts after it still held: the ones before went as they were sent.
    const sent = out.blobs.seen.filter((each) => /-\d+$/.test(each.id));
    expect(sent.map((each) => each.id)).toEqual(Array.from({ length: out.parts }, (_, index) => packageBlobId(out.pkg, index)));
    expect(sent.map((each) => each.held)).toEqual(Array.from({ length: out.parts }, (_, part) => stillHeld(part, out.parts)));
    const outcome = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: out.blobs,
        manifest: out.manifest,
        expected: BACKUP,
      });
      return { imported, after: dump(state.storage) };
    });
    expect(outcome.imported).toMatchObject({ ok: true, parts: out.parts });
    expect(outcome.after).toEqual(out.before);
  });

  it("refuses a part changed by a byte deep inside, after its earlier pieces opened, with the live storage as it was", { timeout: 30_000 }, async () => {
    const person = homePerson();
    const out = await exportedHistory(person);
    const id = packageBlobId(out.pkg, 0);
    const part = (out.blobs.held.get(id) as Uint8Array).slice();
    part[part.length - 1000] = (part[part.length - 1000] as number) ^ 1;
    out.blobs.held.set(id, part);
    const outcome = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      writeHistory(state.storage, 3);
      const before = dump(state.storage);
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: out.blobs,
        manifest: out.manifest,
        expected: BACKUP,
      });
      return { imported, unchanged: JSON.stringify(dump(state.storage)) === JSON.stringify(before), holding: holdingTable(state.storage) };
    });
    expect(outcome).toEqual({ imported: { ok: false, code: "wrong_package" }, unchanged: true, holding: false });
  });

  it("never carries the holding tables, even ones an import or an export stopped partway left", async () => {
    const person = homePerson();
    const blobs = new Blobs();
    const made = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      writeHistory(state.storage, 10);
      state.storage.sql.exec(`CREATE TABLE ${IMPORT_TABLE} (n INTEGER PRIMARY KEY, data BLOB NOT NULL)`);
      state.storage.sql.exec(`INSERT INTO ${IMPORT_TABLE} (n, data) VALUES (0, ?)`, new Uint8Array([9, 9, 9]).buffer);
      // And an export stopped partway, whose rows stay until the object starts again.
      state.storage.sql.exec(`CREATE TABLE ${EXPORT_TABLE} (n INTEGER PRIMARY KEY, package TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL)`);
      state.storage.sql.exec(`INSERT INTO ${EXPORT_TABLE} (package, part, bytes) VALUES ('left', 0, ?)`, new Uint8Array([9, 9, 9]));
      const done = await exportPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink: blobs,
        purpose: "backup",
        now: () => Date.now(),
      });
      if (!done.ok) {
        throw new Error(`the export was refused: ${done.code}`);
      }
      return done;
    });
    expect(made.counts.tables).toBeGreaterThan(100);
    const taken = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: blobs,
        manifest: made.manifest,
        expected: BACKUP,
      });
      return {
        imported,
        holding: holdingTable(state.storage) || holdingTable(state.storage, EXPORT_TABLE),
        messages: state.storage.sql.exec("SELECT count(*) AS n FROM transcript").one().n,
      };
    });
    expect(taken).toMatchObject({ imported: { ok: true, counts: { tables: made.counts.tables } }, holding: false, messages: 10 });
  });
});
