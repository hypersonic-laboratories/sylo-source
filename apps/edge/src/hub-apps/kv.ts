// A Hub tool app's saved items as a call sees them (`sylo.kv`; the apps spec, rules 17 and 18). One `KvCall` is made for one tool call of one app and is bound to that app's
// id here, by the desk that loaded the isolate: nothing the app sends names an app, a person, a scope or a record, so there is nothing to forge. What the app
// sets and deletes goes to an overlay that the same call's reads see; the host commits the overlay once, when the tool call has answered and the app still stands as
// the call began, under the app's lock. A call that throws, runs out of time, is stopped, or whose app was removed, held or updated meanwhile commits nothing.
//
// Everything an app sends is a stranger's data and is checked here before anything else: the key's shape, the value's JSON and size, the call's changes, the
// minute's and the day's. A refusal the app can answer is a `SyloError` whose message is exactly one code; any other refusal ends the call as `AppFailed` does. A key and a
// value are never logged, nor any error text.

import { appError, refusalOf } from "../files/storage-refusal.ts";
import type { Log } from "../log.ts";
import { bucketOf, itemBytes, type KvApplied, type KvChange, type KvStats, KvUnavailable, type Shred } from "../sealed-app-kv.ts";
import { AppFailed, type KvApi, MAX_KV_KEY, MAX_KV_LIST, MAX_KV_VALUE, SyloError } from "./sandbox.ts";

/** What one app may keep in all: encoded bytes of keys and values, and keys (the apps spec, rule 18). */
export const KV_APP_BYTES = 1_000_000;
export const KV_APP_KEYS = 1000;
/** The most changes one tool call may make, and the most tool calls with changes that may commit in a minute. */
export const KV_CHANGES_A_CALL = 32;
export const KV_COMMITS_A_MINUTE = 30;
const MINUTE_MS = 60_000;
/** The account's room is asked again each time a call's growth passes the last asked by this much. */
const ROOM_STEP = 65_536;

/** The store a desk keeps saved items in: `SealedAppKv`'s calls, as the desk needs them. */
export interface KvStore {
  ready(): boolean;
  get(app: string, bucket: number, key: string): string | undefined;
  keys(app: string): string[];
  stats(app: string): KvStats;
  apply(app: string, changes: ReadonlyMap<string, KvChange>, room: { readonly keys: number; readonly bytes: number }): KvApplied;
  wipe(app: string, shred?: Shred): number;
  apps(): string[];
}

export interface KvHost {
  /** The store, or none where this Sylo has none (no sealed store): every call is then `unavailable`. */
  readonly store: KvStore | undefined;
  readonly now: () => number;
  readonly log: Log;
  /** Takes `count` changes of the app's day, all or none; gives back the ones a call never committed. */
  readonly take: (app: string, count: number) => boolean;
  readonly give: (app: string, count: number) => void;
  /** Whether the account has room for `bytes` more, from the backend's count; none where the account's room is not asked. */
  readonly room?: (bytes: number) => Promise<boolean>;
}

/** How a call's commit ended. `gone`: the app no longer stands as the call began, so nothing was written; `failed`: it stood, but its room or its keys did not hold the commit. */
export type KvCommit = "nothing" | "committed" | "gone" | "failed";

// What a key may not hold: a control, format, default-ignorable or other invisible character, a lone surrogate, a line or paragraph separator, or a space that is not U+0020.
// A key is printable text, as the apps spec's rule 18 keeps every text.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀ㅤﾠ\u{1bca0}-\u{1bca3}]|(?! )\p{Zs}/u;

const encoder = new TextEncoder();

/** `value` as JSON text, or undefined where it has none (undefined, a function) or cannot be made (a cycle, a bigint). */
function jsonOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** The app's saved items for the person's Sylo: the lock, the minute and the wipe, and a `KvCall` for each tool call. */
export class AppKvDesk {
  readonly #host: KvHost;
  readonly #chain = new Map<string, Promise<unknown>>();
  readonly #epochs = new Map<string, number>();
  readonly #commits = new Map<string, number[]>();

