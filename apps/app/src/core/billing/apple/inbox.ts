// The App Store's transactions on their way to the backend (backend API spec, rule 222). Every transaction StoreKit hands this process is held by its
// id until the backend answers it for good, posted only under the account it belongs to, and finished only on that answer: accepted, or refused for
// good. On a try again it stays unfinished, here and in StoreKit, and is posted again later; StoreKit hands it over again at the next launch.
//
// Whose a transaction is: the account a purchase or a Restore was made for (its app account token); else the token the transaction carries, so a
// renewal of one account's subscription waits for that account while another is signed in; else, for one that carries none (bought on the App
// Store's own page, an offer code), the first account it is posted under. A post is made only while its account is attached (signed in here).
import type { BillingState } from "@sylo/protocol/api/billing";
import type { AppleOutcome, AppleRefusal, BillingResult } from "../billing-client.ts";
import type { Purchases, StoreTransaction } from "../purchases/types.ts";

/** The backend as the inbox reaches it, under the attached account's own session. */
export interface InboxApi {
  state(): Promise<BillingResult<BillingState>>;
  appleTransaction(signed: string): Promise<AppleOutcome>;
}

/** How a transaction's post went, for whoever added it: accepted, refused for good (both finished), or waiting, kept to post again later. */
export type Settlement =
  | { readonly kind: "accepted"; readonly state: BillingState | undefined }
  | { readonly kind: "refused"; readonly code: AppleRefusal }
  | { readonly kind: "waiting" };

type Final = Exclude<Settlement, { kind: "waiting" }>;

/** The wait before posting again after a try again; each one after another doubles it, up to the last, and an answer for good starts it over. */
export const RETRY_FIRST_MS = 10_000;
export const RETRY_LAST_MS = 10 * 60_000;

const WAITING: Settlement = { kind: "waiting" };

interface Entry {
  readonly transaction: StoreTransaction;
  /** The app account token of the account it may be posted under; undefined until the first post of one that carries none. */
  owner: string | undefined;
  /** Added by a purchase, a Restore or the Plan screen for an account, not only handed over by the store: posted even if settled before. */
  asked: boolean;
  posting: boolean;
  readonly waiters: ((settlement: Settlement) => void)[];
}

type TokenRead = { readonly kind: "token"; readonly token: string } | { readonly kind: "closed" } | { readonly kind: "unread" };

interface Attachment {
  readonly api: InboxApi;
  /** This account's token as its own `GET /billing` answers it, read once while attached; read again after an answer that gave none. */
  token: Promise<TokenRead> | undefined;
}

const keyOf = (token: string, id: string): string => `${token} ${id}`;

async function readToken(api: InboxApi): Promise<TokenRead> {
  const answer = await api.state().catch((): BillingResult<BillingState> => ({ ok: false, problem: "network" }));
  if (!answer.ok) {
    return { kind: "unread" };
  }
  const token = answer.value.open ? answer.value.apple?.token : undefined;
  return token === undefined ? { kind: "closed" } : { kind: "token", token };
}

export class AppleInbox {
  readonly #store: Pick<Purchases, "listen" | "finish">;
  readonly #entries = new Map<string, Entry>();
  /** What the backend answered for good, by account and transaction: what the store hands over again is not posted again under that account. */
  readonly #settled = new Map<string, Final>();
  readonly #listeners = new Set<(state: BillingState) => void>();
  #attached: Attachment | undefined;
  #failures = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #listening: boolean = false;

  constructor(store: Pick<Purchases, "listen" | "finish">) {
    this.#store = store;
  }

  /** Listens to the store for the life of the process (StoreKit's updates, then what was left unfinished); nothing is posted until an account attaches. */
  start(): () => void {
    if (this.#listening) {
      return () => undefined;
    }
    this.#listening = true;
    const stop = this.#store.listen((transaction) => void this.add(transaction));
    return () => {
      stop();
      this.#listening = false;
      this.#clearTimer();
    };
  }

  /**
   * Posts what this account owns while it is signed in here. The stop detaches it (sign-out): an answer to a post in flight is still acted on, finished
   * or kept, and tells no screen.
   */
  attach(api: InboxApi): () => void {
    const attachment: Attachment = { api, token: undefined };
    this.#attached = attachment;
    this.#failures = 0;
    this.#clearTimer();
    this.#pump();
    return () => {
      if (this.#attached === attachment) {
        this.#attached = undefined;
        this.#clearTimer();
      }
    };
  }

  /** The account's app account token, as its own `GET /billing` answers it; undefined where Apple's path is closed or the backend wasn't reached. */
  async tokenOf(api: InboxApi): Promise<string | undefined> {
    const attachment = this.#attached;
    const read = attachment?.api === api ? await this.#tokenOf(attachment) : await readToken(api);
    return read.kind === "token" ? read.token : undefined;
  }

