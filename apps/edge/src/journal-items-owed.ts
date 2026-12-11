// The days that owe the Journal a night pass (client protocol, rule 1047): a day on which a conversation was held or a task ended is owed its pass until the
// pass has read it, whatever its items. What is kept is the day strings and a count of days, never a word.
import type { Log } from "./log.ts";

const OWED_KEY = "journal.items.owed";
const SPENT_KEY = "journal.items.owed.spent";
/** The most days owed at once; the oldest go first, counted in the log. */
export const MAX_OWED = 60;
/** The local days a day that gave no answer is tried on before it is given up (each local day has `TRIES_A_DAY` tries). */
export const MAX_OWED_DAYS = 3;

type Kv = { get(key: string): unknown; put(key: string, value: unknown): void };

interface Spent {
  /** The local days on which the day's tries were all spent. */
  readonly days: number;
  /** The last of them, so a day's tries spent are counted once a local day however often the desk finds them spent. */
  readonly on: string;
}

export class OwedDays {
  readonly #kv: Kv;
  readonly #log: Log;

  constructor(kv: Kv, log: Log) {
    this.#kv = kv;
    this.#log = log;
  }

  /** The days owed a pass, oldest first. */
  days(): readonly string[] {
    const kept = this.#kv.get(OWED_KEY);
    return Array.isArray(kept) ? kept.filter((day): day is string => typeof day === "string").sort() : [];
  }

  has(day: string): boolean {
    return this.days().includes(day);
  }

  /** Owes `day` a pass. True when it was not owed already (the store is written once a day, not once a message). */
  add(day: string): boolean {
    if (this.days().includes(day)) {
      return false;
    }
    const days = [...this.days(), day].sort();
    const dropped = Math.max(0, days.length - MAX_OWED);
    this.#kv.put(OWED_KEY, days.slice(dropped));
    if (dropped > 0) {
      this.#log("journal.items", { outcome: "owed_dropped", count: dropped });
    }
    return true;
  }

  /** The day was read, was found empty, or was given up: it owes nothing. */
  settle(day: string): void {
    const days = this.days();
    if (days.includes(day)) {
      this.#kv.put(
        OWED_KEY,
        days.filter((each) => each !== day),
      );
    }
    const spent = this.#spent();
    if (spent[day] !== undefined) {
      delete spent[day];
      this.#kv.put(SPENT_KEY, spent);
    }
  }

  /** The day's tries are spent for `today`: how many local days they have been spent on, this one counted once. */
  spend(day: string, today: string): number {
    const spent = this.#spent();
    const before = spent[day];
    if (before?.on === today) {
      return before.days;
    }
    const now = { days: (before?.days ?? 0) + 1, on: today };
    this.#kv.put(SPENT_KEY, { ...spent, [day]: now });
    return now.days;
  }

  #spent(): Record<string, Spent> {
    const kept = this.#kv.get(SPENT_KEY);
    return typeof kept === "object" && kept !== null && !Array.isArray(kept) ? { ...(kept as Record<string, Spent>) } : {};
  }
}
