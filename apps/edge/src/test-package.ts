// What the package's tests share: a person whose Sylo lives on a computer (its last head names the home device), keys for a storage holding
// a session's `core`, the home device's manifest signer, a backend's blobs as a map, a storage filled with a row in every table, and two ways
// of reading a storage back: everything it holds, and its layout.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { PackagePartSum, TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { BlobPlaces } from "./at-home/blob-places.ts";
import { LocalBlobs } from "./at-home/blobs.ts";
import { LocalRecords } from "./at-home/records.ts";
import { cancelRecords } from "./cancels.ts";
import { CustomStore } from "./connectors/custom/store.ts";
import { type ManifestSigner, makeSessionLogTables, PACKAGE_SEQ_KEY, type PackageKeys, type PackageSink, type PackageSource } from "./package.ts";
import { ByteWriter, writeKvValue } from "./package-codec.ts";
import { type FixtureValue, fixtureKv, fixtureRows, retiredRows } from "./package-fixtures/rows.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

/** A storage's layout as a migration must leave it: each table's columns, and its indexes but SQLite's own names for them. */
export type Layout = Readonly<Record<string, { readonly columns: readonly string[]; readonly indexes: readonly string[] }>>;

/** A layout as the fixtures keep it: each table's statement and its indexes' statements, as the storage made them. */
export interface SavedLayout {
  readonly storage: number;
  readonly tables: readonly { readonly name: string; readonly sql: string; readonly indexes: readonly string[] }[];
}

/** Never in a package, so never in what the tests compare: SQLite's own tables, the runtime's, and the object's own (an import's holding table). */
const NOT_PACKAGED = /^(sqlite_|_cf_|chain_heads$|package_import$|package_export$|home_blob_places$|pod_logins$|pod_makes$|peer_|own_chat)/;
const OWN_KEYS: readonly string[] = Object.freeze([PACKAGE_SEQ_KEY, "userId", "schema.stamp"]);

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${(outcome as unknown as { code: string }).code}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/**
 * A person whose last head names their own device as the home, as the computer's presence key took the Sylo in (rules 265 to 267), that head
 * turning every Sylo scope with links back as the core signs a take-in (rules 290 and 291): `person` taken in, or a new one.
 */
export function homePerson(person: TestPerson = new TestPerson()): TestPerson {
  const last = person.chain.last();
  const id = person.device.info().id;
  const statement = ok(
    person.device.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, to: id, at: Date.now() - 30_000 }, "passcode"),
  );
  const head = ok(person.device.signHomeHead({ chain: person.chain, statement: statement.signed, home: id, at: Date.now() - 20_000 })).head;
  ok(person.chain.extend(head));
  person.heads.push(head);
  return person;
}

/** A storage of some other account's object: the tests' keys are the person's own, beside whatever that object's instance holds. */
export function anyStub(): DurableObjectStub<Sylo> {
  return syloStub(env, anyName());
}

/** The name of some other account's object, whose stub a test makes again after a restart (a stub of an ended instance fails its calls). */
export function anyName(): string {
  return `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`;
}

/** The person's keys over `storage`, holding a session's `conversation` and `core`, the chain pinned into that storage. */
export async function keysFor(storage: DurableObjectStorage, person: TestPerson): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(decodeBase64url(frame.intent) as Uint8Array, decodeBase64url(frame.sealedKeys) as Uint8Array, async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

/** The package's view of those keys, newer heads from the person's own list. */
export function packageKeys(keys: SyloKeys, person: TestPerson): PackageKeys {
  return {
    account: keys.account,
    pinnedHead: () => keys.pinnedHead(),
    beginPackagePart: (part) => keys.beginPackagePart(part),
    outlineManifest: (manifest) => keys.outlineManifest(manifest),
    beginPackage: (opening) => keys.beginPackage(opening, async (from) => person.heads.slice(from)),
    packageFileList: (files) => keys.packageFileList(files),
    checkPackageFile: (file) => keys.checkPackageFile(file),
  };
}

/** Each part's length and SHA-256, as an export keeps them of the parts it sent: what a manifest is signed over. */
export async function partSums(parts: readonly Uint8Array[]): Promise<PackagePartSum[]> {
  return Promise.all(parts.map(async (part) => ({ size: part.length, hash: new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(part))) })));
}

