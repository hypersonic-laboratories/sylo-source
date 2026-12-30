// The unlocked device (DESIGN-3 sections 2.4 and 2.6): the chain, the scope wraps, the proofs and the session, held in memory while the page is
// unlocked and dropped when it locks. It implements `UnlockedVault`, the interface the fill engine (PR8) consumes. Secrets stay in the crypto
// core behind handles: the scope secrets in the `WebDevice`, the keys at rest in `RestKey`s; this module sees public bytes and seals alone.

import type { BundleChain, RestKey, SyloCrypto, WebDevice } from "@sylo/crypto";
import { sign } from "./background.ts";
import { concat, sameBytes } from "./bytes.ts";
import type { SealedScope, WebDeviceCore } from "./core.ts";
import type { ClaimedSession, ProvenRequest, Relay, Tokens } from "./relay.ts";
import type { Store } from "./store.ts";

/** The names the store keeps (DESIGN-3 section 2.4). */
export const STORED = {
  device: "device",
  account: "account",
  background: "background",
  backgroundPk: "background-pk",
  passkeyPk: "passkey-pk",
  head: "head",
  credential: "sealed-credential",
  recipient: "sealed-recipient",
  scopes: "sealed-scopes",
  session: "sealed-session",
  seen: "sealed-seen",
  times: "byitself-times",
  pendingRetire: "pending-retire",
  /** The talk secrets the device's talk wraps gave it, each sealed under the purpose `talk` (crypto objects rule 390). */
  talk: "sealed-talk",
  /** The id of the device whose talk wraps this page refuses for good, its chats having been taken back (crypto objects rule 389). */
  talkRefused: "talk-refused",
  /** The device's id and the highest number of any own talk card the page checked on its chain: no make goes under a lower one (rule 390). */
  talkNewest: "talk-newest",
} as const;

