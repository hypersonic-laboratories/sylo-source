// A Hub app's folder key and the inner layer it seals (the apps spec, rule 18; crypto objects spec, rule 302). Every plaintext the host stores for an app, a saved-items bucket, a file piece, a
// file's words, a thumbnail or a file's record, is first sealed here under a key of the app's own, then sealed in the ordinary envelope to the scope it uses (`core` or `files`). Clear,
// Remove and a withdrawal destroy the key, so a copy of the old data that is left anywhere (a lagging backend delete, a package, an outbox replay) opens its outer layer and fails the inner one.
//
// This file is the only code that makes, holds, replaces or uses a folder key, and the only caller of the crypto core's `app_seal` and `app_open`. The key is 32 random bytes, kept in one record
// for each app: scope `core`, kind `app-key`, an id of 128 random bits, a plaintext of `{ v, app, kid, key }` padded to 256 bytes, copied to the backend through the outbox like any record of
// `core` (so an epoch's turn re-wraps it with the rest and never strands an app's data). In memory the key is held only while `core` is held. The app an inner layer is for is the one the
// caller names, which the desk takes from the id it loaded the app's isolate for and never from a call (the apps spec, rule 17).
//
// The key is never logged, sent in a frame, given to the isolate, or sent to the backend but sealed. A refusal says which of three things was wrong and nothing of the key.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { cryptoEnvironment, type Deployment, readDeployment } from "../env.ts";
import { type Log, logEvent } from "../log.ts";
import { type BlobContext, type RecordContext, type RecordCopies, SealedStoreLocked } from "../sealed-store.ts";
import type { SyloKeys } from "../sylo-keys.ts";

/** The kind of an app's folder-key record: a fixed word, never content (backend API spec, rule 30). It fills the Drive as an app's saved items do (rule 39.6). */
export const APP_KEY_KIND = "app-key";
/** The tables this store writes, for the checks that read all of a Sylo's storage. */
export const APP_KEY_TABLES = ["app_keys"] as const;

/** A folder key's plaintext record is padded to a whole number of this many bytes. */
const PAD = 256;
const KEY_LEN = 32;
const KID_LEN = 16;
/** The inner header's worst case: its map and members for an app id of 64 characters (crypto objects spec, rule 302), which every bound counts so a room check is never short. */
export const APP_SEAL_HEADER_BYTES = 160;
/** What an inner payload adds to its plaintext: a tag for each chunk of 64 KiB, as an envelope's payload does (rules 37 to 39). */
const CHUNK_BYTES = 65_536;
const TAG_BYTES = 16;

