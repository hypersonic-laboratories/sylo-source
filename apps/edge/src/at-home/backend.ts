// What a home's Sylo takes for its backend: the same object the edge's Sylo calls, whose records and blobs stay in this object's storage and
// the home's blob folder, while the account's routes (its chain, intents, cancels, the Unlock Log, notifications, its plan's limit) go to the keeper.

import { type CompiledModule, type Environment, SyloCrypto } from "@sylo/crypto";
import { type ApiErrorCode, errorStatuses, type responseSchemas } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { coreCancelRecords } from "../cancels.ts";
import { type BackendAnswer, type Parsed, type RecordAnswer, type RecordsPage, SyloBackend } from "../sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { BlobPlaces } from "./blob-places.ts";
import { homeVolume, LocalBlobs } from "./blobs.ts";
import { LocalIntents } from "./intents.ts";
import { KeeperClient } from "./keeper.ts";
import { type EnvelopeContext, LocalRecords } from "./records.ts";

/** The bindings a home gives its Sylo, which apps/home's workerd configuration makes. */
export interface HomeEnv {
  /** The home's blob folder, a writable disk service only this Worker reaches. */
  readonly HOME_BLOBS?: Fetcher;
  /** Set by a home built for a system whose workerd can't read a folder, Windows's. */
  readonly HOME_BLOBS_UNLISTED?: string;
  /** The keeper, the desktop app's background process, on a unix socket only it and this runtime use. */
  readonly HOME_KEEPER?: Fetcher;
  /** The environment of the account's backend: the app's channel. */
  readonly HOME_ENVIRONMENT?: string;
  /** The edge the tunnel opens to: its service, which reaches public addresses alone, and its origin, as the app's build names it. */
  readonly HOME_EDGE?: Fetcher;
  readonly HOME_EDGE_ORIGIN?: string;
  /** The app's version the runtime was built with, which the tunnel's hello names (the home spec, rule 4). */
  readonly HOME_VERSION?: string;
}

/** An envelope's header, read without a key (crypto objects spec, rule 48) from its first bytes, so a large blob never passes into the core whole. */
export function envelopeContext(core: SyloCrypto): (envelope: Uint8Array) => EnvelopeContext {
  return (envelope) => {
    const decoded = core.decodeEnvelopeHeader(envelope.subarray(0, 4096), envelope.length);
    if (!decoded.ok) {
      return { ok: false, code: decoded.code };
    }
    const ctx = decoded.object.ctx;
    return typeof ctx === "object" && ctx !== null && !(ctx instanceof Uint8Array) && !Array.isArray(ctx)
      ? { ok: true, ctx: ctx as Readonly<Record<string, unknown>>, auth: decoded.object.auth === true }
      : { ok: false, code: "invalid_envelope" };
  };
}

/** A refusal as the backend answers one, with its code's status (backend API spec, rule 8). */
function refused(code: ApiErrorCode, detail?: string): BackendAnswer<never> {
  return { ok: false, status: errorStatuses[code], code, ...(detail === undefined ? {} : { detail }) };
}

export class HomeBackend extends SyloBackend {
  readonly records: LocalRecords;
  readonly blobs: LocalBlobs;
  readonly #intents: LocalIntents;
  readonly #keys: SyloKeys;
  readonly #storage: DurableObjectStorage;

  constructor(records: LocalRecords, blobs: LocalBlobs, keeper: KeeperClient, keys: SyloKeys, storage: DurableObjectStorage) {
    super(keeper, keys);
    this.records = records;
    this.blobs = blobs;
    this.#intents = new LocalIntents(storage);
    this.#keys = keys;
    this.#storage = storage;
  }

  /**
   * What the person keeps, counted as the backend counts a cloud Sylo's (the home spec, rule 38): this store's records and blobs, with the shares that are
   * memory and files. The plan's limit and reserve come from the backend, asked as a host, whose own count is the account's backups and vault: the
   * backups are copies of this store, so they aren't counted again.
   */
  override async usage(_intent: Parameters<SyloBackend["usage"]>[0]): ReturnType<SyloBackend["usage"]> {
    const account = await this.usageAsHost();
    if (!account.ok) {
      return account;
    }
    const records = this.records.counted();
    const blobs = this.blobs.counted();
    const { limit, reserve } = account.body;
    return { ok: true, body: { used: records.used + blobs.used, limit, reserve, memory: records.memory + blobs.memory, files: records.files + blobs.files } };
  }

