// The copies of "On its own" logins your Sylo keeps, as this device keeps them in step with its Vault (client protocol, rules 1091 and 1092; crypto objects spec,
// rules 299 and 300). A login that says `own` (`ext.fills`, rule 122) has a copy in the person's Sylo so a browser task can sign in while every device is away.
// This device makes the copy in one call of the crypto core (`VaultCore.sealPod`: the password reaches no code of the app) and puts it; it takes a copy away
// when the login is switched to "Ask me first", deleted, or the last "On its own" one removed. Pod state is made to agree with the Vault in one place, `#reconcile`,
// run on each session (when the list of copies is heard) and on every change of the Vault, so a drop goes out as the write of the record is told, and a drop that was lost
// is sent again by the next one. A copy is never put by a companion, a web key page (neither holds a Vault here) or a store build (which never writes `own`).
// Also here: the sub-intent for `logins` this device holds while its Vault has an `own` login or this Sylo makes logins on a sign-up (rule 1165), so your Sylo can open
// the copies while the device is connected (rule 1092); and the adopting of a login your Sylo made (rules 1165 and 1166): this device asks for its copy, the core opens it
// and writes the vault record (`VaultCore.adoptPod`, the password reaches no code of the app), and the copy this device then puts for it replaces the made one at your Sylo.
import type { PodLoginCopyFrame, PodLoginPutFrame, PodLoginsFrame } from "@sylo/protocol/client/frames";
import { appLog } from "../diagnostics/app-log.ts";
import type { PodAdopted, PodSealed } from "./vault-core.ts";

/** What the reconciling needs of the chat: the copies' frames and the sub-intent, as the `ChatStore` has them. */
export interface PodChat {
  readonly takesVaultPod: boolean;
  /** Whether the connection also speaks `pod_made`: the list marks the logins your Sylo made, and their copy can be asked for. */
  readonly takesPodMade: boolean;
  readonly podLoginsHeard: PodLoginsFrame | undefined;
  onPodLogins(listener: (frame: PodLoginsFrame) => void): () => void;
  /** Hears the copy of a made login this device asked for. */
  onPodLoginCopy(listener: (frame: PodLoginCopyFrame) => void): () => void;
  /** False when the connection does not speak `pod_made`: nothing was sent. The answer is a copy, or a list that refuses `not_made`. */
  podLoginGet(item: string): boolean;
  /** False when the connection does not speak `vault_pod`: nothing was sent. */
  podLoginPut(put: Omit<PodLoginPutFrame, "type">): boolean;
  podLoginDrop(item: string): boolean;
  holdLoginsLease(on: boolean): void;
  /** Gives the chat the Vault's way to list an epoch of `logins`, which a confirmed make of a login runs (`ChatStore.grantLogins`); undefined takes it back. */
  setLoginsEpoch(make: (() => Promise<boolean>) | undefined): void;
  /** Told whenever the chat changes, the connection's among it. */
  subscribe(listener: () => void): () => void;
}

/** What the reconciling needs of the Vault: `VaultCore` has all of it. */
export interface PodVault {
  subscribe(listener: () => void): () => void;
  ownLogins(): readonly { readonly id: string; readonly version: number }[] | undefined;
  loginsEpoch(): number | undefined;
  /** The person's own never-fill hosts as one text, in a fixed order: what a copy's `never` was made from, which changes when a site is added or removed. Undefined until they are read. */
  neverSet(): string | undefined;
  sealPod(id: string): Promise<PodSealed>;
  /** Whether the Vault holds a record at `id`. */
  holds(id: string): boolean;
  /** Whether this build's core can adopt a pod copy: a phone built before the operation cannot. */
  canAdoptPod(): boolean;
  adoptPod(item: string, version: number, sealed: string): Promise<PodAdopted>;
  /** Makes sure the chain lists an epoch of `logins`, adding one as the first `own` login does; false when it cannot. */
  ensureLoginsEpoch(): Promise<boolean>;
}

export interface PodCopyInput {
  readonly chat: PodChat;
  readonly vault: PodVault;
  /** Runs `run` after `ms`, and gives back what stops it: the tests' clock. */
  readonly later?: (ms: number, run: () => void) => () => void;
}

/** How long a put or a drop waits for the list that answers it before the next one goes: a frame that is lost is sent again by the next reconcile. */
export const ANSWER_WAIT_MS = 8000;
/** The most times one put or drop of one item goes on one connection: a Vault another device has not caught up with could otherwise trade them with this one. */
const MOST_PER_ITEM = 3;

