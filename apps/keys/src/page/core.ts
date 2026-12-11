// The crypto core's operations for a web device that the key page uses beyond the pairing and the unlock statement (DESIGN-3 section 1,
// "PR7w"): the device behind a handle, sealed and opened at rest, scope wraps opened, proofs made for the background key to sign, and the
// retire statement. Every one takes a handle and gives back only public bytes, sealed bytes or seals: no scope secret, recipient secret, PRF
// output or vault plaintext crosses into this page. The page codes against this interface; `realCore` adapts the core's bindings to it and
// `core.fixture.ts` fakes it for tests.

import type { BundleChain, Prepared, RestKey, Result, SyloCrypto, WebDevice } from "@sylo/crypto";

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

const REQUIRED = ["prepareWebRequestProof", "prepareWebConnectionProof", "finishWebProof", "prepareRetire", "finishRetire", "openRest"] as const;

/** The core's bindings as a `WebDeviceCore`, or undefined for a core that lacks them. */
export function realCore(crypto: SyloCrypto): WebDeviceCore | undefined {
  const bound = crypto as unknown as Partial<WebBindings>;
  if (REQUIRED.some((name) => typeof bound[name] !== "function")) {
    return undefined;
  }
  const core = crypto as unknown as WebBindings;
  const on = (device: WebDevice): WebDeviceBindings => device as unknown as WebDeviceBindings;
  return {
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
