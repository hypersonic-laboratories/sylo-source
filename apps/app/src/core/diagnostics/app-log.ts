// The app's own log of what it tried and how each try went: the newest 500 entries, kept across launches on this device, for the hidden developer
// screen and, from there, sent to the person's own Sylo (./log-upload). Content-free by the field rule the edge's logs and error events follow:
// every field is an id, a code, a count, a time or a flag, and a field that isn't is dropped as it is recorded. Only `detail` holds words, and
// only while the person has turned on "Include error text" on this device (./detail masks it).
import { type FieldValue, isFieldName, isFieldValue } from "@sylo/diagnostics/fields";
import type { ClientLogLevel } from "@sylo/protocol/client/client-log";
import { maskDetail } from "./detail.ts";

export const LOG_LIMIT = 500;

/** What an entry says happened. */
export const LOG_EVENTS = [
  "app.launch",
  "launch.phase",
  "connection.open",
  "connection.close",
  "connection.wrong_protocol",
  "connection.no_credentials",
  "connection.timed_out",
  "connection.stalled",
  "connection.recovered",
  "stream.gap",
  "stream.cut",
  "hello",
  "welcome",
  "sync.done",
  "outdated",
  "connection.unproven",
  "frame.refused",
  "card.received",
  "card.shown",
  "card.answer_sent",
  "card.settled",
  "card.refused",
  "approval.signed",
  "routine.signed",
  "routine.edited",
  "companion.proof",
  "companion.end",
  "storage.persist",
  "keys.custody",
  "keys.move",
  "locked.sign",
  "locked.world",
  "session.owner",
  "composer.mounted",
  "pairing.done",
  "pairing.ended",
  "vault.read",
  "vault.write",
  "vault.fill",
  "vault.card",
  "vault.pod",
  "people.pins",
  "people.links",
  "people.talk",
  "pay.approve",
  "pay.send",
  "pay.sheet",
  "push.permission",
  "push.asked",
  "push.registered",
  "push.notice_keys",
  "push.alert_keys",
  "update.check",
  "update.download",
  "error.reported",
  "nav",
  "frame.slow",
  "net.failed",
  "import.step",
  "onboarding.place",
  "view.timing",
  "view.drive",
  "needs.unfound",
  "launch.cover",
  "launch.cover_stuck",
] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];

/** How much each event matters to whoever reads the log: an error, something off, or a step worth knowing. */
export const LOG_LEVELS: Readonly<Record<LogEvent, ClientLogLevel>> = {
  "app.launch": "info",
  "launch.phase": "info",
  "connection.open": "info",
  "connection.close": "info",
  "connection.wrong_protocol": "warn",
  "connection.no_credentials": "warn",
  "connection.timed_out": "warn",
  "connection.stalled": "error",
  "connection.recovered": "info",
  "stream.gap": "info",
  "stream.cut": "warn",
  hello: "info",
  welcome: "info",
  "sync.done": "info",
  outdated: "warn",
  "connection.unproven": "error",
  "frame.refused": "warn",
  "card.received": "info",
  "card.shown": "info",
  "card.answer_sent": "info",
  "card.settled": "info",
  "card.refused": "warn",
  "approval.signed": "info",
  "routine.signed": "info",
  "routine.edited": "info",
  "companion.proof": "info",
  "companion.end": "info",
  "storage.persist": "info",
  "keys.custody": "info",
  "keys.move": "info",
  "locked.sign": "info",
  "locked.world": "info",
  "session.owner": "info",
  "composer.mounted": "info",
  "pairing.done": "info",
  "pairing.ended": "info",
  "vault.read": "info",
  "vault.write": "info",
  "vault.fill": "info",
  "vault.card": "info",
  "vault.pod": "info",
  "people.pins": "info",
  "people.links": "info",
  "people.talk": "info",
  "pay.approve": "info",
  "pay.send": "info",
  "pay.sheet": "info",
  "push.permission": "info",
  "push.asked": "info",
  "push.registered": "info",
  "push.notice_keys": "warn",
  "push.alert_keys": "warn",
  "update.check": "info",
  "update.download": "info",
  "error.reported": "error",
  nav: "info",
  "frame.slow": "warn",
  "net.failed": "warn",
  "import.step": "info",
  "onboarding.place": "info",
  "view.timing": "info",
  "view.drive": "info",
  "needs.unfound": "warn",
  "launch.cover": "info",
  "launch.cover_stuck": "warn",
};