  /**
   * Holds a transaction, one entry per transaction id however many times it arrives, and posts it when its account is attached. `owner` is the token of
   * the account a purchase or a Restore was made for; without it, the transaction's own token says whose it is. Resolves with the outcome of the
   * next post (a post in flight included), or `waiting` when it can't be posted now.
   */
  add(transaction: StoreTransaction, owner?: string): Promise<Settlement> {
    return new Promise((resolve) => {
      const held = this.#entries.get(transaction.id);
      // a post in flight under another account is that account's to read: this one waits, and asks again once it is over
      if (held?.posting === true && owner !== undefined && held.owner !== owner) {
        resolve(WAITING);
        return;
      }
      const entry: Entry = held ?? { transaction, owner: transaction.accountToken, asked: false, posting: false, waiters: [] };
      if (owner !== undefined) {
        entry.asked = true;
        entry.owner = owner;
      }
      entry.waiters.push(resolve);
      this.#entries.set(transaction.id, entry);
      this.#pump();
    });
  }

  /** What the backend answered for good to this transaction under this account in this process; undefined while it has not. */
  answered(token: string, transactionId: string): Settlement | undefined {
    return this.#settled.get(keyOf(token, transactionId));
  }

  /** Posts what waits now (the app is in front again); a try again still waits longer before the next. */
  nudge(): void {
    this.#clearTimer();
    this.#pump();
  }

  /** Heard with the state the backend answered a transaction with, while the account that posted it is still attached. */
  onAccepted(listener: (state: BillingState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #pump(): void {
    const attachment = this.#attached;
    if (attachment === undefined) {
      this.#release();
      return;
    }
    if (![...this.#entries.values()].some((entry) => !entry.posting)) {
      return;
    }
    void this.#tokenOf(attachment).then((read) => this.#postAll(attachment, read));
  }

  /** Posts each transaction the attached account owns and isn't posting yet; tells whoever waits on the others that they wait. */
  #postAll(attachment: Attachment, read: TokenRead): void {
    // another account attached meanwhile pumps for itself
    if (this.#attached !== attachment) {
      if (this.#attached === undefined) {
        this.#release();
      }
      return;
    }
    if (read.kind !== "token") {
      this.#release();
      if (read.kind === "unread") {
        this.#retryLater();
      }
      return;
    }
    for (const entry of this.#entries.values()) {
      if (entry.posting) {
        continue;
      }
      if ((entry.owner ?? read.token) === read.token) {
        void this.#post(entry, attachment, read.token);
      } else {
        this.#resolve(entry, WAITING);
      }
    }
  }

  async #post(entry: Entry, attachment: Attachment, token: string): Promise<void> {
    const { id, signed } = entry.transaction;
    const earlier = entry.asked ? undefined : this.#settled.get(keyOf(token, id));
    if (earlier !== undefined) {
      this.#entries.delete(id);
      this.#resolve(entry, earlier);
      this.#finish(id);
      return;
    }
    entry.posting = true;
    // One that carries no token is from now on this account's: signed out mid-post, it waits for this account rather than go to the next.
    entry.owner = token;
    // a call that throws is no answer: kept, never left posting for good
    const outcome = await attachment.api.appleTransaction(signed).catch((): AppleOutcome => ({ kind: "retry", problem: "network" }));
    entry.posting = false;
    if (outcome.kind === "retry") {
      this.#resolve(entry, WAITING);
      this.#retryLater();
      return;
    }
    this.#failures = 0;
    this.#settled.set(keyOf(token, id), outcome);
    this.#entries.delete(id);
    this.#resolve(entry, outcome);
    if (outcome.kind === "accepted" && outcome.state !== undefined && this.#attached === attachment) {
      for (const listener of this.#listeners) {
        listener(outcome.state);
      }
    }
    this.#finish(id);
  }

  /**
   * Started after the backend's answer is told, and never waited on: a finish that fails or never settles holds no flow. It leaves the transaction
   * unfinished in StoreKit, which hands it over at the next launch: posted again, it is answered the same.
   */
  #finish(id: string): void {
    void this.#store.finish(id).catch(() => false);
  }

  #tokenOf(attachment: Attachment): Promise<TokenRead> {
    attachment.token ??= readToken(attachment.api).then((read) => {
      if (read.kind !== "token") {
        attachment.token = undefined;
      }
      return read;
    });
    return attachment.token;
  }

  /** Tells whoever waits on what can't be posted now that it waits. */
  #release(): void {
    for (const entry of this.#entries.values()) {
      if (!entry.posting) {
        this.#resolve(entry, WAITING);
      }
    }
  }

  #resolve(entry: Entry, settlement: Settlement): void {
    for (const resolve of entry.waiters.splice(0)) {
      resolve(settlement);
    }
  }

  #retryLater(): void {
    if (this.#timer !== undefined || this.#attached === undefined) {
      return;
    }
    const wait = Math.min(RETRY_FIRST_MS * 2 ** this.#failures, RETRY_LAST_MS);
    this.#failures += 1;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#pump();
    }, wait);
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }
}