/** The home device signing a manifest with its background key, as the computer's keeper does; `override` changes members after the fact. */
export function homeSigner(person: TestPerson, override: TapeMap = {}): ManifestSigner {
  return {
    sign: (draft) => {
      const members: TapeMap = {
        account: draft.account,
        bundle: draft.bundle,
        package: draft.package,
        purpose: draft.purpose,
        ...(draft.move === undefined ? {} : { move: draft.move }),
        seq: draft.seq,
        storage: draft.storage,
        parts: draft.parts.map((part, i) => ({ i, size: part.size, hash: part.hash })),
        at: draft.at,
        ...(draft.files === undefined ? {} : { files: { count: draft.files.count, size: draft.files.size, hash: draft.files.hash } }),
        ...override,
      };
      const signed = person.device.sign("home-manifest", members, "background");
      return Promise.resolve(signed.ok ? { ok: true, manifest: signed.signed } : signed);
    },
  };
}

/** The backend's package blobs, as a map. */
export class Blobs implements PackageSink, PackageSource {
  readonly held = new Map<string, Uint8Array>();

  put(id: string, bytes: Uint8Array): Promise<void> {
    this.held.set(id, bytes.slice());
    return Promise.resolve();
  }

  get(id: string): Promise<Uint8Array | undefined> {
    return Promise.resolve(this.held.get(id)?.slice());
  }
}

/** Makes the tables only some deployments or some first uses make: the home's record store and blobs, the cancel records, and the session log's. */
export function makeEveryTable(storage: DurableObjectStorage): void {
  new LocalRecords(storage, () => ({ ok: false, code: "invalid_object" }));
  new LocalBlobs(storage, new BlobPlaces(storage, undefined, undefined), () => ({ ok: false, code: "invalid_object" }));
  cancelRecords(storage);
  new CustomStore(storage);
  makeSessionLogTables(storage.sql);
}

/** The tables a package carries, by name. */
export function packagedTables(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .toArray()
    .map((row) => String(row.name))
    .filter((name) => !NOT_PACKAGED.test(name));
}

function bound(value: FixtureValue): SqlStorageValue {
  return value instanceof Uint8Array ? value.slice().buffer : value;
}