/** An entry's fields as a caller gives them: an undefined one is left out. */
export type LogFields = Readonly<Record<string, FieldValue | undefined>>;

export interface LogEntry {
  /** Its number: rises with every entry ever written on this device, across launches, so a sender can keep a high-water mark. */
  readonly n: number;
  readonly at: number;
  readonly level: ClientLogLevel;
  readonly event: LogEvent;
  readonly fields: Readonly<Record<string, FieldValue>>;
  /** Words, only while "Include error text" is on (rule 811 of the client protocol); already masked. */
  readonly detail?: string;
}

/**
 * Where the log is kept between launches: the app's own storage, or nowhere. `readLast` and `writeLast` keep the highest number written, apart
 * from the entries, so clearing the log or the limit dropping the newest never takes a number back.
 */
export interface LogStore {
  read(): string | undefined;
  write(text: string): void;
  readLast?(): number | undefined;
  writeLast?(n: number): void;
}

const EVENTS: ReadonlySet<string> = new Set(LOG_EVENTS);

function isLogEvent(value: unknown): value is LogEvent {
  return typeof value === "string" && EVENTS.has(value);
}
const NONE: readonly LogEntry[] = Object.freeze([]);
/** A burst of entries (a sync's cards, a reconnect) is written once it settles. */
const SAVE_AFTER_MS = 1000;

export interface AppLogOptions {
  readonly now?: () => number;
  readonly limit?: number;
}

export class AppLog {
  /** Oldest first, as kept. */
  #entries: LogEntry[] = [];
  /** Newest first, as the screen reads them: a new array after each change, so React can tell. */
  #newestFirst: readonly LogEntry[] = NONE;
  #store: LogStore | undefined;
  /** The number of the last entry written. */
  #last = 0;
  /** Whether the person has turned on "Include error text" on this device. */
  #isDetailOn: boolean = false;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  readonly #limit: number;

