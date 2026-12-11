/**
 * The web's custody of the lock's secret (spec 2.3.3 step 2): `ls` sealed at rest under the key the passkey's PRF output over the `locked` salt gives, never under the
 * `unlock` output, so unlocking the web device does not open Locked. Every open is a fresh WebAuthn assertion with user verification required (the `PrfSource`); the PRF
 * output is wiped once the key is made, and the key and the secret live only in the core's handle and the returned bytes, which the caller wipes at relock.
 * This runs on the key page's origin; the app's origin never sees the PRF output or the sealed bytes.
 */
import type { RestKey, SyloCrypto } from "@sylo/crypto";
import { sameBytes, wipe } from "./bytes.ts";

/** The lock's secret as it is held while Locked is open. */
export type HeldLock = { readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array };

export type Unsealed = { readonly result: "passed"; readonly held: HeldLock } | { readonly result: "cancelled" | "failed" | "none" };

/** One WebAuthn assertion (user verification required) with the PRF extension evaluated over `salt`; undefined when cancelled, unverified, or the PRF is not there. */
export interface PrfSource {
  evaluate(salt: Uint8Array): Promise<{ readonly output: Uint8Array } | "cancelled" | "unsupported" | undefined>;
}

export interface SealedStore {
  read(): Promise<Uint8Array | undefined>;
  write(sealed: Uint8Array): Promise<void>;
  clear(): Promise<void>;
}

export type WebCore = Pick<SyloCrypto, "webPrfSalt" | "restKey">;

type Want = { readonly lock: Uint8Array; readonly kid: Uint8Array };

const names = (held: HeldLock, want: Want): boolean => sameBytes(held.lock, want.lock) && sameBytes(held.kid, want.kid);

const ID = 16;
const LS = 32;

export class WebLockCustody {
  readonly #core: WebCore;
  readonly #prf: PrfSource;
  readonly #store: SealedStore;
  readonly #device: Uint8Array;

  constructor(core: WebCore, deps: { prf: PrfSource; store: SealedStore; device: Uint8Array }) {
    this.#core = core;
    this.#prf = deps.prf;
    this.#store = deps.store;
    this.#device = deps.device;
  }

  async #key() {
    const asked = await this.#prf.evaluate(this.#core.webPrfSalt("locked"));
    if (asked === undefined || asked === "cancelled" || asked === "unsupported") {
      return asked === "unsupported" ? ("none" as const) : ("cancelled" as const);
    }
    const prf = asked.output;
    try {
      const made = this.#core.restKey({ prf, id: this.#device, purpose: "locked" });
      return made.ok ? made.restKey : ("failed" as const);
    } finally {
      prf.fill(0);
    }
  }

  /** Seals `held` under a fresh check's key. False when the check did not pass. */
  async keep(held: HeldLock): Promise<boolean> {
    if (held.lock.length !== ID || held.kid.length !== ID || held.ls.length !== LS) {
      return false;
    }
    const key = await this.#key();
    if (typeof key === "string") {
      return false;
    }
    const plain = new Uint8Array(ID + ID + LS);
    plain.set(held.lock, 0);
    plain.set(held.kid, ID);
    plain.set(held.ls, ID + ID);
    try {
      const sealed = key.seal(plain);
      if (!sealed.ok) {
        return false;
      }
      await this.#store.write(sealed.sealed);
      return true;
    } finally {
      plain.fill(0);
      key.drop();
    }
  }

  async unseal(): Promise<Unsealed> {
    const sealed = await this.#store.read();
    if (sealed === undefined) {
      return { result: "none" };
    }
    const key = await this.#key();
    if (typeof key === "string") {
      return { result: key };
    }
    try {
      return this.#openSealed(key, sealed);
    } finally {
      key.drop();
    }
  }

  #openSealed(key: RestKey, sealed: Uint8Array): Unsealed {
    const opened = key.open(sealed);
    if (!opened.ok) {
      return { result: "failed" };
    }
    const all = opened.plaintext;
    if (all.length !== ID + ID + LS) {
      all.fill(0);
      return { result: "failed" };
    }
    const held = { lock: all.slice(0, ID), kid: all.slice(ID, ID + ID), ls: all.slice(ID + ID) };
    all.fill(0);
    return { result: "passed", held };
  }

  /**
   * Opens the copy of the lock `want` names, picking it up from the vault when none is kept for it (none at all, one for another lock, or one for an older key id), all under
   * one check: `find` gives the vault's item for `want` (this wipes its secret) and it is sealed under the same check's key, replacing what was kept. With nothing kept and
   * nothing in the vault no check is asked. Cancelling keeps nothing.
   */
  async openOrAdopt(want: Want, find: () => Promise<HeldLock | undefined>): Promise<Unsealed> {
    const sealed = await this.#store.read();
    let found: HeldLock | undefined;
    try {
      if (sealed === undefined) {
        found = await find();
        if (found === undefined || !names(found, want)) {
          return { result: "none" };
        }
      }
      const key = await this.#key();
      if (typeof key === "string") {
        return { result: key };
      }
      try {
        const kept = sealed === undefined ? undefined : this.#keptFor(key, sealed, want);
        if (kept !== undefined) {
          return kept;
        }
        found ??= await find();
        return found === undefined || !names(found, want) ? { result: "none" } : await this.#adopt(key, found);
      } finally {
        key.drop();
      }
    } finally {
      wipe(found?.ls);
    }
  }

  /** The kept copy when it opens and names `want`; undefined for one that does not (its secret wiped) or will not open. */
  #keptFor(key: RestKey, sealed: Uint8Array, want: Want): Unsealed | undefined {
    const kept = this.#openSealed(key, sealed);
    if (kept.result !== "passed") {
      return undefined;
    }
    if (names(kept.held, want)) {
      return kept;
    }
    wipe(kept.held.ls);
    return undefined;
  }

  /** Seals a copy of `found` under `key`, replacing what was kept, and gives that copy. */
  async #adopt(key: RestKey, found: HeldLock): Promise<Unsealed> {
    const held = { lock: found.lock.slice(), kid: found.kid.slice(), ls: found.ls.slice() };
    const plain = new Uint8Array(ID + ID + LS);
    plain.set(held.lock, 0);
    plain.set(held.kid, ID);
    plain.set(held.ls, ID + ID);
    try {
      const sealed = key.seal(plain);
      if (!sealed.ok) {
        wipe(held.ls);
        return { result: "failed" };
      }
      await this.#store.write(sealed.sealed);
      return { result: "passed", held };
    } catch (error) {
      wipe(held.ls);
      throw error;
    } finally {
      plain.fill(0);
    }
  }

  forget(): Promise<void> {
    return this.#store.clear();
  }
}
