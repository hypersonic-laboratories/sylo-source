// A Sylo brought back to the cloud from a computer (the client protocol, rules 995 to 997), in workerd with a real crypto core: the object
// holds until a session brings `core`, clears what the relay kept, takes the newest package the backend lists that the core takes as the home's,
// or starts with nothing, waiting while a manifest can't be read, restarts, puts the home store's records and blobs back under intents naming
// their scopes, asking once for each scope a session doesn't name, deletes every package but the files still waiting, has the routines wait on
// deposits, and tells devices the package it took and what is still left or set aside, which it tries again on later sessions.
import { runInDurableObject } from "cloudflare:test";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { packageFileId, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { IntentRequestFrame } from "@sylo/protocol/client/frames";
import { type HomeBackProgressFrame, homeBackProgressFrameSchema } from "@sylo/protocol/client/home";
import { afterEach, describe, expect, it } from "vitest";
import { envelopeContext } from "../at-home/backend.ts";
import { keptBlobs } from "../at-home/blobs.ts";
import { CODE_TAIL_MS, CODE_WINDOW_KEY, HELD_IDS_KEY, SigninKeeper } from "../box/signin-keeper.ts";
import { activationSigner, exportPackage, importPackage, PACKAGE_SEQ_KEY, type PackageSource, packageBlobId, preparePackage } from "../package.ts";
import type { Sylo } from "../sylo.ts";
import type { SyloBackend } from "../sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "../sylo-keys.ts";
import type { TestPerson } from "../test-backend.ts";
import { anyStub, Blobs, dump, fill, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys, restart } from "../test-package.ts";
import {
  ASIDE_AGAIN_MS,
  BACK_ASK_MS,
  BACK_KEY,
  BACK_TOLD_MS,
  type BackAskedScope,
  type BackSides,
  CloudBack,
  cborItemLength,
  HOME_STORE_TABLES,
} from "./back.ts";
import { wipeAllButRelay } from "./wipe.ts";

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

/** An intent as the move back holds one: its id, its kind and the scopes it names. */
function liveIntent(idText: string, kind: LiveIntent["kind"], scopes: readonly string[]): LiveIntent {
  return { idText, kind, scopes: scopes.map((scope) => ({ scope, epoch: 1 })) } as unknown as LiveIntent;
}

/** A session intent, which names only `core` and `conversation` (crypto objects rule 68). */
const SESSION = liveIntent("session-1", "session", ["core", "conversation"]);
/** A device's sub-intent naming `files`, as it answers an `intent_request` (client protocol, rule 103). */
const FILES = liveIntent("sub-files", "sub", ["files"]);

type Answer<T> = { ok: true; body: T } | { ok: false; status: number; code: string };

/** An envelope's header read with no key, as the backend reads one (crypto objects rule 48). */
const headerOf = envelopeContext(SyloCrypto.instantiate(cryptoModule, { environment: "local" }));

/**
 * A backend as the move back reaches it: the account's package blobs, the records and blobs put back, and what was deleted. It answers nothing
 * under an intent it wasn't told of (backend API rule 27) and puts back only what the intent's scopes name (rule 172's `not_in_intent`).
 */
class FakeBackend {
  readonly blobs = new Blobs();
  /** Each scope blob's scope, by id, as the envelope's context names it. */
  readonly blobScopes = new Map<string, string>();
  readonly registered = new Set<string>();
  readonly putBack: { scope: string; kind: string; id: string; under: string }[] = [];
  readonly backBlobs = new Map<string, { bytes: Uint8Array; under: string }>();
  readonly deleted: string[] = [];
  out: boolean = false;
  // The backend's own refusal of the edge's key while its newest head still names the home (backend API rule 161, from 1.29).
  refusing: string | undefined;
  /** A proxy in front of the API: a put-back body over `bytes` is answered with `status` and no JSON, which the client reads as `unreadable`. */
  proxy: { bytes: number; status: number } | undefined;
  /** A record id whose put-back is never taken, as a proxy refuses it (502, no JSON); `down` refuses every put-back so. */
  poison: string | undefined;
  /** A refusal of every put-back of records as a whole, by the backend's own code, as one another try gets past never does. */
  refusesAll: { status: number; code: string } | undefined;
  /** Record ids the backend itself refuses in an answered batch, each with its code (rule 172). */
  readonly refuses = new Map<string, string>();
  /**
   * Record ids the backend holds as a move's deletion of this version, which the computer never saw: a put-back below it is refused
   * `version_conflict` naming it (rule 172, from 1.48; `unnamed`, as before), one at it or above is written as new, and the row is live then.
   */
  readonly moved = new Map<string, number>();
  unnamed: boolean = false;
  /** Record ids whose move's deletion moves on as soon as it is named, so no version sealed after the one named is above it. */
  readonly racing = new Set<string>();
  /** Each record's envelope as the backend last took it, by id. */
  readonly envelopes = new Map<string, Uint8Array>();
  /** Blob ids the backend refuses put back, each with its own code (rule 172, as `put_blob` answers). */
  readonly blobRefuses = new Map<string, string>();
  down: boolean = false;
  /** Blob ids the backend can't give now, with the code it answers (a rate limit, its own failure). */
  readonly failing = new Map<string, string>();
  /** Blob ids the backend refuses to give for good, with its own code (backend API rule 60). */
  readonly withheld = new Map<string, string>();
  /** Blob ids gone just after the backend listed them, as a delete between the list and the read leaves them. */
  readonly goneAfterList = new Set<string>();
  /** The put-back requests' body sizes, in order. */
  readonly bodies: number[] = [];

  #refusal(intent: LiveIntent): { ok: false; status: number; code: string } | undefined {
    if (this.refusing !== undefined) {
      return { ok: false, status: 409, code: this.refusing };
    }
    return this.registered.has(intent.idText) ? undefined : { ok: false, status: 403, code: "unknown_intent" };
  }

  listPackages(intent: LiveIntent, after: string | undefined) {
    const refused = this.out ? { ok: false as const, status: 0, code: "unreachable" } : this.#refusal(intent);
    if (refused !== undefined) {
      return Promise.resolve(refused);
    }
    const stored = [...this.blobs.held.keys()]
      .filter((id) => after === undefined || id > after)
      .sort()
      .map((id) => ({ id, size: 1, at: 1 }));
    for (const id of this.goneAfterList) {
      this.blobs.held.delete(id);
    }
    return Promise.resolve({ ok: true as const, body: { stored } });
  }

  async getBlob(intent: LiveIntent, id: string): Promise<Answer<Uint8Array>> {
    const refused = this.#refusal(intent);
    if (refused !== undefined) {
      return refused;
    }
    const failing = this.failing.get(id);
    if (failing !== undefined) {
      return { ok: false, status: failing === "rate_limited" ? 429 : 503, code: failing };
    }
    const withheld = this.withheld.get(id);
    if (withheld !== undefined) {
      return { ok: false, status: 403, code: withheld };
    }
    const bytes = await this.blobs.get(id);
    return bytes === undefined ? { ok: false, status: 404, code: "blob_not_found" } : { ok: true, body: bytes };
  }

  putBackRecords(intent: LiveIntent, body: Uint8Array) {
    const refused = this.#refusal(intent);
    const { records } = JSON.parse(new TextDecoder().decode(body)) as { records: { scope: string; kind: string; id: string; envelope: string }[] };
    this.bodies.push(body.length);
    if (this.proxy !== undefined && body.length > this.proxy.bytes) {
      return Promise.resolve({ ok: false as const, status: this.proxy.status, code: "unreadable" });
    }
    if (this.down || records.some((record) => record.id === this.poison)) {
      return Promise.resolve({ ok: false as const, status: 502, code: "unreadable" });
    }
    if (this.refusesAll !== undefined) {
      return Promise.resolve({ ok: false as const, ...this.refusesAll });
    }
    if (refused !== undefined || !records.every((record) => intent.scopes.some((pair) => pair.scope === record.scope))) {
      return Promise.resolve(refused ?? { ok: false as const, status: 403, code: "not_in_intent" });
    }
    const refusals = records.map((record) => {
      const code = this.refuses.get(record.id);
      return code === undefined ? this.#belowMove(record) : { code };
    });
    const refusedOnes = refusals.flatMap((refusal, index) => (refusal === undefined ? [] : [{ index, ...refusal }]));
    const taken = records.filter((_record, index) => refusals[index] === undefined);
    this.putBack.push(...taken.map(({ scope, kind, id }) => ({ scope, kind, id, under: intent.idText })));
    for (const record of taken) {
      this.moved.delete(record.id);
      this.envelopes.set(record.id, decodeBase64url(record.envelope) as Uint8Array);
    }
    // Read as the client reads the backend's answer: through the route's own schema, unreadable (with its 200) if it doesn't parse.
    const parsed = responseSchemas.post_back_records.safeParse({ taken: taken.length, refused: refusedOnes });
    return Promise.resolve(parsed.success ? { ok: true as const, body: parsed.data } : { ok: false as const, status: 200, code: "unreadable" });
  }

  /** Rule 172's step 2 for a record the backend holds as a move's deletion: a version below it is a conflict, named from 1.48. */
  #belowMove(record: { readonly id: string; readonly envelope: string }): { code: string; version?: number } | undefined {
    const deletion = this.moved.get(record.id);
    const header = deletion === undefined ? undefined : headerOf(decodeBase64url(record.envelope) as Uint8Array);
    if (deletion === undefined || (header?.ok === true && Number(header.ctx.version) >= deletion)) {
      return undefined;
    }
    if (this.racing.has(record.id)) {
      this.moved.set(record.id, deletion + 10);
    }
    return this.unnamed ? { code: "version_conflict" } : { code: "version_conflict", version: deletion };
  }

  putBackBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<Answer<{ id: string; scope: string; size: number; at: number }>> {
    const refused = this.#refusal(intent);
    const scope = this.blobScopes.get(id) ?? "core";
    if (refused !== undefined || !intent.scopes.some((pair) => pair.scope === scope)) {
      return Promise.resolve(refused ?? { ok: false, status: 403, code: "not_in_intent" });
    }
    if (this.proxy !== undefined && envelope.length > this.proxy.bytes) {
      return Promise.resolve({ ok: false, status: this.proxy.status, code: "unreadable" });
    }
    const code = this.blobRefuses.get(id);
    if (code !== undefined) {
      return Promise.resolve({ ok: false, status: 409, code });
    }
    this.backBlobs.set(id, { bytes: envelope.slice(), under: intent.idText });
    return Promise.resolve({ ok: true, body: { id, scope, size: envelope.length, at: 1 } });
  }

  deleteBlob(_intent: LiveIntent, id: string) {
    this.deleted.push(id);
    this.blobs.held.delete(id);
    return Promise.resolve({ ok: true as const, body: {} });
  }
}

