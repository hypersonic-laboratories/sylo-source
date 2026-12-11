// Where a series of model calls (a conversation's turns, one task's steps) or the calls that share one instruction (judges, labels) was last served, held for as long as the endpoint's cache of it can be.
import { CacheHealth, CacheWatch, textHash } from "./cache-trace.ts";
import type { ProviderPin } from "./request.ts";

/**
 * How long after its last served call a series keeps its endpoint. A provider's implicit prompt cache lasts a few minutes, so past this the pin buys
 * nothing and only holds the series on an endpoint that may since have become slow: OpenRouter chooses freely again, and the pin is made anew.
 */
export const PIN_TTL_MS = 10 * 60_000;
/** A pin served again is re-written at most this often: the time it holds is a lease, not a log of calls. */
const REFRESH_MS = 60_000;

/** What is kept of a pin: the endpoint's name and when it last served the series. Content-free. */
export interface HeldPin {
  readonly slug: string;
  readonly at: number;
}

/** Where a pin is kept: memory, or an object's storage. `read` returns whatever was stored, checked here. */
export interface PinCell {
  read(): unknown;
  write(held: HeldPin): void;
}

export function heldPin(value: unknown): HeldPin | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const slug: unknown = Reflect.get(value, "slug");
  const at: unknown = Reflect.get(value, "at");
  return typeof slug === "string" && typeof at === "number" ? { slug, at } : undefined;
}

/**
 * A series' pin as `pinOver` makes it: `seeded` says whether `get` is answering from the seed (the series has no endpoint of its own yet) rather than from
 * the endpoint that last served the series.
 */
export interface SeriesPin extends ProviderPin {
  seeded?(): boolean;
}

/**
 * A series' pin over `cell`: the endpoint that last served it while that was within `PIN_TTL_MS`, and the account of its cache. With a `seed`, a series whose
 * own cell holds nothing live is given the seed's endpoint instead; the seed is never written.
 */
export function pinOver(cell: PinCell, now: () => number, watch: CacheWatch = new CacheWatch(), seed?: () => string | undefined): SeriesPin {
  const own = (): string | undefined => {
    const held = heldPin(cell.read());
    return held !== undefined && now() - held.at <= PIN_TTL_MS ? held.slug : undefined;
  };
  return {
    watch,
    get: () => own() ?? seed?.(),
    seeded: () => seed !== undefined && own() === undefined && seed() !== undefined,
    set: (slug) => {
      const held = heldPin(cell.read());
      if (held === undefined || held.slug !== slug || now() - held.at >= REFRESH_MS) {
        cell.write({ slug, at: now() });
      }
    },
    // A pin written at time zero is long past its lease: the cell has no delete, and `get` reads it as none.
    leave: (slug) => {
      if (heldPin(cell.read())?.slug === slug) {
        cell.write({ slug, at: 0 });
      }
    },
  };
}

/** Where `SeriesPins` keeps what it holds: an object's storage (`ctx.storage.kv`). Whatever `get` returns is checked here. */
export interface PinKv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/**
 * The endpoint that last served the conversation, by name alone: the next turn asks it first, so the cache of the prompt and history it already read is
 * used, and falls to another endpoint only if this one cannot take the request. Content-free.
 */
export const MODEL_PIN_KEY = "model.pin";
/** What the conversation's cache watch knows between restarts: for each part of the last request its kind, length and a hash. Content-free. */
export const MODEL_CACHE_KEY = "model.cache";
/** For each task: its run id and the endpoint that last served it, the newest `MODEL_PINS_KEPT` of them. Content-free. */
export const RUN_PINS_KEY = "model.pins";
/** The endpoint that last served any of the object's tasks (a slug and a time): where a task with no endpoint yet is sent first. Content-free. */
export const RUNS_HEAD_KEY = "model.runs";
/** What the person's calls showed of each endpoint's cache: strikes and poor marks by slug (`CacheHealth`). Content-free. */
export const MODEL_HEALTH_KEY = "model.health";
export const MODEL_PINS_KEPT = 24;

/**
 * The pins of one person's series of model calls, made in one place over that person's own storage: the conversation's (`chat`) and each task's (`run`).
 * Every series' cache watch shares one `CacheHealth`, so an endpoint one series found to read nothing is left out of all the person's work.
 *
 * A task starts with no endpoint of its own, and every task of a person begins with the same prompt head, which the endpoint that last served any of
 * their tasks still holds: while a task's own pin holds nothing, `get` returns that endpoint (the runs head), unless it is marked poor. The runs head is
 * written by every task's answered calls and read only by a task with no pin of its own; the conversation neither reads nor writes it (its prompt shares
 * no head with the tasks').
 */
export class SeriesPins {
  readonly #kv: PinKv;
  readonly #now: () => number;
  readonly #health: CacheHealth;
  readonly #runs = new Map<string, SeriesPin>();
  #chat: SeriesPin | undefined;

  constructor(kv: PinKv, now: () => number = Date.now) {
    this.#kv = kv;
    this.#now = now;
    this.#health = new CacheHealth({ read: () => kv.get(MODEL_HEALTH_KEY), write: (value) => kv.put(MODEL_HEALTH_KEY, value) });
  }

  /** Where the conversation's model calls were last served, kept while its cache can be. The watch is kept as well: the object restarts between turns, and a watch that forgot the last request would report every turn as the first. */
  chat(): SeriesPin {
    const kv = this.#kv;
    this.#chat ??= pinOver(
      { read: () => kv.get(MODEL_PIN_KEY), write: (held) => kv.put(MODEL_PIN_KEY, held) },
      this.#now,
      new CacheWatch({ read: () => kv.get(MODEL_CACHE_KEY), write: (value) => kv.put(MODEL_CACHE_KEY, value) }, this.#health),
    );
    return this.#chat;
  }