  constructor(host: KvHost) {
    this.#host = host;
  }

  get store(): KvStore | undefined {
    return this.#host.store;
  }

  /** Runs `task` after every earlier task for the same app: a commit and a wipe never interleave. */
  locked<T>(app: string, task: () => T): Promise<T> {
    const run = (this.#chain.get(app) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => undefined);
    this.#chain.set(app, tail);
    void tail.then(() => {
      if (this.#chain.get(app) === tail) {
        this.#chain.delete(app);
      }
    });
    return run;
  }

  /** How many times the app has been wiped: a call that began before a wipe commits nothing after it. */
  epoch(app: string): number {
    return this.#epochs.get(app) ?? 0;
  }

  /**
   * Deletes every saved item of `app`, under its lock, and ends the right of every call that began before it to commit. Removing an app, and a withdrawal, come here.
   * Needs no key. Where the app seal is made, the app's folder key is destroyed in the same step (`shred`). Answers how many records went.
   */
  wipe(app: string, shred?: Shred): Promise<number> {
    this.#epochs.set(app, this.epoch(app) + 1);
    return this.locked(app, () => {
      const store = this.#host.store;
      if (store === undefined) {
        return 0;
      }
      const gone = store.wipe(app, shred);
      this.#commits.delete(app);
      if (gone > 0) {
        this.#host.log("hubapp.kv", { app, outcome: "wiped", records: gone });
      }
      return gone;
    });
  }

  /** The apps that keep saved items now. */
  apps(): string[] {
    return this.#host.store?.apps() ?? [];
  }

  /** Whether the app has committed as many calls with changes in the last minute as it may. */
  busy(app: string): boolean {
    return this.#recent(app).length >= KV_COMMITS_A_MINUTE;
  }

  #recent(app: string): number[] {
    const since = this.#host.now() - MINUTE_MS;
    const recent = (this.#commits.get(app) ?? []).filter((at) => at > since);
    this.#commits.set(app, recent);
    return recent;
  }

  committed(app: string): void {
    this.#recent(app).push(this.#host.now());
  }

  /** The saved items for one tool call of `app`. `stands` is whether the app still stands as the call began (listed, not held, not updated, not withdrawn). */
  forCall(app: string, stands: () => boolean): KvCall {
    return new KvCall(this, this.#host, app, stands);
  }
}

interface Change {
  readonly bucket: number;
  readonly value: string | undefined;
}

export class KvCall implements KvApi {
  readonly #desk: AppKvDesk;
  readonly #host: KvHost;
  readonly #app: string;
  readonly #stands: () => boolean;
  readonly #epoch: number;
  readonly #overlay = new Map<string, Change>();
  #changes = 0;
  #reserved = 0;
  #gets = 0;
  #sets = 0;
  #deletes = 0;
  #base: KvStats | undefined;
  #keys = 0;
  #bytes = 0;
  #bound = 0;
  #asked: number | undefined;
  #closed = false;

  constructor(desk: AppKvDesk, host: KvHost, app: string, stands: () => boolean) {
    this.#desk = desk;
    this.#host = host;
    this.#app = app;
    this.#stands = stands;
    this.#epoch = desk.epoch(app);
  }

  // Read through a method, so a check made again after an await sees that the call ended meanwhile.
  #over(): boolean {
    return this.#closed;
  }

  // The app sent something no key can be: not text, empty, over its length is `too_large`, or holding what is not printable. A bug in the app, not a state of the account.
  #key(key: unknown): string {
    if (typeof key !== "string" || key === "" || UNPRINTABLE.test(key)) {
      throw new AppFailed("refused");
    }
    if ([...key].length > MAX_KV_KEY) {
      throw new SyloError("too_large");
    }
    return key;
  }