interface Harness {
  readonly back: CloudBack;
  readonly backend: FakeBackend;
  readonly calls: {
    deposits: number;
    rekeys: number;
    reconnects: number;
    restarts: number;
    retells: number;
    frames: IntentRequestFrame[];
    /** The cloud's steps each time it told devices of them in the hold, as `progress` gave them then. */
    steps: (HomeBackProgressFrame | undefined)[];
  };
  /** The sub-intents devices sent, by scope. */
  readonly subs: Map<BackAskedScope, LiveIntent>;
  /** The harness's clock, which a test moves on. */
  readonly clock: { now: number };
  /** What the object logged, in order. */
  readonly logs: { event: string; fields: Record<string, unknown> }[];
}

function harness(
  storage: DurableObjectStorage,
  keys: SyloKeys,
  person: TestPerson,
  backend: FakeBackend,
  session: LiveIntent | "none" = SESSION,
  options: {
    /** Called when the import first reads the package: after it began, before the storage is replaced. */
    readonly whileImporting?: () => void;
    /** Whether the backend takes an intent's registration now. */
    readonly registers?: () => boolean;
    /** The record sealed again, in place of the keys' own. */
    readonly reseal?: BackSides["reseal"];
  } = {},
): Harness {
  const { whileImporting, registers = () => true } = options;
  const calls = {
    deposits: 0,
    rekeys: 0,
    reconnects: 0,
    restarts: 0,
    retells: 0,
    frames: [] as IntentRequestFrame[],
    steps: [] as (HomeBackProgressFrame | undefined)[],
  };
  const made: { back?: CloudBack } = {};
  const subs = new Map<BackAskedScope, LiveIntent>();
  const clock = { now: Date.now() };
  const logs: Harness["logs"] = [];
  const sides: BackSides = {
    storage,
    now: () => clock.now,
    log: (event, fields) => {
      logs.push({ event, fields: { ...fields } });
    },
    session: () => (session === "none" ? undefined : session),
    backend: () => backend as unknown as SyloBackend,
    intentFor: (scope) => subs.get(scope),
    register: (live) => {
      if (!registers()) {
        return Promise.resolve(false);
      }
      backend.registered.add(live.idText);
      return Promise.resolve(true);
    },
    broadcast: (frame) => {
      calls.frames.push(frame);
    },
    restart: () => {
      calls.restarts += 1;
    },
    checkManifest: (manifest) => {
      const checked = keys.checkHomeManifest({ manifest });
      if (!checked.ok) {
        return checked;
      }
      const outline = keys.outlineManifest(manifest);
      if (!outline.ok) {
        return outline;
      }
      return {
        ok: true,
        seq: checked.seq,
        at: outline.at,
        ...(outline.move === undefined ? {} : { move: encodeBase64url(outline.move) }),
        ...(outline.bundle === undefined ? {} : { bundle: encodeBase64url(outline.bundle) }),
      };
    },
    importPackage: (input) =>
      importPackage({
        storage,
        keys: packageKeys(keys, person),
        source:
          whileImporting === undefined
            ? (input.source as PackageSource)
            : {
                get: (id) => {
                  whileImporting();
                  return (input.source as PackageSource).get(id);
                },
              },
        manifest: input.manifest,
        expected: { purpose: "back" },
        keep: input.keep,
        files: input.files,
      }),
    checkPiece: (piece) => keys.checkPackageFile(piece).ok,
    needDeposits: () => {
      calls.deposits += 1;
    },
    rekey: () => {
      calls.rekeys += 1;
    },
    reconnect: () => {
      calls.reconnects += 1;
    },
    retell: () => {
      calls.retells += 1;
    },
    progressed: () => {
      calls.steps.push(made.back?.progress());
    },
    reseal: options.reseal ?? ((record, version) => keys.resealRecord({ ...record, version })),
  };
  made.back = new CloudBack(sides);
  return { back: made.back, backend, calls, subs, clock, logs };
}

/** What the computer's store held beside the fixture's rows: live records, and blobs it kept with their files. */
interface HomeStore {
  readonly records?: readonly { readonly scope: string; readonly kind: string; readonly id: string }[];
  readonly blobs?: readonly { readonly id: string; readonly scope: string }[];
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/** Writes `store` into a computer's storage: each record at version 3, each blob's row with its file's hash, its file in `files`. */
async function keepHome(storage: DurableObjectStorage, store: HomeStore, backend: FakeBackend, files: Map<string, Uint8Array>): Promise<void> {
  for (const record of store.records ?? []) {
    const envelope = new TextEncoder().encode(`a sealed ${record.id}`);
    storage.sql.exec(
      "INSERT INTO home_records (scope, kind, id, version, at, envelope) VALUES (?, ?, ?, 3, 1, ?)",
      record.scope,
      record.kind,
      record.id,
      envelope.buffer,
    );
  }
  for (const blob of store.blobs ?? []) {
    const bytes = new TextEncoder().encode(`a sealed blob ${blob.id}`);
    files.set(blob.id, bytes);
    backend.blobScopes.set(blob.id, blob.scope);
    storage.sql.exec(
      "INSERT INTO home_blobs (id, scope, size, digest, at) VALUES (?, ?, ?, ?, 1)",
      blob.id,
      blob.scope,
      bytes.length,
      (await sha256(bytes)).buffer,
    );
  }
}

/**
 * A filled storage at home, exported as the home device signs a backup or a move's package, its blobs in `backend`. With blobs kept, as the home's
 * agent makes it (the home spec, rule 45): the runtime prepares the parts and the file list, the agent uploads the files and signs the manifest.
 */
async function homePackage(
  person: TestPerson,
  backend: FakeBackend,
  purpose: "backup" | "move" = "backup",
  store: HomeStore = {},
  after = 0,
  /** The move statement's id, or a drop head's (the home spec, rule 67); random by default. */
  moveId?: Uint8Array,
) {
  return runInDurableObject(stub(), async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    makeEveryTable(state.storage);
    fill(state.storage);
    // The count of manifests the home signed before (none by default), so this one is newer by `seq` (crypto objects rule 283).
    state.storage.kv.put(PACKAGE_SEQ_KEY, after);
    const files = new Map<string, Uint8Array>();
    await keepHome(state.storage, store, backend, files);
    const move = purpose === "move" ? { move: moveId ?? crypto.getRandomValues(new Uint8Array(32)) } : {};
    if (files.size === 0) {
      const done = await exportPackage({
        storage: state.storage,
        keys: packageKeys(keys, person),
        signer: homeSigner(person),
        sink: backend.blobs,
        purpose,
        ...move,
        now: () => Date.now(),
      });
      if (!done.ok) {
        throw new Error(`the export was refused: ${done.code}`);
      }
      return { manifest: done.manifest, before: dump(state.storage) };
    }
    const prepared = await preparePackage({ storage: state.storage, keys: packageKeys(keys, person), sink: backend.blobs });
    if (!prepared.ok || prepared.list === undefined) {
      throw new Error("the package wasn't prepared with its file list");
    }
    for (const blob of prepared.blobs) {
      await backend.blobs.put(packageFileId(blob.hash), files.get(blob.id) as Uint8Array);
    }
    const { list } = prepared;
    const signed = await homeSigner(person).sign({
      account: person.account,
      bundle: prepared.bundle,
      package: prepared.package,
      purpose,
      ...move,
      seq: 1,
      storage: prepared.storage,
      parts: prepared.parts,
      at: Date.now(),
      files: { count: list.count, size: list.size, hash: list.hash },
    });
    if (!signed.ok) {
      throw new Error(`not signed: ${signed.code}`);
    }
    await backend.blobs.put(packageBlobId(prepared.package, "m"), signed.manifest);
    return { manifest: signed.manifest, before: dump(state.storage) };
  });
}

/** What the relay left in the object as a cloud Sylo starts again on a head without the home. */
/** The cloud Sylo's own package of a move to a computer, signed by its activation, which the backend holds until the computer's cleanup deletes it. */
async function cloudPackage(person: TestPerson, backend: FakeBackend): Promise<void> {
  await runInDurableObject(stub(), async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    const done = await exportPackage({
      storage: state.storage,
      keys: packageKeys(keys, person),
      signer: activationSigner(keys),
      sink: backend.blobs,
      purpose: "move",
      move: crypto.getRandomValues(new Uint8Array(32)),
      now: () => Date.now(),
    });
    if (!done.ok) {
      throw new Error(`the export was refused: ${done.code}`);
    }
  });
}

/** What a relay kept of the cloud's Sylo after a move in that made no tail: one row of its own, to tell it from an import's. */
function keptCopy(storage: DurableObjectStorage): void {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS kept_rows (id TEXT PRIMARY KEY)");
  storage.sql.exec("INSERT INTO kept_rows (id) VALUES ('kept-1')");
}

