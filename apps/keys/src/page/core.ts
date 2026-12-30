// The crypto core's operations for a web device that the key page uses beyond the pairing and the unlock statement (DESIGN-3 section 1,
// "PR7w"): the device behind a handle, sealed and opened at rest, scope wraps opened, proofs made for the background key to sign, and the
// retire statement. Every one takes a handle and gives back only public bytes, sealed bytes or seals: no scope secret, recipient secret, PRF
// output or vault plaintext crosses into this page. The page codes against this interface; `realCore` adapts the core's bindings to it and
// `core.fixture.ts` fakes it for tests.

import {
  type BundleChain,
  type Prepared,
  type RestKey,
  type Result,
  type SyloCrypto,
  type Talk,
  type TalkCard,
  WebDevice,
  type WebTalkKeys,
} from "@sylo/crypto";

/** A scope's sealed secret at one epoch, as `sealRest` gives it and `openRest` takes it back. */
export interface SealedScope {
  readonly scope: string;
  readonly epoch: number;
  readonly sealed: Uint8Array;
}

/** A proof's kind: a request's (rule 47) or a connection's (rule 51). */
export type ProofType = "request" | "connection";

export interface WebDeviceCore {
  /** The device's recipient under the `unlock` key and its scope secrets sealed for storage: `vault` scopes under the `vault` key, any other
   * under the `unlock` key. `wrong_device` for keys of another device, `invalid_key` for a key of the wrong purpose. */
  sealRest(
    device: WebDevice,
    keys: { readonly unlock: RestKey; readonly vault: RestKey },
  ): Result<{ readonly recipient: Uint8Array; readonly scopes: readonly SealedScope[] }>;
  /** The device rebuilt from its stored rows, `open_failed` when a row doesn't open (a `vault` row under the `unlock` key is one). */
  openRest(input: {
    readonly id: Uint8Array;
    readonly account: Uint8Array;
    readonly unlock: RestKey;
    readonly vault: RestKey;
    readonly recipient: Uint8Array;
    readonly scopes: readonly SealedScope[];
  }): Result<{ readonly webDevice: WebDevice }>;
  /** Opens a scope wrap the backend served against the identity-signed head (`key_mismatch` for a planted one) and holds the secret. */
  openScopeWrap(
    device: WebDevice,
    input: { readonly chain: BundleChain; readonly scope: string; readonly epoch: number; readonly envelope: Uint8Array },
  ): Result<{ readonly scope: string; readonly epoch: number }>;
  /** The epochs the device holds a secret of. */
  epochs(device: WebDevice): readonly { readonly scope: string; readonly epoch: number }[];
  /** A request proof's body and message (rule 47), over the request's digest; the nonce is made in the core. */
  prepareRequestProof(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly request: Uint8Array;
    readonly at: number;
  }): Result<Prepared>;
  /** A connection proof's body and message (rule 51) for the edge's challenge. */
  prepareConnectionProof(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly aud: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<Prepared>;
  /** The proof from its body and the background key's signature (raw r and s) under `key` (65 bytes). */
  finishProof(input: {
    readonly type: ProofType;
    readonly body: Uint8Array;
    readonly key: Uint8Array;
    readonly signature: Uint8Array;
  }): Result<{ readonly proof: Uint8Array }>;
  /** A web device's own retire (rule 258): the body and message the background key signs, and the statement from the signature. */
  prepareRetire(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly device: Uint8Array;
    readonly at: number;
  }): Result<Prepared>;
  finishRetire(input: { readonly body: Uint8Array; readonly key: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly cancel: Uint8Array }>;
  /** A Locked statement's body (`lock-open` or `lock-put`, rule 305) for the web entry's passkey to sign, and the challenge (base64url of
   * `H(T("sylo/v1/signed", body))`) its assertion is asked for. Undefined where the module lacks it (the page then signs none: `unsupported`). */
  prepareLockStatement?(input: LockStatementInput): Result<{ readonly body: Uint8Array; readonly challenge: string }>;
  /** The statement from its body and the passkey's assertion over the challenge (signature, `authenticatorData`, `clientDataJSON`), as rule 248 reads it. */
  finishLockStatement?(input: {
    readonly kind: "open" | "put";
    readonly body: Uint8Array;
    readonly sig: Uint8Array;
    readonly ad: Uint8Array;
    readonly cd: Uint8Array;
  }): Result<{ readonly statement: Uint8Array }>;
  /** A browser's chats (crypto objects rules 389 and 390, change `web-talk`, core 7). Undefined where the module lacks them: the page then holds no
   * talk secret and answers every chat op `no_chats`. */
  readonly talk?: WebTalkCore;
}

