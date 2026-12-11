// A home's backup with its files, in workerd with a real crypto core (the home spec, rule 45; crypto objects spec, rule 286): the runtime
// writes the parts and the file list while it holds no key, the agent uploads the files and signs the manifest, and a fresh object takes it
// all back, every file checked before the storage is replaced. Each refusal leaves the importer's storage and folder as they were.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { packageFileId } from "@sylo/protocol/api/routes";
import { afterEach, describe, expect, it } from "vitest";
import { keptBlobs } from "./at-home/blobs.ts";
import {
  type ExpectedPackage,
  exportPackage,
  type FileSink,
  IMPORT_TABLE,
  importPackage,
  type PreparedPackage,
  packageBlobId,
  preparePackage,
} from "./package.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import type { TestPerson } from "./test-backend.ts";
import { anyName, anyStub, Blobs, dump, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys, restart } from "./test-package.ts";

const BACKUP: ExpectedPackage = { purpose: "backup" };
/** The crypto module's default `maxCallBytes`: what one call carries. */
const DEFAULT_CALL_BYTES = 2_162_688;
/** A piece of a part, as an import gives one to the core. */
const PIECE = 1_048_576;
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

/** A folder of files as the store's disk keeps them, by blob id. */
class Folder implements FileSink {
  readonly held = new Map<string, Uint8Array>();
  failOn: string | undefined;

  put(id: string, bytes: Uint8Array): Promise<void> {
    if (id === this.failOn) {
      return Promise.reject(new Error("the disk is full"));
    }
    this.held.set(id, bytes.slice());
    return Promise.resolve();
  }

  remove(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      this.held.delete(id);
    }
    return Promise.resolve();
  }
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

const FILES: Readonly<Record<string, string>> = { "photo-1": "a sealed photo's bytes", "voice-2": "a sealed voice note", "scan-3": "a sealed scan" };

/** The store keeping three blobs, their files in `folder`, and one tombstone, which has no file. */
async function keepBlobs(storage: DurableObjectStorage, folder: Folder, files: Readonly<Record<string, string>> = FILES): Promise<void> {
  for (const [id, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(text);
    folder.held.set(id, bytes);
    storage.sql.exec("INSERT INTO home_blobs (id, scope, size, digest, at) VALUES (?, 'files', ?, ?, 1)", id, bytes.length, (await sha256(bytes)).buffer);
  }
  storage.sql.exec("INSERT INTO home_blobs (id, scope, size, digest, at, deleted_idem) VALUES ('gone-4', 'files', 3, ?, 1, 'idem')", new Uint8Array(32).buffer);
}

interface Backup {
  readonly blobs: Blobs;
  readonly manifest: Uint8Array;
  readonly prepared: PreparedPackage;
  readonly before: ReturnType<typeof dump>;
}

/**
 * The home's backup as rule 45 makes it: the runtime prepares with keys that hold the pinned chain and no secret, then the agent uploads each
 * file from the store's folder and signs the manifest with the home device's background key.
 */
async function backup(person: TestPerson, at: DurableObjectStub<Sylo>, folder: Folder, files: Readonly<Record<string, string>> = FILES): Promise<Backup> {
  return runInDurableObject(at, async (_instance, state) => {
    // A session pins the chain into the storage; a new instance of the keys reads it back holding no secret, as the runtime does at rest.
    await keysFor(state.storage, person);
    makeEveryTable(state.storage);
    await keepBlobs(state.storage, folder, files);
    const keyless = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const blobs = new Blobs();
    const prepared = await preparePackage({ storage: state.storage, keys: packageKeys(keyless, person), sink: blobs });
    if (!prepared.ok) {
      throw new Error(`refused: ${prepared.code}`);
    }
    for (const blob of prepared.blobs) {
      await blobs.put(packageFileId(blob.hash), folder.held.get(blob.id) as Uint8Array);
    }
    const list = prepared.list;
    if (list === undefined) {
      throw new Error("no file list");
    }
    const signed = await homeSigner(person).sign({
      account: person.account,
      bundle: prepared.bundle,
      package: prepared.package,
      purpose: "backup",
      seq: 1,
      storage: prepared.storage,
      parts: prepared.parts,
      at: Date.now(),
      files: { count: list.count, size: list.size, hash: list.hash },
    });
    if (!signed.ok) {
      throw new Error(`not signed: ${signed.code}`);
    }
    // Holding no key: the same keys check the manifest, but can't open the parts they sealed.
    const opening = await keyless.beginPackage({ manifest: signed.manifest, expected: BACKUP, files: list.bytes }, async () => person.heads);
    if (!opening.ok) {
      throw new Error(`not begun: ${opening.code}`);
    }
    // Given in pieces, as an import gives a part: the refusal comes at the part's last byte.
    const part = blobs.held.get(packageBlobId(prepared.package, 0)) as Uint8Array;
    let opened = opening.part(0, part.subarray(0, PIECE));
    for (let from = PIECE; from < part.length && opened.ok; from += PIECE) {
      opened = opening.part(0, part.subarray(from, from + PIECE));
    }
    expect(opened.ok).toBe(false);
    opening.drop();
    await blobs.put(packageBlobId(prepared.package, "m"), signed.manifest);
    return { blobs, manifest: signed.manifest, prepared, before: dump(state.storage) };
  });
}

function restore(person: TestPerson, into: DurableObjectStub<Sylo>, made: Backup, folder: Folder | undefined) {
  return runInDurableObject(into, async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    makeEveryTable(state.storage);
    const before = dump(state.storage);
    const outcome = await importPackage({
      storage: state.storage,
      keys: packageKeys(keys, person),
      source: made.blobs,
      manifest: made.manifest,
      expected: BACKUP,
      ...(folder === undefined ? {} : { files: folder }),
    });
    return { outcome, before, after: dump(state.storage), kept: keptBlobs(state.storage).map((blob) => blob.id) };
  });
}