/** The most an inner layer takes for `plaintext` bytes: its header, the payload and a tag for each chunk. */
export function appSealedBound(plaintext: number): number {
  return APP_SEAL_HEADER_BYTES + plaintext + TAG_BYTES * Math.max(1, Math.ceil(plaintext / CHUNK_BYTES));
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS app_keys (
    app TEXT PRIMARY KEY,
    kid BLOB NOT NULL,
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** Why an inner layer was refused: another app's, a key that is not the app's current one (a cleared folder's, or none), or bytes that do not open. */
export type AppSealCode = "wrong_app" | "app_unknown_key" | "unreadable";

export class AppSealRefused extends Error {
  readonly code: AppSealCode;
  constructor(code: AppSealCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "AppSealRefused";
    this.code = code;
  }
}

/** The part of the crypto core's instance this module calls: no other code calls these two. */
export interface AppSealCrypto {
  appSeal(input: {
    readonly fk: Uint8Array;
    readonly app: string;
    readonly kid: Uint8Array;
    readonly ctx: Readonly<Record<string, string | number | Uint8Array>>;
    readonly plaintext: Uint8Array;
  }): { readonly ok: true; readonly sealed: Uint8Array } | { readonly ok: false; readonly code: string };
  appOpen(input: {
    readonly fk: Uint8Array;
    readonly app: string;
    readonly kid: Uint8Array;
    readonly ctx: Readonly<Record<string, string | number | Uint8Array>>;
    readonly sealed: Uint8Array;
  }): { readonly ok: true; readonly plaintext: Uint8Array } | { readonly ok: false; readonly code: string };
}

export type AppSealKeys = Pick<SyloKeys, "holds" | "seal" | "open"> & Partial<Pick<SyloKeys, "onKeysChanged">>;

export interface AppSealHost {
  readonly storage: DurableObjectStorage;
  /** The keys that seal and open the records of `core`. */
  readonly keys: AppSealKeys;
  readonly crypto: AppSealCrypto;
  /** Where the records are copied to the backend; none where this Sylo keeps no backend copies. */
  readonly copies?: RecordCopies;
  /** The outbox has something to send. */
  readonly sent: () => void;
  readonly log?: Log;
  /** Fills bytes with random ones; the platform's source unless a test gives its own. */
  readonly random?: (bytes: Uint8Array) => void;
}

/** What a shred does to the app's key: `replace` gives the same record a new key at its next version (Clear: the app stays and starts empty); `delete` takes the record away (Remove, withdrawal). */
export type ShredMode = "replace" | "delete";

interface Row {
  readonly kid: Uint8Array;
  readonly record: string;
  readonly version: number;
  readonly sealed: Uint8Array;
}

interface Held {
  readonly record: string;
  readonly version: number;
  readonly kid: Uint8Array;
  readonly fk: Uint8Array;
}

const encoder = new TextEncoder();

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function bytesOf(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function paddedJson(value: unknown): Uint8Array {
  const json = encoder.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.max(1, Math.ceil(json.length / PAD)) * PAD).fill(0x20);
  padded.set(json);
  return padded;
}

function keyContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: APP_KEY_KIND, id: record, version };
}

/** The word for the crypto core's refusal of an inner layer: another app's, another key's, or one that does not open. */
function refusalOf(code: string): AppSealCode {
  if (code === "wrong_item") {
    return "wrong_app";
  }
  return code === "key_mismatch" ? "app_unknown_key" : "unreadable";
}

/** The members of a key record's plaintext, when they read as one: the app, its key id and its key. */
function keyRecordOf(plain: {
  v?: unknown;
  app?: unknown;
  kid?: unknown;
  key?: unknown;
}): { readonly app: string; readonly kid: Uint8Array; readonly fk: Uint8Array } | undefined {
  const kid = typeof plain.kid === "string" ? decodeBase64url(plain.kid) : undefined;
  const fk = typeof plain.key === "string" ? decodeBase64url(plain.key) : undefined;
  if (plain.v !== 1 || typeof plain.app !== "string" || kid?.length !== KID_LEN || fk?.length !== KEY_LEN) {
    return undefined;
  }
  return { app: plain.app, kid, fk };
}

/** Whether the app seal is made where this Sylo runs: the lab's staging and local only (the Drive spec, section 6: production keeps today's sealing until the whole is promoted). */
export function appSealOn(env: { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined }): boolean {
  const deployment: Deployment | undefined = readDeployment(env.SYLO_ENV);
  const where = cryptoEnvironment(deployment, env.HOME_ENVIRONMENT);
  return where === "local" || where === "staging";
}

/**
 * The app seal for this Sylo, or none where it is not made (production, an unknown deployment): the one place that decides, so a store never makes its own. Where there is none, every
 * store reads and writes its data as it did before the inner layer.
 */
export function appSealFor(
  env: { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined },
  host: AppSealHost,
): AppSeal | undefined {
  return appSealOn(env) ? new AppSeal(host) : undefined;
}

export class AppSeal {
  readonly #host: AppSealHost;
  readonly #sql: SqlStorage;
  readonly #log: Log;
  /** The key of each app as last opened, kept only while `core` is held and only while its row still says so. */
  readonly #held = new Map<string, Held>();

  constructor(host: AppSealHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#log = host.log ?? logEvent;
    this.#sql.exec(SCHEMA);
    // Keys held in memory go as soon as `core` is forgotten, not at the next use: the folder keys are opened plaintext and live only while the keys that opened them do.
    host.keys.onKeysChanged?.(() => {
      if (!this.ready()) {
        this.#held.clear();
      }
    });
  }

  /** Whether the keys that seal and open the key records are held now. */
  ready(): boolean {
    return this.#host.keys.holds("core");
  }

  #need(): void {
    if (!this.ready()) {
      this.#held.clear();
      throw new SealedStoreLocked();
    }
  }

  #random(length: number): Uint8Array {
    const out = new Uint8Array(length);
    (this.#host.random ?? ((into) => crypto.getRandomValues(into)))(out);
    return out;
  }

  #row(app: string): Row | undefined {
    const row = this.#sql.exec("SELECT kid, record, version, sealed FROM app_keys WHERE app = ?", app).toArray()[0];
    return row === undefined ? undefined : { kid: bytesOf(row.kid), record: text(row.record), version: integer(row.version), sealed: bytesOf(row.sealed) };
  }

  /** The app's current key, opened from its row (once for as long as the row says the same); none when the app has no key. A row that does not open is refused, never replaced. */
  #current(app: string): Held | undefined {
    this.#need();
    const row = this.#row(app);
    if (row === undefined) {
      this.#held.delete(app);
      return undefined;
    }
    const held = this.#held.get(app);
    if (held !== undefined && held.record === row.record && held.version === row.version && sameBytes(held.kid, row.kid)) {
      return held;
    }
    this.#held.delete(app);
    const opened = this.#openRecord(app, row);
    this.#held.set(app, opened);
    return opened;
  }

  #openRecord(app: string, row: Row): Held {
    let plain: unknown;
    try {
      plain = JSON.parse(new TextDecoder().decode(this.#host.keys.open(keyContext(row.record, row.version), row.sealed)));
    } catch (cause) {
      this.#log("hubapp.seal", { outcome: "unreadable" });
      throw new AppSealRefused("unreadable", { cause });
    }
    const held = plain as { v?: unknown; app?: unknown; kid?: unknown; key?: unknown };
    const kid = typeof held.kid === "string" ? decodeBase64url(held.kid) : undefined;
    const fk = typeof held.key === "string" ? decodeBase64url(held.key) : undefined;
    if (
      held.v !== 1 ||
      held.app !== app ||
      kid === undefined ||
      kid.length !== KID_LEN ||
      !sameBytes(kid, row.kid) ||
      fk === undefined ||
      fk.length !== KEY_LEN
    ) {
      this.#log("hubapp.seal", { outcome: "unreadable" });
      throw new AppSealRefused("unreadable");
    }
    return { record: row.record, version: row.version, kid, fk };
  }

  #recordOf(app: string, kid: Uint8Array, fk: Uint8Array): Uint8Array {
    return paddedJson({ v: 1, app, kid: encodeBase64url(kid), key: encodeBase64url(fk) });
  }

  /** The app's key id, which says nothing of the key, or none when the app has no key. Needs the keys, as the key is opened to be sure it reads. */
  kid(app: string): Uint8Array | undefined {
    return this.#current(app)?.kid.slice();
  }

  /** Whether the app has a key record now, which needs no key to read. */
  hasKey(app: string): boolean {
    return this.#row(app) !== undefined;
  }

  /** The apps that have a key, by id. */
  apps(): string[] {
    return this.#sql
      .exec("SELECT app FROM app_keys ORDER BY app")
      .toArray()
      .map((row) => text(row.app));
  }

  // A key made for an app that has none, in the caller's transaction: the record, its row and its copy for the backend.
  #create(app: string): Held {
    const kid = this.#random(KID_LEN);
    const fk = this.#random(KEY_LEN);
    const record = encodeBase64url(this.#random(16));
    const ctx = keyContext(record, 1);
    const sealed = this.#host.keys.seal(ctx, this.#recordOf(app, kid, fk));
    this.#sql.exec("INSERT INTO app_keys (app, kid, record, version, sealed) VALUES (?, ?, ?, 1, ?)", app, kid.slice().buffer, record, sealed.slice().buffer);
    this.#host.copies?.put(ctx, sealed);
    this.#host.sent();
    const held: Held = { record, version: 1, kid, fk };
    this.#held.set(app, held);
    return held;
  }

  /**
   * `plaintext` sealed as `app`'s under its current key, for an envelope that will carry it under `ctx` (crypto objects spec, rule 302). The app's key is made here the first time it
   * stores anything, and again after a Clear. Needs `core`. Answers the bytes and the key id they were sealed under, so a caller that keeps them later can tell the key is still the
   * app's current one (`current`).
   */
  seal(app: string, ctx: RecordContext | BlobContext, plaintext: Uint8Array): { readonly sealed: Uint8Array; readonly kid: Uint8Array } {
    return this.#host.storage.transactionSync(() => {
      const key = this.#current(app) ?? this.#create(app);
      const made = this.#host.crypto.appSeal({ fk: key.fk, app, kid: key.kid, ctx: { ...ctx }, plaintext });
      if (!made.ok) {
        throw new Error(`app_seal refused: ${made.code}`);
      }
      return { sealed: made.sealed, kid: key.kid.slice() };
    });
  }

  /**
   * `sealed` opened as `app`'s under its current key, for an envelope that carried it under `ctx`. Refused `wrong_app` for bytes that name another app, `app_unknown_key` for bytes made
   * under a key that is not the app's current one (a cleared folder's, or an app that has none), and `unreadable` for bytes that do not open. `app` is the one the desk loaded the isolate for.
   */
  open(app: string, ctx: RecordContext | BlobContext, sealed: Uint8Array): Uint8Array {
    const key = this.#current(app);
    if (key === undefined) {
      throw new AppSealRefused("app_unknown_key");
    }
    const opened = this.#host.crypto.appOpen({ fk: key.fk, app, kid: key.kid, ctx: { ...ctx }, sealed });
    if (opened.ok) {
      return opened.plaintext;
    }
    throw new AppSealRefused(refusalOf(opened.code));
  }

  /**
   * Destroys the app's key, in the caller's transaction (the one that deletes the app's rows and queues their deletes), so no row is ever left sealed under a key that is gone nor a key left
   * with no row to hold. `replace` gives the record a new key at its next version, `delete` removes the record and queues its delete; with no key held `replace` is `delete`, which needs no
   * key. A key an app never made is nothing to destroy. A record still unsent is replaced in place or never goes.
   */
  shred(app: string, mode: ShredMode): void {
    this.#host.storage.transactionSync(() => {
      const row = this.#row(app);
      this.#held.delete(app);
      if (row === undefined) {
        return;
      }
      if (mode === "replace" && this.ready()) {
        this.#replace(app, row);
      } else {
        this.#release(app, row);
      }
      this.#host.sent();
    });
  }

  // The unsent puts of a record, taken out of the outbox: they were never seen by the backend.
  #unsent(record: string): number[] {
    return this.#sql
      .exec("DELETE FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version", APP_KEY_KIND, record)
      .toArray()
      .map((row) => integer(row.version));
  }

  #replace(app: string, row: Row): void {
    const waiting = this.#unsent(row.record);
    const version = waiting.length > 0 ? Math.min(...waiting) : row.version + 1;
    const kid = this.#random(KID_LEN);
    const fk = this.#random(KEY_LEN);
    const ctx = keyContext(row.record, version);
    const sealed = this.#host.keys.seal(ctx, this.#recordOf(app, kid, fk));
    this.#sql.exec("UPDATE app_keys SET kid = ?, version = ?, sealed = ? WHERE app = ?", kid.slice().buffer, version, sealed.slice().buffer, app);
    this.#host.copies?.put(ctx, sealed);
    this.#held.set(app, { record: row.record, version, kid, fk });
  }

  // A record whose row is going: a first version still unsent was never seen by the backend and simply goes; any other is followed by its delete.
  #release(app: string, row: Row): void {
    this.#sql.exec("DELETE FROM app_keys WHERE app = ?", app);
    const unsent = this.#unsent(row.record);
    if (row.version === 1 && unsent.length > 0) {
      return;
    }
    this.#host.copies?.drop(keyContext(row.record, row.version));
  }

  /**
   * A key record read back from the backend, for a Sylo made again: kept when the app has none here, or when it is the same record at a higher version than the one held; never when this
   * Sylo holds the app's key from another record or a later version (a record put back that a delete has not reached cannot take the place of the app's current key). Answers whether it
   * was kept. Needs `core`; a record that does not open, or does not read as the app's, is not kept.
   */
  restore(record: string, version: number, envelope: Uint8Array): "kept" | "refused" | "older" {
    return this.#host.storage.transactionSync(() => {
      this.#need();
      let plain: { v?: unknown; app?: unknown; kid?: unknown; key?: unknown };
      try {
        plain = JSON.parse(new TextDecoder().decode(this.#host.keys.open(keyContext(record, version), envelope)));
      } catch {
        return "refused";
      }
      const read = keyRecordOf(plain);
      if (read === undefined) {
        return "refused";
      }
      const { app, kid } = read;
      const held = this.#row(app);
      if (held !== undefined && (held.record !== record || held.version >= version)) {
        return "older";
      }
      this.#held.delete(app);
      if (held === undefined) {
        this.#sql.exec(
          "INSERT INTO app_keys (app, kid, record, version, sealed) VALUES (?, ?, ?, ?, ?)",
          app,
          kid.slice().buffer,
          record,
          version,
          envelope.slice().buffer,
        );
      } else {
        this.#sql.exec("UPDATE app_keys SET kid = ?, version = ?, sealed = ? WHERE app = ?", kid.slice().buffer, version, envelope.slice().buffer, app);
      }
      return "kept";
    });
  }
}