  // The store is there, its keys are held and the app still stands as the call began; otherwise nothing is served and nothing is written.
  #store(): KvStore {
    if (this.#over()) {
      throw new AppFailed("refused");
    }
    const store = this.#host.store;
    if (store === undefined || !store.ready() || !this.#stands() || this.#desk.epoch(this.#app) !== this.#epoch) {
      throw new SyloError("unavailable");
    }
    return store;
  }

  // The base of this call's totals, read once; what the call changed is added to it.
  #totals(store: KvStore): void {
    if (this.#base === undefined) {
      this.#base = store.stats(this.#app);
      this.#keys = this.#base.keys;
      this.#bytes = this.#base.bytes;
    }
  }

  // A store that cannot be read is `unavailable`, said once and in the same words.
  #guard<T>(read: () => T): T {
    try {
      return read();
    } catch (error) {
      throw error instanceof KvUnavailable ? new SyloError("unavailable") : error;
    }
  }

  async get(key: unknown): Promise<unknown> {
    const name = this.#key(key);
    this.#store();
    const bucket = await bucketOf(name);
    const store = this.#store();
    this.#gets += 1;
    const held = this.#overlay.has(name) ? this.#overlay.get(name)?.value : this.#guard(() => store.get(this.#app, bucket, name));
    return held === undefined ? undefined : (JSON.parse(held) as unknown);
  }

  async list(prefix?: unknown): Promise<string[]> {
    if (prefix !== undefined && typeof prefix !== "string") {
      throw new AppFailed("refused");
    }
    const store = this.#store();
    this.#gets += 1;
    const found = new Set(this.#guard(() => store.keys(this.#app)));
    for (const [key, change] of this.#overlay) {
      if (change.value === undefined) {
        found.delete(key);
      } else {
        found.add(key);
      }
    }
    const start = prefix ?? "";
    return [...found]
      .filter((key) => key.startsWith(start))
      .sort()
      .slice(0, MAX_KV_LIST);
  }

  async set(key: unknown, value: unknown): Promise<void> {
    const name = this.#key(key);
    const encoded = this.#encoded(value);
    if (encoder.encode(encoded).length > MAX_KV_VALUE) {
      throw appError(refusalOf("too_large", { limit: MAX_KV_VALUE }));
    }
    await this.#change(name, encoded);
    this.#sets += 1;
  }

  async delete(key: unknown): Promise<void> {
    await this.#change(this.#key(key), undefined);
    this.#deletes += 1;
  }

  // What a value is once the host has made it JSON: the app's own object is never kept, only this text.
  #encoded(value: unknown): string {
    const encoded = jsonOf(value);
    if (encoded === undefined) {
      throw new AppFailed("refused");
    }
    return encoded;
  }

  // One set or delete into the overlay, past every limit: the call's changes, the app's minute, its own room, the account's, and its day. The call's change is
  // reserved before anything is awaited, so changes made together cannot all pass the last of the call's.
  async #change(name: string, value: string | undefined): Promise<void> {
    this.#store();
    if (this.#reserved >= KV_CHANGES_A_CALL || (this.#reserved === 0 && this.#desk.busy(this.#app))) {
      throw new SyloError("rate_limited");
    }
    this.#reserved += 1;
    try {
      await this.#keep(name, value);
    } catch (error) {
      this.#reserved -= 1;
      throw error;
    }
  }

  async #keep(name: string, value: string | undefined): Promise<void> {
    if (value !== undefined) {
      await this.#room(encoder.encode(value).length + encoder.encode(name).length);
    }
    const bucket = await bucketOf(name);
    const store = this.#store();
    // Everything from here to the overlay is one step: nothing else runs between reading the old item and keeping the new one.
    this.#totals(store);
    const was = this.#overlay.has(name) ? this.#overlay.get(name)?.value : this.#guard(() => store.get(this.#app, bucket, name));
    const keys = this.#keys + (value !== undefined && was === undefined ? 1 : 0) - (value === undefined && was !== undefined ? 1 : 0);
    const bytes = this.#bytes + (value === undefined ? 0 : itemBytes(name, value)) - (was === undefined ? 0 : itemBytes(name, was));
    if (value !== undefined && (keys > KV_APP_KEYS || bytes > KV_APP_BYTES)) {
      throw appError(refusalOf("app_room"));
    }
    if (!this.#host.take(this.#app, 1)) {
      throw new SyloError("rate_limited");
    }
    this.#changes += 1;
    this.#keys = keys;
    this.#bytes = bytes;
    this.#overlay.set(name, { bucket, value });
  }

  // The account's room, asked of the backend's count when the call first grows and each time its growth passes the last asked by a step.
  async #room(extra: number): Promise<void> {
    const ask = this.#host.room;
    if (ask === undefined) {
      return;
    }
    this.#bound += extra;
    if (this.#asked !== undefined && this.#bound - this.#asked < ROOM_STEP) {
      return;
    }
    this.#asked = this.#bound;
    if (!(await ask(this.#bound))) {
      throw appError(refusalOf("full"));
    }
  }

  /** Gives back what the call took of the app's day and drops its changes: the call ended without a commit. */
  abandon(): void {
    if (this.#over()) {
      return;
    }
    this.#closed = true;
    this.#host.give(this.#app, this.#changes);
    this.#overlay.clear();
    if (this.#changes > 0 || this.#gets > 0) {
      this.#host.log("hubapp.kv", { app: this.#app, gets: this.#gets, sets: this.#sets, deletes: this.#deletes, bytes: 0, outcome: "abandoned" });
    }
  }

  /**
   * Commits the overlay once, under the app's lock, after the tool call answered. It writes only the keys the call changed onto what is kept now, so two calls
   * of one app that changed different keys both stay. It writes nothing when the app was removed, held, withdrawn or updated since the call began.
   */
  async commit(): Promise<KvCommit> {
    if (this.#over()) {
      return "nothing";
    }
    this.#closed = true;
    if (this.#overlay.size === 0) {
      this.#log(0, "nothing");
      return "nothing";
    }
    const changes = new Map<string, KvChange>(this.#overlay);
    const taken = this.#changes;
    const outcome = await this.#desk
      .locked(this.#app, (): { readonly outcome: KvCommit; readonly bytes: number } => {
        const store = this.#host.store;
        if (store === undefined || this.#desk.epoch(this.#app) !== this.#epoch || !this.#stands()) {
          return { outcome: "gone", bytes: 0 };
        }
        // Calls that began together may all have passed the minute's check at their first change: the one that commits past it is refused here, under the lock.
        if (this.#desk.busy(this.#app)) {
          return { outcome: "failed", bytes: 0 };
        }
        try {
          const applied = store.apply(this.#app, changes, { keys: KV_APP_KEYS, bytes: KV_APP_BYTES });
          if (applied.outcome === "full") {
            return { outcome: "failed", bytes: 0 };
          }
          this.#desk.committed(this.#app);
          return { outcome: "committed", bytes: applied.written };
        } catch (error) {
          if (error instanceof KvUnavailable) {
            return { outcome: "failed", bytes: 0 };
          }
          throw error;
        }
      })
      .catch((error: unknown) => {
        // A commit that threw wrote nothing the app can count on: its changes are given back, and the error is the host's.
        this.#host.give(this.#app, taken);
        this.#overlay.clear();
        throw error;
      });
    if (outcome.outcome !== "committed") {
      this.#host.give(this.#app, taken);
    }
    this.#overlay.clear();
    this.#log(outcome.bytes, outcome.outcome);
    return outcome.outcome;
  }

  #log(bytes: number, outcome: KvCommit): void {
    this.#host.log("hubapp.kv", { app: this.#app, gets: this.#gets, sets: this.#sets, deletes: this.#deletes, bytes, outcome });
  }
}
