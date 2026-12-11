/**
 * How far along the collection is, as numbers that move: what the celebration shows under a sticker as it settles, and what the book's
 * header and each shelf show as the book opens. Pure, so it is tested (progress.test.ts); the celebration (./celebrate/Celebration.tsx)
 * and the book (./StickersTab.tsx) draw from it, through ./ProgressMeter.tsx.
 *
 *   celebration:  Memory pack: 3 of 10  ▕██████░░░░▏  (the pack's bar fills from 2 to 3 on a spring)
 *                 14 of 52 collected                (quieter; a fan or the summary card shows this line alone)
 *   the book:     ◔ 14 of 52                         (a ring, filling from the count this device last showed)
 *                 Memory              ▕███░░▏ 4 of 6
 *
 * - Every count is the book's own (./book.ts `bookView`): earned stickers, plus the locked and secret ones your Sylo offers and this
 *   build shows. A dormant sticker (its feature not built) is never counted, so the total never promises what isn't there; an earned one
 *   always is. A secret slot counts in its shelf's total, as the shelf says ("1 · 5 more"); found, it counts as collected.
 * - The celebration's "from" is the book without the card's stickers, its "to" the book with them (a sticker the book hasn't heard of yet,
 *   as the dev triggers play, still counts: it was just earned). Before the book reaches this device there is no line at all: a count
 *   that isn't known is never shown.
 * - The book's "from" is what this device last showed (./progress-seen.ts, per device); the first time, nothing moves (from = to), and a
 *   shelf new since then fills from nothing. A count can only climb from there: a "from" above "to" (a wipe, another build) is "to".
 */
import { type StickerPack, stickerFor } from "@sylo/protocol/client/stickers";

import { PACK_NAMES, PROGRESS_WORDS } from "../../core/stickers/words";
import { type BookView, type BuildHas, bookView, type Shelf } from "./book";
import type { EarnedSticker, StickersBook } from "./source";

/** A count that moves: `from` → `to`, of `of`. */
export type Count = { readonly from: number; readonly to: number; readonly of: number };

/** What the celebration shows under its words. */
export type CelebrationProgress = {
  /** The sticker's pack, for a card of one sticker of a known pack (never the fan or the summary). */
  readonly pack?: Count & { readonly pack: StickerPack; readonly line: string };
  readonly total: Count & { readonly line: string };
  /** What a screen reader hears after the card's own words: "Memory pack: 3 of 10. 14 of 52 collected." */
  readonly spoken: string;
};

/** What this device last showed of the book: the collected total, and each shelf's earned count. */
export type SeenCounts = { readonly total: number; readonly packs: Readonly<Partial<Record<StickerPack, number>>> };

/** What the book shows, moving from what this device last showed. */
export type BookProgress = { readonly total: Count; readonly packs: Readonly<Partial<Record<StickerPack, Count>>> };

const NONE: ReadonlySet<string> = new Set();

/** A shelf's earned stickers. */
export function earnedOn(shelf: Shelf): number {
  return shelf.slots.filter((slot) => slot.state === "earned").length;
}

const shelfOf = (view: BookView, pack: StickerPack) => view.shelves.find((shelf) => shelf.pack === pack);

/** A count that only climbs: `from` held between nothing and `to`. */
export function climbing(from: number, to: number, of: number): Count {
  return { from: Math.max(0, Math.min(from, to)), to, of };
}

/**
 * The celebration's progress for a card that keeps `ids` (./celebrate/queue `showIds`), led by `lead` (null for the fan and the summary:
 * the total alone). Undefined before the book has reached this device.
 */
