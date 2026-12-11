// The command counts' share of Analytics Engine's points. The dataset takes at most 250 points in one invocation, and one alarm of a long task can run hundreds of
// commands beside the events that must not be lost (a task's end, a spend, a closed day). So the object writes at most `COMMANDS_PER_WINDOW` command points in a
// window of `COMMAND_WINDOW_MS`, one budget for all its work, and holds the rest by their words alone, counted, to write in a later window with their number as the
// point's weight: a sum of `double1` stays every command, by name, outcome, code and time. The window and what is held live in the object's own sync storage, as
// the account's day does (`day.ts`), so hibernation and eviction lose none of it: only the closed words of a point and a number, never an id or a time of day.
import { type COMMAND_DURATION_BUCKETS, type CountEvent, encode } from "./events.ts";
import type { PseudonymStorage } from "./pseudonym.ts";

type CommandEnded = Extract<CountEvent, { readonly name: "command_ended" }>;

/** An alarm runs at most 15 minutes, so one invocation spans at most two windows: at most 100 command points, 150 of the 250 left for every other event. */
export const COMMANDS_PER_WINDOW = 50;
export const COMMAND_WINDOW_MS = 15 * 60_000;
/** The most kinds of command (name, outcome, code, time) held at once; past it a further kind is not counted. Far above what a window's commands make. */
export const MOST_HELD = 512;

const KEY = "counts.commands";

/** A time in each duration bucket, so a held command's bucket survives storage as the same word: the bucket's lower edge. */
const BUCKET_MS: Readonly<Record<(typeof COMMAND_DURATION_BUCKETS)[number], number>> = Object.freeze({
  "<100ms": 0,
  "100ms-1s": 100,
  "1-5s": 1000,
  "5-30s": 5000,
  "30s+": 30_000,
});

/** One kind held: a point's own words and how many commands it stands for. */
interface Held {
  readonly command: string;
  readonly outcome: string;
  readonly code: string;
  readonly duration: string;
  readonly count: number;
}

interface State {
  readonly windowAt: number;
  readonly used: number;
  readonly held: readonly Held[];
}

const EMPTY: State = Object.freeze({ windowAt: Number.NEGATIVE_INFINITY, used: 0, held: Object.freeze([]) });

/** The event a held kind is, or undefined when it is not one `encode` would write: what storage holds can only become a point the counts make anyway. */
function eventOf(held: Held): CommandEnded | undefined {
  const durationMs = BUCKET_MS[held.duration as keyof typeof BUCKET_MS];
  if (durationMs === undefined || !Number.isSafeInteger(held.count) || held.count < 1) {
    return undefined;
  }
  const event = { name: "command_ended", command: held.command, outcome: held.outcome, code: held.code, durationMs, weight: held.count } as CommandEnded;
  return encode(event) === undefined ? undefined : event;
}

/** The words of an event's point, which a held kind is kept under; undefined for one `encode` refuses. */
function heldOf(event: CommandEnded, count: number): Held | undefined {
  const blobs = encode(event)?.blobs;
  if (blobs === undefined) {
    return undefined;
  }
  const [, , command = "", outcome = "", code = "", duration = ""] = blobs;
  return { command, outcome, code, duration, count };
}

function read(value: unknown): State {
  if (typeof value !== "object" || value === null) {
    return EMPTY;
  }
  const kept = value as Record<string, unknown>;
  const windowAt = typeof kept.windowAt === "number" && Number.isFinite(kept.windowAt) ? kept.windowAt : Number.NEGATIVE_INFINITY;
  const used = typeof kept.used === "number" && Number.isSafeInteger(kept.used) && kept.used >= 0 ? kept.used : 0;
  const held = (Array.isArray(kept.held) ? kept.held : [])
    .slice(0, MOST_HELD)
    .filter((each): each is Held => typeof each === "object" && each !== null && eventOf(each as Held) !== undefined);
  return { windowAt, used, held };
}

const same = (a: Held, b: Held): boolean => a.command === b.command && a.outcome === b.outcome && a.code === b.code && a.duration === b.duration;

export class CommandBudget {
  readonly #kv: PseudonymStorage;

  /** `kv` is the object's own sync storage (`ctx.storage.kv`), which outlives its memory. */
  constructor(kv: PseudonymStorage) {
    this.#kv = kv;
  }

  /** The command points to write now for `event`: what was held, as far as a new window allows, then this one, or nothing while it is held. */
  take(event: CommandEnded, now: number): CommandEnded[] {
    const { state, out } = this.#flushed(read(this.#kv.get(KEY)), now);
    if (state.used < COMMANDS_PER_WINDOW) {
      out.push({ ...event, weight: 1 });
      this.#kv.put(KEY, { ...state, used: state.used + 1 });
      return out;
    }
    const kind = heldOf(event, 1);
    const at = kind === undefined ? -1 : state.held.findIndex((each) => same(each, kind));
    let held = state.held;
    if (at >= 0) {
      held = state.held.map((each, index) => (index === at ? { ...each, count: each.count + 1 } : each));
    } else if (kind !== undefined && state.held.length < MOST_HELD) {
      held = [...state.held, kind];
    }
    this.#kv.put(KEY, { ...state, held });
    return out;
  }

  /** What was held, written once a new window has begun, as far as its budget allows; the rest waits for the next. */
  due(now: number): CommandEnded[] {
    const before = read(this.#kv.get(KEY));
    const { state, out } = this.#flushed(before, now);
    if (state !== before) {
      this.#kv.put(KEY, state);
    }
    return out;
  }

  /** The state after a window that turned began afresh and wrote what it could of the held kinds, with the points to write. Stored by the caller. */
  #flushed(before: State, now: number): { readonly state: State; readonly out: CommandEnded[] } {
    if (now - before.windowAt < COMMAND_WINDOW_MS) {
      return { state: before, out: [] };
    }
    const room = COMMANDS_PER_WINDOW;
    const written = before.held.slice(0, room);
    const out = written.map(eventOf).filter((event): event is CommandEnded => event !== undefined);
    return { state: { windowAt: now, used: written.length, held: before.held.slice(room) }, out };
  }
}