/** The most an unlock lasts (client protocol rule 917, lock.ts). */
export const UNLOCK_MS = 12 * 60 * 60 * 1000;
/** A token with less than this left is renewed before use. */
const TOKEN_MARGIN_MS = 60_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What the fill engine consumes (PR8): everything an unlocked web device does, with no secret in it. */
export interface UnlockedVault {
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  /** The device's handle in the core; dropped at lock. */
  readonly webDevice: WebDevice;
  /** The newest verified chain. */
  chain(): BundleChain;
  /** The bundle and the scope wraps, again (rule 66: once on `wrong_recipient` or `key_mismatch`). */
  refresh(): Promise<void>;
  /** The web-unlock statement of this unlock. */
  statement(): Uint8Array;
  /** The web-resume proof for a connection, signed by the unlock key held in memory. */
  resume(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array>;
  /** The connection proof, signed by the background key. */
  connectionProof(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array>;
  /** A request proof for exactly this request, signed by the background key. */
  requestProof(method: string, target: string, body: Uint8Array): Promise<Uint8Array>;
  /** The session's tokens, renewed through `/auth/token` when near their end, and resealed. */
  tokens(): Promise<{ readonly backendToken: string; readonly edgeToken: string }>;
  /** The record versions seen (rule 123), sealed under the vault key. */
  seen(): Promise<Map<string, number>>;
  saveSeen(seen: Map<string, number>): Promise<void>;
  /** When this unlock ends at the latest, in milliseconds. */
  readonly until: number;
}

/** The device is no longer listed in the account's newest head: the page wipes without sending anything. */
export class DeviceRemoved extends Error {
  override readonly name = "DeviceRemoved";
}

/** A refresh that could not finish, with the relay's code. */
export class RefreshFailed extends Error {
  override readonly name = "RefreshFailed";
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** The sealed scopes as stored: a count, then for each the scope's name, its epoch and its sealed secret. */
export function encodeScopes(scopes: readonly SealedScope[]): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(scopes.length)];
  for (const each of scopes) {
    const name = encoder.encode(each.scope);
    const header = new Uint8Array(1 + name.length + 8);
    const view = new DataView(header.buffer);
    header[0] = name.length;
    header.set(name, 1);
    view.setUint32(1 + name.length, each.epoch);
    view.setUint32(5 + name.length, each.sealed.length);
    parts.push(header, each.sealed);
  }
  return concat(...parts);
}

export function decodeScopes(bytes: Uint8Array): readonly SealedScope[] | undefined {
  try {
    const out: SealedScope[] = [];
    let at = 1;
    const count = bytes[0];
    if (count === undefined) {
      return undefined;
    }
    for (let each = 0; each < count; each += 1) {
      const length = bytes[at];
      if (length === undefined) {
        return undefined;
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const scope = decoder.decode(bytes.subarray(at + 1, at + 1 + length));
      const epoch = view.getUint32(at + 1 + length);
      const size = view.getUint32(at + 5 + length);
      const start = at + 9 + length;
      if (start + size > bytes.length) {
        return undefined;
      }
      out.push({ scope, epoch, sealed: bytes.slice(start, start + size) });
      at = start + size;
    }
    return at === bytes.length ? out : undefined;
  } catch {
    return undefined;
  }
}

/** The session as sealed at rest. */
export function encodeSession(session: ClaimedSession): Uint8Array {
  return encoder.encode(JSON.stringify(session));
}

export function decodeSession(bytes: Uint8Array): ClaimedSession | undefined {
  try {
    const value: unknown = JSON.parse(decoder.decode(bytes));
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const { session, backendToken, edgeToken, expires, user } = value as Record<string, unknown>;
    return typeof session === "string" &&
      typeof backendToken === "string" &&
      typeof edgeToken === "string" &&
      typeof expires === "number" &&
      typeof user === "string"
      ? { session, backendToken, edgeToken, expires, user }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A request proof for exactly `request`, made with the background key: the digest, the body and message from the core, WebCrypto's signature
 * over the message, and the finished proof. Used by the unlocked device and, before there is one, by the join's `put_device`. */
export async function proveRequest(input: {
  readonly crypto: SyloCrypto;
  readonly core: WebDeviceCore;
  readonly account: Uint8Array;
  readonly bundle: Uint8Array;
  readonly background: CryptoKey;
  readonly backgroundPk: Uint8Array;
  readonly request: ProvenRequest;
  readonly at: number;
}): Promise<Uint8Array> {
  const digest = input.crypto.requestDigest(input.request);
  const prepared = input.core.prepareRequestProof({
    account: input.account,
    bundle: input.bundle,
    by: input.crypto.keyId("es256", input.backgroundPk),
    request: digest,
    at: input.at,
  });
  if (!prepared.ok) {
    throw new Error(prepared.code);
  }
  const signature = await sign(input.background, prepared.message);
  const finished = input.core.finishProof({ type: "request", body: prepared.body, key: input.backgroundPk, signature });
  if (!finished.ok) {
    throw new Error(finished.code);
  }
  return finished.proof;
}

export interface DeviceDeps {
  readonly crypto: SyloCrypto;
  readonly core: WebDeviceCore;
  readonly relay: Relay;
  readonly store: Store;
  readonly now: () => number;
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  readonly webDevice: WebDevice;
  readonly statement: Uint8Array;
  /** When the statement was made. */
  readonly at: number;
  /** The unlock key: signs resumes while unlocked; never stored, never exported. */
  readonly unlockKey: CryptoKey;
  readonly unlockPk: Uint8Array;
  readonly background: CryptoKey;
  readonly backgroundPk: Uint8Array;
  readonly passkeyPk: Uint8Array;
  readonly rest: { readonly unlock: RestKey; readonly vault: RestKey };
  readonly session: ClaimedSession;
  /** The newest head the page verified (the last stored), the pin's anchor. */
  readonly head: Uint8Array;
  /** The lock's own cap, in ms from now, when it is nearer than 12 hours. */
  readonly capMs?: number;
}

export class Device implements UnlockedVault {
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  readonly webDevice: WebDevice;
  readonly until: number;
  readonly #deps: DeviceDeps;
  readonly #id: Uint8Array;
  #chain: BundleChain | undefined;
  #head: Uint8Array;
  #session: ClaimedSession;
  #renewing: Promise<Tokens | undefined> | undefined;
  #refreshing: Promise<void> | undefined;
  #dropped = false;
  /** Whether the vault was dropped (a lock) while an await was pending: read through here so the check isn't folded away. */
  get #lost(): boolean {
    return this.#dropped;
  }

  constructor(deps: DeviceDeps) {
    this.#deps = deps;
    this.account = deps.account;
    this.device = deps.device;
    this.webDevice = deps.webDevice;
    this.#head = deps.head;
    this.#session = deps.session;
    this.until = deps.at + Math.min(UNLOCK_MS, deps.capMs ?? UNLOCK_MS);
    this.#id = deps.device;
  }

  chain(): BundleChain {
    if (this.#chain === undefined || this.#dropped) {
      throw new Error("the device holds no chain");
    }
    return this.#chain;
  }

  statement(): Uint8Array {
    return this.#deps.statement;
  }

  #keyId(pk: Uint8Array): Uint8Array {
    return this.#deps.crypto.keyId("es256", pk);
  }

  #bundle(): Uint8Array {
    return this.chain().last().head;
  }

  async #signed(
    prepared: { readonly ok: true; readonly body: Uint8Array; readonly message: Uint8Array } | { readonly ok: false; readonly code: string },
    key: CryptoKey,
  ): Promise<{ body: Uint8Array; signature: Uint8Array }> {
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    return { body: prepared.body, signature: await sign(key, prepared.message) };
  }

