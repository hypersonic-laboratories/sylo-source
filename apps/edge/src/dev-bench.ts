// What the bench's dev routes need of your Sylo beyond its desks (`/dev/clock`, `/dev/recalled`): the clock a local run sets to a memory set's day, and a ring
// of what memory returned in the last turns, by note id alone, kept in the object's storage. Both exist only where the dev routes do; neither holds a word of the person's.
import { dayInZone } from "@sylo/cli/note-dates";
import type { Note } from "@sylo/loop/store";

/** Where an account's dev clock is kept (local only): the day asked and when it was asked, so it holds while the object sleeps. */
export const DEV_CLOCK_KEY = "dev.clock";
/** Where the ring of what memory returned is kept (local and staging only): an idle object sleeps between a run's questions. */
export const RECALL_RING_KEY = "dev.recalled";
/** The most turns the ring keeps, and the most quotes kept of each note in the recall record. */
export const RECALL_RING_TURNS = 200;
export const RECALL_NOTE_QUOTES = 8;

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** A day as `YYYY-MM-DD` that is a real date. */
function isDay(value: unknown): value is string {
  return typeof value === "string" && DAY.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** `{"day": "YYYY-MM-DD"}` sets the clock, `{"day": null}` clears it; anything else is malformed. */
export function readClockAsk(body: string): { readonly day: string | null } | "malformed" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.keys(parsed).join() !== "day") {
    return "malformed";
  }
  const day: unknown = Reflect.get(parsed, "day");
  return day === null || isDay(day) ? { day } : "malformed";
}

/** `/dev/upkeep`'s body: none or `{}` for the upkeep alone, `{"tidy": true}` for the weekly tidy too (a local edge alone); anything else is malformed. */
export function readUpkeepAsk(body: string): { readonly tidy: boolean } | "malformed" {
  if (body.trim() === "") {
    return { tidy: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "malformed";
  }
  const keys = Object.keys(parsed).join();
  if (keys === "") {
    return { tidy: false };
  }
  return keys === "tidy" && Reflect.get(parsed, "tidy") === true ? { tidy: true } : "malformed";
}

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/**
 * The shift, in whole days, that makes `day` today at `realNow` in `zone` (the person's, as the prompt's day is read; UTC without one), so the time of day
 * stays as it is. A change of summer time between the two days can move the local hour across midnight: the shift is set a day either way so it lands, but
 * for the one hour a spring-forward day leaves no whole-day shift on it (23:00 to 24:00 standard time the evening before), where it is a day late.
 */
export function clockOffsetMs(day: string, realNow: number, zone?: string): number {
  let offset = Math.round((dayMs(day) - dayMs(dayInZone(realNow, zone))) / DAY_MS) * DAY_MS;
  for (let tries = 0; tries < 2; tries += 1) {
    const landed = dayInZone(realNow + offset, zone);
    if (landed === day) {
      break;
    }
    offset += landed < day ? DAY_MS : -DAY_MS;
  }
  return offset;
}

/** An account's dev clock as kept: the day asked and the real time it was asked at. */
export interface DevClock {
  readonly day: string;
  readonly setAt: number;
}

/** The clock kept for the account, or undefined where none is kept or what is kept is not one (a round-1 `{offsetMs}` among them: local test data, set again by the next run). */
export function keptClock(held: unknown): DevClock | undefined {
  if (typeof held !== "object" || held === null) {
    return undefined;
  }
  const day: unknown = Reflect.get(held, "day");
  const setAt: unknown = Reflect.get(held, "setAt");
  return isDay(day) && typeof setAt === "number" && Number.isSafeInteger(setAt) ? { day, setAt } : undefined;
}

/** One turn as the ring keeps it: when it began, and the notes recall and its own searches returned, by id. */
export interface RecalledTurn {
  readonly at: string;
  readonly recalled: readonly number[];
  readonly searched: readonly number[];
}

/** Where the ring keeps its turns: the object's own storage. */
export interface RingKeep {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const isIds = (value: unknown): value is number[] => Array.isArray(value) && value.every(Number.isSafeInteger);

/** The turns as kept, or none where what is kept is not the ring's. */
function keptTurns(held: unknown): RecalledTurn[] {
  const turns: unknown[] = Array.isArray(held) ? held : [];
  const own = (turn: unknown): turn is RecalledTurn =>
    typeof turn === "object" &&
    turn !== null &&
    typeof Reflect.get(turn, "at") === "string" &&
    isIds(Reflect.get(turn, "recalled")) &&
    isIds(Reflect.get(turn, "searched"));
  return turns.every(own) ? turns : [];
}

/**
 * The last `RECALL_RING_TURNS` turns' notes, by id: what recall put in front of the model, in its order, and what the turn's own note searches returned, in
 * theirs. Ids are numbers, so a turn that read a sensitive note keeps no word of it here. A turn that ended is kept where the ring is given a place to, so a
 * Sylo that slept or restarted still has it; one still going then is lost.
 */
export class RecallRing {
  readonly #keep: RingKeep | undefined;
  readonly #going = new Map<string, { at: number; recalled: number[]; searched: number[] }>();
  readonly #ended: RecalledTurn[];

  constructor(keep?: RingKeep) {
    this.#keep = keep;
    this.#ended = keptTurns(keep?.get(RECALL_RING_KEY));
  }

  #turn(turnId: string, at: number): { at: number; recalled: number[]; searched: number[] } {
    const held = this.#going.get(turnId) ?? { at, recalled: [], searched: [] };
    this.#going.set(turnId, held);
    return held;
  }

  /** Recall put these notes in the turn's message, as the turn began at `at`. */
  recalled(turnId: string, ids: readonly number[], at: number = Date.now()): void {
    this.#turn(turnId, at).recalled.push(...ids.filter(Number.isSafeInteger));
  }

  /** One of the turn's searches returned these notes. */
  searched(turnId: string, ids: readonly number[], at: number = Date.now()): void {
    this.#turn(turnId, at).searched.push(...ids.filter(Number.isSafeInteger));
  }

  /** The turn ended: it is kept, and the oldest goes once there are more than the ring holds. */
  ended(turnId: string): void {
    const turn = this.#going.get(turnId);
    this.#going.delete(turnId);
    if (turn === undefined) {
      return;
    }
    this.#ended.push({ at: new Date(turn.at).toISOString(), recalled: turn.recalled, searched: turn.searched });
    this.#ended.splice(0, Math.max(0, this.#ended.length - RECALL_RING_TURNS));
    this.#keep?.put(RECALL_RING_KEY, this.#ended);
  }

  /** The turns that ended, oldest first. */
  turns(): readonly RecalledTurn[] {
    return [...this.#ended];
  }
}

/** One note as the recall record gives it: its id, the person's words it cites (at most `RECALL_NOTE_QUOTES`), and the day it is of. */
export interface RecalledNote {
  readonly id: number;
  readonly quotes: readonly string[];
  readonly day?: string;
}

/** Every note with what the bench traces a recalled note back to the conversation by. */
export function recalledNotes(notes: readonly Note[]): RecalledNote[] {
  return notes.map((note) => {
    const quotes = (note.sources ?? []).flatMap((ref) => (ref.quote === undefined || ref.quote === "" ? [] : [ref.quote])).slice(0, RECALL_NOTE_QUOTES);
    return { id: note.id, quotes, ...(note.day === undefined ? {} : { day: note.day }) };
  });
}
