// From sylo3-rs app/src/features/thread/history.ts @ fe58b765 (the desktop path: blocks, no Pod turns)
/**
 * The windowed history of a long thread: only a page of it is ever read from the Mac, and more on either side as the reader scrolls (useThread). Pure helpers,
 * so the merging and the "which row is that message" rules are tested alone.
 */
import { deepEqual } from "./deepEqual";
import type { Block } from "./wire";

/** Blocks read per page of a session's history. */
export const LIVE_PAGE = 200;

/**
 * How much history one open thread holds at the bottom. A reader who has paged up keeps every page they loaded; when they return to the bottom the oldest are let
 * go (the Mac re-sends them on the next page read), so a thread scrolled end to end does not hold every page it ever read.
 */
export const MAX_BLOCKS = 1500;
/** The same limit in turns, for the sessions that are read by turn. */
export const MAX_TURNS = 300;

/** Limited to the newest `max`: the reader has come down, the oldest end is far away. */
export function keepNewest<T>(items: T[], max: number): { items: T[]; cut: boolean } {
  return items.length > max ? { items: items.slice(items.length - max), cut: true } : { items, cut: false };
}

const bare = (id: string) => {
  const hash = id.indexOf("#");
  return hash < 0 ? id : id.slice(0, hash);
};

/** Whether a block is the message an id names. */
export function blockIs(b: Block, messageId: string): boolean {
  return b.id === messageId || bare(b.id) === messageId || bare(b.id) === bare(messageId);
}

/** Older blocks and the live tail as one list: by id, the tail's copy wins (it is the newer read of a block). */
export function mergeBlocks(older: Block[], tail: Block[]): Block[] {
  if (older.length === 0) return tail;
  const inTail = new Set(tail.map((b) => b.id));
  return [...older.filter((b) => !inTail.has(b.id)), ...tail];
}

/** Whether two reads share a block: a window that has reached the tail joins it. */
export function overlaps(a: Block[], b: Block[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const ids = new Set(a.map((x) => x.id));
  return b.some((x) => ids.has(x.id));
}

/**
 * Asking for the next older page while one is already on its way: the ask is not dropped (the list asks once per edge it reaches, so a dropped ask left a reader
 * at the top of a thread with more history above and nothing that would ask again); it is remembered in `asked` and the caller reads the next page the moment
 * this one lands. True when the ask was held.
 */
export function olderPaging(inFlight: boolean, asked: { current: boolean }): boolean {
  if (!inFlight) return false;
  asked.current = true;
  return true;
}

/** Waits (ms) before a failed older page is read again by itself; after these, the thread shows Retry. */
export const OLDER_RETRY_MS = [1500, 4000, 10_000] as const;

/** How long to wait before the next try after `tries` failures, or null when the tries made by themselves are used up. */
export function olderRetryAfter(tries: number): number | null {
  return OLDER_RETRY_MS[tries] ?? null;
}

/**
 * Whether a reader is close enough to the top of what is loaded for the next older page to be asked for, and nothing is in the way: more history exists, no page
 * is on its way, and a page that failed is waiting for Retry rather than asked again by the scroller (it has its own timer). `fromTop` and `viewport` are px/pt.
 */
export function wantsOlderPage(s: { hasOlder: boolean; loading: boolean; failed: boolean; fromTop: number; viewport: number; near?: number }): boolean {
  if (!s.hasOlder || s.loading || s.failed) return false;
  return s.fromTop < (s.near ?? Math.max(s.viewport * 1.5, 600));
}

/**
 * The only place blocks enter a thread's `held` list: by id, the incoming copy wins (the newer read of a block), kept in the Mac's order. Idempotent: a frame
 * that brings nothing new gives back `held` itself, so nothing downstream moves. An overlapping backfill, delta and page therefore never draw a block twice.
 */
export function upsertBlocks(held: readonly Block[], incoming: readonly Block[]): readonly Block[] {
  if (incoming.length === 0) return held;
  const at = new Map<string, number>();
  held.forEach((b, i) => at.set(b.id, i));
  let next: Block[] | undefined;
  let appended = false;
  for (const b of incoming) {
    const i = at.get(b.id);
    if (i === undefined) {
      next ??= held.slice();
      at.set(b.id, next.length);
      next.push(b);
      appended = true;
    } else {
      const was = (next ?? held)[i] as Block;
      if (was === b || sameBlock(was, b)) continue;
      next ??= held.slice();
      next[i] = b;
    }
  }
  if (next === undefined) return held;
  return appended ? next.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)) : next;
}

function sameBlock(a: Block, b: Block): boolean {
  return deepEqual(a, b);
}