const defaultLater = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export class PodCopy {
  readonly #chat: PodChat;
  readonly #vault: PodVault;
  readonly #later: (ms: number, run: () => void) => () => void;
  readonly #stops: (() => void)[] = [];
  /** The puts and drops waiting for a list, each settled by the next one heard. */
  readonly #waiting = new Set<() => void>();
  /** What this connection did for each item and version (`put:<item>:<version>:<never set>` or `drop:<item>:<version>`), and how often. */
  readonly #acts = new Map<string, number>();
  /** The never-fill set (`neverSet`) the copy this connection last put for each item was made from: a copy carries the hosts its seal was made with, and adding or removing a site moves no login's version. */
  readonly #built = new Map<string, string>();
  /** The version of an item the pod refused as older than the one it keeps: not put again until the Vault holds a newer one. */
  readonly #stale = new Map<string, number>();
  /** The copies of made logins this connection asked for and was given, by item, until the adopting that waits for one takes it. */
  readonly #copies = new Map<string, PodLoginCopyFrame>();
  /** The items the pod refused for a reason a newer version does not change (`too_many`, or one a later Sylo adds): not put again on this connection. */
  readonly #blocked = new Set<string>();
  /** Whether this connection's Sylo keeps no copies at all (`pod_off`): nothing is put for it. */
  #off: boolean = false;
  #leased: boolean = false;
  #speaks: boolean = false;
  #listed: PodLoginsFrame | undefined;
  #running: boolean = false;
  #again: boolean = false;
  #disposed: boolean = false;

  constructor(input: PodCopyInput) {
    this.#chat = input.chat;
    this.#vault = input.vault;
    this.#later = input.later ?? defaultLater;
    this.#chat.setLoginsEpoch(() => this.#vault.ensureLoginsEpoch());
    this.#stops.push(
      this.#vault.subscribe(() => this.#poke()),
      // the chat tells of every change it has: what matters here is the connection's own, whether it speaks `vault_pod` and the list it last heard
      this.#chat.subscribe(() => {
        const speaks = this.#chat.takesVaultPod;
        const list = this.#chat.podLoginsHeard;
        if (speaks !== this.#speaks || list !== this.#listed) {
          this.#speaks = speaks;
          this.#listed = list;
          this.#poke();
        }
      }),
      this.#chat.onPodLogins((frame) => this.#heard(frame)),
      this.#chat.onPodLoginCopy((frame) => {
        this.#copies.set(frame.item, frame);
        this.#settleAll();
      }),
    );
    this.#poke();
  }

  dispose(): void {
    this.#disposed = true;
    this.#chat.setLoginsEpoch(undefined);
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
    if (this.#leased) {
      this.#chat.holdLoginsLease(false);
      this.#leased = false;
    }
    this.#settleAll();
  }

  /** A list came: the answer a put or a drop waits for, else a reason to look again (another device changed what is kept, or the sync brought the first list). */
  #heard(frame: PodLoginsFrame): void {
    if (frame.refused?.code === "pod_off") {
      this.#off = true;
    } else if (frame.refused?.code === "stale_item") {
      const version = this.#vault.ownLogins()?.find((own) => own.id === frame.refused?.item)?.version;
      if (version !== undefined) {
        this.#stale.set(frame.refused.item, version);
      }
    } else if (frame.refused !== undefined && frame.refused.code !== "not_made") {
      // `too_many`, or a refusal a later Sylo adds: this item is not put again on this connection, and nothing else changes (`not_made` answers a get, which blocks nothing)
      this.#blocked.add(frame.refused.item);
    }
    if (this.#waiting.size > 0) {
      this.#settleAll();
    } else {
      this.#poke();
    }
  }

  #settleAll(): void {
    for (const settle of [...this.#waiting]) {
      settle();
    }
  }

  #poke(): void {
    if (this.#disposed) {
      return;
    }
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    void this.#loop();
  }

  async #loop(): Promise<void> {
    try {
      do {
        this.#again = false;
        await this.#reconcile();
      } while (this.#again && !this.#disposed);
    } catch {
      // a refusal of the core or a lost frame ends this pass: the next change of the Vault or list is another
      appLog.record("vault.pod", { outcome: "failed", step: "reconcile" });
    } finally {
      this.#running = false;
    }
  }

  /** Waits for the list that answers the frame just sent, or the wait's end: whether one came. */
  #answer(): Promise<boolean> {
    return new Promise((resolve) => {
      let answered = true;
      const stop = this.#later(ANSWER_WAIT_MS, () => {
        answered = false;
        settle();
      });
      const settle = () => {
        stop();
        this.#waiting.delete(settle);
        resolve(answered);
      };
      this.#waiting.add(settle);
    });
  }

  /** Whether this connection may do `act` (named by the item, its version and what else makes it another act) once more, counting it: a new version has attempts of its own. */
  #may(act: string): boolean {
    const key = act;
    const done = this.#acts.get(key) ?? 0;
    if (done >= MOST_PER_ITEM) {
      return false;
    }
    this.#acts.set(key, done + 1);
    return true;
  }

  /**
   * The one place the pod's copies are made to agree with the Vault (rule 1092): for each login that says `own`, a copy is made and put when the pod keeps none, a
   * lower version, or one on an epoch older than the current one; each kept copy that is no live `own` login is dropped. Nothing is done where this connection does
   * not speak `vault_pod`, the Sylo says it keeps no copies, or the Vault has not been read to the end.
   */
  async #reconcile(): Promise<void> {
    const heard = this.#chat.takesVaultPod ? this.#chat.podLoginsHeard : undefined;
    if (!this.#chat.takesVaultPod) {
      // a connection that is gone takes what it learned with it
      this.#off = false;
      this.#stale.clear();
      this.#acts.clear();
      this.#built.clear();
      this.#blocked.clear();
    }
    if (!this.#chat.takesPodMade) {
      this.#copies.clear();
    }
    const own = this.#vault.ownLogins();
    this.#lease(await this.#wantsLease(heard, own));
    if (heard === undefined || !heard.on || this.#off || own === undefined) {
      return;
    }
    if ((await this.#adopt(heard)) && (await this.#dropDead(heard, own))) {
      await this.#putOwn(own);
    }
  }

  /**
   * Adopts each login your Sylo made that the Vault holds no record of (rules 1165 and 1166): asks for its copy, has the core write the vault record from it, and so the
   * put that follows (an own copy of it, which the pod then keeps in place of the made one) is the ordinary one. One at a time, `MOST_PER_ITEM` tries for an item on one
   * connection. Nothing is asked where the connection does not speak `pod_made` or this build's core cannot adopt; false when nothing more can be sent.
   */
  async #adopt(heard: PodLoginsFrame): Promise<boolean> {
    if (!this.#chat.takesPodMade || !this.#vault.canAdoptPod()) {
      return true;
    }
    for (const kept of heard.logins) {
      if (kept.made !== true || this.#vault.holds(kept.item) || this.#blocked.has(kept.item) || !this.#may(`adopt:${kept.item}`)) {
        continue;
      }
      if (!(await this.#adoptOne(kept.item))) {
        return false;
      }
    }
    return !this.#disposed;
  }

  /** Asks for the copy of one made login and has the Vault adopt it; false when nothing more can be sent. */
  async #adoptOne(item: string): Promise<boolean> {
    this.#copies.delete(item);
    if (!this.#chat.podLoginGet(item)) {
      return false;
    }
    await this.#answer();
    const copy = this.#copies.get(item);
    this.#copies.delete(item);
    if (this.#disposed) {
      return false;
    }
    if (copy !== undefined) {
      const adopted = await this.#vault.adoptPod(copy.item, copy.version, copy.sealed);
      appLog.record("vault.pod", { outcome: adopted.ok ? "adopted" : "refused", step: "adopt", ...(adopted.ok ? {} : { code: adopted.code }) });
    }
    return true;
  }

  /** Whether the `logins` sub-intent is wanted: the Sylo keeps copies, the Vault is read and the person has an `own` login. A make of a login asks for its own confirmation (`ChatStore.grantLogins`). */
  async #wantsLease(heard: PodLoginsFrame | undefined, own: readonly unknown[] | undefined): Promise<boolean> {
    return heard?.on === true && !this.#off && own !== undefined && own.length > 0;
  }

  /** Drops each kept copy that is no live `own` login; false when nothing more can be sent. */
  async #dropDead(heard: PodLoginsFrame, own: readonly { readonly id: string }[]): Promise<boolean> {
    const live = new Set(own.map((login) => login.id));
    for (const kept of heard.logins) {
      // a made login stays until this device adopts it: the Vault not holding it is no reason to drop it (rule 1165)
      if (!live.has(kept.item) && kept.made !== true && this.#may(`drop:${kept.item}:${kept.version}`)) {
        this.#built.delete(kept.item);
        if (!this.#chat.podLoginDrop(kept.item)) {
          return false;
        }
        await this.#answer();
        if (this.#disposed) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Makes and puts the copy of each `own` login the pod keeps none of, an older version of, one on an older epoch, or one made from another never-fill set than the person's
   * has now (adding or removing a site moves no login's version, and the copy carries the hosts it was sealed with: a put at the version kept replaces it); false when nothing
   * more can be sent.
   */
  async #putOwn(own: readonly { readonly id: string; readonly version: number }[]): Promise<boolean> {
    const epoch = this.#vault.loginsEpoch();
    for (const login of own) {
      // the list as it is now: an answer in between may have changed it, and so may the Vault
      const never = this.#vault.neverSet();
      // The attempt is counted BEFORE the copy is made: making it is the costly step (the core's call, and on the first one a head stored with the backend), so a copy that
      // is refused, never answered or never made is tried `MOST_PER_ITEM` times on this connection and no more, however often the list or the chat changes.
      if (never === undefined || this.#skips(login, epoch, never) || !this.#may(`put:${login.id}:${login.version}:${never}`)) {
        continue;
      }
      const sealed = await this.#vault.sealPod(login.id);
      if (this.#disposed || !sealed.ok) {
        continue;
      }
      const { item, version, epoch: sealedTo, domains, sealed: copy } = sealed;
      if (!this.#chat.podLoginPut({ item, version, epoch: sealedTo, domains: [...domains], sealed: copy })) {
        return false;
      }
      const answered = await this.#answer();
      if (this.#disposed) {
        return false;
      }
      // a put that came back refused, or whose answer never came, is not a copy built from this set
      if (answered && this.#chat.podLoginsHeard?.refused?.item !== item) {
        this.#built.set(item, never);
      }
    }
    return true;
  }

  /** Whether `login` is not put now: the Sylo keeps none, the item was refused for good, the pod keeps a newer version, or the copy kept is the one this device would make. */
  #skips(login: { readonly id: string; readonly version: number }, epoch: number | undefined, never: string): boolean {
    const have = this.#chat.podLoginsHeard?.logins.find((kept) => kept.item === login.id);
    const staleAt = this.#stale.get(login.id);
    return this.#off || this.#blocked.has(login.id) || (staleAt !== undefined && staleAt >= login.version) || this.#isCurrent(login, have, epoch, never);
  }

  /** Whether the copy the pod keeps for `login` is the one this device would make now: its version, its epoch and the never-fill set it was made from. */
  #isCurrent(
    login: { readonly id: string; readonly version: number },
    have: { readonly version: number; readonly epoch: number } | undefined,
    epoch: number | undefined,
    never: string,
  ): boolean {
    return have !== undefined && have.version >= login.version && (epoch === undefined || have.epoch >= epoch) && this.#built.get(login.id) === never;
  }

  /** Holds the sub-intent for `logins` while the Vault has a login that says `own` and this Sylo keeps copies; lets it go otherwise. */
  #lease(on: boolean): void {
    if (on !== this.#leased) {
      this.#leased = on;
      this.#chat.holdLoginsLease(on);
    }
  }
}

