// A feature's own cap on its calls in a UTC day, under the account's day of paid work: the home router row's and the home relay's judge rows', and the geocoder's and the places search's.
// One counter per object instance, as each feature keeps it for a Sylo in the cloud, and the same counter the relay's gateway keeps for a Sylo
// on the person's computer (the home spec, rule 28), so the two never drift apart.

/** Where a cap keeps its day and count so that an object that is evicted or restarted takes up where it was: a storage's key-value reads and writes. */
export interface DayCapStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export class DayCap {
  readonly #cap: number;
  readonly #now: () => number;
  readonly #kept: { readonly store: DayCapStore; readonly key: string } | undefined;
  #day = "";
  #used = 0;
  #loaded = false as boolean;

  /** With `kept`, the day's count is read from the store before the first take and written after each, so the cap holds across the object's restarts. */
  constructor(cap: number, now: () => number = Date.now, kept?: { readonly store: DayCapStore; readonly key: string }) {
    this.#cap = cap;
    this.#now = now;
    this.#kept = kept;
    this.#loaded = kept === undefined;
  }

  /** Takes `count` calls of today's, all or none, or answers false when the day has fewer than that left of `cap`; a new UTC day starts from none. */
  take(count = 1): boolean {
    this.#load();
    const today = new Date(this.#now()).toISOString().slice(0, 10);
    if (today !== this.#day) {
      this.#day = today;
      this.#used = 0;
    }
    if (this.#used + count > this.#cap) {
      return false;
    }
    this.#used += count;
    this.#kept?.store.put(this.#kept.key, { day: this.#day, used: this.#used });
    return true;
  }

  /** Gives back `count` of today's takes for a refusal before anything was sent: never below none, and only while the day is the one they were taken on. */
  giveBack(count = 1): void {
    this.#load();
    if (new Date(this.#now()).toISOString().slice(0, 10) !== this.#day) {
      return;
    }
    this.#used = Math.max(0, this.#used - count);
    this.#kept?.store.put(this.#kept.key, { day: this.#day, used: this.#used });
  }

  /** Once, the count a store holds for a day; a value that is not a day and a count is no count, so a damaged one can only lose some of the day. */
  #load(): void {
    if (this.#loaded || this.#kept === undefined) {
      return;
    }
    this.#loaded = true;
    const held: unknown = this.#kept.store.get(this.#kept.key);
    const { day, used } = typeof held === "object" && held !== null ? (held as { day?: unknown; used?: unknown }) : {};
    if (typeof day === "string" && typeof used === "number" && Number.isFinite(used) && used > 0) {
      this.#day = day;
      this.#used = used;
    }
  }
}
