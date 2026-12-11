// The person's sticker book as it is kept: one record of `core` per person, `<store>-stickers`, which the backend keeps a copy of, sealed
// as the setting for what your Sylo keeps is. This file holds what the book is, how its payload is written and read back, and the one rule
// every store holds a change of it to: a sticker once earned stays, as it was earned. The stores keep it (sealed-store.ts, plain-store.ts);
// what earns a sticker is your Sylo's to say (stickers.ts).
//
// An id is content: it says what the person did. So the book is one record and never one per sticker (record ids and kinds are in the
// clear at the backend), and its plaintext is padded to 4 KiB steps, so its size says nothing of how many stickers it holds. What is left in
// the clear is how often the record changed, which is accepted. Ids a newer catalog wrote, and members a newer version of this file wrote,
// are kept as they are: a book read by an older edge after a rollback loses nothing.
import { MAX_STICKER_ID, STICKER_ID } from "@sylo/protocol/client/stickers";

/** The step the book's plaintext is padded to, in bytes: a book of one sticker and one of thirty seal to the same size. */
export const STICKERS_PAD_STEP = 4096;
/** The most stickers a book holds, ids it doesn't know included: what a `stickers` frame may carry. */
export const MAX_EARNED = 200;
/** The most active days the book keeps, for days in a row (the longest run any sticker counts is thirty). */
export const MAX_DAYS = 40;
/** A time zone by its IANA name, in the characters those names use. Whether one is known is `Intl`'s to say. */
const TIME_ZONE = /^[A-Za-z0-9_+/-]{1,64}$/;
/** What a look's species or kind of bot is: an id, as the profile's character is. */
const LOOK = /^[A-Za-z0-9_-]{1,64}$/;

/** The look your Sylo had when a sticker was earned, which the sticker is drawn in for good: its species, and its bot should one be offered. */
export interface StickerLook {
  readonly species: string;
  readonly bot?: string;
}

/** One sticker of the book: when it was earned, whether a device celebrated it, and the look it was earned in. */
export interface EarnedSticker {
  readonly at: number;
  /** A device showed its celebration (or its summary card) and said so. */
  readonly seen: boolean;
  /** Awarded by the sweep, for what was already true: a device shows such stickers on one summary card, never one by one. */
  readonly quiet?: true;
  /** The look it is drawn in; absent when your Sylo had none yet (no profile), and the app then draws the current one. */
  readonly species?: string;
  readonly bot?: string;
  /** Members a newer version of this file wrote in the entry, kept and written back as they were. */
  readonly rest?: Readonly<Record<string, unknown>>;
}

/** The person's sticker book, as a store reads it and a change writes it. */
export interface StickerBook {
  /** The book's own version: one more with each change. */
  readonly version: number;
  /** Every sticker earned, in the order it was earned, by id; ids this catalog doesn't know included. */
  readonly earned: ReadonlyMap<string, EarnedSticker>;
  /** The book was introduced to the person (their first celebration of a sticker played). */
  readonly introduced: boolean;
  /** The IANA zone the person's latest device reported, their days are counted in; UTC until one did. */
  readonly zone?: string;
  /** The person's active days, as day numbers in their zone (days since 1970-01-01 there), ascending, the newest `MAX_DAYS`. */
  readonly days: readonly number[];
  /** The catalog version your Sylo last looked over what was already true for. */
  readonly sweptAt?: number;
  /** Members a newer version of this file wrote, kept and written back as they were. */
  readonly rest: Readonly<Record<string, unknown>>;
}

/** What a store holds of the book: none yet, the book, or a book it can't read, which is never taken for an empty one. */
export type StickerRead =
  | { readonly state: "default" }
  | { readonly state: "set"; readonly book: StickerBook }
  | { readonly state: "unavailable"; readonly version: number };

/** What came of a change: the book as it is now, and whether it changed; or nothing written, as the book can't be read. */
export type StickerUpdate =
  | { readonly outcome: "done"; readonly book: StickerBook; readonly changed: boolean }
  | { readonly outcome: "unavailable"; readonly version: number };

