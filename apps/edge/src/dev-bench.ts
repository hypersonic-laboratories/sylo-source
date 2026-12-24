// What the bench's dev routes need of your Sylo beyond its desks (`/dev/clock`, `/dev/recalled`, `/dev/looks`): the clock a local run sets to a memory set's day, a
// ring of what memory returned in the last turns, by note id alone, and which page each browser look pictured, hashed, once the bench asks; all kept in the
// object's storage. They exist only where the dev routes do; none holds a word of the person's.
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

/** Where the pages the browser's looks pictured are kept (local and staging, once the bench asked): an idle object sleeps between a run's steps. */
export const LOOK_PAGES_KEY = "dev.look_pages";
/** The most looks kept (the bench's `MAX_LOOKS_SEEN`), and the most addresses one ask names. */
export const LOOK_PAGES_MAX = 1000;
const NAMED_PAGES_MAX = 100;

/** `/dev/looks`'s body: the addresses of the task's own pages to hash beside the looks, none among them; anything else is malformed. */
export function readLooksAsk(body: string): { readonly pages: readonly string[] } | "malformed" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.keys(parsed).join() !== "pages") {
    return "malformed";
  }
  const pages: unknown = Reflect.get(parsed, "pages");
  const addresses = Array.isArray(pages) && pages.length <= NAMED_PAGES_MAX && pages.every((page) => typeof page === "string" && pageAt(page) !== undefined);
  return addresses ? { pages: pages as string[] } : "malformed";
}

/** The box writes a mark in brackets over a part of an address it hides and ends one it cuts with an ellipsis: with either in it, the path isn't the page's own. */
const NOT_WHOLE = /[[\]…]/u;

/** The page an address is of: its origin and path, without the query, the fragment and a trailing slash; undefined where the address doesn't say it whole. */
export function pageAt(address: string | undefined): string | undefined {
  const written = address?.split(/[?#]/u, 1)[0];
  if (written === undefined || NOT_WHOLE.test(written) || !URL.canParse(written)) {
    return undefined;
  }
  const url = new URL(written);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/u, "")}`;
}

/** One picture the browser gave: when, and its page hashed, or null where the page can't be told. */
export interface PagePictured {
  readonly at: string;
  readonly page: string | null;
}

interface KeptLooks {
  readonly salt: string;
  readonly looks: readonly PagePictured[];
  readonly truncated: boolean;
}

function keptLooks(held: unknown): KeptLooks | undefined {
  const kept = typeof held === "object" && held !== null ? (held as Partial<KeptLooks>) : {};
  return typeof kept.salt === "string" && Array.isArray(kept.looks) && typeof kept.truncated === "boolean" ? (kept as KeptLooks) : undefined;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Which page each browser look pictured, from the moment the bench asks (`begin`); before that nothing is kept, so an account no run is on has none. A path alone
 * hashed can be guessed back (sign-in pages and small ids are few), so each run's hashes take a random salt made here, which no answer gives out: whoever
 * reads the run's record can compare its pages and try no address against them. The bench hands its task's own pages to `begin` and gets them hashed.
 */
export class LookPages {
  readonly #keep: RingKeep;

  constructor(keep: RingKeep) {
    this.#keep = keep;
  }

  /** Starts over with a new salt, and answers `pages` hashed with it, in their order. */
  async begin(pages: readonly string[]): Promise<string[]> {
    const salt = hex(crypto.getRandomValues(new Uint8Array(32)));
    const hashed = await Promise.all(pages.map((page) => hashOf(salt, pageAt(page) ?? "")));
    this.#keep.put(LOOK_PAGES_KEY, { salt, looks: [], truncated: false } satisfies KeptLooks);
    return hashed;
  }

  get recording(): boolean {
    return keptLooks(this.#keep.get(LOOK_PAGES_KEY)) !== undefined;
  }

  /** A look gave a picture of the tab that was at `before` as it was asked and at `after` once it was given: the page is known only where the two are one. */
  async pictured(before: string | undefined, after: string | undefined, at: number = Date.now()): Promise<void> {
    const salt = keptLooks(this.#keep.get(LOOK_PAGES_KEY))?.salt;
    if (salt === undefined) {
      return;
    }
    const was = pageAt(before);
    const page = was === undefined || was !== pageAt(after) ? null : await hashOf(salt, was);
    // Read again after the hash: another task's look may have been kept meanwhile, or a new run begun.
    const kept = keptLooks(this.#keep.get(LOOK_PAGES_KEY));
    if (kept?.salt !== salt) {
      return;
    }
    const full = kept.looks.length >= LOOK_PAGES_MAX;
    const looks = full ? kept.looks : [...kept.looks, { at: new Date(at).toISOString(), page }];
    this.#keep.put(LOOK_PAGES_KEY, { salt, looks, truncated: kept.truncated || full } satisfies KeptLooks);
  }

  /** The looks since `begin`, oldest first, never the salt; undefined where the bench asked for none. */
  seen(): { readonly looks: readonly PagePictured[]; readonly truncated: boolean } | undefined {
    const kept = keptLooks(this.#keep.get(LOOK_PAGES_KEY));
    return kept === undefined ? undefined : { looks: kept.looks, truncated: kept.truncated };
  }
}

async function hashOf(salt: string, page: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}\n${page}`));
  return hex(new Uint8Array(digest)).slice(0, 16);
}
