import { isProvider, type Provider } from "./signin-errand.ts";
import { sha256 } from "./signin-record.ts";

/**
 * The account a provider's chooser last signed in to for each site, kept as the Personal Info handle's number (`@email.n`: the n-th email), never an address
 * Read by the flow's pick (`rowToPick`: "the one used before"). In the object's storage, the newest sites only, memory of nothing else.
 */
const KEY = "signin.picks";
/** The provider (one fixed word) that signed in to each site last, the way in the errand takes first when the person named none. */
const PROVIDER_KEY = "signin.providers";
/**
 * The hashes of the account control's label the site showed after a verified sign-in, by site: never the label itself. The hash is SHA-256 over the site, the label and a
 * salt that belongs to this account alone (the object's own id, kept by no log), so a hash is no sample that another account's, or a table made for all of them, can confirm. It is not a keyed
 * hash: the object holds no deterministic per-account secret (its sealing keys seal with a fresh nonce each time, so a seal cannot be compared), and the label is a name the site shows on its
 * own pages, kept beside the site's name and the pick's number, which this store holds in the clear. What the hash keeps from a reader of the storage is the label's text, not a guess at it.
 */
const LABEL_KEY = "signin.labels";
/** The most sites kept; the oldest goes first. */
export const MAX_PICK_SITES = 64;
/** The most labels kept for a site: the newest. */
export const MAX_LEARNED_LABELS = 3;
const LABEL_SALT = "sylo-signin-account-label-v2";
const HASH = /^[0-9a-f]{16}$/u;

/** A control's name as labels are compared: zero-width and bidirectional marks out, one space between words, lower case. */
export const normalLabel = (text: string): string =>
  text
    .replace(/[\u00ad\u200b-\u200f\u2060\u2066-\u2069\ufeff]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

/** The hash an account label is kept as: 16 hex characters of the SHA-256 of the site and the label read as `normalLabel` does, under the account's own salt. No label can be read back from it. */
export const accountLabelHash = (site: string, label: string, salt = ""): string =>
  [...sha256(new TextEncoder().encode(`${LABEL_SALT}:${salt}:${site}:${normalLabel(label)}`)).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export interface PicksStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export class SignInPicks {
  readonly #store: PicksStore;
  /** The account's own salt for the labels' hashes (never logged). */
  readonly #salt: string;

  constructor(store: PicksStore, salt = "") {
    this.#store = store;
    this.#salt = salt;
  }

  #read(): [string, number][] {
    const kept = this.#store.get(KEY);
    if (!Array.isArray(kept)) {
      return [];
    }
    return kept.flatMap((each): [string, number][] =>
      Array.isArray(each) && typeof each[0] === "string" && Number.isInteger(each[1]) && each[1] >= 1 && each[1] <= 99 ? [[each[0], each[1]]] : [],
    );
  }

  /** The number of the email that signed in to `site` through a chooser last, or undefined. */
  before(site: string): number | undefined {
    return this.#read().find(([each]) => each === site)?.[1];
  }

  /** `handle` (the email's number in Personal Info, from 1) signed in to `site` through a chooser. */
  remember(site: string, handle: number): void {
    if (!Number.isInteger(handle) || handle < 1 || handle > 99) {
      return;
    }
    const others = this.#read().filter(([each]) => each !== site);
    this.#store.put(KEY, [...others, [site, handle]].slice(-MAX_PICK_SITES));
  }

  /** The provider that signed in to `site` last, or undefined. */
  providerBefore(site: string): Provider | undefined {
    const kept = this.#store.get(PROVIDER_KEY);
    if (!Array.isArray(kept)) {
      return undefined;
    }
    const found = kept.find((each): each is [string, string] => Array.isArray(each) && each[0] === site && isProvider(each[1]));
    return found === undefined || !isProvider(found[1]) ? undefined : found[1];
  }

  /** `provider` signed in to `site`, reached through it and verified (the newest sites only). */
  rememberProvider(site: string, provider: Provider): void {
    const kept = this.#store.get(PROVIDER_KEY);
    const others = (Array.isArray(kept) ? kept : []).filter(
      (each): each is [string, string] => Array.isArray(each) && typeof each[0] === "string" && each[0] !== site && isProvider(each[1]),
    );
    this.#store.put(PROVIDER_KEY, [...others, [site, provider]].slice(-MAX_PICK_SITES));
  }

  /** The hashes of the labels the site's account control showed after the last verified sign-in here, or none. */
  labelsOf(site: string): readonly string[] {
    const kept = this.#store.get(LABEL_KEY);
    if (!Array.isArray(kept)) {
      return [];
    }
    const found = kept.find((each): each is [string, string[]] => Array.isArray(each) && each[0] === site && Array.isArray(each[1]));
    return found === undefined ? [] : found[1].filter((hash): hash is string => typeof hash === "string" && HASH.test(hash)).slice(0, MAX_LEARNED_LABELS);
  }

  /** Whether `label` is one the site's account control showed after the last verified sign-in here. */
  knowsLabel(site: string, label: string): boolean {
    const hash = accountLabelHash(site, label, this.#salt);
    return this.labelsOf(site).includes(hash);
  }

  /** The labels of the account control a verified sign-in at `site` showed, kept as hashes (the first `MAX_LEARNED_LABELS`, in the order given): they replace those of the site's earlier one. */
  rememberLabels(site: string, labels: readonly string[]): void {
    const fresh = [...new Set(labels.filter((label) => normalLabel(label) !== "").map((label) => accountLabelHash(site, label, this.#salt)))].slice(
      0,
      MAX_LEARNED_LABELS,
    );
    if (fresh.length === 0) {
      return;
    }
    const kept = this.#store.get(LABEL_KEY);
    const others = (Array.isArray(kept) ? kept : []).filter(
      (each): each is [string, string[]] => Array.isArray(each) && typeof each[0] === "string" && each[0] !== site && Array.isArray(each[1]),
    );
    this.#store.put(LABEL_KEY, [...others, [site, fresh]].slice(-MAX_PICK_SITES));
  }
}
