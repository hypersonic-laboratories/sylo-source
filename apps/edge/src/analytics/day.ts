// An account's day of use, kept in its own object's storage as numbers alone (the UTC day, messages, tasks, the spend and which catalogue connectors) and written, when
// the day has ended, as one `account_day` event: bands for the distributions and one row under the month's pseudonym. A day closes with the first count of a later day,
// so an account that stops using Sylo leaves its last day in its own storage and writes nothing more.
import type { Counts } from "./counts.ts";
import type { CountEvent } from "./events.ts";
import { MonthlyPseudonym, type PseudonymStorage } from "./pseudonym.ts";

const KEY = "counts.day";

interface Day {
  readonly day: string;
  readonly spendCents: number;
  readonly messages: number;
  readonly tasksStarted: number;
  readonly tasksEnded: number;
  readonly connectors: readonly string[];
}

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
const empty = (day: string): Day => ({ day, spendCents: 0, messages: 0, tasksStarted: 0, tasksEnded: 0, connectors: [] });
const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

function read(value: unknown): Day | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const held = value as Record<string, unknown>;
  if (typeof held.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(held.day)) {
    return undefined;
  }
  const connectors = Array.isArray(held.connectors) ? held.connectors.filter((name): name is string => typeof name === "string").slice(0, 64) : [];
  return {
    day: held.day,
    spendCents: finite(held.spendCents),
    messages: finite(held.messages),
    tasksStarted: finite(held.tasksStarted),
    tasksEnded: finite(held.tasksEnded),
    connectors,
  };
}

function add(day: Day, event: CountEvent): Day {
  switch (event.name) {
    case "message_sent":
      return event.from === "person" ? { ...day, messages: day.messages + 1 } : day;
    case "task_started":
      return { ...day, tasksStarted: day.tasksStarted + 1 };
    case "task_ended":
      return { ...day, tasksEnded: day.tasksEnded + 1 };
    case "spend_booked":
      return { ...day, spendCents: day.spendCents + finite(event.cents) };
    case "connector_used":
      return day.connectors.includes(event.provider) || day.connectors.length >= 64 ? day : { ...day, connectors: [...day.connectors, event.provider] };
    default:
      return day;
  }
}

const used = (day: Day): boolean => day.messages + day.tasksStarted + day.tasksEnded + day.connectors.length > 0 || day.spendCents > 0;

export class DayCounts {
  readonly #kv: PseudonymStorage;
  readonly #pseudonym: MonthlyPseudonym;

  constructor(kv: PseudonymStorage) {
    this.#kv = kv;
    this.#pseudonym = new MonthlyPseudonym(kv);
  }

  /** Notes one counted event in the account's day; when it is the first of a later day, writes the day that ended to `counts` and begins the new one. */
  note(event: CountEvent, now: number, counts: Counts): void {
    if (event.name === "account_day") {
      return;
    }
    const today = dayOf(now);
    const held = read(this.#kv.get(KEY));
    if (held !== undefined && held.day < today && used(held)) {
      const { spendCents, messages, tasksStarted, tasksEnded } = held;
      counts.record(
        { name: "account_day", spendCents, messages, tasksStarted, tasksEnded, connectors: held.connectors.length },
        { pseudonym: this.#pseudonym.current(now) },
      );
    }
    const base = held !== undefined && held.day === today ? held : empty(today);
    const next = add(base, event);
    if (next !== held) {
      this.#kv.put(KEY, next);
    }
  }
}