function relayLeftovers(storage: DurableObjectStorage): void {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS relay_mailbox (id TEXT PRIMARY KEY, item BLOB)");
  storage.sql.exec("CREATE TABLE IF NOT EXISTS relay_tail (part INTEGER NOT NULL, piece INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (part, piece))");
  storage.sql.exec("INSERT INTO relay_mailbox (id, item) VALUES ('m-1', x'01')");
  for (const table of ["relay_call_endings", "relay_call_envelopes", "relay_call_stops"]) {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY)`);
    storage.sql.exec(`INSERT INTO ${table} (id) VALUES ('call-1')`);
  }
  storage.kv.put("relay.binding", { device: "d" });
  storage.kv.put("relay.packages", {});
  storage.kv.put("account.day", { spent: 7 });
  storage.kv.put("sparks.week", { left: 12 });
}

function tables(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .toArray()
    .map((row) => row.name);
}

/** A cloud Sylo's export of its storage, as a move to a computer makes one: refused while a home's store keeps blobs (`exportPackage`). */
async function exported(storage: DurableObjectStorage, keys: SyloKeys, person: TestPerson): Promise<{ ok: boolean; code?: string }> {
  const done = await exportPackage({
    storage,
    keys: packageKeys(keys, person),
    signer: homeSigner(person),
    sink: new Blobs(),
    purpose: "backup",
    now: () => Date.now(),
  });
  return done.ok ? { ok: true } : { ok: false, code: done.code };
}

/** The voice clone a relay names for the account's purge, as its wipe leaves it (./wipe.ts). */
function namesClone({ sql }: DurableObjectStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS call_voice_gone (clone_id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  sql.exec("INSERT INTO call_voice_gone (clone_id, at) VALUES ('clone-1', 1)");
}

const clonesToDelete = (storage: DurableObjectStorage): unknown[] =>
  tables(storage).includes("call_voice_gone")
    ? storage.sql
        .exec("SELECT clone_id FROM call_voice_gone")
        .toArray()
        .map((row) => row.clone_id)
    : [];

describe("a Sylo back in the cloud", () => {
  it("holds until a session brings core, clears the relay's tables and keys, and keeps its ledger and Sparks", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      relayLeftovers(state.storage);
      CloudBack.left(state.storage.kv, { from: "device", whole: false, at: Date.now() });
      const waiting = harness(state.storage, keys, person, backend, "none");
      expect(waiting.back.holding()).toBe(true);
      await waiting.back.step();
      // The relay's mailbox, tail and records are gone at once; the ledger and the Sparks stay; nothing more without keys.
      expect(tables(state.storage)).not.toContain("relay_mailbox");
      expect(tables(state.storage)).not.toContain("relay_tail");
      for (const table of ["relay_call_endings", "relay_call_envelopes", "relay_call_stops"]) {
        expect(tables(state.storage), table).not.toContain(table);
      }
      expect([...state.storage.kv.list({ prefix: "relay." })]).toEqual([]);
      expect(state.storage.kv.get("account.day")).toEqual({ spent: 7 });
      expect(waiting.calls.rekeys).toBe(1);
      expect(waiting.back.holding()).toBe(true);
      expect(waiting.back.notice("counted")).toBeUndefined();
    });
  });

  it("restores the newest complete package the core takes as the home's, restarts, puts its records back and deletes every package", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    // Two packages of the same count, as two objects' exports number them: whichever is taken holds the same records.
    const store = {
      records: [
        { scope: "core", kind: "memory", id: "r1" },
        { scope: "conversation", kind: "message", id: "m1" },
      ],
    };
    await homePackage(person, backend, "backup", store);
    await homePackage(person, backend, "move", store);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      relayLeftovers(state.storage);
      namesClone(state.storage);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back, calls } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.record()?.stage).toBe("imported");
      // Nothing of the instance outlives the storage the import replaced: the object starts again at once.
      expect(calls.restarts).toBe(1);
      // The ledger and the Sparks the relay kept are the account's, kept over the import.
      expect(state.storage.kv.get("sparks.week")).toEqual({ left: 12 });
      // The clone the relay named for a purge is the voice's own again: the package's rows are the only ones that say what to delete at the line's provider.
      expect(clonesToDelete(state.storage)).not.toContain("clone-1");
      // The session's scopes go back under the session; the fixture's record of a scope no intent names doesn't hold the Sylo.
      await back.step();
      expect(back.holding()).toBe(false);
      expect(backend.putBack).toEqual([
        { scope: "conversation", kind: "message", id: "m1", under: SESSION.idText },
        { scope: "core", kind: "memory", id: "r1", under: SESSION.idText },
      ]);
      expect(backend.blobs.held.size).toBe(0);
      expect(backend.deleted.length).toBeGreaterThan(0);
      expect([calls.deposits, calls.reconnects, calls.rekeys, calls.frames.length]).toEqual([1, 1, 0, 0]);
      for (const table of [...HOME_STORE_TABLES, "back_records", "back_blobs", "back_files"]) {
        expect(tables(state.storage), table).not.toContain(table);
      }
      const notice = back.notice("counted");
      expect(notice?.type).toBe("home_back");
      expect(typeof notice?.from).toBe("number");
      // The package it took, by its id, and nothing left or set aside: the computer that left may now delete its copy.
      expect(notice).toMatchObject({ package: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), left: 0, aside: 0 });
      expect(back.record()?.package).toBe(notice?.package);
      expect(back.unsettled()).toBe(false);
    });
  });

  it("puts back a scope a session doesn't name under the sub-intent it asks for once, never with rekey, and holds only until it comes", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", {
      records: [
        { scope: "core", kind: "memory", id: "r1" },
        { scope: "files", kind: "file", id: "f1" },
        // Neither is put back nor holds the Sylo: a home holds no vault, and a routine's scope is named only by its routine's intents.
        { scope: "vault", kind: "login", id: "v1" },
        { scope: "routine:AAAAAAAAAAAAAAAAAAAAAA", kind: "state", id: "s1" },
      ],
      blobs: [
        { id: "file-piece-1", scope: "files" },
        { id: "call-part-1", scope: "conversation" },
      ],
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back, calls, subs, clock } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.record()?.stage).toBe("imported");
      // The import wrote the blob of the session's scope; the one of `files` waits, its package file kept.
      expect([...backend.backBlobs.keys()]).toEqual(["call-part-1"]);
      // At the import's restart the computer's store goes: nothing of it keeps an export from being made.
      back.heal();
      for (const table of HOME_STORE_TABLES) {
        expect(tables(state.storage), table).not.toContain(table);
      }
      expect(keptBlobs(state.storage)).toEqual([]);
      await back.step();
      expect(backend.putBack.map((record) => record.id)).toEqual(["r1"]);
      expect(back.holding()).toBe(true);
      // One ask for `files`, to every connection and in the sync; no rekey, which brings only a session.
      expect(calls.frames.map((frame) => [frame.scope, frame.state, frame.reason])).toEqual([["files", "open", "use"]]);
      expect(back.syncFrames(Number.POSITIVE_INFINITY)).toEqual([calls.frames[0]]);
      clock.now += BACK_ASK_MS / 2;
      await back.step();
      await back.step();
      expect([calls.frames.length, calls.rekeys, back.holding()]).toEqual([1, 0, true]);
      // A device answers with a sub-intent naming `files`: the record and the blob go back under it, the ask closes, and the hold ends.
      subs.set("files", FILES);
      await back.step();
      expect(backend.putBack.slice(1)).toEqual([{ scope: "files", kind: "file", id: "f1", under: FILES.idText }]);
      expect(backend.backBlobs.get("file-piece-1")?.under).toBe(FILES.idText);
      expect(calls.frames.map((frame) => [frame.scope, frame.state])).toEqual([
        ["files", "open"],
        ["files", "closed"],
      ]);
      expect(back.syncFrames(Number.POSITIVE_INFINITY)).toEqual([]);
      expect([back.holding(), back.pending(), calls.rekeys, calls.reconnects]).toEqual([false, false, 0, 1]);
      expect(backend.putBack.some((record) => record.scope === "vault" || record.scope.startsWith("routine:"))).toBe(false);
      expect(backend.blobs.held.size).toBe(0);
    });
  });

  it("lets go at once when a device declines its ask, closes the ask for every device, and puts the scope back when an intent naming it comes", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", {
      records: [{ scope: "files", kind: "file", id: "f1" }],
      blobs: [{ id: "file-piece-1", scope: "files" }],
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back, calls, subs } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      const [ask] = calls.frames;
      expect([back.holding(), ask?.scope, ask?.state]).toEqual([true, "files", "open"]);
      // Another request's id is none of the hold's: nothing changes.
      expect(back.declined("someone-elses")).toBe(false);
      expect([back.holding(), calls.frames.length]).toEqual([true, 1]);
      expect(back.declined(ask?.requestId ?? "")).toBe(true);
      expect(calls.frames.map((frame) => [frame.requestId, frame.scope, frame.state])).toEqual([
        [ask?.requestId, "files", "open"],
        [ask?.requestId, "files", "closed"],
      ]);
      expect(back.syncFrames(Number.POSITIVE_INFINITY)).toEqual([]);
      expect(back.progress()).not.toHaveProperty("asked");
      // The next step, well within the minute, ends the hold: what is left of `files` stays with its file, asked for no more.
      await back.step();
      expect([back.holding(), back.pending(), back.record()?.stage, calls.frames.length, calls.reconnects]).toEqual([false, true, "done", 2, 1]);
      expect([...backend.blobs.held.keys()].every((id) => id.startsWith("pkf-"))).toBe(true);
      subs.set("files", FILES);
      await back.step();
      expect(backend.putBack).toEqual([{ scope: "files", kind: "file", id: "f1", under: FILES.idText }]);
      expect([backend.blobs.held.size, back.pending()]).toEqual([0, false]);
    });
  });

  it("lets go a minute after asking with no answer, keeps what is left and its file, and puts them back when an intent naming the scope comes", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", {
      records: [{ scope: "files", kind: "file", id: "f1" }],
      blobs: [{ id: "file-piece-1", scope: "files" }],
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back, calls, subs, clock } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      expect(back.holding()).toBe(true);
      clock.now += BACK_ASK_MS;
      await back.step();
      expect([back.holding(), back.pending(), calls.frames.length, calls.rekeys]).toEqual([false, true, 2, 0]);
      expect(calls.frames.at(-1)?.state).toBe("closed");
      // Every package blob went but the file of the blob still waiting.
      const kept = [...backend.blobs.held.keys()];
      expect(kept).toHaveLength(1);
      expect(kept[0]?.startsWith("pkf-")).toBe(true);
      // What is left is the move back's own, not a home's store: a move to a computer is made from it.
      expect(await exported(state.storage, keys, person)).toEqual({ ok: true });
      // A session with no intent naming `files` puts nothing back and asks nothing: the hold is over.
      await back.step();
      expect([backend.putBack.length, calls.frames.length, back.pending()]).toEqual([0, 2, true]);
      // The person opens their Files: the sub-intent that comes puts the record and the blob back, and the kept file goes.
      subs.set("files", FILES);
      await back.step();
      expect(backend.putBack).toEqual([{ scope: "files", kind: "file", id: "f1", under: FILES.idText }]);
      expect(backend.backBlobs.get("file-piece-1")?.under).toBe(FILES.idText);
      expect([backend.blobs.held.size, back.pending()]).toEqual([0, false]);
      for (const table of ["back_records", "back_blobs"]) {
        expect(tables(state.storage), table).not.toContain(table);
      }
    });
  });

  it("heals a Sylo an earlier version left holding the computer's store after the hold, so it moves to a computer again", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      // As the earlier version left it: the hold over, a `files` record never put back, a blob its import couldn't write and whose file is gone.
      const left = { records: [{ scope: "files", kind: "file", id: "f1" }], blobs: [{ id: "file-piece-1", scope: "files" }] };
      await keepHome(state.storage, left, backend, new Map());
      const { back, subs } = harness(state.storage, keys, person, backend);
      // Only a move back's: with no record of one, a store is left as it is.
      back.heal();
      expect(tables(state.storage)).toContain("home_blobs");
      state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "done", cleared: true, made: 1, told: Date.now() });
      expect(await exported(state.storage, keys, person)).toEqual({ ok: false, code: "refused" });
      back.heal();
      for (const table of HOME_STORE_TABLES) {
        expect(tables(state.storage), table).not.toContain(table);
      }
      expect(await exported(state.storage, keys, person)).toEqual({ ok: true });
      expect(back.pending()).toBe(true);
      // Its record goes back once an intent naming `files` comes, even with the move back's record gone after its seven days.
      state.storage.kv.delete(BACK_KEY);
      subs.set("files", FILES);
      await back.step();
      expect(backend.putBack).toEqual([{ scope: "files", kind: "file", id: "f1", under: FILES.idText }]);
      expect(back.pending()).toBe(false);
    });
  });

  it("asks the backend nothing under a session it hasn't registered", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      let registers = false;
      const { back } = harness(state.storage, keys, person, backend, SESSION, { registers: () => registers });
      await back.step();
      await back.step();
      expect(back.record()?.stage).toBe("waiting");
      expect(backend.registered.size).toBe(0);
      registers = true;
      await back.step();
      expect(back.record()?.stage).toBe("imported");
    });
  });

  // The ids of code-shaped messages judged while the Sylo was held back (`HELD_IDS_KEY`, G18): the package brings the computer's window, which cannot know them.
  it("keeps the ids judged a code while held back over the import, one noted before it and one noted while it is in flight (G18)", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const at = Date.now();
      const keeper = new SigninKeeper({
        kv: {
          get: (key) => state.storage.kv.get(key),
          put: (key, value) => state.storage.kv.put(key, value),
          delete: (key) => void state.storage.kv.delete(key),
        },
        keys: () => undefined,
      });
      keeper.judgeHeld("m-6", at);
      let noted = 0;
      const { back } = harness(state.storage, keys, person, backend, SESSION, {
        whileImporting: () => {
          if (noted === 0) {
            noted += 1;
            keeper.judgeHeld("m-7", at + 1);
          }
        },
      });
      await back.step();
      expect(back.record()?.stage).toBe("imported");
      expect(noted).toBe(1);
      // the package's window (shut) is the Sylo's now; the ids noted while held back are still judged a code, and no other message is
      state.storage.kv.put(CODE_WINDOW_KEY, { until: 0, ids: [] });
      const later = at + 10 * CODE_TAIL_MS;
      expect(keeper.judge("m-6", later)).toBe(true);
      expect(keeper.judge("m-7", later)).toBe(true);
      expect(keeper.judge("m-8", later)).toBe(false);
      expect((state.storage.kv.get(HELD_IDS_KEY) as { ids: [string, number][] }).ids.map(([id]) => id)).toEqual(["m-6", "m-7"]);
    });
  });

  it("with no package starts with nothing, and says so", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      namesClone(state.storage);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back, calls } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      expect(back.holding()).toBe(false);
      // No voice came back with it, so the clone the relay named goes at the line's provider, at the voice's next alarm.
      expect(clonesToDelete(state.storage)).toEqual(["clone-1"]);
      expect(calls.deposits).toBe(1);
      const notice = back.notice("counted");
      expect(notice).toEqual({ type: "home_back", at: notice?.at, left: 0, aside: 0 });
      expect(notice).not.toHaveProperty("from");
      expect(notice).not.toHaveProperty("package");
      // Its steps say it took nothing: the computer that left keeps its copy, and its page says why.
      expect(back.progress()).toMatchObject({ type: "home_back_progress", stage: "done", taken: "none", left: 0, aside: 0 });
    });
  });

  // A move in whose cloud made no tail left the relay holding its copy (the home spec, rule 52): newer than any package made before it, and the
  // cloud's own first package, still at the backend while the computer's cleanup hasn't finished, is no package of the home's.
  it("keeps the copy a move in kept over a package made before it and the cloud's own package, and says it is back as it was then", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "backup", { records: [{ scope: "core", kind: "memory", id: "r1" }] });
    await cloudPackage(person, backend);
    const packages = backend.blobs.held.size;
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      relayLeftovers(state.storage);
      keptCopy(state.storage);
      const kept = Date.now() + 60_000;
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now(), kept });
      const { back, calls, logs } = harness(state.storage, keys, person, backend);
      expect(packages).toBeGreaterThan(0);
      await back.step();
      await back.step();
      expect(back.holding()).toBe(false);
      expect(calls.restarts).toBe(0);
      expect(state.storage.sql.exec("SELECT id FROM kept_rows").toArray()).toEqual([{ id: "kept-1" }]);
      expect(backend.putBack).toEqual([]);
      expect(calls.deposits).toBe(1);
      const steps = logs.filter((each) => each.event === "home.back").map((each) => each.fields);
      expect(steps).toEqual(
        expect.arrayContaining([
          { step: "older_than_kept", packages: 1 },
          { step: "kept", packages: 1 },
        ]),
      );
      expect(back.notice("counted")).toEqual({ type: "home_back", from: kept, at: back.record()?.told, left: 0, aside: 0 });
      // An earlier copy than the computer's own leave, so a computer that left keeps its copy, and its page says why.
      expect(back.progress()).toMatchObject({ type: "home_back_progress", stage: "done", taken: "other", left: 0, aside: 0 });
    });
  });

  it("imports a package made after the copy a move in kept, over it", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", { records: [{ scope: "core", kind: "memory", id: "r1" }] });
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      relayLeftovers(state.storage);
      keptCopy(state.storage);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now(), kept: Date.now() - 60_000 });
      const { back, calls } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(calls.restarts).toBe(1);
      expect(back.record()).toMatchObject({ stage: "imported", package: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) });
      expect(tables(state.storage)).not.toContain("kept_rows");
    });
  });

  it("waits while the move's manifest can't be read for a moment, and never takes an older package or nothing in its place", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    const move = await homePackage(person, backend, "move", {}, 1);
    const manifests = [...backend.blobs.held.entries()].filter(([id]) => id.endsWith("-m"));
    const moveId = manifests.find(([, bytes]) => bytes.length === move.manifest.length && bytes.every((byte, at) => byte === move.manifest[at]))?.[0];
    expect(manifests).toHaveLength(2);
    expect(moveId).toBeDefined();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now(), move: String(moveId).slice(4, 26) });
      const { back, calls, logs } = harness(state.storage, keys, person, backend);
      for (const code of ["rate_limited", "unavailable", "unreachable", "unknown_intent", "intent_refused", "read_budget_exhausted"]) {
        backend.failing.set(String(moveId), code);
        await back.step();
        await back.step();
        expect(back.record(), code).toMatchObject({ stage: "waiting" });
        expect(back.record()?.made, code).toBeUndefined();
        expect([calls.restarts, backend.deleted.length], code).toEqual([0, 0]);
        expect(logs.at(-1)?.fields, code).toEqual({ step: "manifest_unread", code });
      }
      expect(back.notice("counted")).toBeUndefined();
      backend.failing.clear();
      await back.step();
      expect(back.record()).toMatchObject({ stage: "imported", package: String(moveId).slice(4, 26) });
      // The move's own package, whole: an older desktop, which deletes its copy on any word, may hear it now.
      await back.step();
      expect(back.notice("uncounted")).toMatchObject({ package: String(moveId).slice(4, 26), left: 0, aside: 0 });
    });
  });

  it.each(["not_in_intent", "epoch_not_granted"])(
    "passes over a manifest refused for good (%s) for the one before, and tells an older desktop nothing",
    async (code) => {
      const person = homePerson();
      const backend = new FakeBackend();
      await homePackage(person, backend);
      const move = await homePackage(person, backend, "move", {}, 1);
      const moveId = [...backend.blobs.held.entries()].find(
        ([id, bytes]) => id.endsWith("-m") && bytes.length === move.manifest.length && bytes.every((byte, at) => byte === move.manifest[at]),
      )?.[0];
      expect(moveId).toBeDefined();
      await runInDurableObject(stub(), async (_instance, state) => {
        const keys = await keysFor(state.storage, person);
        CloudBack.left(state.storage.kv, { whole: false, at: Date.now(), move: String(moveId).slice(4, 26) });
        const { back, logs } = harness(state.storage, keys, person, backend);
        backend.failing.set(String(moveId), code);
        await back.step();
        expect(back.record()?.stage, code).toBe("imported");
        expect(back.record()?.package, code).not.toBe(String(moveId).slice(4, 26));
        expect(
          logs.map((each) => each.fields),
          code,
        ).toContainEqual({ step: "manifest_passed", code });
        await back.step();
        expect(back.notice("counted"), code).toMatchObject({ left: 0, aside: 0 });
        expect(back.notice("uncounted"), code).toBeUndefined();
        // An older package: whole, but not the move's own, and its steps say so.
        expect(back.progress(), code).toMatchObject({ stage: "done", taken: "other", left: 0, aside: 0 });
      });
    },
  );

  it("passes over a manifest the backend no longer holds, and then tells no package the computer could take for its own", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move");
    const [manifest] = [...backend.blobs.held.keys()].filter((id) => id.endsWith("-m"));
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back } = harness(state.storage, keys, person, backend);
      // Listed, then gone before it was read: `blob_not_found` is the backend's word that it is no more.
      backend.goneAfterList.add(String(manifest));
      await back.step();
      await back.step();
      expect(back.holding()).toBe(false);
      expect(back.notice("counted")).toMatchObject({ left: 0, aside: 0 });
      expect(back.notice("counted")).not.toHaveProperty("package");
    });
  });

  it("passes over a package it can't take for the one before, and waits while the backend can't be read", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    const broken = await homePackage(person, backend, "move");
    // The newest package's first part is gone: `truncated`, and the backup before it is taken.
    const pkg = [...backend.blobs.held.keys()].find((id) => id.endsWith("-m") && backend.blobs.held.get(id)?.length === broken.manifest.length);
    expect(pkg).toBeDefined();
    backend.blobs.held.delete(String(pkg).replace(/-m$/, "-0"));
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back } = harness(state.storage, keys, person, backend);
      backend.out = true;
      await back.step();
      await back.step();
      expect(back.record()?.stage).toBe("waiting");
      backend.out = false;
      await back.step();
      expect(back.record()?.stage).toBe("imported");
      expect(back.record()?.made).toBeTypeOf("number");
    });
  });

  it("waits while the backend still names the home, as when the object pinned the head that drops it before the backend stored it", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back } = harness(state.storage, keys, person, backend);
      backend.refusing = "home_account";
      await back.step();
      await back.step();
      expect(back.record()?.stage).toBe("waiting");
      expect([backend.deleted, backend.putBack]).toEqual([[], []]);
      expect(back.holding()).toBe(true);
      // The backend stored the head: the edge's key reads the packages again, and the newest is taken.
      backend.refusing = undefined;
      await back.step();
      expect(back.record()?.stage).toBe("imported");
    });
  });

  it("tells its steps in the hold: importing, retrying while the backend can't be read, putting back with its counts and asks, done", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    const move = await homePackage(person, backend, "move", {
      records: [
        { scope: "core", kind: "memory", id: "r1" },
        { scope: "files", kind: "file", id: "f1" },
      ],
      blobs: [{ id: "file-piece-1", scope: "files" }],
    });
    const moveId = [...backend.blobs.held.entries()].find(
      ([id, bytes]) => id.endsWith("-m") && bytes.length === move.manifest.length && bytes.every((byte, at) => byte === move.manifest[at]),
    )?.[0];
    expect(moveId).toBeDefined();
    const own = String(moveId).slice(4, 26);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      const at = Date.now() - 1000;
      CloudBack.left(state.storage.kv, { whole: false, at, move: own });
      const { back, calls, subs, clock, logs } = harness(state.storage, keys, person, backend);
      expect(back.progress()).toEqual({ type: "home_back_progress", stage: "importing", at });
      // The move's manifest can't be read for a moment: it says it tries again, once, and stops saying so once it imports.
      backend.failing.set(String(moveId), "unavailable");
      await back.step();
      await back.step();
      expect(back.progress()).toEqual({ type: "home_back_progress", stage: "importing", at, retrying: true });
      expect(calls.steps).toEqual([{ type: "home_back_progress", stage: "importing", at, retrying: true }]);
      backend.failing.clear();
      await back.step();
      back.heal();
      // The core record and the files record and blob are the computer's, left to put back.
      expect(back.progress()).toEqual({ type: "home_back_progress", stage: "putting_back", at, taken: "move", left: 3, aside: 0 });
      // The session's scope goes back; `files` waits for a device, which is asked, and the steps say so.
      await back.step();
      expect(back.progress()).toEqual({ type: "home_back_progress", stage: "putting_back", at, taken: "move", left: 2, aside: 0, asked: ["files"] });
      expect(calls.steps.at(-1)).toEqual(back.progress());
      clock.now += BACK_ASK_MS / 2;
      subs.set("files", FILES);
      await back.step();
      expect(back.holding()).toBe(false);
      expect(back.progress()).toEqual({ type: "home_back_progress", stage: "done", at, taken: "move", left: 0, aside: 0 });
      // Each new step is logged once, content-free: its stage, which package, how many scopes asked, whether it tries again.
      expect(logs.filter((each) => each.fields.step === "steps").map((each) => each.fields)).toEqual([
        { step: "steps", stage: "importing", asked: 0, retrying: 1 },
        { step: "steps", stage: "putting_back", taken: "move", asked: 0, retrying: 0 },
        { step: "steps", stage: "putting_back", taken: "move", asked: 1, retrying: 0 },
        { step: "steps", stage: "putting_back", taken: "move", asked: 0, retrying: 0 },
      ]);
      // Each telling was a change, and each frame is one a device reads: stages, counts and scope names, nothing of the person's.
      const told = calls.steps.map((frame) => JSON.stringify(frame));
      expect(new Set(told).size).toBe(told.length);
      for (const frame of [...calls.steps, back.progress()]) {
        expect(homeBackProgressFrameSchema.safeParse(frame).success, JSON.stringify(frame)).toBe(true);
        for (const word of ["r1", "f1", "file-piece-1", "memory", "sealed"]) {
          expect(JSON.stringify(frame)).not.toContain(word);
        }
      }
    });
  });

  it("tells its counts while it puts back at most once a second, and at once a new stage or ask", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      // Three batches of a hundred records, put back with the clock standing still.
      await stuckObject(state.storage, backend, { records: 250, size: 64 });
      const { back, calls } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.holding()).toBe(false);
      expect(backend.putBack).toHaveLength(250);
      expect(calls.steps.map((frame) => frame?.left)).toEqual([150]);
    });
  });

  // The home head deleted every deposit with it (backend API rule 163), though the computer took nothing: a routine left waiting on none
  // would miss its next run before it asked.
  it("keeps a copy that stayed whole, imports nothing, tells devices nothing, and has every routine wait on a device's deposit", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend);
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      fill(state.storage);
      const before = dump(state.storage);
      CloudBack.left(state.storage.kv, { whole: true, at: Date.now() });
      const { back, calls } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      expect(back.holding()).toBe(false);
      expect(calls.deposits).toBe(1);
      expect(backend.blobs.held.size).toBeGreaterThan(0);
      const after = dump(state.storage);
      for (const table of Object.keys(before).filter((name) => name !== "kv")) {
        expect(after[table], table).toEqual(before[table]);
      }
      expect(state.storage.kv.get(BACK_KEY)).toMatchObject({ stage: "done", whole: true });
      expect(back.notice("counted")).toBeUndefined();
      expect(back.progress()).toBeUndefined();
    });
  });
});

/**
 * An object as a move back left it after its import's restart, holding for the put-back: its record `imported`, the records left of
 * `conversation` (each `size` bytes of envelope), and the blobs left with their package files at the backend.
 */
async function stuckObject(
  storage: DurableObjectStorage,
  backend: FakeBackend,
  input: { readonly records: number; readonly size: number; readonly blobs?: readonly { readonly id: string; readonly size: number }[] },
): Promise<void> {
  storage.sql.exec(
    "CREATE TABLE back_records (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, PRIMARY KEY (scope, kind, id))",
  );
  storage.sql.exec("CREATE TABLE back_blobs (id TEXT PRIMARY KEY, scope TEXT NOT NULL, size INTEGER NOT NULL, digest BLOB NOT NULL)");
  for (let index = 0; index < input.records; index += 1) {
    const envelope = new Uint8Array(input.size).fill(index % 251);
    storage.sql.exec(
      "INSERT INTO back_records (scope, kind, id, envelope) VALUES ('conversation', 'message', ?, ?)",
      `m${String(index).padStart(5, "0")}`,
      envelope.buffer,
    );
  }
  for (const blob of input.blobs ?? []) {
    const bytes = new Uint8Array(blob.size).fill(7);
    const digest = await sha256(bytes);
    backend.blobScopes.set(blob.id, "conversation");
    await backend.blobs.put(packageFileId(digest), bytes);
    storage.sql.exec("INSERT INTO back_blobs (id, scope, size, digest) VALUES (?, 'conversation', ?, ?)", blob.id, bytes.length, digest.buffer);
  }
  storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "imported", cleared: true, made: 1, package: STUCK_PACKAGE });
}

/** The package a stuck object took, as its back record names it. */
const STUCK_PACKAGE = "BQUFBQUFBQUFBQUFBQUFBQ";

function count(storage: DurableObjectStorage, table: string): number {
  return Number(storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
}

describe("a move back whose put-back a proxy refuses", () => {
  // As on staging: 4 MiB batches of envelopes were about 5.6 MB of JSON, refused by something in front of the API with no JSON, every try.
  it.each([
    { bytes: 2_000_000, status: 413 },
    { bytes: 400_000, status: 502 },
  ])("resumes the held object as it is, in smaller and split batches, and puts every record back (proxy limit $bytes, $status)", async (proxy) => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.proxy = proxy;
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 150, size: 48 * 1024 });
      const { back } = harness(state.storage, keys, person, backend);
      expect(back.holding()).toBe(true);
      await back.step();
      expect([back.holding(), back.pending()]).toEqual([false, false]);
      expect(new Set(backend.putBack.map((record) => record.id)).size).toBe(150);
      expect(backend.bodies[0]).toBeLessThan(1_100_000);
      expect(tables(state.storage)).not.toContain("back_records_aside");
      expect(back.record()?.stage).toBe("done");
    });
  });

  it("keeps every row while each put-back is refused with no answer, and takes none out but on an answer", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.down = true;
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 30, size: 1024 });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      // An outage, not a request too large: a lone record and then another refused, nothing set aside, the hold kept, and a few requests a try.
      expect([count(state.storage, "back_records"), back.holding(), backend.putBack.length]).toEqual([30, true, 0]);
      expect(tables(state.storage)).not.toContain("back_records_aside");
      expect(backend.bodies.length).toBeLessThan(20);
      backend.down = false;
      await back.step();
      expect([backend.putBack.length, back.holding(), back.pending()]).toEqual([30, false, false]);
    });
  });

  it("sets aside a record never taken alone, keeps it, puts the rest back, and the move back reaches done", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    // The first record of all, so it is refused before anything was answered.
    backend.poison = "m00000";
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 120, size: 256 });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      // Done, and what was set aside still pending: devices are told so, and the computer that left keeps its copy.
      expect([back.holding(), back.pending(), back.record()?.stage]).toEqual([false, true, "done"]);
      expect(back.notice("counted")).toMatchObject({ type: "home_back", package: STUCK_PACKAGE, left: 0, aside: 1 });
      expect(back.progress()).toMatchObject({ stage: "done", left: 0, aside: 1 });
      expect(back.unsettled()).toBe(true);
      expect(backend.putBack.map((record) => record.id)).toHaveLength(119);
      expect(backend.putBack.some((record) => record.id === "m00000")).toBe(false);
      const kept = state.storage.sql
        .exec<{ scope: string; kind: string; id: string; envelope: ArrayBuffer; code: string }>(
          "SELECT scope, kind, id, envelope, code FROM back_records_aside",
        )
        .toArray();
      expect(kept.map(({ scope, kind, id, code }) => ({ scope, kind, id, code }))).toEqual([
        { scope: "conversation", kind: "message", id: "m00000", code: "unreadable" },
      ]);
      expect(kept[0]?.envelope.byteLength).toBe(256);
      // A later step tries it again; refused alone with no answer before anything else was taken, it may be an outage, so it stays to put back,
      // tried at each session, and is never dropped.
      await back.step();
      await back.step();
      expect(back.counts()).toEqual({ left: 1, aside: 0 });
      const again = state.storage.sql.exec<{ id: string; envelope: ArrayBuffer }>("SELECT id, envelope FROM back_records").toArray();
      expect(again.map(({ id, envelope }) => [id, envelope.byteLength])).toEqual([["m00000", 256]]);
      expect(back.notice("counted")).toMatchObject({ left: 1, aside: 0 });
    });
  });

  it("tries what was set aside again on a later session, puts it back once the backend takes it, and tells devices the copy may go", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.poison = "m00000";
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 120, size: 256 });
      const first = harness(state.storage, keys, person, backend);
      await first.back.step();
      expect(first.back.notice("counted")).toMatchObject({ left: 0, aside: 1 });
      // The answer it misread is read right now (as after #2990's fix): the next try in this instance waits for its hour.
      backend.poison = undefined;
      await first.back.step();
      await first.back.step();
      expect([first.back.counts(), first.calls.retells]).toEqual([{ left: 0, aside: 0 }, 1]);
      expect(backend.putBack.some((record) => record.id === "m00000")).toBe(true);
      expect(first.back.notice("counted")).toMatchObject({ type: "home_back", package: STUCK_PACKAGE, left: 0, aside: 0 });
      expect([first.back.pending(), first.back.unsettled()]).toEqual([false, false]);
      expect(first.logs.map((each) => each.fields)).toContainEqual({ step: "aside_again", rows: 1 });
    });
  });

  it("waits an hour between tries of what was set aside in one instance, and a new instance tries at once", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    // A record a proxy refuses for its size, with its status: set aside alone at once, and again at each try.
    backend.proxy = { bytes: 100_000, status: 413 };
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 1, size: 200_000 });
      const { back, clock } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.counts()).toEqual({ left: 0, aside: 1 });
      await back.step();
      expect(back.counts()).toEqual({ left: 0, aside: 1 });
      const tried = backend.bodies.length;
      await back.step();
      expect(backend.bodies.length, "within the hour: nothing sent").toBe(tried);
      clock.now += ASIDE_AGAIN_MS;
      await back.step();
      expect(backend.bodies.length).toBeGreaterThan(tried);
      const sent = backend.bodies.length;
      const fresh = harness(state.storage, keys, person, backend);
      await fresh.back.step();
      expect(backend.bodies.length).toBeGreaterThan(sent);
      expect(count(state.storage, "back_records_aside")).toBe(1);
    });
  });

  it("tells devices while anything is left or set aside, however long, and seven days after it settled", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.poison = "m00000";
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 3, size: 64 });
      const { back, clock } = harness(state.storage, keys, person, backend);
      await back.step();
      clock.now += 3 * BACK_TOLD_MS;
      expect(back.notice("counted")).toMatchObject({ aside: 1 });
      backend.poison = undefined;
      await back.step();
      expect(back.notice("counted")).toMatchObject({ left: 0, aside: 0 });
      expect(back.record()?.settled).toBe(clock.now);
      clock.now += BACK_TOLD_MS - 1;
      expect(back.notice("counted")).toBeDefined();
      expect(back.progress()).toMatchObject({ stage: "done", left: 0, aside: 0 });
      clock.now += 1;
      expect(back.progress()).toBeUndefined();
      expect(back.notice("counted")).toBeUndefined();
      expect(state.storage.kv.get(BACK_KEY)).toBeUndefined();
    });
  });

  it("holds a move to a computer while it holds, or anything is left or set aside, and a relay's wipe keeps those rows", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.down = true;
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 3, size: 64 });
      const { back } = harness(state.storage, keys, person, backend);
      expect(back.unsettled(), "held").toBe(true);
      await back.step();
      await back.step();
      expect([back.holding(), back.counts()]).toEqual([true, { left: 3, aside: 0 }]);
      state.storage.kv.put(BACK_KEY, { ...back.record(), stage: "done", told: Date.now() });
      expect([back.holding(), back.unsettled()], "left").toEqual([false, true]);
      state.storage.sql.exec(
        "CREATE TABLE back_records_aside (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (scope, kind, id))",
      );
      state.storage.sql.exec("INSERT INTO back_records_aside SELECT scope, kind, id, envelope, 'unreadable', 1 FROM back_records WHERE id = 'm00000'");
      state.storage.sql.exec("DELETE FROM back_records WHERE id = 'm00000'");
      // A head that moves the Sylo to a computer anyway (one posted with no move begun): the relay's wipe keeps them for the next move back.
      wipeAllButRelay(state.storage);
      expect([count(state.storage, "back_records"), count(state.storage, "back_records_aside")]).toEqual([2, 1]);
      expect(back.counts()).toEqual({ left: 2, aside: 1 });
    });
  });

  it("sets aside a record the backend refuses by its own code, lets go of those it holds newer (not_moved), and the move back reaches done", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.refuses.set("m00003", "version_conflict");
    backend.refuses.set("m00050", "not_moved");
    backend.refuses.set("m00051", "not_moved");
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 120, size: 256 });
      const { back, logs } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.holding(), back.pending(), back.record()?.stage]).toEqual([false, true, "done"]);
      expect(backend.putBack).toHaveLength(117);
      const kept = state.storage.sql.exec<{ id: string; code: string }>("SELECT id, code FROM back_records_aside").toArray();
      expect(kept).toEqual([{ id: "m00003", code: "version_conflict" }]);
      expect(back.counts()).toEqual({ left: 0, aside: 1 });
      expect(back.notice("uncounted")).toBeUndefined();
      const steps = logs.filter((each) => each.event === "home.back").map((each) => each.fields);
      // Every batch was answered: none refused as a whole, split, or sent again.
      expect(steps.filter((each) => each.step === "records_refused")).toEqual([]);
      expect(steps.filter((each) => each.step === "record_set_aside")).toEqual([
        { step: "record_set_aside", code: "version_conflict", status: 200, scope: "conversation", bytes: 256 },
      ]);
      expect(new Set(backend.putBack.map((record) => record.id)).size).toBe(117);
      expect(steps.filter((each) => each.step === "record_refused")).toEqual([
        { step: "record_refused", code: "version_conflict", scope: "conversation", records: 1 },
        { step: "record_refused", code: "not_moved", scope: "conversation", records: 2 },
      ]);
      expect(steps).toContainEqual({ step: "records", taken: 117, refused: 3, aside: 1 });
    });
  });

  it("sets aside every record of a put-back the backend refuses whole by its own code, says so, and lets go of the hold", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.refusesAll = { status: 403, code: "not_in_intent" };
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 150, size: 256 });
      const { back, calls, logs } = harness(state.storage, keys, person, backend);
      await back.step();
      // Another try gets the same answer: the hold ends with nothing lost, each record kept aside for a later try, and devices are told.
      expect([back.holding(), back.pending(), back.record()?.stage, back.record()?.retrying, calls.reconnects]).toEqual([false, true, "done", undefined, 1]);
      expect(back.counts()).toEqual({ left: 0, aside: 150 });
      expect(back.notice("counted")).toMatchObject({ type: "home_back", package: STUCK_PACKAGE, left: 0, aside: 150 });
      const kept = state.storage.sql.exec<{ code: string; n: number }>("SELECT code, COUNT(*) AS n FROM back_records_aside GROUP BY code").toArray();
      expect(kept).toEqual([{ code: "not_in_intent", n: 150 }]);
      const steps = logs.filter((each) => each.event === "home.back").map((each) => each.fields);
      // Each batch was sent once, never split, and its refusal logged by its code.
      expect(steps.filter((each) => each.step === "records_refused").map((each) => [each.code, each.records])).toEqual([
        ["not_in_intent", 100],
        ["not_in_intent", 50],
      ]);
      expect(steps).toContainEqual({ step: "records", taken: 0, refused: 150, aside: 150 });
      // Once the backend takes them, a later session puts them back, and the computer may delete its copy.
      backend.refusesAll = undefined;
      await back.step();
      expect([back.counts(), new Set(backend.putBack.map((record) => record.id)).size]).toEqual([{ left: 0, aside: 0 }, 150]);
    });
  });

  it("keeps the hold while a whole put-back is refused for now, by the backend's own failure or rate, and goes on once it is taken", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.refusesAll = { status: 429, code: "rate_limited" };
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 30, size: 256 });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.holding(), back.record()?.retrying, back.counts()]).toEqual([true, true, { left: 30, aside: 0 }]);
      backend.refusesAll = undefined;
      await back.step();
      expect([back.holding(), back.counts(), backend.putBack.length]).toEqual([false, { left: 0, aside: 0 }, 30]);
    });
  });

  it("sets aside a blob refused by its own code, with its file gone or its file refused for good, keeping what is there, and lets go of one the backend holds", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.blobRefuses.set("refused-blob", "wrong_epoch");
    backend.blobRefuses.set("held-blob", "blob_exists");
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      const blobs = ["refused-blob", "held-blob", "gone-blob", "withheld-blob"].map((id, at) => ({ id, size: 100 + at }));
      await stuckObject(state.storage, backend, { records: 1, size: 64, blobs });
      const fileOf = (id: string) =>
        packageFileId(new Uint8Array(state.storage.sql.exec<{ digest: ArrayBuffer }>("SELECT digest FROM back_blobs WHERE id = ?", id).one().digest));
      backend.blobs.held.delete(fileOf("gone-blob"));
      backend.withheld.set(fileOf("withheld-blob"), "epoch_not_granted");
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.record()?.stage).toBe("done");
      const kept = state.storage.sql.exec<{ id: string; code: string }>("SELECT id, code FROM back_blobs_aside ORDER BY id").toArray();
      expect(kept).toEqual([
        { id: "gone-blob", code: "blob_missing" },
        { id: "refused-blob", code: "wrong_epoch" },
        { id: "withheld-blob", code: "epoch_not_granted" },
      ]);
      expect(back.counts()).toEqual({ left: 0, aside: 3 });
      // The refused ones' package files stay at the backend for the next try; the one the backend holds left with its file.
      expect(backend.blobs.held.size).toBe(2);
    });
  });

  it("keeps a blob the import's write was refused by its own code, to put back or set aside, never passed over", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", { records: [{ scope: "core", kind: "memory", id: "r1" }], blobs: [{ id: "kept-blob", scope: "core" }] });
    backend.blobRefuses.set("kept-blob", "wrong_epoch");
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      expect(back.record()?.stage).toBe("imported");
      await back.step();
      expect(back.record()?.stage).toBe("done");
      expect(state.storage.sql.exec<{ id: string; code: string }>("SELECT id, code FROM back_blobs_aside").toArray()).toEqual([
        { id: "kept-blob", code: "wrong_epoch" },
      ]);
      // Its package file stays at the backend for the next try; the package's other blobs went.
      expect([...backend.blobs.held.keys()].filter((id) => id.startsWith("pkf-"))).toHaveLength(1);
    });
  });

  it("sets aside a blob the proxy never takes, keeping its package file, and the move back reaches done", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    backend.proxy = { bytes: 100_000, status: 413 };
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, {
        records: 3,
        size: 64,
        blobs: [
          { id: "big-blob", size: 200_000 },
          { id: "small-blob", size: 1000 },
        ],
      });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.holding(), back.pending(), back.record()?.stage]).toEqual([false, true, "done"]);
      expect(back.counts()).toEqual({ left: 0, aside: 1 });
      expect([...backend.backBlobs.keys()]).toEqual(["small-blob"]);
      expect(state.storage.sql.exec<{ id: string }>("SELECT id FROM back_blobs_aside").toArray()).toEqual([{ id: "big-blob" }]);
      // Its package file stays at the backend; the small one's went with the package.
      expect(backend.blobs.held.size).toBe(1);
    });
  });
});

/** A device's record as the computer kept it: written afresh at home at `version`, sealed authenticated (or, `waiting`, with no key held). */
function computerRecord(storage: DurableObjectStorage, keys: SyloKeys, id: string, input: { readonly version?: number; readonly waiting?: true } = {}) {
  const ctx = { use: "record", scope: "core", kind: "device", id, version: input.version ?? 1 } as const;
  const plaintext = new TextEncoder().encode(`the names of ${id}, written at home`);
  const envelope = input.waiting === true ? keys.sealToWait(ctx, plaintext) : keys.seal(ctx, plaintext);
  storage.sql.exec("INSERT INTO back_records (scope, kind, id, envelope) VALUES ('core', 'device', ?, ?)", id, envelope.slice().buffer);
  return { ctx, plaintext, envelope };
}

/** What a move back's put-back set aside, by id with its code and the bytes it keeps. */
function asideRows(storage: DurableObjectStorage): { id: string; code: string; envelope: Uint8Array }[] {
  if (!tables(storage).includes("back_records_aside")) {
    return [];
  }
  return storage.sql
    .exec<{ id: string; code: string; envelope: ArrayBuffer }>("SELECT id, code, envelope FROM back_records_aside ORDER BY id")
    .toArray()
    .map((row) => ({ id: row.id, code: row.code, envelope: new Uint8Array(row.envelope) }));
}

describe("a record written afresh at home below a move's deletion it never saw", () => {
  // As on staging: a move in deleted the backend's copy with its moved marks, the Sylo came back with nothing of it, and the next home wrote it
  // again from version 1, so its put-back was refused version_conflict every hour and the computer kept its copy for good.
  it("is sealed again above the deletion and put back, a device's own write is left as it is, and the move back ends done with nothing aside", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 2, size: 64 });
      const forked = computerRecord(state.storage, keys, "forked-device");
      backend.moved.set("forked-device", 4);
      // A device wrote this one at the backend after the head, over the move's deletion: the backend holds it newer, and it is left as it is.
      computerRecord(state.storage, keys, "rewritten-device");
      backend.refuses.set("rewritten-device", "not_moved");
      const { back, logs } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.record()?.stage, back.counts(), back.pending(), back.unsettled()]).toEqual(["done", { left: 0, aside: 0 }, false, false]);
      expect(back.notice("counted")).toMatchObject({ type: "home_back", package: STUCK_PACKAGE, left: 0, aside: 0 });
      // The computer's content, at the version after the deletion, and openable at no other.
      const put = backend.envelopes.get("forked-device") as Uint8Array;
      expect(keys.open({ ...forked.ctx, version: 5 }, put)).toEqual(forked.plaintext);
      expect(() => keys.open(forked.ctx, put)).toThrow();
      expect(backend.envelopes.has("rewritten-device")).toBe(false);
      const fields = logs.map((each) => each.fields);
      expect(fields).toContainEqual({ step: "record_resealed", scope: "core" });
      expect(fields).toContainEqual({ step: "record_refused", code: "version_conflict", scope: "core", records: 1 });
      expect(fields).toContainEqual({ step: "records", taken: 3, refused: 1, aside: 0, resealed: 1 });
      // Counts, scopes and codes: nothing it opened.
      expect(JSON.stringify(logs)).not.toContain("names of");
    });
  });

  it("set aside before, goes back at the next try, and the cloud's word is whole for the computer to delete its copy", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 3, size: 64 });
      const forked = computerRecord(state.storage, keys, "forked-device");
      backend.moved.set("forked-device", 2);
      // A backend before 1.48 names no version: set aside, as this account's row was, the computer keeping its copy.
      backend.unnamed = true;
      const first = harness(state.storage, keys, person, backend);
      await first.back.step();
      expect(first.back.notice("counted")).toMatchObject({ package: STUCK_PACKAGE, left: 0, aside: 1 });
      expect(asideRows(state.storage)).toEqual([{ id: "forked-device", code: "version_conflict", envelope: forked.envelope }]);
      // The backend names it now; the next instance tries what was set aside at once.
      backend.unnamed = false;
      const next = harness(state.storage, keys, person, backend);
      await next.back.step();
      expect([next.back.counts(), next.back.pending(), next.calls.retells]).toEqual([{ left: 0, aside: 0 }, false, 1]);
      expect(next.back.notice("counted")).toMatchObject({ type: "home_back", package: STUCK_PACKAGE, left: 0, aside: 0 });
      expect(keys.open({ ...forked.ctx, version: 3 }, backend.envelopes.get("forked-device") as Uint8Array)).toEqual(forked.plaintext);
      expect(next.logs.map((each) => each.fields)).toContainEqual({ step: "aside_again", rows: 1 });
    });
  });

  it("lets the computer's version go when an older client wrote the record over the move's deletion first: the backend holds it newer (a known limit)", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 1, size: 64 });
      computerRecord(state.storage, keys, "older-client-device");
      // A client that didn't hear the move back's steps wrote it at the deletion's version + 1 before the put-back reached it: the row is live.
      backend.refuses.set("older-client-device", "not_moved");
      const { back, logs } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.record()?.stage, back.counts(), back.pending()]).toEqual(["done", { left: 0, aside: 0 }, false]);
      expect(backend.envelopes.has("older-client-device")).toBe(false);
      const fields = logs.map((each) => each.fields);
      expect(fields).toContainEqual({ step: "record_refused", code: "not_moved", scope: "core", records: 1 });
      expect(fields.some((each) => each.step === "record_resealed" || each.step === "record_set_aside")).toBe(false);
    });
  });

  it("never throws out of the move: a version past the safe integers, or a seal that throws, sets the record aside and the rest goes back", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 2, size: 64 });
      // The backend names the newest version it may (2^53 - 1): the one after it is no safe integer, so nothing is sealed at it.
      const huge = computerRecord(state.storage, keys, "huge-device");
      backend.moved.set("huge-device", Number.MAX_SAFE_INTEGER);
      const throwing = computerRecord(state.storage, keys, "throwing-device");
      backend.moved.set("throwing-device", 3);
      const { back, logs } = harness(state.storage, keys, person, backend, SESSION, {
        reseal: (record, version) => {
          if (record.id === "throwing-device") {
            throw new Error("the core failed");
          }
          return keys.resealRecord({ ...record, version });
        },
      });
      await back.step();
      expect([back.record()?.stage, back.counts()]).toEqual(["done", { left: 0, aside: 2 }]);
      expect(asideRows(state.storage)).toEqual([
        { id: "huge-device", code: "version_conflict", envelope: huge.envelope },
        { id: "throwing-device", code: "version_conflict", envelope: throwing.envelope },
      ]);
      expect([...backend.envelopes.keys()].sort()).toEqual(["m00000", "m00001"]);
      const fields = logs.map((each) => each.fields);
      expect(fields).toContainEqual({ step: "reseal_refused", code: "wrong_context", scope: "core" });
      expect(fields).toContainEqual({ step: "reseal_refused", code: "reseal_failed", scope: "core" });
      // The keys refuse such a version themselves, and never throw.
      const asked = { scope: "core", kind: "device", id: "huge-device", envelope: huge.envelope };
      expect(keys.resealRecord({ ...asked, version: Number.MAX_SAFE_INTEGER + 1 })).toEqual({ ok: false, code: "wrong_context" });
      expect(keys.resealRecord({ ...asked, envelope: new Uint8Array([1, 2, 3]), version: 5 })).toMatchObject({ ok: false });
    });
  });

  it("is set aside as the computer kept it when it doesn't open authenticated at its own address, or conflicts again", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      await stuckObject(state.storage, backend, { records: 1, size: 64 });
      // Sealed with no key held: anyone holding the bundle could have, so the cloud never seals it again as the person's.
      const waiting = computerRecord(state.storage, keys, "waiting-device", { waiting: true });
      backend.moved.set("waiting-device", 3);
      // Its context names another record: what the computer kept under this address is no record of it.
      const other = keys.seal({ use: "record", scope: "core", kind: "device", id: "someone-else", version: 1 }, new TextEncoder().encode("other"));
      state.storage.sql.exec("INSERT INTO back_records (scope, kind, id, envelope) VALUES ('core', 'device', 'misplaced', ?)", other.slice().buffer);
      backend.moved.set("misplaced", 3);
      // Refused again once sealed above the deletion, which moved on meanwhile: sealed again only once in a pass, and kept as the computer kept it.
      const twice = computerRecord(state.storage, keys, "twice-device");
      backend.moved.set("twice-device", 3);
      backend.racing.add("twice-device");
      const { back, logs } = harness(state.storage, keys, person, backend);
      await back.step();
      expect([back.record()?.stage, back.counts()]).toEqual(["done", { left: 0, aside: 3 }]);
      expect(asideRows(state.storage)).toEqual([
        { id: "misplaced", code: "version_conflict", envelope: other },
        { id: "twice-device", code: "version_conflict", envelope: twice.envelope },
        { id: "waiting-device", code: "version_conflict", envelope: waiting.envelope },
      ]);
      const fields = logs.map((each) => each.fields);
      expect(fields).toContainEqual({ step: "reseal_refused", code: "not_authenticated", scope: "core" });
      expect(fields).toContainEqual({ step: "reseal_refused", code: "wrong_context", scope: "core" });
      expect(fields.filter((each) => each.step === "record_resealed")).toHaveLength(1);
      expect(fields).toContainEqual(expect.objectContaining({ step: "records", aside: 3, resealed: 1 }));
      expect([...backend.envelopes.keys()]).toEqual(["m00000"]);
      // Only under a device's own intent naming the scope, and only to a version above the one it had.
      const record = { kind: "device", id: "twice-device", envelope: twice.envelope };
      expect(keys.resealRecord({ ...record, scope: "files", version: 5 })).toEqual({ ok: false, code: "scope_not_granted" });
      expect(keys.resealRecord({ ...record, scope: "workspace", version: 5 })).toEqual({ ok: false, code: "scope_not_granted" });
      expect(keys.resealRecord({ ...record, scope: "core", version: 1 })).toEqual({ ok: false, code: "wrong_context" });
      expect(keys.resealRecord({ ...record, scope: "core", version: 2 }).ok).toBe(true);
    });
  });
});

describe("a box backup's header", () => {
  it("is read by its CBOR length alone", () => {
    const header = decodeBase64url(encodeBase64url(new Uint8Array([0xa2, 0x61, 0x76, 0x01, 0x62, 0x69, 0x64, 0x43, 1, 2, 3]))) ?? new Uint8Array();
    expect(cborItemLength(new Uint8Array([...header, 9, 9, 9]))).toBe(header.length);
    expect(cborItemLength(new Uint8Array([0x5a, 0, 0, 0, 9, 1]))).toBeUndefined();
  });
});

describe("a Sylo moved back without its computer (change home-drop-sends)", () => {
  const dropHead = crypto.getRandomValues(new Uint8Array(32));
  const dropped = (online: boolean) => ({ from: "device", whole: false, at: Date.now(), drop: { head: encodeBase64url(dropHead), online } });

  it("waits for the package of a computer the drop left online, takes it over an older one as the move's own, and puts it back", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "backup", { records: [{ scope: "core", kind: "memory", id: "old" }] });
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, dropped(true));
      const { back, calls, clock, logs } = harness(state.storage, keys, person, backend);
      expect(back.record()).toMatchObject({ drop: encodeBase64url(dropHead), awaits: expect.any(Number) });
      await back.step();
      await back.step();
      // The older package isn't taken while the computer that held everything sends its own.
      expect(back.record()?.stage).toBe("waiting");
      expect(calls.restarts).toBe(0);
      expect(logs.filter((each) => each.fields.step === "awaiting")).toHaveLength(1);
      await homePackage(person, backend, "move", { records: [{ scope: "core", kind: "memory", id: "all" }] }, 1, dropHead);
      clock.now += 20_000;
      await back.step();
      expect(back.record()).toMatchObject({ stage: "imported", dropTaken: true });
      expect(back.record()?.package).toBe(back.record()?.move);
      expect(calls.restarts).toBe(1);
      await back.step();
      expect(back.holding()).toBe(false);
      expect(backend.putBack.map((each) => each.id)).toEqual(["all"]);
      expect(back.progress()).toMatchObject({ stage: "done", taken: "move", left: 0, aside: 0 });
      expect(back.notice("counted")).toMatchObject({ package: back.record()?.package, left: 0, aside: 0 });
      expect(back.expectsLate()).toBe(false);
    });
  });

  it("goes on without it once 30 minutes have passed, as rule 995 says, and a computer that was offline isn't waited for", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    for (const online of [true, false]) {
      await runInDurableObject(stub(), async (_instance, state) => {
        const keys = await keysFor(state.storage, person);
        CloudBack.left(state.storage.kv, dropped(online));
        const { back, clock } = harness(state.storage, keys, person, backend);
        if (online) {
          await back.step();
          expect(back.record()?.stage).toBe("waiting");
          clock.now += 30 * 60_000;
        }
        await back.step();
        expect(back.holding()).toBe(false);
        expect(back.record()?.package).toBeUndefined();
        // Its package may still come: the record that names the drop stays.
        expect(back.expectsLate()).toBe(true);
      });
    }
  });

  it("offline at the drop, back two days later: takes the late package in beside what it wrote since, and no record is lost", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, dropped(false));
      const { back, calls, clock, logs } = harness(state.storage, keys, person, backend);
      // The cloud starts from what the backend holds, and runs: what it writes is its own storage, and newer records at the backend.
      await back.step();
      expect(back.holding()).toBe(false);
      state.storage.sql.exec("CREATE TABLE cloud_rows (id TEXT PRIMARY KEY)");
      state.storage.sql.exec("INSERT INTO cloud_rows (id) VALUES ('written-since')");
      backend.refuses.set("both", "not_moved");
      clock.now += 2 * 24 * 60 * 60_000;
      // Nothing yet: looking finds no package.
      await back.lookLate();
      expect(back.expectsLate()).toBe(true);
      const store = {
        records: [
          { scope: "core", kind: "memory", id: "computer-only" },
          { scope: "conversation", kind: "message", id: "both" },
        ],
      };
      await homePackage(person, backend, "move", store, 0, dropHead);
      // Within ten minutes of the last look in this instance it doesn't look again.
      await back.lookLate();
      expect(backend.putBack).toEqual([]);
      clock.now += 10 * 60_000;
      await back.lookLate();
      // What only the computer held goes back; the cloud's newer write stays (`not_moved`), and nothing is set aside.
      expect(backend.putBack.map((each) => each.id)).toEqual(["computer-only"]);
      expect(back.counts()).toEqual({ left: 0, aside: 0 });
      // The cloud's own storage is as it was: nothing replaced, no restart.
      expect(state.storage.sql.exec("SELECT id FROM cloud_rows").toArray()).toEqual([{ id: "written-since" }]);
      for (const table of HOME_STORE_TABLES) {
        expect(tables(state.storage), table).not.toContain(table);
      }
      expect(calls.restarts).toBe(0);
      expect(backend.blobs.held.size).toBe(0);
      expect(logs.some((each) => each.fields.step === "late_taken")).toBe(true);
      // Its records alone, beside what the cloud ran: the word says partial, and an older window is sent none.
      const notice = back.notice("counted");
      expect(notice).toMatchObject({ package: back.record()?.package, left: 0, aside: 0, partial: true });
      expect(back.notice("uncounted")).toBeUndefined();
      expect(back.record()).toMatchObject({ dropTaken: true, move: back.record()?.package });
      expect(back.expectsLate()).toBe(false);
      expect(calls.retells).toBeGreaterThan(0);
    });
  });

  it("keeps no drop for a head the computer's own leave signed, or one with the cloud's copy whole", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      CloudBack.left(state.storage.kv, { ...dropped(true), move: "own-package" });
      expect(state.storage.kv.get(BACK_KEY)).not.toHaveProperty("drop");
      CloudBack.left(state.storage.kv, { ...dropped(true), whole: true });
      expect(state.storage.kv.get(BACK_KEY)).not.toHaveProperty("drop");
    });
  });
});

describe("a move back's package deletes", () => {
  it("leave the parts, files and box pieces of a package still uploading, whose manifest it never listed", async () => {
    const person = homePerson();
    const backend = new FakeBackend();
    await homePackage(person, backend, "move", { blobs: [{ id: "b1", scope: "core" }] });
    // The drop's package, its parts and a file up but its manifest not yet: none of it may go.
    const uploading = `pkg-${"A".repeat(22)}-0`;
    const file = packageFileId(new Uint8Array(32).fill(4));
    await backend.blobs.put(uploading, new Uint8Array([1, 2, 3]));
    await backend.blobs.put(file, new Uint8Array([4]));
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      CloudBack.left(state.storage.kv, { whole: false, at: Date.now() });
      const { back } = harness(state.storage, keys, person, backend);
      await back.step();
      await back.step();
      expect(back.holding()).toBe(false);
      const held = [...backend.blobs.held.keys()];
      expect(held.filter((id) => id.startsWith("pkg-"))).toEqual([uploading]);
      expect(held).toContain(file);
      expect(backend.deleted.some((id) => id.startsWith("pkg-") && id.endsWith("-m"))).toBe(true);
    });
  });
});