/**
 * A web device's talk handle (crypto objects rule 390), holding the talk secret `t` of one talk record and the chat secrets opened or made with it.
 * Exactly the calls the client protocol's rule 1176 lists, each the core's own: no call gives a secret's bytes. The others the core's `Talk` has
 * (the phone's alert keys, a group's beginning, member entries, a wrap) are not named here, so the page has no way to reach them.
 */
export type TalkHandle = Pick<
  Talk,
  | "openKeySet"
  | "openMessage"
  | "openInvite"
  | "openGroupName"
  | "openMemberName"
  | "makeKeySet"
  | "sealMessage"
  | "makeRemoval"
  | "makeCardEntries"
  | "makeAlert"
  | "makeGroupAlert"
  | "drop"
>;

/** A talk handle with the public keys it gives: the number of its record, and `pk` and `spk`, by which the page finds the card it fits. */
export interface OpenedTalk {
  readonly keys: WebTalkKeys;
  readonly talk: TalkHandle;
}

export interface WebTalkCore {
  /** Opens a talk wrap the backend served for this device, under its own account and id (rule 389). That it opens proves nothing: the handle signs
   * and seals only under a card its account's identity signed for its keys. */
  openTalkWrap(device: WebDevice, input: { readonly rotations: number; readonly n: number; readonly envelope: Uint8Array }): Result<OpenedTalk>;
  /** The handle's talk secret sealed for storage under `rest`, this device's key of the purpose `talk` (rule 390). Nothing in it is a secret. */
  sealTalkRest(device: WebDevice, input: { readonly talk: TalkHandle; readonly rest: RestKey }): Result<{ readonly sealed: Uint8Array }>;
  /** What `sealTalkRest` sealed for the record of `rotations` and `n`, opened again to a handle; `open_failed` for another number's or key's. */
  openTalkRest(
    device: WebDevice,
    input: { readonly rest: RestKey; readonly rotations: number; readonly n: number; readonly sealed: Uint8Array },
  ): Result<OpenedTalk>;
  /** A talk card of the account's own, checked on `chain`, the page's own verified chain (rule 376). */
  verifyOwnTalkCard(chain: BundleChain, card: Uint8Array): Result<TalkCard>;
  /** A device-cache envelope of the page's store of chats (rule 199), under the epoch of `vault` current at `now` on `chain`, for this device and
   * `slot`. Undefined where the module has no such seal for a web device: `chats_seal` and `chats_open` are then `unsupported`. */
  sealChats?(
    device: WebDevice,
    input: { readonly chain: BundleChain; readonly slot: string; readonly plaintext: Uint8Array; readonly now: number },
  ): Result<{ readonly sealed: Uint8Array }>;
  openChats?(
    device: WebDevice,
    input: { readonly chain: BundleChain; readonly slot: string; readonly envelope: Uint8Array },
  ): Result<{ readonly plaintext: Uint8Array }>;
}

/** What a Locked statement names: the account's head, this device and its passkey's key id (`by`), the lock and its key id, the items, and for an opening the
 * request's `work` and the activation key's id. */
export interface LockStatementInput {
  readonly kind: "open" | "put";
  readonly account: Uint8Array;
  readonly bundle: Uint8Array;
  readonly device: Uint8Array;
  readonly by: Uint8Array;
  readonly lock: Uint8Array;
  readonly kid: Uint8Array;
  readonly items: readonly string[];
  readonly work?: string;
  readonly activation?: Uint8Array;
  readonly nbf: number;
  readonly exp: number;
}

/** The bindings PR7w adds to `SyloCrypto` and `WebDevice` (DESIGN-3 section 1). Until its module is the one this page loads, a core without
 * them makes `realCore` return undefined and the page refuses to join (`unsupported`). */
export interface WebBindings {
  prepareWebRequestProof(input: { account: Uint8Array; bundle: Uint8Array; by: Uint8Array; request: Uint8Array; at: number }): Result<Prepared>;
  prepareWebConnectionProof(input: { account: Uint8Array; bundle: Uint8Array; by: Uint8Array; aud: Uint8Array; challenge: Uint8Array }): Result<Prepared>;
  finishWebProof(input: { type: ProofType; body: Uint8Array; key: Uint8Array; signature: Uint8Array }): Result<{ proof: Uint8Array }>;
  prepareRetire(input: { account: Uint8Array; bundle: Uint8Array; by: Uint8Array; device: Uint8Array; at: number }): Result<Prepared>;
  finishRetire(input: { body: Uint8Array; key: Uint8Array; signature: Uint8Array }): Result<{ cancel: Uint8Array }>;
  openRest: WebDeviceCore["openRest"];
  prepareWebLockStatement: NonNullable<WebDeviceCore["prepareLockStatement"]>;
  finishWebLockStatement: NonNullable<WebDeviceCore["finishLockStatement"]>;
}