/** Content-free counts of what the store already keeps, read from what it holds in the clear: no word of any message or note is opened. */
export interface KeptCounts {
  /** Whether the person ever wrote a message that is still kept. */
  readonly spoke: boolean;
  /** The notes kept now that came in an import. */
  readonly imported: number;
}

/**
 * Where the book is kept. Writing it needs a sealed store's key, as reading it does: without one both throw `SealedStoreLocked`, changing
 * nothing.
 */
export interface StickerStore {
  get(): Promise<StickerRead>;
  /**
   * Reads the book and writes what `apply` makes of it, in one step: of two changes, the second sees the first. `apply` is handed the book
   * (an empty one at version 0 before any is kept) and answers the book it becomes, or undefined to leave it as it is. What it answers must
   * keep every sticker as it was earned (`grown`), or `StickersRefused` is thrown and nothing is written. A book that can't be read is
   * neither handed over nor written over.
   */
  update(apply: (book: StickerBook) => StickerBook | undefined): Promise<StickerUpdate>;
  /** What is already true, for the sweep: counts only, from what the store holds in the clear. */
  counts(): Promise<KeptCounts>;
}

/** A change of the book that would take a sticker back, or change how one was earned: refused, nothing written. */
export class StickersRefused extends Error {
  readonly code: "revoked" | "rewritten" | "too_many" | "unreadable";

  constructor(code: StickersRefused["code"]) {
    super(`a change of the sticker book was refused: ${code}`);
    this.name = "StickersRefused";
    this.code = code;
  }
}

/** The book before anything is kept. */
export function emptyBook(): StickerBook {
  return { version: 0, earned: new Map(), introduced: false, days: [], rest: {} };
}

/**
 * Whether `after` keeps every sticker of `before` as it was earned: each id still there, at the same time, quiet or not as it was, in the
 * same look; `seen` and `introduced` only ever go from false to true. Says why not, or undefined when it does. A wipe, which clears the
 * book, is no change of it.
 */
export function grown(before: StickerBook, after: StickerBook): StickersRefused["code"] | undefined {
  if (after.earned.size > MAX_EARNED && after.earned.size > before.earned.size) {
    return "too_many";
  }
  const kept = [...before.earned].map(([id, was]) => keptAsEarned(was, after.earned.get(id))).find((code) => code !== undefined);
  if (kept !== undefined) {
    return kept;
  }
  if (before.introduced && !after.introduced) {
    return "rewritten";
  }
  const readable = [...after.earned].every(([id, sticker]) => isStickerId(id) && isEarned(sticker)) && areDays(after.days);
  return readable && (after.zone === undefined || TIME_ZONE.test(after.zone)) ? undefined : "unreadable";
}

/** Whether a sticker earned as `was` is still there as `now`, as it was earned: only `seen` may change, from false to true. */
function keptAsEarned(was: EarnedSticker, now: EarnedSticker | undefined): StickersRefused["code"] | undefined {
  if (now === undefined) {
    return "revoked";
  }
  const same = now.at === was.at && now.quiet === was.quiet && now.species === was.species && now.bot === was.bot;
  return same && (now.seen || !was.seen) ? undefined : "rewritten";
}

/**
 * The book `kept` becomes with what `others` hold that it doesn't, for a storage that kept a book of its own before its history was read
 * back: each sticker only they hold, as they earned it (the earliest when several do), after its own in the order earned; `seen` and
 * `introduced` once any says so; their active days with its own. Every sticker it holds stays as it earned it, as `grown` asks, so a date
 * it gave one comes before an earlier date a lost book gave the same. Undefined when they add nothing.
 */
