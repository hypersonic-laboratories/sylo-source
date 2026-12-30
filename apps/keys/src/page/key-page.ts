// The key page's keys and device (crypto objects rules 246 to 259; client protocol rule 917; DESIGN-3 section 2): joining as a web device
// through the person's phone, unlocking with the passkey (one assertion, one salt), the idle lock, and retiring on sign-out. The keys at rest
// are held in the crypto core behind handles; the PRF output is wiped as soon as both keys are derived from it, and the keys are dropped
// when the page locks.
//
// The device is held only at the end of an unlock that no lock overtook. Everything derived is dropped on every other path: a refusal, a
// throw, or a lock that came while the person was answering the passkey prompt, which the lock wins. A lock reaches an unlock still under way
// and drops what it has where it stands: the ceremony checks the lock after each of its awaits and opens nothing after one.
//
// From change `key-page-chats` (client protocol rule 1176) the unlock's one PRF output also makes the key of the purpose `talk`, which opens the talk
// secrets the device kept (chats.ts); the page then reads its talk wraps. The talk handles are dropped with the rest at every lock.

import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type Background, makeUnlockKey } from "./background.ts";
import { sameBytes, toBase64url, wipe } from "./bytes.ts";
import type { Ceremonies, ClickLike, Words } from "./ceremony.ts";
import { ChatKeys, type ChatsOutcome } from "./chats.ts";
import type { LockStatementInput, WebDeviceCore } from "./core.ts";
import { Device, DeviceRemoved, decodeScopes, decodeSession, RefreshFailed, STORED, type UnlockedVault } from "./device.ts";
import { runJoin } from "./join.ts";
import { type Clock, IdleLock, type Timers } from "./lock.ts";
import { type HeldLock, type PrfSource, WebLockCustody } from "./lock-custody.ts";
import type { LockedRelay } from "./locked-relay.ts";
import { type Asserted, assertionOptions, type Bytes, readAssertion } from "./passkey.ts";
import { type ChatsAsk, type Code, type Result, type SignAsk, type State, signable } from "./protocol.ts";
import type { Relay } from "./relay.ts";
import { resendPending, signRetire, wipeKeepingRetire } from "./retire.ts";
import type { Button, Sheet } from "./sheet.ts";
import type { SigninHost } from "./signin-sheet.ts";
import type { Store } from "./store.ts";

export type { UnlockedVault } from "./device.ts";
export type { Store } from "./store.ts";

const ID_LEN = 16;

/** Where the sealed lock secret is kept, in this origin's own storage. */
const LOCK_LS = "lock-ls";
/** How far ahead of the page's clock a statement's start may be. */
const SIGN_SKEW_MS = 30_000;

/** The fill session's answer to the app's `signin`: given the task and the page's means to draw the card and check the person, what became of it. */
/** The lock's vault item for `want`, opened (the caller wipes `ls`), or undefined where the vault holds none for it. */
export type LockFinder = (want: { readonly lock: Uint8Array; readonly kid: Uint8Array }) => Promise<HeldLock | undefined>;
export type RelayHandler = (wire: string) => ReturnType<LockedRelay["relay"]>;

/** How the sign-in card ends, in the code the app is told. */
export type SigninResult = { readonly ok: true } | { readonly ok: false; readonly code: Code };

export type SigninHandler = (run: string, host: SigninHost) => Promise<SigninResult>;

/** The bytes of a fresh challenge for the check before a sign-in. */
const CHALLENGE_LEN = 32;

export type Outcome = { readonly ok: true; readonly result: Result } | { readonly ok: false; readonly code: Code };

const refuse = (code: Code): Outcome => ({ ok: false, code });

function errorName(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "name") : undefined;
}

/** Whether a WebAuthn call failed because the person cancelled or the browser timed out, rather than for a fault. */
function cancelled(error: unknown): boolean {
  const name = errorName(error);
  return name === "NotAllowedError" || name === "AbortError";
}

/** The refusal for a Locked secret that didn't open: `why` is the check's own refusal when it had one. */
function unsealedCode(result: "cancelled" | "failed" | "none", why: Code | undefined): Code {
  if (result === "failed") {
    return "damaged";
  }
  return why ?? (result === "none" ? "none" : "cancelled");
}

export interface KeyPageDeps {
  readonly crypto: SyloCrypto;
  /** The core's web-device operations; undefined where the module lacks them (the page then offers no device: `unsupported`). */
  readonly core: WebDeviceCore | undefined;
  readonly store: Store;
  readonly relay: Relay;
  readonly sheet: Sheet;
  readonly ceremonies: Ceremonies;
  readonly random: (length: number) => Bytes;
  readonly rpId: string;
  readonly timers: Timers;
  readonly minutes?: number;
  readonly clock?: Clock;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  /** The deployment, and whether its build pins release keys (a service worker): a vault-holding device on an unsigned page is refused on
   * production and staging (SPEC 3, the delivery gate). */
  readonly environment: "production" | "staging" | "preview" | "local";
  readonly signed: boolean;
  /** Whether a platform authenticator that verifies the person is here (`isUserVerifyingPlatformAuthenticatorAvailable`). */
  readonly platformAvailable: () => Promise<boolean>;
  readonly background?: () => Promise<Background>;
}