/** Puts the fixture's row into every table the storage has (with the columns it has; a table an older layout had, its retired row), and the fixture's KV entries. */
export function fill(storage: DurableObjectStorage): void {
  const rows = { ...retiredRows(), ...fixtureRows() };
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const table of packagedTables(storage)) {
      const row = rows[table];
      if (row === undefined) {
        throw new Error(`no fixture row for ${table}`);
      }
      const columns = new Set(
        storage.sql
          .exec(`PRAGMA table_info("${table}")`)
          .toArray()
          .map((column) => String(column.name)),
      );
      const names = Object.keys(row).filter((name) => columns.has(name));
      storage.sql.exec(
        `INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        ...names.map((name) => bound(row[name] ?? null)),
      );
    }
    for (const [key, value] of Object.entries(fixtureKv())) {
      storage.kv.put(key, value);
    }
  });
}

/** Everything a package carries of a storage, as text to compare: every row with each value's storage class, the AUTOINCREMENT marks, the KV. */
export function dump(storage: DurableObjectStorage): Record<string, readonly string[]> {
  const out: Record<string, string[]> = {};
  for (const table of packagedTables(storage)) {
    const columns = storage.sql
      .exec(`PRAGMA table_info("${table}")`)
      .toArray()
      .map((column) => `"${String(column.name)}"`);
    out[table] = [...storage.sql.exec(`SELECT ${columns.map((column) => `typeof(${column}), quote(${column})`).join(", ")} FROM "${table}"`).raw()]
      .map((row) => row.map(String).join("|"))
      .sort();
  }
  out.sqlite_sequence = storage.sql
    .exec("SELECT name, seq FROM sqlite_sequence")
    .toArray()
    .filter((row) => !NOT_PACKAGED.test(String(row.name)))
    .map((row) => `${String(row.name)}=${String(row.seq)}`)
    .sort();
  const writer = new ByteWriter();
  out.kv = [...storage.kv.list()]
    .filter(([key]) => !OWN_KEYS.includes(key))
    .map(([key, value]) => {
      writeKvValue(writer, value);
      return `${key}=${encodeBase64url(writer.take())}`;
    })
    .sort();
  return out;
}

/** A storage's layout, as a migration must leave it: SQLite's own index names and the columns' order aside. */
export function layoutOf(storage: DurableObjectStorage): Layout {
  const layout: Record<string, { columns: string[]; indexes: string[] }> = {};
  for (const table of packagedTables(storage)) {
    const columns = storage.sql
      .exec(`PRAGMA table_info("${table}")`)
      .toArray()
      .map(
        (column) =>
          `${String(column.name)} ${String(column.type)} notnull=${String(column.notnull)} default=${String(column.dflt_value)} pk=${String(column.pk)}`,
      )
      .sort();
    const indexes = storage.sql
      .exec(`PRAGMA index_list("${table}")`)
      .toArray()
      .map((index) => {
        const on = storage.sql
          .exec(`PRAGMA index_info("${String(index.name)}")`)
          .toArray()
          .map((column) => String(column.name))
          .join(",");
        const named = index.origin === "c" ? String(index.name) : String(index.origin);
        return `${named} unique=${String(index.unique)} on=${on}`;
      })
      .sort();
    layout[table] = { columns, indexes };
  }
  return layout;
}

/** The storage emptied of everything a package carries, then made again as a saved layout: what an object of that layout held. */
export function resetTo(storage: DurableObjectStorage, saved: SavedLayout): void {
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const table of packagedTables(storage)) {
      storage.sql.exec(`DELETE FROM "${table}"`);
    }
    for (const table of packagedTables(storage)) {
      storage.sql.exec(`DROP TABLE "${table}"`);
    }
    for (const [key] of [...storage.kv.list()]) {
      if (!OWN_KEYS.includes(key)) {
        storage.kv.delete(key);
      }
    }
    for (const table of saved.tables) {
      storage.sql.exec(table.sql);
      for (const index of table.indexes) {
        storage.sql.exec(index);
      }
    }
  });
}

/** The layout of a fresh object of the person's Sylo, every table made: what `STORAGE_VERSION` pins. */
export async function liveLayout(): Promise<Layout> {
  return runInDurableObject(anyStub(), (_instance, state) => {
    makeEveryTable(state.storage);
    return layoutOf(state.storage);
  });
}

/** The layout a saved one makes on an emptied storage. */
export async function savedLayout(saved: SavedLayout): Promise<Layout> {
  const stub = anyStub();
  const layout = await runInDurableObject(stub, (_instance, state) => {
    resetTo(state.storage, saved);
    return layoutOf(state.storage);
  });
  // Its instance held the tables it dropped: it goes, so nothing of it runs on.
  await restart(stub);
  return layout;
}

/**
 * Ends an object's instance, as a deploy does, so the next call starts it again on what its storage holds. The alarm it had is dropped, so it can't fire
 * in a later test; `keepAlarm` leaves it, as a deploy does, for a test that follows what the alarm does after a restart.
 */
export async function restart(stub: DurableObjectStub<Sylo>, { keepAlarm = false }: { keepAlarm?: boolean } = {}): Promise<void> {
  await runInDurableObject(stub, async (_instance, state) => {
    if (!keepAlarm) {
      await state.storage.deleteAlarm();
      // Written out before the abort drops what is not: a deletion still in the write cache is lost with it, and the alarm the object had kept comes back
      // in the next test, running a whole alarm of an object that test knows nothing of (a spy on a class's method hears it).
      await state.storage.sync();
    }
    state.abort("restart");
  }).catch(() => undefined);
}

/** Bytes as Latin-1 text, so a search for ASCII finds it wherever it sits. */
export function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) {
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  }
  return text;
}
