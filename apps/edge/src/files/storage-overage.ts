// Storage kept past the plan is paid from the person's Sparks balance, at twice what R2 costs (`STORAGE_SPARKS_PER_BYTE_DAY`), and is read only when the balance
// does not carry it (client protocol, rule 780; backend API, rules 79 and 176). This object does two things and nothing else: it books what was kept past the
// plan from the balance, and it tells the backend how many bytes past the plan the balance carries, so the backend's quota is right. It has no way to delete anything:
// it holds no file desk, reads a usage count and writes two numbers. Where a save is refused is `refusesGrowth`, one function the desk asks before every Drive write it makes
// (the backend's own quota stays behind it as the last wall), so the Drive's "full", `held` and the refusal cannot drift apart.
//
// What it books is what was kept, not what was touched: the lesser of the bytes past the plan at the last look and at this one, over the time between them,
// so a burst between two looks is never charged, nor storage already removed. What the balance cannot pay is dropped, never kept as a debt.

import type { AccountSpend } from "../account-spend.ts";
import type { Log } from "../log.ts";
import { STORAGE_EXTRA_MAX, STORAGE_RESERVE, STORAGE_RESERVE_BLOBS, STORAGE_SPARKS_PER_BYTE_DAY } from "../sparks.ts";

/** What the object keeps: `{ bytes, at, carry, told, reserve }`, numbers alone. */
const KEY = "storage.over";
const DAY_MS = 24 * 60 * 60_000;
/** The longest stretch one look books: a month of 31 days, so an account that was not looked at for a year is not charged a year at once. */
export const MAX_BOOKED_DAYS = 31;
/** How often the alarm looks at an account nobody has opened: when the last look is older than this. */
export const LOOK_EVERY_MS = 20 * 60 * 60_000;

interface Kept {
  /** The bytes past the plan at the last look. */
  readonly bytes: number;
  /** When the last look was, in ms since the epoch. */
  readonly at: number;
  /** The fraction of a Spark owed and not yet booked, always under 1. */
  readonly carry: number;
  /** What the backend was last told (`storage_extra`): `toldOf` the balance's room and the reserve then. */
  readonly told: number;
  /** The reserve of the last look (0 under a staging test limit; 0 before the first look, so an unseen account is told the conservative room). */
  readonly reserve: number;
}

/**
 * What a look at the storage gives: `used` is everything the person's storage holds, as the Drive reads it: the backend's count less what it counts of the documents' move
 * into blobs (padding, tombstones, catalog records) plus what only the object holds, a document's, picture's and thumbnail's at its own unpadded size wherever it is
 * held (`shownUsed`), so no one is billed for padding and the move changes nothing they read. `backend` is the backend's own, real count, which its wall tests, and
 * `limit` and `reserve` are the plan's (the reserve is 0 under a staging test limit; backend API, rules 79 and 145).
 * What is kept past the plan, and what it costs, is taken from `used` and `limit` alone; `backend`, `reserve` and `told` only say where the walls stand, `told` being
 * what the backend itself holds as `storage_extra` (its own answer, not what this object last tried to tell it).
 */
export interface StorageSample {
  readonly used: number;
  readonly backend: number;
  readonly limit: number;
  readonly reserve: number;
  readonly told: number;
}

export interface StorageOverageHost {
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  readonly spend: Pick<AccountSpend, "balance" | "bookStorage">;
  /**
   * Tells the backend the bytes past the plan the balance carries (`SyloBackend.setRoom`), and a staging account's test limit and where its documents are held where
   * given; true once it took it.
   */
  readonly tell: (extra: number, testLimit?: number | null, docs?: "blobs" | "object") => Promise<boolean>;
  /** Asks for a wake at `at` (ms since the epoch), when the alarm should look at the storage again while something is kept past the plan. */
  readonly wakeAt?: (at: number) => void;
  readonly log?: Log;
}

/** What the person sees of it: the bytes kept past the plan, and whether a save that grows what they keep waits now. */
export interface StorageOverageNow {
  readonly bytes: number;
  readonly monthly: number;
  readonly balance: number;
  readonly held: boolean;
}

/** The bytes kept past the plan: what the person reads as used less the plan's limit. */
export function overBytes(sample: StorageSample): number {
  return Math.max(0, sample.used - sample.limit);
}

/** The bytes past the plan that `balance` Sparks carries for 30 more days. */
export function extraOf(balance: number): number {
  return Math.min(STORAGE_EXTRA_MAX, Math.floor(balance / (STORAGE_SPARKS_PER_BYTE_DAY * 30)));
}