export class KeyPage {
  readonly #deps: KeyPageDeps;
  readonly #lock: IdleLock;
  readonly #now: () => number;
  #vault: Device | undefined;
  /** The unlocked device's talk handles (rule 1176): dropped with it at every lock. */
  #chats: ChatKeys | undefined;
  /** The device an unlocked page's keys were derived for, to compare with the store's. */
  #vaultDevice: Uint8Array | undefined;
  /** The id of this device's own passkey credential, opened at the unlock: what the check before a sign-in must find in an assertion. Dropped at the lock. */
  #credentialId: Uint8Array | undefined;
  #signin: SigninHandler | undefined;
  #finder: LockFinder | undefined;
  #relay: RelayHandler | undefined;
  /** What a ceremony has derived and not yet held: a lock drops it. */
  #pending: { drop(): void }[] = [];
  /** The ceremony running, if any; a lock lets go of it, so a store that hangs doesn't leave the page `busy`. */
  #running: symbol | undefined;
  /** The join under way: the person closing the panel (`cancel`) or a lock aborts it. */
  #joining: AbortController | undefined;
  /** Moves on at every lock: a ceremony that began before it holds nothing. */
  #generation = 0;
  #knownDevice = false;
  /** Whether a device was stored when last looked: read through here, as it changes across awaits. */
  get #known(): boolean {
    return this.#knownDevice;
  }
  readonly #stateListeners = new Set<(state: State) => void>();
  readonly #unlocked = new Set<(vault: UnlockedVault) => void>();
  readonly #locked = new Set<() => void>();

  constructor(deps: KeyPageDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#lock = new IdleLock(deps.timers, () => this.lock(), deps.minutes, deps.clock);
    // The storage going from under the page (deleted, upgraded or closed) takes the keys with it.
    deps.store.onLost?.(() => this.lock());
  }

  /** Calls `listener` with each state the page changes to. */
  onState(listener: (state: State) => void): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  onUnlocked(listener: (vault: UnlockedVault) => void): () => void {
    this.#unlocked.add(listener);
    return () => this.#unlocked.delete(listener);
  }

  onLocked(listener: () => void): () => void {
    this.#locked.add(listener);
    return () => this.#locked.delete(listener);
  }

  get #state(): State {
    if (this.#vault !== undefined) {
      return "unlocked";
    }
    if (this.#joining !== undefined) {
      return "joining";
    }
    return this.#known ? "locked" : "empty";
  }

  #emit(): void {
    for (const listener of [...this.#stateListeners]) {
      listener(this.#state);
    }
  }

  /** The stored device's id, or undefined when there is none. A held device is kept only while the store still names it: a store that is
   * unreadable, empty or another's locks the page, whether or not the store said it was lost. */
  async #device(): Promise<Uint8Array | undefined> {
    let device: Uint8Array | undefined;
    try {
      const stored = await this.#deps.store.get(STORED.device);
      device = stored?.length === ID_LEN ? stored : undefined;
    } catch (error) {
      this.#lockIfHeld(undefined);
      throw error;
    }
    this.#knownDevice = device !== undefined;
    this.#lockIfHeld(device);
    return device;
  }

  #lockIfHeld(device: Uint8Array | undefined): void {
    if (this.#vault !== undefined && (device === undefined || this.#vaultDevice === undefined || !sameBytes(device, this.#vaultDevice))) {
      this.lock();
    }
  }

  async status(): Promise<Outcome> {
    this.#expire();
    const device = await this.#device();
    if (device === undefined) {
      return { ok: true, result: { state: "empty" } };
    }
    return { ok: true, result: { state: this.#vault === undefined ? "locked" : "unlocked", device: toBase64url(device) } };
  }

  /** One ceremony at a time: a second request while one runs is `busy`. */
  async #exclusive(generation: number, run: () => Promise<Outcome>): Promise<Outcome> {
    if (this.#running !== undefined) {
      return refuse("busy");
    }
    const ceremony = Symbol("ceremony");
    this.#running = ceremony;
    try {
      return await run();
    } catch (error) {
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      if (cancelled(error)) {
        return refuse("cancelled");
      }
      throw error;
    } finally {
      if (this.#running === ceremony) {
        this.#running = undefined;
      }
    }
  }

  // ---- join -------------------------------------------------------------------------------------------------------------------------

  /** Joins this computer to the account through the person's phone (DESIGN-3 section 2.5), then unlocks it. */
  join(label: string): Promise<Outcome> {
    const generation = this.#generation;
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the join and the unlock after it, one exclusive section whose every step may end it.
    return this.#exclusive(generation, async () => {
      const { store, core } = this.#deps;
      if ((await this.#device()) !== undefined) {
        return refuse("already_registered");
      }
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      // Sealed records with no device record (cleared in part, or damaged by something outside the page): the add-only write would refuse
      // the join after its passkey was made. Refused before any passkey is.
      if ((await store.get(STORED.credential)) !== undefined || (await store.get(STORED.recipient)) !== undefined) {
        return refuse("damaged");
      }
      // The delivery gate: a computer that would hold the Vault from a page no signed release vouches for is refused, except in a build for
      // tests and previews.
      if ((this.#deps.environment === "production" || this.#deps.environment === "staging") && !this.#deps.signed) {
        return refuse("unsigned");
      }
      if (core === undefined || !(await this.#deps.platformAvailable())) {
        return refuse("unsupported");
      }
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      const controller = new AbortController();
      this.#joining = controller;
      this.#emit();
      let joined: Awaited<ReturnType<typeof runJoin>>;
      try {
        joined = await runJoin(
          {
            crypto: this.#deps.crypto,
            core,
            relay: this.#deps.relay,
            sheet: this.#deps.sheet,
            ceremonies: this.#deps.ceremonies,
            rpId: this.#deps.rpId,
            random: this.#deps.random,
            now: this.#now,
            wait: this.#deps.wait ?? ((ms) => new Promise((resolve) => this.#deps.timers.setTimeout(resolve, ms))),
            ...(this.#deps.background === undefined ? {} : { background: this.#deps.background }),
          },
          label,
          controller.signal,
        );
      } finally {
        this.#joining = undefined;
      }
      if ("refused" in joined) {
        this.#emit();
        return refuse(this.#generation === generation ? joined.refused : "locked");
      }
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      try {
        await store.put(joined.rows);
      } catch (error) {
        // A write refused or failed after a lock came is the lock's: a newer join may own the store now (it is add-only).
        if (this.#generation !== generation) {
          return refuse("locked");
        }
        throw error;
      }
      this.#knownDevice = true;
      this.#emit();
      // The unlock the sheet offers at once: a statement needs its own assertion (one passkey signature can't serve two objects, rule 248).
      const unlocked = await this.#unlock(generation, joined.device);
      return unlocked.ok ? unlocked : { ok: true, result: { state: "locked", device: toBase64url(joined.device) } };
    });
  }

  // ---- unlock -----------------------------------------------------------------------------------------------------------------------

  /** Unlocks with the person's passkey: one assertion with one PRF salt makes both keys at rest, opens the sealed credential id (which must be
   * the assertion's own) and the device, and signs the unlock statement. `wrong_passkey` for another passkey of this relying party. */
  unlock(): Promise<Outcome> {
    const generation = this.#generation;
    return this.#exclusive(generation, async () => {
      const device = await this.#device();
      if (device === undefined) {
        return refuse("not_registered");
      }
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      if (this.#vault !== undefined) {
        return { ok: true, result: { state: "unlocked", device: toBase64url(device) } };
      }
      return this.#unlock(generation, device);
    });
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one unlock, each step ending it on its refusal, checking the lock after each await.
  async #unlock(generation: number, device: Uint8Array): Promise<Outcome> {
    const { store, crypto, core, sheet, ceremonies } = this.#deps;
    if (core === undefined) {
      return refuse("unsupported");
    }
    const live = (): boolean => this.#generation === generation;
    const [account, passkeyPk, head, credential, recipient, scopesRow, sessionRow, backgroundPk, background] = await Promise.all([
      store.get(STORED.account),
      store.get(STORED.passkeyPk),
      store.get(STORED.head),
      store.get(STORED.credential),
      store.get(STORED.recipient),
      store.get(STORED.scopes),
      store.get(STORED.session),
      store.get(STORED.backgroundPk),
      store.getKey(STORED.background),
    ]);
    if (!live()) {
      return refuse("locked");
    }
    const scopes = scopesRow === undefined ? undefined : decodeScopes(scopesRow);
    if (
      account === undefined ||
      passkeyPk === undefined ||
      head === undefined ||
      credential === undefined ||
      recipient === undefined ||
      scopes === undefined ||
      sessionRow === undefined ||
      backgroundPk === undefined ||
      background === undefined
    ) {
      return refuse("damaged");
    }
    // Everything the ceremony needs is made before the button shows, so the click goes straight to the browser's call (it needs the
    // person's activation, which a wait can lose).
    const unlockPair = await makeUnlockKey();
    const at = this.#now();
    const prepared = crypto.prepareWebUnlock({ account, device, by: crypto.keyId("webauthn-es256", passkeyPk), key: unlockPair.pk, at });
    const challenge = prepared.ok ? decodeBase64url(prepared.challenge) : undefined;
    if (!prepared.ok || challenge === undefined) {
      return refuse("damaged");
    }
    const salt = new Uint8Array(crypto.webPrfSalt("unlock"));
    const click = await sheet.askClick("unlock");
    if (!live()) {
      return refuse("locked");
    }
    const credentialResult = await ceremonies.run("get", assertionOptions({ rpId: this.#deps.rpId, challenge: new Uint8Array(challenge), salt }), click, {
      kind: "get",
      words: "unlock",
    });
    sheet.clear();
    if (!live()) {
      return refuse("locked");
    }
    const asserted = readAssertion(credentialResult);
    if ("refused" in asserted) {
      return refuse(asserted.refused);
    }
    // One output, two purposes: both keys from it, then it is wiped.
    const unlockKey = crypto.restKey({ prf: asserted.prf, id: device, purpose: "unlock" });
    const vaultKey = crypto.restKey({ prf: asserted.prf, id: device, purpose: "vault" });
    // The third purpose, for a module that holds chats: one that doesn't make it leaves the page without chats, never without its unlock.
    const talkKey = core.talk === undefined ? undefined : crypto.restKey({ prf: asserted.prf, id: device, purpose: "talk" });
    wipe(asserted.prf);
    const keys: { drop(): void }[] = [];
    if (unlockKey.ok) {
      keys.push(unlockKey.restKey);
    }
    if (vaultKey.ok) {
      keys.push(vaultKey.restKey);
    }
    if (talkKey?.ok === true) {
      keys.push(talkKey.restKey);
    }
    this.#pending = keys;
    let held = false;
    let webDevice: { drop(): void } | undefined;
    try {
      if (!unlockKey.ok || !vaultKey.ok) {
        return refuse("damaged");
      }
      if (!live()) {
        return refuse("locked");
      }
      const sealedId = unlockKey.restKey.open(credential);
      if (!sealedId.ok || !sameBytes(sealedId.plaintext, asserted.credentialId)) {
        return refuse("wrong_passkey");
      }
      const opened = core.openRest({ id: device, account, unlock: unlockKey.restKey, vault: vaultKey.restKey, recipient, scopes });
      if (!opened.ok) {
        return refuse("damaged");
      }
      webDevice = opened.webDevice;
      const sessionOpened = unlockKey.restKey.open(sessionRow);
      const session = sessionOpened.ok ? decodeSession(sessionOpened.plaintext) : undefined;
      if (session === undefined) {
        return refuse("damaged");
      }
      const finished = crypto.finishWebUnlock({ body: prepared.body, sig: asserted.sig, ad: asserted.ad, cd: asserted.cd });
      if (!finished.ok) {
        return refuse("damaged");
      }
      const unlocked = new Device({
        crypto,
        core,
        relay: this.#deps.relay,
        store,
        now: this.#now,
        account,
        device,
        webDevice: opened.webDevice,
        statement: finished.statement,
        at,
        unlockKey: unlockPair.key,
        unlockPk: unlockPair.pk,
        background,
        backgroundPk,
        passkeyPk,
        rest: { unlock: unlockKey.restKey, vault: vaultKey.restKey },
        session,
        head,
      });
      try {
        await unlocked.refresh();
      } catch (error) {
        if (error instanceof DeviceRemoved) {
          await this.#wipe();
          return refuse("not_registered");
        }
        if (error instanceof RefreshFailed) {
          return refuse(error.code === "network" ? "offline" : "refused");
        }
        throw error;
      }
      // The chats hold up nothing of the unlock: a module, a store or a backend without them leaves the page unlocked with none.
      const chats =
        core.talk === undefined || talkKey?.ok !== true
          ? undefined
          : await ChatKeys.open({
              talk: core.talk,
              vault: unlocked,
              rest: talkKey.restKey,
              store,
              relay: this.#deps.relay,
              now: this.#now,
              ...(this.#deps.clock === undefined ? {} : { clock: this.#deps.clock }),
            });
      if (!live()) {
        chats?.drop();
        unlocked.drop();
        held = true;
        return refuse("locked");
      }
      held = true;
      this.#vault = unlocked;
      this.#chats = chats;
      this.#vaultDevice = new Uint8Array(device);
      this.#credentialId = new Uint8Array(asserted.credentialId);
      this.#pending = [];
      this.#lock.start();
      for (const listener of [...this.#unlocked]) {
        listener(unlocked);
      }
      this.#emit();
      return { ok: true, result: { state: "unlocked", device: toBase64url(device) } };
    } finally {
      if (!held) {
        webDevice?.drop();
        for (const key of keys) {
          key.drop();
        }
        if (this.#pending === keys) {
          this.#pending = [];
        }
      }
    }
  }

  // ---- lock, touch, cancel, retire --------------------------------------------------------------------------------------------------

  /** Locks the page now if a deadline passed while no timer ran (a frozen tab, a sleeping computer): before every use of the key and every touch. */
  #expire(): void {
    if (this.#vault !== undefined) {
      this.#lock.open();
    }
  }

  /** The person's input, which the app reports: the idle wait starts again while unlocked, unless it has run out already. */
  touch(): void {
    if (this.#vault !== undefined) {
      this.#lock.touch();
    }
  }

  /** Locks: the device and everything a ceremony under way has derived are dropped, wiping them in the core. A ceremony under way holds
   * nothing and answers `locked`, a join stops, and the page takes the next request at once. */
  lock(): void {
    this.#generation += 1;
    this.#lock.stop();
    this.#joining?.abort();
    this.#deps.sheet.clear();
    const had = this.#vault;
    this.#vault = undefined;
    // The talk secrets and every chat secret they opened go first (rule 917): no chat op is answered after this.
    this.#chats?.drop();
    this.#chats = undefined;
    this.#vaultDevice = undefined;
    this.#credentialId = undefined;
    for (const key of this.#pending) {
      key.drop();
    }
    this.#pending = [];
    this.#running = undefined;
    if (had !== undefined) {
      for (const listener of [...this.#locked]) {
        listener();
      }
      had.drop();
    }
    this.#emit();
  }

  // ---- the sign-in card ---------------------------------------------------------------------------------------------------------

  /** Where the fill session takes the app's `signin`: one handler at a time; the returned function takes it away. */
  onSignin(handler: SigninHandler): () => void {
    this.#signin = handler;
    return () => {
      if (this.#signin === handler) {
        this.#signin = undefined;
      }
    };
  }

  /**
   * The app asks for the card of `run`'s open request (backend API rule 147; client protocol rule 593). Only an unlocked page answers anything but its
   * state; the card is the page's own sheet, one at a time with every other ceremony, and a lock or the panel closing ends it. What comes back is this
   * page's state when the person answered or declined, else a code alone.
   */
  async signin(run: string): Promise<Outcome> {
    this.#expire();
    const handler = this.#signin;
    const ask = this.#deps.sheet.askSignin?.bind(this.#deps.sheet);
    if (this.#vault === undefined) {
      return refuse(this.#known ? "locked" : "not_registered");
    }
    if (handler === undefined) {
      return refuse("none");
    }
    if (ask === undefined) {
      return refuse("unsupported");
    }
    const generation = this.#generation;
    const handle: SigninHandler = handler;
    return this.#exclusive(generation, async () => {
      const host: SigninHost = { ask, present: (click) => this.#present(click, generation), close: () => this.#deps.sheet.clear() };
      const done = await handle(run, host).finally(() => this.#deps.sheet.clear());
      if (this.#generation !== generation || this.#vault === undefined) {
        return refuse("locked");
      }
      if (!done.ok) {
        return refuse(done.code);
      }
      const device = this.#vaultDevice;
      return { ok: true, result: { state: "unlocked", ...(device === undefined ? {} : { device: toBase64url(device) }) } };
    });
  }

  /**
   * The check before a sign-in (rule 593): one assertion of this device's own passkey, run for the person's click, with user verification required, a fresh
   * random challenge and the key page's own relying party. It passes only when the authenticator says it verified the person and the credential is this device's.
   * The PRF output the assertion also gives is wiped unread.
   */
  async #present(click: ClickLike, generation: number): Promise<boolean> {
    const { crypto, ceremonies } = this.#deps;
    const credential = this.#credentialId;
    if (credential === undefined || this.#generation !== generation) {
      return false;
    }
    const options = assertionOptions({
      rpId: this.#deps.rpId,
      challenge: this.#deps.random(CHALLENGE_LEN),
      salt: new Uint8Array(crypto.webPrfSalt("unlock")),
      allow: [new Uint8Array(credential)],
    });
    const given = await ceremonies.run("get", options, click, { kind: "get", words: "fill" });
    if (this.#generation !== generation) {
      return false;
    }
    const asserted = readAssertion(given);
    if ("refused" in asserted) {
      return false;
    }
    wipe(asserted.prf);
    return sameBytes(asserted.credentialId, credential);
  }

  // ---- Locked ----------------------------------------------------------------------------------------------------------------------

  /**
   * The check Locked asks (spec 2.3.3): one fresh assertion of this device's own passkey, user verification required, for the person's click, with the PRF evaluated
   * over the salt the caller names (the `locked` salt for the lock's secret, never the `unlock` output). A different passkey of this relying party gives no key; the
   * output is handed to the custody, which wipes it once its key is made. `why` is what the custody can't say: the refusal that ended the check.
   */
  #lockCheck(generation: number, button: Button, words: Words): { readonly prf: PrfSource; readonly why: () => Code | undefined } | undefined {
    const { ceremonies, sheet } = this.#deps;
    const credential = this.#credentialId;
    if (credential === undefined) {
      return undefined;
    }
    let why: Code | undefined;
    const prf: PrfSource = {
      evaluate: async (salt) => {
        const click = await sheet.askClick(button);
        if (this.#generation !== generation) {
          return "cancelled";
        }
        const given = await ceremonies.run(
          "get",
          assertionOptions({
            rpId: this.#deps.rpId,
            challenge: this.#deps.random(CHALLENGE_LEN),
            salt: new Uint8Array(salt),
            allow: [new Uint8Array(credential)],
          }),
          click,
          { kind: "get", words },
        );
        sheet.clear();
        if (this.#generation !== generation) {
          return "cancelled";
        }
        const asserted = readAssertion(given);
        if ("refused" in asserted) {
          why = asserted.refused;
          return asserted.refused === "no_prf" ? "unsupported" : undefined;
        }
        if (!sameBytes(asserted.credentialId, credential)) {
          wipe(asserted.prf);
          why = "wrong_passkey";
          return undefined;
        }
        return { output: asserted.prf };
      },
    };
    return { prf, why: () => why };
  }

  /** The page's Locked custody for one op, or the refusal that ends it: an unlocked page with its passkey's credential, one ceremony at a time. */
  #lockOp(
    run: (context: { readonly generation: number; readonly custody: WebLockCustody; readonly why: () => Code | undefined }) => Promise<Outcome>,
    button: Button,
    words: Words,
  ): Promise<Outcome> {
    this.#expire();
    const device = this.#vaultDevice;
    if (this.#vault === undefined || device === undefined) {
      return Promise.resolve(refuse(this.#known ? "locked" : "not_registered"));
    }
    const generation = this.#generation;
    const check = this.#lockCheck(generation, button, words);
    if (check === undefined) {
      return Promise.resolve(refuse("locked"));
    }
    const { store, crypto } = this.#deps;
    const custody = new WebLockCustody(crypto, {
      prf: check.prf,
      device,
      store: {
        read: () => store.get(LOCK_LS),
        write: (sealed) => store.replace({ [LOCK_LS]: sealed }),
        clear: () => store.remove([LOCK_LS]),
      },
    });
    return this.#exclusive(generation, () => run({ generation, custody, why: check.why }));
  }

  /** Keeps the lock's secret sealed under a fresh check's `locked` key, in this origin's own storage (`lock-ls`). Nothing but the state comes back. */
  lockedKeep(held: { readonly lock: string; readonly kid: string; readonly ls: string }): Promise<Outcome> {
    const bytes = { lock: decodeBase64url(held.lock), kid: decodeBase64url(held.kid), ls: decodeBase64url(held.ls) };
    if (bytes.lock?.length !== ID_LEN || bytes.kid?.length !== ID_LEN || bytes.ls?.length !== 32) {
      return Promise.resolve(refuse("bad_request"));
    }
    const secret: HeldLock = { lock: bytes.lock, kid: bytes.kid, ls: bytes.ls };
    return this.#lockOp(
      async ({ generation, custody, why }) => {
        try {
          const kept = await custody.keep(secret);
          if (this.#generation !== generation) {
            await custody.forget();
            return refuse("locked");
          }
          return kept ? this.#unlockedResult() : refuse(why() ?? "cancelled");
        } finally {
          wipe(secret.ls);
        }
      },
      "lock_keep",
      "lock_keep",
    );
  }

  /** Where the vault's `lock` item is read from when `locked_open` names a lock with no sealed copy: one handler at a time; the returned function takes it away. */
  onLockFinder(handler: LockFinder): () => void {
    this.#finder = handler;
    return () => {
      if (this.#finder === handler) {
        this.#finder = undefined;
      }
    };
  }

  /** Where the app's `locked_relay` frame goes: the Locked relay of the fill session, which sends it on the page's own connection. */
  onRelay(handler: RelayHandler): () => void {
    this.#relay = handler;
    return () => {
      if (this.#relay === handler) {
        this.#relay = undefined;
      }
    };
  }

  /** Sends one of the four Locked write frames on this page's connection for the app tab (spec 2.3.8). Only an unlocked page relays; the frame is checked by the relay. */
  lockedRelay(wire: string): Outcome {
    this.#expire();
    if (this.#vault === undefined) {
      return refuse(this.#known ? "locked" : "not_registered");
    }
    const sent = this.#relay?.(wire) ?? "locked";
    return sent === "ok" ? this.#unlockedResult() : refuse(sent);
  }

  /**
   * Opens what was kept after a fresh check over the `locked` salt, and gives the app the lock for the open session. The PRF output and key are gone when it returns.
   * With `want` (the lock and key id the app's record names) and no sealed copy of that lock and key id, the lock is picked up from the vault and sealed under the
   * same check, replacing any copy for another lock or an older key id: `none` where the vault holds no such item.
   */
  lockedOpen(want?: { readonly lock: string; readonly kid: string }): Promise<Outcome> {
    const [lockBytes, kidBytes] = want === undefined ? [undefined, undefined] : [decodeBase64url(want.lock), decodeBase64url(want.kid)];
    if (want !== undefined && (lockBytes?.length !== ID_LEN || kidBytes?.length !== ID_LEN)) {
      return Promise.resolve(refuse("bad_request"));
    }
    const wanted = lockBytes !== undefined && kidBytes !== undefined ? { lock: lockBytes, kid: kidBytes } : undefined;
    return this.#lockOp(
      async ({ generation, custody, why }) => {
        const find = this.#finder;
        const opened =
          wanted === undefined
            ? await custody.unseal()
            : await custody.openOrAdopt(wanted, () => (find === undefined ? Promise.resolve(undefined) : find(wanted)));
        if (opened.result !== "passed") {
          return refuse(unsealedCode(opened.result, why()));
        }
        const { held } = opened;
        try {
          if (this.#generation !== generation) {
            return refuse("locked");
          }
          const answer = this.#unlockedResult();
          return answer.ok
            ? { ok: true, result: { ...answer.result, held: { lock: toBase64url(held.lock), kid: toBase64url(held.kid), ls: toBase64url(held.ls) } } }
            : answer;
        } finally {
          wipe(held.ls);
        }
      },
      "lock_open",
      "lock_open",
    );
  }

  /** Forgets what `lockedKeep` kept (Locked deleted, or a new lock made). It asks no check: it removes a sealed copy. */
  async lockedForget(): Promise<Outcome> {
    this.#expire();
    if (this.#vault === undefined) {
      return refuse(this.#known ? "locked" : "not_registered");
    }
    await this.#deps.store.remove([LOCK_LS]);
    return this.#unlockedResult();
  }

  /**
   * A `lock-open` or `lock-put` statement signed by this device's passkey after a fresh check of the person's click (rule 306): the core builds the members from this
   * unlocked device's account, head and key, the passkey signs the statement's challenge on this page's relying party, and the statement comes back. The window, the
   * item count and an opening's work and activation are checked before the person is asked.
   */
  lockedSign(ask: SignAsk): Promise<Outcome> {
    this.#expire();
    if (this.#vault === undefined) {
      return Promise.resolve(refuse(this.#known ? "locked" : "not_registered"));
    }
    if (!signable(ask)) {
      return Promise.resolve(refuse("bad_request"));
    }
    const { core } = this.#deps;
    if (core?.prepareLockStatement === undefined || core.finishLockStatement === undefined) {
      return Promise.resolve(refuse("unsupported"));
    }
    const [prepare, finish] = [core.prepareLockStatement.bind(core), core.finishLockStatement.bind(core)];
    const generation = this.#generation;
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one signing, each step ending it on its refusal, checking the lock after each await.
    return this.#exclusive(generation, async () => {
      const input = await this.#statementInput(ask);
      if (this.#generation !== generation) {
        return refuse("locked");
      }
      if (typeof input === "string") {
        return refuse(input);
      }
      const prepared = prepare(input);
      const challenge = prepared.ok ? decodeBase64url(prepared.challenge) : undefined;
      if (!prepared.ok || challenge === undefined) {
        return refuse(prepared.ok ? "damaged" : "bad_request");
      }
      const words = ask.kind === "put" ? "lock_put" : "lock_allow";
      const asserted = await this.#assertOver(generation, new Uint8Array(challenge), words, `${ask.items.length} ${ask.items.length === 1 ? "item" : "items"}`);
      if (typeof asserted === "string") {
        return refuse(asserted);
      }
      const finished = finish({ kind: ask.kind, body: prepared.body, sig: asserted.sig, ad: asserted.ad, cd: asserted.cd });
      const answer = this.#unlockedResult();
      if (!finished.ok || !answer.ok) {
        return refuse("damaged");
      }
      return { ok: true, result: { ...answer.result, statement: toBase64url(finished.statement) } };
    });
  }

  /** What the core builds a Locked statement from: this unlocked device's account, head, id and its passkey's key id, with what the app named. A code when it can't. */
  async #statementInput(ask: SignAsk): Promise<LockStatementInput | Code> {
    const vault = this.#vault;
    const passkeyPk = await this.#deps.store.get(STORED.passkeyPk);
    const [lock, kid] = [decodeBase64url(ask.lock), decodeBase64url(ask.kid)];
    const activation = ask.activation === undefined ? undefined : decodeBase64url(ask.activation);
    if (vault === undefined) {
      return "locked";
    }
    if (passkeyPk === undefined || lock === undefined || kid === undefined) {
      return "damaged";
    }
    // The statement is for the moment the person consents: a window the app origin set in the future would outlive the click.
    const now = this.#now();
    if (ask.nbf > now + SIGN_SKEW_MS || ask.exp <= now) {
      return "bad_request";
    }
    return {
      kind: ask.kind,
      account: vault.account,
      bundle: vault.chain().last().head,
      device: vault.device,
      by: this.#deps.crypto.keyId("webauthn-es256", passkeyPk),
      lock,
      kid,
      items: ask.items,
      ...(ask.work === undefined ? {} : { work: ask.work }),
      ...(activation === undefined ? {} : { activation }),
      nbf: ask.nbf,
      exp: ask.exp,
    };
  }

  /**
   * One assertion of this device's own passkey over `challenge` for the person's click, user verification required. The PRF output it also gives is wiped unread:
   * a signature on a statement opens nothing. The assertion, or the code that ended it.
   */
  async #assertOver(generation: number, challenge: Bytes, words: Words, detail: string): Promise<Asserted | Code> {
    const { crypto, sheet, ceremonies } = this.#deps;
    const credential = this.#credentialId;
    if (credential === undefined) {
      return "locked";
    }
    const button = words === "lock_put" ? "lock_put" : "lock_allow";
    const click = await sheet.askClick(button, detail);
    if (this.#generation !== generation) {
      return "locked";
    }
    const options = assertionOptions({
      rpId: this.#deps.rpId,
      challenge,
      salt: new Uint8Array(crypto.webPrfSalt("unlock")),
      allow: [new Uint8Array(credential)],
    });
    const given = await ceremonies.run("get", options, click, { kind: "get", words, detail });
    sheet.clear();
    if (this.#generation !== generation) {
      return "locked";
    }
    const asserted = readAssertion(given);
    if ("refused" in asserted) {
      return asserted.refused;
    }
    wipe(asserted.prf);
    return sameBytes(asserted.credentialId, credential) ? asserted : "wrong_passkey";
  }

  // ---- chats -----------------------------------------------------------------------------------------------------------------------

  /**
   * A chat op of client protocol rule 1176, answered only while the page is unlocked and holds talk secrets: `locked`, or `no_chats` for a page with no
   * device, with none given or with its chats taken back from this device's id. What comes back is what was opened or made, never a key.
   */
  async chats(ask: ChatsAsk): Promise<Outcome> {
    this.#expire();
    const chats = this.#chats;
    if (this.#vault === undefined) {
      return refuse(await this.#lockedChats());
    }
    if (chats === undefined) {
      return refuse("no_chats");
    }
    const generation = this.#generation;
    const done = await this.#chatOp(chats, ask);
    if (this.#generation !== generation || this.#vault === undefined) {
      return refuse("locked");
    }
    if (!done.ok) {
      return refuse(done.code);
    }
    const answer = this.#unlockedResult();
    return answer.ok ? { ok: true, result: { ...answer.result, chats: done.chats } } : answer;
  }

  #chatOp(chats: ChatKeys, ask: ChatsAsk): ChatsOutcome | Promise<ChatsOutcome> {
    switch (ask.op) {
      case "talk_numbers":
        return chats.numbers();
      case "talk_open":
        return chats.open(ask.talk, ask.items);
      case "talk_make":
        return chats.make(ask.card, ask.make);
      case "chats_seal":
        return chats.seal(ask.slot, ask.plaintext);
      case "chats_open":
        return chats.openSlot(ask.slot, ask.envelope);
      case "chat_proof":
        return chats.proof(ask.method, ask.target, ask.body);
    }
  }

  /** What a locked page says to a chat op: `no_chats` with no device, or once this device's chats were taken back; `locked` otherwise. */
  async #lockedChats(): Promise<Code> {
    try {
      const device = await this.#device();
      if (device === undefined) {
        return "no_chats";
      }
      const refused = await this.#deps.store.get(STORED.talkRefused);
      return refused !== undefined && sameBytes(refused, device) ? "no_chats" : "locked";
    } catch {
      return "locked";
    }
  }

  #unlockedResult(): Outcome {
    const device = this.#vaultDevice;
    return { ok: true, result: { state: "unlocked", ...(device === undefined ? {} : { device: toBase64url(device) }) } };
  }

  /** The person closed the panel: a join or an unlock under way ends (`cancelled`), the page stays as it was. */
  async cancel(): Promise<Outcome> {
    this.#joining?.abort();
    this.#deps.sheet.clear();
    return this.status();
  }

  async #wipe(statement?: Awaited<ReturnType<typeof signRetire>>): Promise<void> {
    this.lock();
    await wipeKeepingRetire(this.#deps.store, statement);
    this.#knownDevice = false;
    this.#emit();
  }

  /** The server says this device is no longer one of the person's (`device_removed`): wipes at once and sends nothing. */
  async removed(): Promise<void> {
    await this.#wipe();
  }

  /** Signs out: signs the retire statement with the background key (it needs no passkey, so it works locked), wipes the store at once and
   * sends the statement on; the answer does not wait for the network (DESIGN-3 section 2.8). */
  async retire(): Promise<Outcome> {
    const { core } = this.#deps;
    const statement =
      core === undefined ? undefined : await signRetire({ crypto: this.#deps.crypto, core, store: this.#deps.store, relay: this.#deps.relay, now: this.#now });
    await this.#wipe(statement);
    void this.resendPending();
    return { ok: true, result: { state: "empty" } };
  }

  /** Sends a retire statement a sign-out or an earlier boot left in the store. */
  async resendPending(): Promise<void> {
    const { core } = this.#deps;
    if (core !== undefined) {
      await resendPending({ crypto: this.#deps.crypto, core, store: this.#deps.store, relay: this.#deps.relay, now: this.#now });
    }
  }

  /** How many milliseconds until the page locks if no one touches it: the nearer of the idle deadline and the 12-hour cap, on both clocks.
   * Undefined while locked. */
  get msUntilLock(): number | undefined {
    this.#expire();
    return this.#lock.msLeft();
  }

  /** The unlocked device, while unlocked; undefined otherwise. */
  get vault(): UnlockedVault | undefined {
    this.#expire();
    return this.#vault;
  }
}