export function withBooks(kept: StickerBook, others: readonly StickerBook[]): StickerBook | undefined {
  const earned = new Map(kept.earned);
  let changed = false;
  for (const [id, sticker] of firstEarned(others)) {
    const own = earned.get(id);
    if (own === undefined && earned.size < MAX_EARNED) {
      earned.set(id, sticker);
      changed = true;
    } else if (own !== undefined && sticker.seen && !own.seen) {
      earned.set(id, { ...own, seen: true });
      changed = true;
    }
  }
  const introduced = kept.introduced || others.some((book) => book.introduced);
  const days = unionOfDays([kept, ...others]);
  const zone = kept.zone ?? others.find((book) => book.zone !== undefined)?.zone;
  if (!changed && introduced === kept.introduced && days.join() === kept.days.join() && zone === kept.zone) {
    return undefined;
  }
  return { ...kept, earned, introduced, days, ...(zone === undefined ? {} : { zone }) };
}

/**
 * The one book `books` make, for a storage that read them back and kept none of its own: the books of the stores a person's Sylo had,
 * each lost with its storage. Every sticker any holds, as the book that earned it first earned it, in the order earned; `seen` and
 * `introduced` once any says so; their active days together. The rest (the zone, the sweep's mark, members a newer version wrote) is
 * `base`'s, the book the others are added to. A sticker is never left out for another book's word, so none is taken back.
 */
export function unitedBook(base: StickerBook, others: readonly StickerBook[]): StickerBook {
  const all = [base, ...others];
  const seen = new Set(all.flatMap((book) => [...book.earned].flatMap(([id, sticker]) => (sticker.seen ? [id] : []))));
  const earned = new Map([...firstEarned(all)].slice(0, MAX_EARNED).map(([id, sticker]) => [id, seen.has(id) ? { ...sticker, seen: true } : sticker]));
  const zone = all.find((book) => book.zone !== undefined)?.zone;
  return { ...base, earned, introduced: all.some((book) => book.introduced), days: unionOfDays(all), ...(zone === undefined ? {} : { zone }) };
}

/** Each sticker `books` hold, as the book that earned it first earned it, ordered by when (books and their order break a tie). */
function firstEarned(books: readonly StickerBook[]): Map<string, EarnedSticker> {
  const first = new Map<string, EarnedSticker>();
  for (const book of books) {
    for (const [id, sticker] of book.earned) {
      const earlier = first.get(id);
      if (earlier === undefined || sticker.at < earlier.at) {
        first.set(id, sticker);
      }
    }
  }
  // A stable sort: stickers earned at the same time keep the order their books gave them.
  return new Map([...first].sort(([, one], [, other]) => one.at - other.at));
}

/** The active days of `books` together, ascending, the newest `MAX_DAYS`. */
function unionOfDays(books: readonly StickerBook[]): readonly number[] {
  return [...new Set(books.flatMap((book) => book.days))].sort((one, other) => one - other).slice(-MAX_DAYS);
}

/** What the book's record holds, before it is padded: version 1, and `rev`, the book's own version, so a read can check it. */
export function stickersPayload(book: StickerBook): Record<string, unknown> {
  const earned: Record<string, unknown> = {};
  for (const [id, sticker] of book.earned) {
    earned[id] = { ...sticker.rest, ...entryPayload(sticker) };
  }
  return {
    ...book.rest,
    v: 1,
    rev: book.version,
    earned,
    introduced: book.introduced,
    ...(book.zone === undefined ? {} : { zone: book.zone }),
    days: [...book.days],
    ...(book.sweptAt === undefined ? {} : { sweptAt: book.sweptAt }),
  };
}

/**
 * The payload's plaintext: its JSON, then spaces up to the next whole step of `STICKERS_PAD_STEP` bytes (one step at the least). Spaces
 * after a JSON value are JSON's own white space, so any reader parses it as it is.
 */
export function paddedPayload(book: StickerBook): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(stickersPayload(book)));
  const size = Math.max(1, Math.ceil(json.length / STICKERS_PAD_STEP)) * STICKERS_PAD_STEP;
  const padded = new Uint8Array(size).fill(0x20);
  padded.set(json);
  return padded;
}

