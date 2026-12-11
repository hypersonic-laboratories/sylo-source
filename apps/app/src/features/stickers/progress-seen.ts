/**
 * The counts the sticker book last showed on this device (./progress.ts `SeenCounts`): the book's ring and shelf bars fill from them as it
 * opens, so a sticker earned since then is seen arriving ("13 of 28" climbing to "14 of 28"). Per device on purpose, like the book's dots
 * (./book-seen.ts): it says only what this screen showed, never what your Sylo knows. Kept in this device's storage (MMKV; localStorage on
 * the web), wrapped safely: storage that throws leaves the bars still for this session, never breaks the book. Only counts go in, no ids.
 *
 *   const last = useProgressSeen.getState().last;   // null the first time: nothing moves
 *   useProgressSeen.getState().saw(seenCountsOf(view));
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { safe } from "./book-seen";
import { readSeenCounts, type SeenCounts, sameCounts } from "./progress";

type ProgressSeen = {
  last: SeenCounts | null;
  /** The book showed these counts: they are where it fills from next time. */
  saw: (counts: SeenCounts) => void;
  /** Dev: set where it fills from (the dev states), or forget it (null). */
  set: (counts: SeenCounts | null) => void;
};

export const useProgressSeen = create<ProgressSeen>()(
  persist(
    (set) => ({
      last: null,
      saw: (counts) => set((s) => (sameCounts(s.last, counts) ? s : { last: counts })),
      set: (counts) => set({ last: counts }),
    }),
    {
      name: "sylo.stickers.progress-seen",
      storage: createJSONStorage(() => safe),
      version: 1,
      partialize: ({ last }) => ({ last }),
      // only counts this module wrote come back: anything else is nothing held
      merge: (held, current) => ({ ...current, last: readSeenCounts((held as { last?: unknown } | null)?.last) }),
    },
  ),
);