/**
 * What the backend is told (`storage_extra`, rule 176) for a balance that carries `extra` bytes past the plan: nothing while it carries none, and while it carries any,
 * the reserve as well, which the backend keeps for what only this object holds and which a paying person's own bytes past the plan then use. With it the backend's wall
 * (`limit - reserve + told`) and the edge's (`limit + pastOf(told)`) fall at the same total. One helper for the tell, `held` and the edge's wall.
 */
export function toldOf(extra: number, reserve: number): number {
  return extra > 0 ? Math.min(STORAGE_EXTRA_MAX, extra + reserve) : 0;
}

/** The plan's reserve for where the account's documents are held (backend API, rule 79). */
function reserveFor(docs: "blobs" | "object"): number {
  return docs === "blobs" ? STORAGE_RESERVE_BLOBS : STORAGE_RESERVE;
}

/** The bytes past the plan that a told `storage_extra` opens on the edge's wall: what was told less the reserve it carries. */
export function pastOf(told: number, reserve: number): number {
  return told > 0 ? Math.max(0, told - reserve) : 0;
}

/**
 * Whether a save that grows what the person keeps by `total` bytes, of which `backend` reach the backend's own count, would be refused at either wall: the edge's, at the
 * total the plan and the balance allow, or the backend's quota (rule 79), on its own count. The one question `held` (with one byte), the desk's room check and every Drive
 * save ask, so the three cannot drift.
 */
export function refusesGrowth(sample: StorageSample, total: number, backend: number): boolean {
  return sample.used + total > sample.limit + pastOf(sample.told, sample.reserve) || sample.backend + backend > sample.limit - sample.reserve + sample.told;
}

function readKept(held: unknown): Kept | undefined {
  if (typeof held !== "object" || held === null) {
    return undefined;
  }
  const { bytes, at, carry, told, reserve } = held as Record<string, unknown>;
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return whole(bytes) && whole(at) && whole(carry) && whole(told)
    ? { bytes, at, carry: Math.min(carry, 0.999999), told, reserve: whole(reserve) ? reserve : 0 }
    : undefined;
}

export class StorageOverage {
  readonly #host: StorageOverageHost;
  #telling: Promise<void> | undefined;
  /** The extra that was asked to be told while a tell was under way, so the loop that tells reads the newest. */
  #again = false;

  constructor(host: StorageOverageHost) {
    this.#host = host;
  }

  /** When the storage was last looked at, in ms since the epoch; undefined before the first look. */
  lastLook(): number | undefined {
    const at = this.#kept()?.at;
    return at === undefined || at === 0 ? undefined : at;
  }

  /** Whether the alarm should look now: never looked, or the last look is older than `LOOK_EVERY_MS`. */
  due(): boolean {
    const at = this.lastLook();
    return at === undefined || this.#host.now() - at >= LOOK_EVERY_MS;
  }

  /**
   * Books what was kept past the plan since the last look from the balance, writes this look, and tells the backend what the balance now carries. Nothing is deleted
   * and nothing is owed: what the balance cannot pay is dropped. Answers what the person is shown (`bytes` 0 when nothing is kept past the plan).
   */
  async observe(sample: StorageSample): Promise<StorageOverageNow> {
    const now = this.#host.now();
    const over = overBytes(sample);
    const before = this.#kept();
    const elapsed = before === undefined || before.at === 0 ? 0 : Math.min(Math.max(0, now - before.at), MAX_BOOKED_DAYS * DAY_MS);
    const owed = (before?.carry ?? 0) + (Math.min(before?.bytes ?? 0, over) * elapsed * STORAGE_SPARKS_PER_BYTE_DAY) / DAY_MS;
    const whole = Math.floor(owed + 1e-9);
    const taken = whole > 0 ? this.#host.spend.bookStorage(whole) : 0;
    // A Spark of the owed that the balance could not pay is dropped, never a debt; the fraction below one is carried to the next look.
    const carry = taken < whole ? 0 : Math.max(0, owed - whole);
    this.#host.storage.kv.put(KEY, { bytes: over, at: now, carry, told: before?.told ?? 0, reserve: sample.reserve } satisfies Kept);
    if (over > 0) {
      this.#host.wakeAt?.(now + LOOK_EVERY_MS + 60_000);
    }
    await this.retell();
    return this.#now(sample, over);
  }

  /** Whether something is kept past the plan or told to the backend, so the alarm has a reason to look when nobody opens the app. */
  tracking(): boolean {
    const kept = this.#kept();
    return kept !== undefined && (kept.bytes > 0 || kept.told > 0);
  }