/**
 * The book a payload holds at `rev`, or undefined when it holds anything else: another version of the payload, another `rev`, an id that
 * isn't one, a sticker without its time, more stickers than a book holds. A book that doesn't read is never mended here: its store reads
 * it as unavailable, so nothing earned is ever written over.
 */
export function readBook(payload: Record<string, unknown>, rev: number): StickerBook | undefined {
  const { v, rev: kept, earned, introduced, zone, days, sweptAt, ...rest } = payload;
  if (v !== 1 || kept !== rev || typeof earned !== "object" || earned === null || Array.isArray(earned) || typeof introduced !== "boolean") {
    return undefined;
  }
  const entries = Object.entries(earned as Record<string, unknown>);
  if (entries.length > MAX_EARNED || !areDays(days) || (zone !== undefined && (typeof zone !== "string" || !TIME_ZONE.test(zone)))) {
    return undefined;
  }
  if (sweptAt !== undefined && !isCount(sweptAt)) {
    return undefined;
  }
  const read = new Map<string, EarnedSticker>();
  // In the order written, which is the order earned: no id starts with a digit, so JSON keeps the order of every one.
  for (const [id, value] of entries) {
    const sticker = earnedOf(value);
    if (!isStickerId(id) || sticker === undefined) {
      return undefined;
    }
    read.set(id, sticker);
  }
  return {
    version: rev,
    earned: read,
    introduced,
    ...(zone === undefined ? {} : { zone }),
    days: [...days],
    ...(sweptAt === undefined ? {} : { sweptAt }),
    rest,
  };
}

/** A sticker id as the catalog spells them, whether or not this catalog knows it. */
export function isStickerId(id: string): boolean {
  return id.length <= MAX_STICKER_ID && STICKER_ID.test(id);
}

/** `look` as a book keeps it: a species that isn't an id leaves no look (the app then draws the current one), a bot that isn't one no bot. */
export function keptLook(look: StickerLook | undefined): StickerLook | undefined {
  if (look === undefined || !LOOK.test(look.species)) {
    return undefined;
  }
  return { species: look.species, ...(look.bot !== undefined && LOOK.test(look.bot) ? { bot: look.bot } : {}) };
}

const ENTRY_MEMBERS = ["at", "seen", "quiet", "species", "bot"] as const;

function entryPayload(sticker: EarnedSticker): Record<string, unknown> {
  return {
    at: sticker.at,
    seen: sticker.seen,
    ...(sticker.quiet === true ? { quiet: true } : {}),
    ...(sticker.species === undefined ? {} : { species: sticker.species }),
    ...(sticker.bot === undefined ? {} : { bot: sticker.bot }),
  };
}

function earnedOf(value: unknown): EarnedSticker | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  const { at, seen, quiet, species, bot } = entry;
  const look = (one: unknown) => one === undefined || (typeof one === "string" && LOOK.test(one));
  if (!isCount(at) || typeof seen !== "boolean" || (quiet !== undefined && quiet !== true) || !look(species) || !look(bot)) {
    return undefined;
  }
  const rest = Object.fromEntries(Object.entries(entry).filter(([name]) => !(ENTRY_MEMBERS as readonly string[]).includes(name)));
  return {
    at,
    seen,
    ...(quiet === true ? { quiet: true } : {}),
    ...(typeof species === "string" ? { species } : {}),
    ...(typeof bot === "string" ? { bot } : {}),
    ...(Object.keys(rest).length > 0 ? { rest } : {}),
  };
}

/** Whether a sticker a change wrote is one a read would take back. */
function isEarned(sticker: EarnedSticker): boolean {
  const look = (one: string | undefined) => one === undefined || LOOK.test(one);
  return (
    isCount(sticker.at) &&
    typeof sticker.seen === "boolean" &&
    (sticker.quiet === undefined || sticker.quiet === true) &&
    look(sticker.species) &&
    look(sticker.bot)
  );
}

function areDays(days: unknown): days is number[] {
  return Array.isArray(days) && days.length <= MAX_DAYS && days.every((day, index) => isCount(day) && (index === 0 || day > (days[index - 1] as number)));
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