/**
 * Whether this device may sign an intent that names `logins` (key release spec, rules 70 and 38): the connection keeps the pod copies (capability `vault_pod`, and its list
 * says `on`) and the person has a login that says "On its own". One answer for a task's key and for a routine's intent; `ownLogin` is absent where this device holds no Vault,
 * which never names it.
 */
export async function mayNameLogins(
  chat: { readonly takesVaultPod?: boolean; readonly podLoginsHeard?: { readonly on: boolean } | undefined },
  ownLogin: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  // a Sylo that says `on: false` keeps no copies (rule 1092): a device does nothing for it, so no intent names `logins` for a scope nothing uses
  if (chat.takesVaultPod !== true || chat.podLoginsHeard?.on !== true) {
    return false;
  }
  return (await ownLogin?.().catch(() => false)) === true;
}

/** How long a task's key waits for the Vault to be read before it says the person has no login that says `own`. */
export const VAULT_WAIT_MS = 5000;

/**
 * Whether the person has a login that says `own` (rule 122), for the intents this device signs that name `logins` (key release spec, rule 70): a task's key for a
 * browser task. The Vault is waited for a moment when it is still being read; one that is not read in time, or that cannot be, says no, so no intent names `logins` for
 * a login this device has not seen.
 */
export function holdsOwnLogin(vault: Pick<PodVault, "ownLogins" | "subscribe">, later: PodCopyInput["later"] = defaultLater): Promise<boolean> {
  const known = vault.ownLogins();
  if (known !== undefined) {
    return Promise.resolve(known.length > 0);
  }
  return new Promise((resolve) => {
    let stopWaiting: () => void = () => undefined;
    let stopListening: () => void = () => undefined;
    const finish = (answer: boolean) => {
      stopListening();
      stopWaiting();
      resolve(answer);
    };
    stopListening = vault.subscribe(() => {
      const read = vault.ownLogins();
      if (read !== undefined) {
        finish(read.length > 0);
      }
    });
    stopWaiting = later(VAULT_WAIT_MS, () => finish(false));
  });
}