  /**
   * For a staging account only (`/dev/storage`): sets or clears the backend's test limit, which replaces the plan's limit there (rule 176), telling it with what the balance
   * carries. True once the backend took it.
   */
  async testLimit(limit: number | null): Promise<boolean> {
    // Clearing the limit puts the plan's reserve back; a test limit has none.
    const reserve = limit === null ? STORAGE_RESERVE : 0;
    const extra = toldOf(extraOf(this.#host.spend.balance()), reserve);
    const said = await this.#host.tell(extra, limit).catch(() => false);
    const kept = this.#kept();
    if (said && kept !== undefined) {
      this.#host.storage.kv.put(KEY, { ...kept, told: extra, reserve } satisfies Kept);
    }
    return said;
  }

  /**
   * Tells the backend where the account's documents are held (`docs`, rule 176, off production): its reserve moves, so what is told as the balance's room is made again from the
   * reserve that now holds, and what this object keeps of the reserve follows the word the backend took. True once it took it.
   */
  async tellDocs(docs: "blobs" | "object"): Promise<boolean> {
    const kept = this.#kept();
    // A reserve of 0 is a staging test limit's (or an account not looked at yet), which the documents do not change.
    const reserve = kept === undefined || kept.reserve === 0 ? 0 : reserveFor(docs);
    const extra = toldOf(extraOf(this.#host.spend.balance()), reserve);
    const said = await this.#host.tell(extra, undefined, docs).catch(() => false);
    if (said && kept !== undefined) {
      this.#host.storage.kv.put(KEY, { ...kept, told: extra, reserve } satisfies Kept);
    }
    return said;
  }

  /** For a staging account only (`/dev/storage`): moves the last look back `days` days, so the next look books that long. */
  rewind(days: number): void {
    const kept = this.#kept();
    if (kept !== undefined && kept.at > 0) {
      this.#host.storage.kv.put(KEY, { ...kept, at: kept.at - days * DAY_MS } satisfies Kept);
    }
  }

  /** What the person is shown now for a sample already taken: the bytes past the plan, their cost over 30 days, the balance, and whether a save that grows waits. */
  now(sample: StorageSample): StorageOverageNow {
    return this.#now(sample, overBytes(sample));
  }

  #now(sample: StorageSample, over: number): StorageOverageNow {
    return {
      bytes: over,
      monthly: Math.ceil(over * STORAGE_SPARKS_PER_BYTE_DAY * 30),
      balance: this.#host.spend.balance(),
      // A save that grows by one byte waits at either wall, by what the backend holds now (a tell that failed leaves it at the old room, and the wall is that room).
      held: refusesGrowth(sample, 1, 1),
    };
  }

  /**
   * Tells the backend how many bytes past the plan the balance carries, if that is not what it was last told. A failed tell keeps what it was told and is tried at the
   * next look; calls while one is under way are folded into it, so the newest balance is always the last told.
   */
  retell(): Promise<void> {
    if (this.#telling !== undefined) {
      this.#again = true;
      return this.#telling;
    }
    const run = (async () => {
      // What this run last tried: a call folded into it asks again only for a balance that changed, so a failed tell is retried at the next look, not at once.
      let tried: number | undefined;
      do {
        this.#again = false;
        tried = (await this.#tellOnce(tried)) ?? tried;
      } while (this.#asked());
    })().finally(() => {
      this.#telling = undefined;
    });
    this.#telling = run;
    return run;
  }

  /** Whether a call came in while a tell was under way. */
  #asked(): boolean {
    return this.#again;
  }

  /** Tells the backend the extra the balance carries now, unless it was told that or `tried` it; answers the extra it tried, if it did. */
  async #tellOnce(tried: number | undefined): Promise<number | undefined> {
    const kept = this.#kept();
    const extra = toldOf(extraOf(this.#host.spend.balance()), kept?.reserve ?? 0);
    if ((kept === undefined ? extra === 0 : kept.told === extra) || extra === tried) {
      return undefined;
    }
    let said = false;
    try {
      said = await this.#host.tell(extra);
    } catch {
      said = false;
    }
    if (said) {
      const latest = this.#kept();
      this.#host.storage.kv.put(KEY, {
        bytes: latest?.bytes ?? 0,
        at: latest?.at ?? 0,
        carry: latest?.carry ?? 0,
        told: extra,
        reserve: latest?.reserve ?? 0,
      } satisfies Kept);
    } else {
      this.#host.log?.("storage.room_untold", { extra });
    }
    return extra;
  }

  #kept(): Kept | undefined {
    return readKept(this.#host.storage.kv.get(KEY));
  }
}
