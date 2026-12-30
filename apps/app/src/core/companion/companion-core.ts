// The browser as a companion: a web login a full device approved, read through your Sylo while the browser is connected, with no key of the
// person's (crypto objects spec, rules 116 to 118; client protocol, rules 250 to 260). It keeps the login, proves it on each connection with
// the session key, and forgets all of it when the login ends, however it ends. Nothing here signs anything but a companion proof and the offer of a view.
import type { BundleChain, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import type { SignInClient } from "../auth/sign-in-client.ts";
import type { SealedViewDevice } from "../browser/sealed.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { HomeDevice } from "../home/device.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { atRestUnder, type CacheKeyShelf, type CompanionCache, companionOwner, KEEP_CACHE_LEFT_MS } from "./companion-cache.ts";
import { type CompanionHome, companionHome } from "./home-device.ts";
import { type CompanionLogin, type CompanionPin, forgetLogin, loadLogin, saveLogin } from "./login.ts";
import { isPersistent, requestPersistentStorage, type StorageManagerLike } from "./persistent-storage.ts";
import { browserSubtle, type KeyShelf, keptSessionKey, makeSessionKey, type SessionKey } from "./session-key.ts";
import { companionSealedView } from "./view-device.ts";

/**
 * How a login ended. `ended`, `expired`, `removed`: as your Sylo said (client protocol, rule 255), a device ended it, its time ran out, or the
 * device that approved it was removed. `refused`: your Sylo refused its proof for good (rule 251), with the code. `signed_out`: the person
 * logged out here. `lost`: this browser no longer has its session key (site data cleared, or dropped by the browser when its disk filled), so the login can't be proven again.
 */
export type CompanionEnd = { readonly reason: "ended" | "expired" | "removed" | "signed_out" | "lost" } | { readonly reason: "refused"; readonly code: string };

/** The `companion` frame's members for one connection (client protocol, rule 251): the grant, and a proof made for that connection. */
export interface CompanionProof {
  readonly grant: string;
  readonly proof: string;
}

/**
 * What `prove` came to: the proof, or none, because the login is over (`ended`), or for this connection only (`failed`), after which the
 * browser connects again later and tries once more.
 */
export type CompanionProving = { readonly ok: true; readonly proof: CompanionProof } | { readonly ok: false; readonly problem: "ended" | "failed" };

const ENDED: CompanionProving = Object.freeze({ ok: false, problem: "ended" });
/** The longest one timer waits: browsers run a longer one at once, and a 30-day login is longer. */
const LONGEST_WAIT_MS = 2_147_483_647;

/**
 * What a screen shows of the browser's login. `loading`: what the browser kept is still being read. `none`: no login; `ended` says how the
 * last one ended, when it ended in this visit. `kept`: a login, until `exp`.
 */
export type CompanionSnapshot =
  | { readonly state: "loading" }
  | { readonly state: "none"; readonly ended?: CompanionEnd }
  /** `evictable`: the browser would not promise to keep this login through a full disk (it was asked and refused, or has no such promise to give). */
  | { readonly state: "kept"; readonly exp: number; readonly user: string; readonly id: string; readonly evictable?: true };

export interface CompanionOptions {
  readonly store: DeviceStore;
  readonly shelf: KeyShelf;
  /** Where the login's cache key is kept (./companion-cache.ts); none: this login keeps no cache. */
  readonly cacheKeys?: CacheKeyShelf;
  /** The crypto core, opened in the browser for this build's environment: it makes the proof's body and finishes it. */
  readonly crypto: () => Promise<SyloCrypto>;
  /** The backend's sign-in routes: the session's renewal, and its sign-out. Absent where the build reaches no backend. */
  readonly client?: SignInClient;
  /** The browser's WebCrypto, which holds the session key; this browser's own when left out. */
  readonly subtle?: SubtleCrypto;
  readonly now?: () => number;
  /** The browser's storage manager, asked once for persistent storage when a login is kept; this browser's own when left out. */
  readonly storageManager?: StorageManagerLike;
}

export class CompanionCore {
  readonly #store: DeviceStore;
  readonly #shelf: KeyShelf;
  readonly #cacheKeys: CacheKeyShelf | undefined;
  readonly #openCrypto: () => Promise<SyloCrypto>;
  readonly #client: SignInClient | undefined;
  readonly #subtle: SubtleCrypto | undefined;
  readonly #now: () => number;
  readonly #storageManager: StorageManagerLike | undefined;
  #persisting: Promise<boolean> | undefined;
  /** What `cache` answered for the login it was asked of: the same answer, so a shelf is loaded under one codec. */
  #cache: { readonly id: string; readonly answer: Promise<CompanionCache | undefined> } | undefined;
  readonly #listeners = new Set<() => void>();
  #crypto: Promise<SyloCrypto> | undefined;
  #snapshot: CompanionSnapshot = { state: "loading" };
  #login: CompanionLogin | undefined;
  #tokens: SessionTokenSource | undefined;
  #loading: Promise<CompanionLogin | undefined> | undefined;
  /** The part in reaching the person's Sylo the last connection was made with: its chain checks the grants a sealed view carries. */
  #lastHome: CompanionHome | undefined;

  constructor(options: CompanionOptions) {
    this.#store = options.store;
    this.#shelf = options.shelf;
    this.#cacheKeys = options.cacheKeys;
    this.#openCrypto = options.crypto;
    this.#client = options.client;
    this.#subtle = options.subtle ?? browserSubtle();
    this.#now = options.now ?? Date.now;
    this.#storageManager = options.storageManager;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): CompanionSnapshot => this.#snapshot;

  /** The kept login, read once: one past its `exp` is over, and is forgotten as your Sylo would end it. */
  load(): Promise<CompanionLogin | undefined> {
    this.#loading ??= this.#load();
    return this.#loading;
  }

  async #load(): Promise<CompanionLogin | undefined> {
    const login = await loadLogin(this.#store).catch(() => undefined);
    if (login !== undefined && login.exp <= this.#now()) {
      await this.#forget({ reason: "expired" });
      return undefined;
    }
    this.#keep(login);
    if (login !== undefined) {
      // the core's module downloads and compiles while the app starts, not inside the first connection's handshake (`home`, `prove`)
      void this.#core();
    }
    return login;
  }

  /** The login's session tokens: the edge token opens the connection, and only `post_feedback` takes the backend token (rule 134). */
  tokens(): SessionTokenSource | undefined {
    return this.#tokens;
  }

  /**
   * A new session key for a login about to start, replacing any kept one: the offer names its public half. The private half is made
   * non-extractable and stays in this browser's WebCrypto.
   */
  async newSessionKey(): Promise<SessionKey> {
    // a new pairing never inherits the last login's cache key: that cache opens for no one from here on
    this.#cache = undefined;
    await this.#cacheKeys?.delete().catch(() => undefined);
    return makeSessionKey(this.#shelf, this.#subtle);
  }

  /** Drops a session key made for a login that never came (a pairing refused or lapsed); the key of a login kept stays. */
  async forgetKey(): Promise<void> {
    if ((await this.load()) === undefined) {
      await this.#shelf.delete();
    }
  }

  /**
   * Keeps a login the pairing gave, whose grant names the session key `newSessionKey` made. The login is not reported kept until the browser has answered
   * whether it keeps this origin's site data through a full disk (granted, or refused: `evictable`), so the key never sits unannounced in storage it may drop.
   */
  async keep(login: CompanionLogin): Promise<void> {
    await saveLogin(this.#store, login);
    this.#loading = Promise.resolve(login);
    const persistent = await this.#persistent();
    // A login that ended while the browser was asked (a log-out, another device's end) stays ended.
    if ((await this.#loading) === login) {
      this.#keep(login, persistent);
    }
  }

  /**
   * The `companion` frame's members for a connection whose `welcome` carried `activationKey` and `challenge` (client protocol, rule 250): the
   * proof's body made by the core, signed by the session key, finished by the core. None when the login is over (none kept, past its end,
   * or its key gone from this browser), or this time only: a welcome whose members aren't what they should be, a key store or a core that
   * wouldn't open.
   */
  async prove(activationKey: string, challenge: string): Promise<CompanionProving> {
    const login = await this.load();
    if (login === undefined) {
      return ENDED;
    }
    if (login.exp <= this.#now()) {
      await this.end({ reason: "expired" });
      return ENDED;
    }
    let key: SessionKey | undefined;
    try {
      key = await keptSessionKey(this.#shelf, this.#subtle);
    } catch {
      return this.#failed("no_key_store");
    }
    if (key === undefined) {
      await this.end({ reason: "lost" });
      return ENDED;
    }
    const keyObject = decodeBase64url(activationKey);
    const challengeBytes = decodeBase64url(challenge);
    const account = decodeBase64url(login.account);
    const grantId = decodeBase64url(login.id);
    if (keyObject === undefined || challengeBytes?.length !== 32 || account === undefined || grantId === undefined) {
      return this.#failed("malformed");
    }
    const crypto = await this.#core();
    if (crypto === undefined) {
      return this.#failed("no_core");
    }
    const activation = crypto.decodeObject("activation-key", keyObject);
    if (!activation.ok) {
      return this.#failed(activation.code);
    }
    const prepared = crypto.prepareCompanion({ account, grant: grantId, browser: key.publicKey, aud: activation.id, challenge: challengeBytes });
    if (!prepared.ok) {
      return this.#failed(prepared.code);
    }
    const signature = await key.sign(prepared.message);
    const finished = crypto.finishCompanion({ body: prepared.body, browser: key.publicKey, signature });
    if (!finished.ok) {
      return this.#failed(finished.code);
    }
    appLog.record("companion.proof", { outcome: "made" });
    return { ok: true, proof: { grant: login.grant, proof: encodeBase64url(finished.proof) } };
  }

  /**
   * This browser's part in reaching a Sylo on the person's computer (client protocol, rules 967 and 968), for a login whose transfer carried
   * the account's head; none for one that didn't (an older approver's), or while the login, its key or the core is missing.
   */
  async home(): Promise<HomeDevice | undefined> {
    const login = await this.load();
    if (login?.pin === undefined) {
      return undefined;
    }
    const key = await keptSessionKey(this.#shelf, this.#subtle).catch(() => undefined);
    const crypto = await this.#core();
    if (key === undefined || crypto === undefined) {
      return undefined;
    }
    this.#lastHome = companionHome({ crypto, login, key, now: this.#now, keepPin: (pin) => this.#keepPin(pin) });
    return this.#lastHome;
  }

  /**
   * This browser's side of a sealed view of a task in the person's own Chrome (crypto objects spec, rules 207 and 287): its session key signs the
   * offer under the web grant, and the extension's key comes from a `hands` grant checked against the chain this browser verified. It reaches for
   * the login, the key and the chain at each view, so it stays right as they change; with no login it makes no view.
   */
  sealedView(): SealedViewDevice {
    return companionSealedView({
      crypto: () => this.#core(),
      login: () => this.load(),
      key: () => keptSessionKey(this.#shelf, this.#subtle).catch(() => undefined),
      verifyHands: async (grant, now) => this.#lastHome?.verifyHands(grant, now) ?? { ok: false, code: "unavailable" },
      now: this.#now,
    });
  }

  /**
   * What the cache opens with for the kept login: its owner and the shelf's codec under this login's key (./companion-cache.ts). None, and any key
   * deleted, when there is no login, it is over, it ends within a day (a "Shared computer" login keeps nothing), or this browser has no WebCrypto
   * or no IndexedDB. Answered once per login: the cache's shelf is loaded under this one codec.
   */
  cache(): Promise<CompanionCache | undefined> {
    const asked = this.load().then(async (login) => {
      if (login === undefined) {
        return undefined;
      }
      if (this.#cache?.id === login.id) {
        return this.#cache.answer;
      }
      const answer = this.#openCache(login);
      this.#cache = { id: login.id, answer };
      return answer;
    });
    return asked;
  }

  async #openCache(login: CompanionLogin): Promise<CompanionCache | undefined> {
    const keys = this.#cacheKeys;
    const subtle = this.#subtle;
    if (keys === undefined || subtle === undefined) {
      return undefined;
    }
    if (login.exp - this.#now() <= KEEP_CACHE_LEFT_MS) {
      await keys.delete().catch(() => undefined);
      return undefined;
    }
    try {
      const key = await keys.ensure({ account: login.account, grant: login.id }, subtle, this.#now());
      // an end while the key was made leaves none: the login is the key's to outlive
      if (this.#login?.id !== login.id) {
        await keys.delete().catch(() => undefined);
        return undefined;
      }
      return { owner: companionOwner(login), atRest: atRestUnder(subtle, key) };
    } catch {
      return undefined;
    }
  }

  /** A pin moved forward: kept with the login, which stays the same in every other member. */
  async #keepPin(pin: CompanionPin): Promise<void> {
    const login = await this.load();
    if (login === undefined) {
      return;
    }
    const next = { ...login, pin };
    await saveLogin(this.#store, next);
    this.#loading = Promise.resolve(next);
  }

  /**
   * Ends the kept login once its grant's `exp` passes by this browser's clock, so a page left open logs out on time even while your Sylo is
   * out of reach to say so (client protocol, rule 255). The returned function stops watching.
   */
  watchExpiry(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = undefined;
      const snapshot = this.#snapshot;
      if (snapshot.state !== "kept") {
        return;
      }
      const left = snapshot.exp - this.#now();
      if (left <= 0) {
        void this.end({ reason: "expired" });
        return;
      }
      timer = setTimeout(arm, Math.min(left, LONGEST_WAIT_MS));
    };
    const unsubscribe = this.subscribe(arm);
    arm();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }

  #failed(code: string): CompanionProving {
    appLog.record("companion.proof", { outcome: code });
    return { ok: false, problem: "failed" };
  }

  /**
   * Ends the login here: the session key, the grant and the session go (client protocol, rule 255), and the browser shows its login page.
   * The person's own log-out also signs the session out at the backend; any other end was the backend's or your Sylo's already.
   */
  async end(how: CompanionEnd): Promise<void> {
    const session = how.reason === "signed_out" ? this.#login?.session : undefined;
    await this.#forget(how);
    if (session !== undefined) {
      await this.#client?.signOut(session).catch(() => undefined);
    }
  }

  async #forget(how: CompanionEnd): Promise<void> {
    this.#loading = Promise.resolve(undefined);
    this.#login = undefined;
    this.#lastHome = undefined;
    this.#tokens = undefined;
    this.#cache = undefined;
    // the cache's key goes first, before anything else is awaited: a write still on its way, a clear that fails or another tab mid-write leaves bytes nothing opens
    const keyGone = this.#cacheKeys?.delete().catch(() => undefined);
    this.#set({ state: "none", ended: how });
    appLog.record("companion.end", { outcome: how.reason, code: how.reason === "refused" ? how.code : undefined });
    await keyGone;
    await Promise.all([this.#shelf.delete().catch(() => undefined), forgetLogin(this.#store).catch(() => undefined)]);
  }

  #keep(login: CompanionLogin | undefined, persistent?: boolean): void {
    this.#login = login;
    this.#tokens = login === undefined || this.#client === undefined ? undefined : new SessionTokenSource(this.#client, login.session, { now: this.#now });
    this.#set(
      login === undefined
        ? { state: "none" }
        : { state: "kept", exp: login.exp, user: login.user, id: login.id, ...(persistent === false ? { evictable: true as const } : {}) },
    );
    if (login !== undefined && persistent === undefined) {
      // A login read back on load (never before sign-in) is not held up for the browser: it is reported kept at once, and `evictable` follows when the answer is no.
      void this.#persistent().then((answered) => {
        if (!answered && this.#login === login) {
          this.#set({ state: "kept", exp: login.exp, user: login.user, id: login.id, evictable: true });
        }
      });
    }
  }

  /** Whether the browser keeps this origin's site data through a full disk: asked once, for a login that exists, and never rejecting. */
  #persistent(): Promise<boolean> {
    this.#persisting ??= requestPersistentStorage(this.#storageManager).then(isPersistent);
    return this.#persisting;
  }

  /** The crypto core this browser opened, for the Locked folder's own seals and password steps (features/library/locked); undefined where it couldn't open. */
  lockCrypto(): Promise<SyloCrypto | undefined> {
    return this.#core();
  }

  /**
   * The account's chain as this browser verified it from its login's pin, with the core that opened it, for a web device's chats (the chats spec, rule 55):
   * the one the last connection read (`home`), undefined while there is none.
   */
  async ownChain(): Promise<{ readonly chain: BundleChain; readonly heads: readonly Uint8Array[] } | undefined> {
    return (await this.#lastHome?.ownChain()) ?? undefined;
  }

  /** The crypto core, or undefined where it couldn't open: asked for again on the next connection. */
  #core(): Promise<SyloCrypto | undefined> {
    if (this.#crypto === undefined) {
      const opening = this.#openCrypto();
      this.#crypto = opening;
      opening.catch(() => {
        this.#crypto = undefined;
      });
    }
    return this.#crypto.catch(() => undefined);
  }

  #set(snapshot: CompanionSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
