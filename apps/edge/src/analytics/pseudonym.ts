// The pseudonym an account's day rows are written under: 128 random bits made by the account's own object, kept in its own storage and replaced on the first of each
// UTC month, so a row lives at most one calendar month and no two months can be joined. It is never derived from the account id or anything else, never sent to the
// backend, never logged, and never written beside another identifier: it is read only by `DayCounts`, which hands it to the counts writer and nowhere else.
import type { Pseudonym } from "./events.ts";

/** The part of Durable Object storage the pseudonym needs: synchronous key-value reads and writes. */
export interface PseudonymStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const KEY = "counts.pseudonym";

const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);

function fresh(): Pseudonym {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") as Pseudonym;
}

export class MonthlyPseudonym {
  readonly #kv: PseudonymStorage;

  constructor(kv: PseudonymStorage) {
    this.#kv = kv;
  }

  /** The pseudonym for the month `now` is in: the kept one, or a fresh one when none is kept for this month. */
  current(now: number): Pseudonym {
    const held = this.#kv.get(KEY);
    if (typeof held === "object" && held !== null) {
      const { month, id } = held as { month?: unknown; id?: unknown };
      if (month === monthOf(now) && typeof id === "string" && /^[0-9a-f]{32}$/.test(id)) {
        return id as Pseudonym;
      }
    }
    const id = fresh();
    this.#kv.put(KEY, { month: monthOf(now), id });
    return id;
  }
}