  /**
   * An intent's registration, answered here as the backend answers `post_intent` (backend API spec, rule 27; the home spec, rule 34): decoded, a
   * renewal's root looked up among the intents this home registered, then checked with the core in the reader role against the pinned chain and
   * this object's cancel records, a renewal with that root. Nothing is read at the backend under an intent at home, so nothing is sent there.
   */
  override register(intent: { readonly bytes: Uint8Array }): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_intent>>> {
    return Promise.resolve(this.#register(intent.bytes));
  }

  #register(bytes: Uint8Array): BackendAnswer<Parsed<typeof responseSchemas.post_intent>> {
    const decoded = this.#keys.decodeObject("intent", bytes);
    if (!decoded.ok) {
      return refused("intent_refused", decoded.code);
    }
    const { kind, parent } = decoded.object;
    // A hands intent names no scope and has no read budget, so it is never registered (backend API spec, rule 143).
    if (kind === "hands") {
      return refused("intent_refused", "wrong_audience");
    }
    const root = kind === "renewal" && parent instanceof Uint8Array ? this.#intents.root(parent) : undefined;
    if (kind === "renewal" && root === undefined) {
      return refused("unknown_intent");
    }
    const cancelled = coreCancelRecords(this.#storage);
    const verified = this.#keys.verifyAsReader({ intent: bytes, cancelled, ...(root === undefined ? {} : { parent: root.intent }) });
    if (!verified.ok) {
      return refused("intent_refused", verified.code);
    }
    // A renewal's budget is its root's (rule 28); every other kind a registration takes carries its own.
    const reads = verified.reads ?? root?.reads;
    if (reads === undefined) {
      throw new Error("the core verified an intent with no read budget that renews none");
    }
    this.#intents.keep({ id: verified.id, kind: verified.kind, bytes, reads, exp: verified.exp });
    return {
      ok: true,
      body: {
        id: encodeBase64url(verified.id),
        kind: verified.kind,
        scopes: verified.scopes.map(({ scope, epoch }) => ({ scope, epoch })),
        nbf: verified.nbf,
        exp: verified.exp,
        reads,
        used: 0,
        ...(verified.renews === null ? {} : { parent: encodeBase64url(verified.renews) }),
      },
    };
  }

  /** A home's backend over `storage`, with a keyless core of `environment` for envelope headers, and the keeper `env` binds. */
  static open(storage: DurableObjectStorage, env: HomeEnv, module: CompiledModule, environment: Environment, account: string, keys: SyloKeys): HomeBackend {
    const context = envelopeContext(SyloCrypto.instantiate(module, { environment }));
    return new HomeBackend(
      new LocalRecords(storage, context),
      new LocalBlobs(storage, new BlobPlaces(storage, env.HOME_KEEPER, homeVolume(env)), context),
      new KeeperClient(env.HOME_KEEPER, account),
      keys,
      storage,
    );
  }

  // Records and blobs are read and written under keys this object holds; reading them at home spends no backend read and logs none, which the
  // home spec settles with the Unlock Log.

  override changeset(_intent: LiveIntent, body: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_changeset>>> {
    return this.records.changeset(body);
  }

  override getRecord(_intent: LiveIntent, scope: string, kind: string, id: string): Promise<BackendAnswer<RecordAnswer>> {
    return Promise.resolve(this.records.getRecord(scope, kind, id));
  }

  override listRecords(_intent: LiveIntent, scope: string, kind: string, after: string | undefined): Promise<BackendAnswer<RecordsPage>> {
    return Promise.resolve(this.records.listRecords(scope, kind, after));
  }

  override putBlob(_intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.put_blob>>> {
    return this.blobs.put(id, envelope);
  }

  override getBlob(_intent: LiveIntent, id: string): Promise<BackendAnswer<Uint8Array>> {
    return this.blobs.get(id);
  }

  override deleteBlob(_intent: LiveIntent, id: string, idem: string): Promise<BackendAnswer<Parsed<typeof responseSchemas.delete_blob>>> {
    return this.blobs.delete(id, idem);
  }
}

/** The places a home's blobs are kept in, for a backend that is a home's: none for any other. */
export function placesOf(backend: SyloBackend | undefined): BlobPlaces | undefined {
  return backend instanceof HomeBackend ? backend.blobs.places : undefined;
}