export interface WebDeviceBindings {
  sealRest(keys: { unlock: RestKey; vault: RestKey }): ReturnType<WebDeviceCore["sealRest"]>;
  openScopeWrap(input: { chain: BundleChain; scope: string; epoch: number; envelope: Uint8Array }): ReturnType<WebDeviceCore["openScopeWrap"]>;
  epochs(): readonly { scope: string; epoch: number }[];
}

/** The talk calls of change `web-talk` on the core's `WebDevice` (core 7). */
interface WebTalkBindings {
  openTalkWrap(input: { rotations: number; n: number; envelope: Uint8Array }): Result<{ keys: WebTalkKeys; talk: Talk }>;
  sealTalkRest(input: { talk: Talk; rest: RestKey }): Result<{ sealed: Uint8Array }>;
  openTalkRest(input: { rest: RestKey; rotations: number; n: number; sealed: Uint8Array }): Result<{ keys: WebTalkKeys; talk: Talk }>;
}

/** The device-cache seal of a web device's store of chats (rule 199; the client protocol's rule 1176), on a module that has it. */
interface WebChatsBindings {
  sealChats(input: { chain: BundleChain; slot: string; plaintext: Uint8Array; now: number }): Result<{ sealed: Uint8Array }>;
  openChats(input: { chain: BundleChain; slot: string; envelope: Uint8Array }): Result<{ plaintext: Uint8Array }>;
}

const CHATS_REQUIRED = ["sealChats", "openChats"] as const;

const TALK_REQUIRED = ["openTalkWrap", "sealTalkRest", "openTalkRest"] as const;

/** The talk calls as a `WebTalkCore`, or undefined for a module without them. A handle is only ever one the core gave back, so `sealTalkRest` takes the
 * core's own `Talk` it was. `sealChats` and `openChats` are the core's own device-cache seal for a web device, and stay undefined on a module without it. */
function realTalk(): WebTalkCore | undefined {
  const bound = WebDevice.prototype as unknown as Partial<WebTalkBindings>;
  if (TALK_REQUIRED.some((name) => typeof bound[name] !== "function")) {
    return undefined;
  }
  const on = (device: WebDevice): WebTalkBindings => device as unknown as WebTalkBindings;
  const chats = WebDevice.prototype as unknown as Partial<WebChatsBindings>;
  const onChats = (device: WebDevice): WebChatsBindings => device as unknown as WebChatsBindings;
  // Only the named members go to the core.
  const sealChats: NonNullable<WebTalkCore["sealChats"]> = (device, { chain, slot, plaintext, now }) =>
    onChats(device).sealChats({ chain, slot, plaintext, now });
  const openChats: NonNullable<WebTalkCore["openChats"]> = (device, { chain, slot, envelope }) => onChats(device).openChats({ chain, slot, envelope });
  return {
    openTalkWrap: (device, input) => on(device).openTalkWrap(input),
    sealTalkRest: (device, input) => on(device).sealTalkRest({ talk: input.talk as Talk, rest: input.rest }),
    openTalkRest: (device, input) => on(device).openTalkRest(input),
    verifyOwnTalkCard: (chain, card) => chain.verifyOwnTalkCard(card),
    ...(CHATS_REQUIRED.every((name) => typeof chats[name] === "function") ? { sealChats, openChats } : {}),
  };
}

const REQUIRED = ["prepareWebRequestProof", "prepareWebConnectionProof", "finishWebProof", "prepareRetire", "finishRetire", "openRest"] as const;

/** The core's bindings as a `WebDeviceCore`, or undefined for a core that lacks them. */
export function realCore(crypto: SyloCrypto): WebDeviceCore | undefined {
  const bound = crypto as unknown as Partial<WebBindings>;
  if (REQUIRED.some((name) => typeof bound[name] !== "function")) {
    return undefined;
  }
  const core = crypto as unknown as WebBindings;
  const on = (device: WebDevice): WebDeviceBindings => device as unknown as WebDeviceBindings;
  const talk = realTalk();
  return {
    ...(talk === undefined ? {} : { talk }),
    sealRest: (device, keys) => on(device).sealRest(keys),
    openRest: (input) => core.openRest(input),
    openScopeWrap: (device, input) => on(device).openScopeWrap(input),
    epochs: (device) => on(device).epochs(),
    prepareRequestProof: (input) => core.prepareWebRequestProof(input),
    prepareConnectionProof: (input) => core.prepareWebConnectionProof(input),
    finishProof: (input) => core.finishWebProof(input),
    prepareRetire: (input) => core.prepareRetire(input),
    finishRetire: (input) => core.finishRetire(input),
    ...(typeof bound.prepareWebLockStatement === "function" && typeof bound.finishWebLockStatement === "function"
      ? { prepareLockStatement: (input) => core.prepareWebLockStatement(input), finishLockStatement: (input) => core.finishWebLockStatement(input) }
      : {}),
  };
}
