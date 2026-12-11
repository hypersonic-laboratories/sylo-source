// What each Hub tool app has used of its own day's caps (the apps spec, rule 18): its AI calls, the tasks its calls started, the questions, pictures and
// clips those tasks made, the journal lines, to-dos and facts it wrote, the changes it made to its saved items, the files it put, and the notices it sent. Counted by UTC day, as `DayCap` counts, but kept in the object's own storage beside the app's spend (`spend.ts`), so a restart of
// the object does not hand every app a fresh day. Numbers and the app's id only. Where no storage is given the counts are held in memory, for a test.
import { dayKey } from "@sylo/loop/extract";
import { MAX_APP_ID, NAME } from "@sylo/protocol/client/apps";

const KINDS = [
  "ai",
  "tasks",
  "asks",
  "images",
  "videos",
  "see",
  "hear",
  "embed",
  "search",
  "news",
  "journal",
  "todos",
  "facts",
  "kv",
  "files",
  "notify",
  "posts",
  "drive",
  "reads",
  "connect",
] as const;
/** What a cap counts: an app's AI calls, tasks started, a task's questions, pictures and clips, the journal lines, to-dos and facts it wrote, the changes it made to its saved items, the files it put, and the notices it sent. */
export type Counted = (typeof KINDS)[number];
/** The most apps one day holds: a record lists at most this many (client protocol, rule 836). */
const MOST_APPS = 32;
const KEY = "hubapp.caps";
const isAppId = (id: string): boolean => id.length >= 1 && id.length <= MAX_APP_ID && NAME.test(id);

type Used = Readonly<Partial<Record<Counted, number>>>;
interface Held {
  readonly day: string;
  readonly apps: Readonly<Record<string, Used>>;
}

export interface CountStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
}

/** What a stored value holds, read for `today` alone: a bad value, or another day's, counts as nothing used. */
function read(held: unknown, today: string): Held {
  const record = typeof held === "object" && held !== null ? (held as { day?: unknown; apps?: unknown }) : {};
  if (record.day !== today || typeof record.apps !== "object" || record.apps === null) {
    return { day: today, apps: {} };
  }
  const apps: Record<string, Used> = {};
  for (const [app, each] of Object.entries(record.apps).slice(0, MOST_APPS)) {
    if (!isAppId(app) || typeof each !== "object" || each === null) {
      continue;
    }
    const used: Partial<Record<Counted, number>> = {};
    for (const kind of KINDS) {
      const n: unknown = (each as Record<string, unknown>)[kind];
      if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) {
        used[kind] = n;
      }
    }
    apps[app] = used;
  }
  return { day: today, apps };
}

export class AppDayCounts {
  readonly #now: () => number;
  readonly #store: CountStorage | undefined;
  #memory: unknown;

  constructor(now: () => number, store?: CountStorage) {
    this.#now = now;
    this.#store = store;
  }

  /** Takes `count` of `app`'s `kind` of today's, all or none, or answers false when the day has fewer than that left of `cap`; a new UTC day starts from none. */
  take(app: string, kind: Counted, cap: number, count = 1): boolean {
    const today = dayKey(this.#now());
    const held = read(this.#store === undefined ? this.#memory : this.#store.get(KEY), today);
    const used = held.apps[app]?.[kind] ?? 0;
    if (used + count > cap) {
      return false;
    }
    // A day holds the most apps a record lists, so it cannot grow without bound: an app past them gets nothing, as a count that cannot be kept is no room.
    if (!isAppId(app) || (held.apps[app] === undefined && Object.keys(held.apps).length >= MOST_APPS)) {
      return false;
    }
    const next: Held = { day: today, apps: { ...held.apps, [app]: { ...held.apps[app], [kind]: used + count } } };
    if (this.#store === undefined) {
      this.#memory = next;
    } else {
      this.#store.put(KEY, next);
    }
    return true;
  }

  /** How many of `app`'s `kind` it has used today. */
  used(app: string, kind: Counted): number {
    const held = read(this.#store === undefined ? this.#memory : this.#store.get(KEY), dayKey(this.#now()));
    return held.apps[app]?.[kind] ?? 0;
  }

  /** What every app together has used of today's `kind`: the figure a cap across all apps (the notices) is held to. */
  total(kind: Counted): number {
    const held = read(this.#store === undefined ? this.#memory : this.#store.get(KEY), dayKey(this.#now()));
    return Object.values(held.apps).reduce((sum, used) => sum + (used[kind] ?? 0), 0);
  }

  /** Gives back `count` of `app`'s `kind` of today's that were taken for a call that was never made, or a change never committed; never below none, and nothing from another day. */
  give(app: string, kind: Counted, count = 1): void {
    const today = dayKey(this.#now());
    const held = read(this.#store === undefined ? this.#memory : this.#store.get(KEY), today);
    const used = held.apps[app]?.[kind] ?? 0;
    if (used === 0) {
      return;
    }
    const next: Held = { day: today, apps: { ...held.apps, [app]: { ...held.apps[app], [kind]: Math.max(0, used - count) } } };
    if (this.#store === undefined) {
      this.#memory = next;
    } else {
      this.#store.put(KEY, next);
    }
  }

  /** The person's data was erased: no count stays. */
  forget(): void {
    this.#memory = undefined;
    this.#store?.delete(KEY);
  }
}