export function celebrationProgress(book: StickersBook, ids: readonly string[], lead: string | null, has: BuildHas): CelebrationProgress | undefined {
  if (!book.ready) return undefined;
  const kept = new Set(ids);
  const have = new Set(book.earned.map((each) => each.id));
  // just earned and not in the book yet (a dev trigger, or a frame still on its way): earned now, after everything else
  const late = ids
    .filter((id) => !have.has(id))
    .map((id, i): EarnedSticker => ({ id, at: Number.MAX_SAFE_INTEGER - ids.length + i, seen: true, species: "hedgehog" }));
  const after = bookView({ ...book, earned: [...book.earned, ...late] }, NONE, has);
  const before = bookView({ ...book, earned: book.earned.filter((each) => !kept.has(each.id)) }, NONE, has);

  const total = { ...climbing(before.collected, after.collected, after.total), line: PROGRESS_WORDS.totalLong(after.collected, after.total) };
  const packId = lead ? stickerFor(lead)?.pack : undefined;
  const shelf = packId ? shelfOf(after, packId) : undefined;
  let pack: CelebrationProgress["pack"];
  if (packId && shelf) {
    const was = shelfOf(before, packId);
    const to = earnedOn(shelf);
    const name = PACK_NAMES[packId];
    pack = { ...climbing(was ? earnedOn(was) : 0, to, shelf.slots.length), pack: packId, line: PROGRESS_WORDS.pack(to, shelf.slots.length, name) };
  }
  const spoken = [pack?.line, total.line].filter(Boolean).join(". ") + ".";
  return pack ? { pack, total, spoken } : { total, spoken };
}

/** What the book shows now, as this device will remember it. */
export function seenCountsOf(view: BookView): SeenCounts {
  const packs: Partial<Record<StickerPack, number>> = {};
  for (const shelf of view.shelves) if (shelf.pack !== "newer") packs[shelf.pack] = earnedOn(shelf);
  return { total: view.collected, packs };
}

/** The book's counts, each moving from what this device last showed (`last`; none yet: nothing moves). */
export function bookProgress(view: BookView, last: SeenCounts | null): BookProgress {
  const packs: Partial<Record<StickerPack, Count>> = {};
  for (const shelf of view.shelves) {
    if (shelf.pack === "newer") continue;
    const to = earnedOn(shelf);
    // a shelf this device hasn't shown before fills from nothing
    const from = last ? (last.packs[shelf.pack] ?? 0) : to;
    packs[shelf.pack] = climbing(from, to, shelf.slots.length);
  }
  return { total: climbing(last ? last.total : view.collected, view.collected, view.total), packs };
}

/** Whether `a` and `b` remember the same counts (so the store isn't written on every render). */
export function sameCounts(a: SeenCounts | null, b: SeenCounts): boolean {
  if (!a || a.total !== b.total) return false;
  const keys = new Set([...Object.keys(a.packs), ...Object.keys(b.packs)]) as Set<StickerPack>;
  for (const key of keys) if (a.packs[key] !== b.packs[key]) return false;
  return true;
}

/** A bar's fill for `n` of `of`, between 0 and 1 (an empty shelf is empty, never a division by nothing). */
export function fillOf(n: number, of: number): number {
  return of > 0 ? Math.max(0, Math.min(1, n / of)) : 0;
}

const PACKS: ReadonlySet<string> = new Set(Object.keys(PACK_NAMES));
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 10_000;

/** What storage held, if it is counts this module wrote; anything else (a bad write, an older shape) is nothing remembered. */
export function readSeenCounts(held: unknown): SeenCounts | null {
  if (typeof held !== "object" || held === null) return null;
  const { total, packs } = held as { total?: unknown; packs?: unknown };
  if (!isCount(total) || typeof packs !== "object" || packs === null) return null;
  const kept: Partial<Record<StickerPack, number>> = {};
  for (const [key, n] of Object.entries(packs)) if (PACKS.has(key) && isCount(n)) kept[key as StickerPack] = n;
  return { total, packs: kept };
}

/**
 * At this text size and above the progress row's two counts stack, the pack's line over the whole book's, each on its own line: side by side at a
 * large size the total is squeezed until Android breaks it inside a word ("3 of 12 stickers collec-ted"), as the chat's kept capsule found (STACK_SCALE there).
 */
export const PROGRESS_STACK_SCALE = 2;

/** Whether the progress row's counts stack at the person's text size (`useFontScale`). */
export function progressStacks(fontScale: number): boolean {
  return fontScale >= PROGRESS_STACK_SCALE;
}