  async resume(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array> {
    const decoded = this.#deps.crypto.decodeObject("web-unlock", this.#deps.statement);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const prepared = this.#deps.crypto.prepareWebResume({ account: this.account, unlock: decoded.id, aud, challenge });
    const { body, signature } = await this.#signed(prepared, this.#deps.unlockKey);
    const finished = this.#deps.crypto.finishWebResume({ body, key: this.#deps.unlockPk, signature });
    if (!finished.ok) {
      throw new Error(finished.code);
    }
    return finished.resume;
  }

  async connectionProof(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array> {
    const prepared = this.#deps.core.prepareConnectionProof({
      account: this.account,
      bundle: this.#bundle(),
      by: this.#keyId(this.#deps.backgroundPk),
      aud,
      challenge,
    });
    const { body, signature } = await this.#signed(prepared, this.#deps.background);
    const finished = this.#deps.core.finishProof({ type: "connection", body, key: this.#deps.backgroundPk, signature });
    if (!finished.ok) {
      throw new Error(finished.code);
    }
    return finished.proof;
  }

  requestProof(method: string, target: string, body: Uint8Array): Promise<Uint8Array> {
    return proveRequest({
      crypto: this.#deps.crypto,
      core: this.#deps.core,
      account: this.account,
      bundle: this.#bundle(),
      background: this.#deps.background,
      backgroundPk: this.#deps.backgroundPk,
      request: { method, target, body },
      at: this.#deps.now(),
    });
  }