  constructor(options: AppLogOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#limit = options.limit ?? LOG_LIMIT;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The entries, newest first. */
  readonly getSnapshot = (): readonly LogEntry[] => this.#newestFirst;

  /** The number of the last entry written: 0 before any. */
  get last(): number {
    return this.#last;
  }

  /**
   * Writes an entry. `detail`, an error's words, is kept only while "Include error text" is on, masked and cut; with it off it is dropped here, so
   * no caller can leave a word in the log by forgetting to ask.
   */
  record(event: LogEvent, fields: LogFields = {}, detail?: string): void {
    this.#last += 1;
    const words = this.#isDetailOn && detail !== undefined ? maskDetail(detail) : undefined;
    this.#entries.push({
      n: this.#last,
      at: this.#now(),
      level: LOG_LEVELS[event],
      event,
      fields: kept(fields),
      ...(words === undefined ? {} : { detail: words }),
    });
    this.#changed();
  }

  /** The entries numbered above `n`, oldest first: what a sender has not yet sent. */
  since(n: number): readonly LogEntry[] {
    return this.#entries.filter((entry) => entry.n > n);
  }

  /** Turns "Include error text" on or off. Off, the words already in the log go from it at once, sent or not. */
  setDetail(isOn: boolean): void {
    this.#isDetailOn = isOn;
    if (!isOn && this.#entries.some((entry) => entry.detail !== undefined)) {
      this.#entries = this.#entries.map(withoutDetail);
      this.#changed();
    }
  }

  /**
   * Keeps the log in `store` from now on, after the entries an earlier launch kept there. Entries recorded before it was attached, this
   * launch's first, stay after them.
   */
  attach(store: LogStore): void {
    this.#store = store;
    const earlier = parsed(readSafely(store));
    let last = Math.max(earlier.at(-1)?.n ?? 0, readLastSafely(store) ?? 0);
    // this launch's first entries were numbered before the earlier ones were known: they follow them
    const first = this.#entries.map((entry) => {
      last += 1;
      return { ...entry, n: last };
    });
    this.#last = last;
    this.#entries = [...earlier, ...first];
    if (!this.#isDetailOn) {
      this.#entries = this.#entries.map(withoutDetail);
    }
    this.#changed();
  }

  /** Writes what's waiting now: when the app leaves the foreground, where it may not come back. */
  flush(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    try {
      this.#store?.write(JSON.stringify(this.#entries));
      this.#store?.writeLast?.(this.#last);
    } catch {
      // A full or refused store keeps this launch's log in memory, which the screen still shows.
    }
  }

  clear(): void {
    this.#entries = [];
    this.#changed();
  }

  #changed(): void {
    if (this.#entries.length > this.#limit) {
      this.#entries = this.#entries.slice(-this.#limit);
    }
    this.#newestFirst = Object.freeze([...this.#entries].reverse());
    if (this.#store !== undefined && this.#saveTimer === undefined) {
      this.#saveTimer = setTimeout(() => this.flush(), SAVE_AFTER_MS);
    }
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** The app's one log. */
export const appLog = new AppLog();

function kept(fields: LogFields): Readonly<Record<string, FieldValue>> {
  const out: Record<string, FieldValue> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && isFieldName(name) && isFieldValue(value)) {
      out[name] = value;
    }
  }
  return Object.freeze(out);
}

function withoutDetail(entry: LogEntry): LogEntry {
  if (entry.detail === undefined) {
    return entry;
  }
  const { detail: _words, ...rest } = entry;
  return rest;
}

function readSafely(store: LogStore): string | undefined {
  try {
    return store.read();
  } catch {
    return undefined;
  }
}

function readLastSafely(store: LogStore): number | undefined {
  try {
    const last = store.readLast?.();
    return last !== undefined && Number.isSafeInteger(last) && last > 0 ? last : undefined;
  } catch {
    return undefined;
  }
}

/** What an earlier launch kept, held to the same rule as a new entry: anything else in the store is dropped, never shown. */
function parsed(text: string | undefined): LogEntry[] {
  if (text === undefined) {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const entries: LogEntry[] = [];
  let last = 0;
  for (const item of value as unknown[]) {
    const entry = entryOf(item);
    if (entry !== undefined) {
      // numbers only rise: an entry kept before they existed, or out of order, takes the next one
      const n = entry.n > last ? entry.n : last + 1;
      last = n;
      entries.push({ ...entry, n });
    }
  }
  return entries;
}

function entryOf(item: unknown): LogEntry | undefined {
  if (typeof item !== "object" || item === null) {
    return undefined;
  }
  const at: unknown = Reflect.get(item, "at");
  const event: unknown = Reflect.get(item, "event");
  const fields: unknown = Reflect.get(item, "fields");
  if (typeof at !== "number" || !Number.isFinite(at) || !isLogEvent(event) || typeof fields !== "object" || fields === null) {
    return undefined;
  }
  const n: unknown = Reflect.get(item, "n");
  const detail: unknown = Reflect.get(item, "detail");
  // the words are masked again as they are read: whatever the store holds is held to the rule, like a field
  const words = typeof detail === "string" ? maskDetail(detail) : undefined;
  return {
    n: typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0,
    at,
    level: LOG_LEVELS[event],
    event,
    fields: kept(fields as LogFields),
    ...(words === undefined ? {} : { detail: words }),
  };
}
