/**
 * A device's first sync brings the whole recent history in pieces. Drawing each piece as it comes makes the chat grow from the top in steps,
 * each a layout of a longer list, and the thread builds for seconds and jumps with every step. Until the sync has ended nothing of it is drawn
 * (the chat shows it is loading); its end draws it all at once. Held at most `FIRST_SYNC_HOLD_MS`: a sync that stalls must not leave the
 * chat empty, and after that it draws as it comes, as it does on every later connection. A first sync that was held also waits for the finished
 * tasks read back after it (`readingBack`), so their chips come with the thread instead of moving it a moment after it shows.
 *
 *   const hold = newFirstSyncHold();
 *   hold.holds(hasSynced, now, readingBack)   // true: skip this draw (the caller draws at `hold.dueAt` if it has not by then)
 */
export const FIRST_SYNC_HOLD_MS = 10_000;

export type FirstSyncHold = {
  /** Whether a draw asked for now is held back; the first held ask starts the clock. */
  holds(hasSynced: boolean, now: number, readingBack?: boolean): boolean;
  /** When the hold runs out (ms since the epoch), or null before it has begun. */
  dueAt(): number | null;
  reset(): void;
};

export function newFirstSyncHold(limit: number = FIRST_SYNC_HOLD_MS): FirstSyncHold {
  let since: number | null = null;
  return {
    holds: (hasSynced, now, readingBack = false) => {
      if (hasSynced && (since === null || !readingBack)) return false;
      since ??= now;
      return now - since < limit;
    },
    dueAt: () => (since === null ? null : since + limit),
    reset: () => {
      since = null;
    },
  };
}