/** Whether the storage holds an import's holding table, and how many rows. */
function held(storage: DurableObjectStorage): number | undefined {
  const made = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", IMPORT_TABLE).toArray().length > 0;
  return made ? Number(storage.sql.exec(`SELECT count(*) AS n FROM ${IMPORT_TABLE}`).one().n) : undefined;
}

describe("a home's backup with its files", () => {
  it("is made holding no key, lists every kept blob's file, and restores on a fresh object with each file back in its folder", async () => {
    const person = homePerson();
    const made = await backup(person, stub(), new Folder());
    expect(made.prepared.blobs.map((blob) => blob.id)).toEqual(["photo-1", "scan-3", "voice-2"]);
    expect(made.prepared.list).toMatchObject({ count: 3 });
    expect(made.blobs.held.has(packageBlobId(made.prepared.package, "f"))).toBe(true);
    const folder = new Folder();
    const { outcome, after, kept } = await restore(person, stub(), made, folder);
    expect(outcome).toMatchObject({ ok: true, files: 3 });
    expect(after).toEqual(made.before);
    expect(kept).toEqual(["photo-1", "scan-3", "voice-2"]);
    for (const [id, text] of Object.entries(FILES)) {
      expect(new TextDecoder().decode(folder.held.get(id))).toBe(text);
    }
    expect(folder.held.has("gone-4")).toBe(false);
  });

  it("of 60,000 files, a list more than one call to the core carries, is made holding no key and restored whole", async () => {
    const person = homePerson();
    const many = Object.fromEntries(Array.from({ length: 60_000 }, (_, index) => [`blob-${index}`, `a sealed file, ${index}`]));
    const made = await backup(person, stub(), new Folder(), many);
    expect(made.prepared.list?.count).toBe(60_000);
    expect(made.prepared.list?.bytes.length).toBeGreaterThan(DEFAULT_CALL_BYTES);
    const folder = new Folder();
    const { outcome, after, kept } = await restore(person, stub(), made, folder);
    expect(outcome).toMatchObject({ ok: true, files: 60_000 });
    expect(after).toEqual(made.before);
    expect(kept).toHaveLength(60_000);
    expect(new TextDecoder().decode(folder.held.get("blob-59999"))).toBe("a sealed file, 59999");
  }, 120_000);

  it("a file missing: truncated; a file changed: wrong_package; nowhere to write: refused; a write failing: unavailable; nothing kept of any", async () => {
    const person = homePerson();
    const made = await backup(person, stub(), new Folder());
    const [first, second] = made.prepared.blobs;
    if (first === undefined || second === undefined) {
      throw new Error("no blobs");
    }
    const without = new Blobs();
    for (const [id, bytes] of made.blobs.held) {
      without.held.set(id, bytes);
    }
    without.held.delete(packageFileId(second.hash));
    for (const [source, code, sink] of [
      [without, "truncated", new Folder()],
      [changedFile(made.blobs, packageFileId(second.hash)), "wrong_package", new Folder()],
      [made.blobs, "refused", undefined],
    ] as const) {
      const folder = sink;
      const { outcome, before, after } = await restore(person, stub(), { ...made, blobs: source }, folder);
      expect(outcome).toEqual({ ok: false, code });
      expect(after).toEqual(before);
      expect(folder?.held.size ?? 0, code).toBe(0);
    }
    const failing = new Folder();
    failing.failOn = second.id;
    const { outcome } = await restore(person, stub(), made, failing);
    expect(outcome).toEqual({ ok: false, code: "unavailable" });
    expect(failing.held.size).toBe(0);
  });

  it("a write failing over a live home: only the files the import itself added are removed, never one the live storage keeps (F9)", async () => {
    const person = homePerson();
    const made = await backup(person, stub(), new Folder());
    const [first, second, third] = made.prepared.blobs;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("no blobs");
    }
    // The live home keeps the first blob already (a move's tail over its first package, a restore over a live home); the second is new to it.
    const folder = new Folder();
    folder.failOn = third.id;
    const into = stub();
    const { outcome, before, after } = await runInDurableObject(into, async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      await keepBlobs(state.storage, folder, { [first.id]: FILES[first.id] ?? "" });
      const live = dump(state.storage);
      const refused = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: made.blobs,
        manifest: made.manifest,
        expected: BACKUP,
        files: folder,
      });
      return { outcome: refused, before: live, after: dump(state.storage) };
    });
    expect(outcome).toEqual({ ok: false, code: "unavailable" });
    expect(after).toEqual(before);
    expect([...folder.held.keys()]).toEqual([first.id]);
    expect(new TextDecoder().decode(folder.held.get(first.id))).toBe(FILES[first.id]);
  });

  it("the file list missing: truncated; another package's list under this manifest: wrong_package", async () => {
    const person = homePerson();
    const made = await backup(person, stub(), new Folder());
    const listId = packageBlobId(made.prepared.package, "f");
    const noList = new Blobs();
    for (const [id, bytes] of made.blobs.held) {
      if (id !== listId) {
        noList.held.set(id, bytes);
      }
    }
    expect((await restore(person, stub(), { ...made, blobs: noList }, new Folder())).outcome).toEqual({ ok: false, code: "truncated" });
    // Another backup of a storage keeping other blobs: its list, under this manifest, isn't the one signed.
    const other = await backup(person, stub(), new Folder(), { "photo-1": "another photo" });
    const swapped = new Blobs();
    for (const [id, bytes] of made.blobs.held) {
      swapped.held.set(id, bytes);
    }
    swapped.held.set(listId, other.blobs.held.get(packageBlobId(other.prepared.package, "f")) as Uint8Array);
    expect((await restore(person, stub(), { ...made, blobs: swapped }, new Folder())).outcome).toEqual({ ok: false, code: "wrong_package" });
  });

  it("the cloud's export of a storage keeping blobs is refused: only the home's agent uploads files", async () => {
    const person = homePerson();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      await keepBlobs(state.storage, new Folder());
      const done = await exportPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink: new Blobs(),
        purpose: "backup",
        now: () => Date.now(),
      });
      expect(done).toEqual({ ok: false, code: "refused" });
    });
  });
  it("killed after every part was held and before the storage is replaced: the live storage as it was, and the next import starts empty", async () => {
    const person = homePerson();
    const made = await backup(person, stub(), new Folder());
    const name = anyName();
    const into = syloStub(env, name);
    // The import stops for good at the first file it fetches: every part opened and held, nothing written to the live storage yet.
    let reached: () => void = () => undefined;
    const atFiles = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const stalled = {
      get: (id: string): Promise<Uint8Array | undefined> => {
        if (id.startsWith("pkf-")) {
          reached();
          return new Promise<never>(() => undefined);
        }
        return made.blobs.get(id);
      },
    };
    const before = await runInDurableObject(into, async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      const live = dump(state.storage);
      void importPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        source: stalled,
        manifest: made.manifest,
        expected: BACKUP,
        files: new Folder(),
      });
      await atFiles;
      return live;
    });
    await restart(into);
    // A stub of the ended instance fails its calls: the object starts again behind a new one.
    const again = syloStub(env, name);
    used.push(again);
    const left = await runInDurableObject(again, (_instance, state) => {
      const found = { unchanged: JSON.stringify(dump(state.storage)) === JSON.stringify(before), held: held(state.storage) };
      // A row no package's frames make: an import that read it would refuse the package.
      state.storage.sql.exec(`INSERT INTO ${IMPORT_TABLE} (n, data) VALUES (?, ?)`, 1_000_000, new Uint8Array([255, 255, 255, 255, 255, 255]).buffer);
      return found;
    });
    expect(left.unchanged).toBe(true);
    expect(left.held).toBeGreaterThan(0);
    const folder = new Folder();
    const { outcome, after } = await restore(person, again, made, folder);
    expect(outcome).toMatchObject({ ok: true, files: 3 });
    expect(after).toEqual(made.before);
    expect(await runInDurableObject(again, (_instance, state) => held(state.storage))).toBeUndefined();
  });
});

function changedFile(blobs: Blobs, id: string): Blobs {
  const changed = new Blobs();
  for (const [each, bytes] of blobs.held) {
    changed.held.set(each, bytes);
  }
  const bytes = (blobs.held.get(id) as Uint8Array).slice();
  bytes[0] = (bytes[0] as number) ^ 1;
  changed.held.set(id, bytes);
  return changed;
}