  async tokens(): Promise<{ readonly backendToken: string; readonly edgeToken: string }> {
    if (this.#session.expires - this.#deps.now() <= TOKEN_MARGIN_MS) {
      this.#renewing ??= this.#renew().finally(() => {
        this.#renewing = undefined;
      });
      await this.#renewing;
    }
    return { backendToken: this.#session.backendToken, edgeToken: this.#session.edgeToken };
  }

  async #renew(): Promise<Tokens | undefined> {
    const renewed = await this.#deps.relay.renew(this.#session.session);
    if (!renewed.ok) {
      throw new RefreshFailed(renewed.code);
    }
    this.#session = { ...this.#session, ...renewed.value };
    const sealed = this.#deps.rest.unlock.seal(encodeSession(this.#session));
    if (sealed.ok && !this.#dropped) {
      await this.#deps.store.replace({ [STORED.session]: sealed.sealed });
    }
    return renewed.value;
  }

  async seen(): Promise<Map<string, number>> {
    const stored = await this.#deps.store.get(STORED.seen);
    const out = new Map<string, number>();
    if (stored === undefined) {
      return out;
    }
    const opened = this.#deps.rest.vault.open(stored);
    if (!opened.ok) {
      return out;
    }
    try {
      const value: unknown = JSON.parse(decoder.decode(opened.plaintext));
      if (typeof value === "object" && value !== null) {
        for (const [id, version] of Object.entries(value)) {
          if (typeof version === "number") {
            out.set(id, version);
          }
        }
      }
    } catch {
      // Unreadable: nothing seen, which only makes the next check stricter to pass.
    } finally {
      opened.plaintext.fill(0);
    }
    return out;
  }

  async saveSeen(seen: Map<string, number>): Promise<void> {
    const sealed = this.#deps.rest.vault.seal(encoder.encode(JSON.stringify(Object.fromEntries(seen))));
    if (sealed.ok && !this.#dropped) {
      await this.#deps.store.replace({ [STORED.seen]: sealed.sealed });
    }
  }

  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one refresh, read from the chain to the stored rows.
  async #refresh(): Promise<void> {
    const { crypto, core, relay, store } = this.#deps;
    const { backendToken } = await this.tokens();
    const heads = await relay.getBundle(backendToken);
    if (!heads.ok) {
      throw new RefreshFailed(heads.code);
    }
    const pinned = crypto.decodeObject("bundle", this.#head);
    if (!pinned.ok) {
      throw new RefreshFailed("damaged");
    }
    const opened = crypto.openChain({ heads: heads.value, pinned: { account: this.account, seq: Number(pinned.object.seq), head: pinned.id } });
    if (!opened.ok) {
      throw new RefreshFailed("refused");
    }
    if (this.#lost) {
      opened.chain.drop();
      return;
    }
    if (!opened.chain.last().devices.some((each) => sameBytes(each.id, this.#id))) {
      opened.chain.drop();
      throw new DeviceRemoved("the account's head no longer lists this device");
    }
    this.#chain?.drop();
    this.#chain = opened.chain;
    const newest = heads.value.at(-1);
    if (newest !== undefined) {
      this.#head = newest;
    }
    const wraps = await relay.getScopeWraps(backendToken, this.device, (request: ProvenRequest) =>
      this.requestProof(request.method, request.target, request.body),
    );
    if (!wraps.ok) {
      throw new RefreshFailed(wraps.code);
    }
    const held = new Set(core.epochs(this.webDevice).map((each) => `${each.scope}/${each.epoch}`));
    let openedAny = false;
    for (const wrap of wraps.value) {
      if (held.has(`${wrap.scope}/${wrap.epoch}`)) {
        continue;
      }
      // A wrap the core refuses (`key_mismatch` against the signed head, say) is skipped: its scope stays at the epochs held.
      openedAny = core.openScopeWrap(this.webDevice, { chain: opened.chain, scope: wrap.scope, epoch: wrap.epoch, envelope: wrap.envelope }).ok || openedAny;
    }
    const rows: Record<string, Uint8Array> = {};
    if (newest !== undefined) {
      rows[STORED.head] = newest;
    }
    if (openedAny) {
      const sealed = core.sealRest(this.webDevice, this.#deps.rest);
      if (sealed.ok) {
        rows[STORED.scopes] = encodeScopes(sealed.scopes);
      }
    }
    if (Object.keys(rows).length > 0 && !this.#dropped) {
      await store.replace(rows);
    }
  }

  /** Drops everything held: the handle, the chain, the keys at rest. */
  drop(): void {
    this.#dropped = true;
    this.#chain?.drop();
    this.#chain = undefined;
    this.webDevice.drop();
    this.#deps.rest.unlock.drop();
    this.#deps.rest.vault.drop();
  }
}