  /** The runs head while it is within its lease and not marked poor. */
  #seed(): string | undefined {
    const head = heldPin(this.#kv.get(RUNS_HEAD_KEY));
    if (head === undefined || this.#now() - head.at > PIN_TTL_MS || this.#health.poorEndpoints(this.#now()).includes(head.slug)) {
      return undefined;
    }
    return head.slug;
  }

  #writeHead(slug: string): void {
    const head = heldPin(this.#kv.get(RUNS_HEAD_KEY));
    if (head === undefined || head.slug !== slug || this.#now() - head.at >= REFRESH_MS) {
      this.#kv.put(RUNS_HEAD_KEY, { slug, at: this.#now() });
    }
  }

  #leaveHead(slug: string): void {
    if (heldPin(this.#kv.get(RUNS_HEAD_KEY))?.slug === slug) {
      this.#kv.put(RUNS_HEAD_KEY, { slug, at: 0 });
    }
  }

  /** Where one task's model calls were last served: a task carried on after a restart or a slice asks the endpoint that holds its cache first. */
  run(runId: string): SeriesPin {
    const held = this.#runs.get(runId);
    if (held !== undefined) {
      return held;
    }
    const kv = this.#kv;
    const read = (): [string, HeldPin][] => {
      const stored: unknown = kv.get(RUN_PINS_KEY);
      const pins: [string, HeldPin][] = [];
      for (const entry of Array.isArray(stored) ? (stored as unknown[]) : []) {
        const id: unknown = Array.isArray(entry) ? entry[0] : undefined;
        const pin = heldPin(Array.isArray(entry) ? entry[1] : undefined);
        if (typeof id === "string" && pin !== undefined) {
          pins.push([id, pin]);
        }
      }
      return pins;
    };
    const own = pinOver(
      {
        read: () => read().find(([id]) => id === runId)?.[1],
        write: (next) => kv.put(RUN_PINS_KEY, [...read().filter(([id]) => id !== runId), [runId, next]].slice(-MODEL_PINS_KEPT)),
      },
      this.#now,
      new CacheWatch(undefined, this.#health),
      () => this.#seed(),
    );
    const pin: SeriesPin = {
      ...own,
      set: (slug) => {
        own.set(slug);
        this.#writeHead(slug);
      },
      // An endpoint a task found stalled seeds no other task either.
      leave: (slug) => {
        own.leave?.(slug);
        this.#leaveHead(slug);
      },
    };
    this.#runs.set(runId, pin);
    for (const id of this.#runs.keys()) {
      if (this.#runs.size <= MODEL_PINS_KEPT) {
        break;
      }
      this.#runs.delete(id);
    }
    return pin;
  }

  /** A task ended: its endpoint pin and its cache watch go with it. The runs head stays: the next task starts from it. */
  forget(runId: string): void {
    this.#runs.delete(runId);
    const stored: unknown = this.#kv.get(RUN_PINS_KEY);
    if (Array.isArray(stored) && stored.some((entry: unknown) => Array.isArray(entry) && entry[0] === runId)) {
      this.#kv.put(
        RUN_PINS_KEY,
        stored.filter((entry: unknown) => !(Array.isArray(entry) && entry[0] === runId)),
      );
    }
  }
}

/** How many instructions' endpoints are kept at once: the judges and labels are a few dozen, and past this the oldest is let go. */
export const HEAD_PINS_KEPT = 64;

/**
 * What names a head: the model and purpose of the call and its instruction's length and hash (`textHash`, equality only). Kept in memory beside the pin it
 * names and never stored, logged or sent.
 */
export function headKey(model: string, purpose: string, system: string): string {
  return `${model}\u0000${purpose}\u0000${system.length}\u0000${textHash(system)}`;
}

/** Where the pins of the calls that share an instruction are looked up. */
export interface HeadPinTable {
  pin(key: string): ProviderPin;
}

/**
 * The endpoint that last served each instruction a one-shot call starts with. A judge or a label is built per call, so no object lives long enough to
 * hold its own pin, yet its instruction is what the provider caches: calls that share it share the endpoint that has it warm, wherever they were built.
 * A bounded table in memory (a slug and a time per head, each with the series pin's lease and cache account), the least recently used head out first.
 */
export class HeadPins implements HeadPinTable {
  readonly #pins = new Map<string, ProviderPin>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  pin(key: string): ProviderPin {
    const kept = this.#pins.get(key);
    if (kept !== undefined) {
      this.#pins.delete(key);
      this.#pins.set(key, kept);
      return kept;
    }
    let held: HeldPin | undefined;
    const made = pinOver(
      {
        read: () => held,
        write: (next) => {
          held = next;
        },
      },
      this.#now,
    );
    this.#pins.set(key, made);
    while (this.#pins.size > HEAD_PINS_KEPT) {
      const [oldest] = this.#pins.keys();
      if (oldest === undefined) {
        break;
      }
      this.#pins.delete(oldest);
    }
    return made;
  }
}

/** The one table of a worker isolate: every one-shot call without a series of its own looks its head up here. */
// biome-ignore lint/plugin: shared on purpose: a slug and a time per instruction hash, no account's data, so every call of the isolate with the same instruction finds the endpoint that has it warm.
export const HEAD_PINS = new HeadPins();
