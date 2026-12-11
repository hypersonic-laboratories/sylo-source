/**
 * What each Import card showed last, kept on this device by the card's message id (./facts-stage `forward`), so a return to the app draws the card
 * where it was, at once, while the marker and the import's reading come back. Kept in this device's storage (MMKV; localStorage on the web), read
 * as the store is made, so it is there on the first draw. Only a stage, a source id and a count go in; never a word of the import.
 *
 *   const shown = useFactsLatch((s) => s.byCard[cardId]);
 *   useFactsLatch.getState().keep(cardId, next);
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { safe } from "../../stickers/book-seen";
import { type FactsShown, type FactsStage, sameShown } from "./facts-stage";

/** The most cards kept: there is one Import card in a guided start, so a few are plenty. */
const MOST = 8;
const STAGES: readonly FactsStage[] = ["before", "importing", "done", "failed", "skipped"];

type FactsLatch = {
  byCard: Readonly<Record<string, FactsShown>>;
  keep: (cardId: string, shown: FactsShown) => void;
};

/** Only what this module wrote comes back: anything else is nothing held. */
function readKept(held: unknown): Record<string, FactsShown> {
  const out: Record<string, FactsShown> = {};
  if (typeof held !== "object" || held === null) return out;
  for (const [card, value] of Object.entries(held).slice(-MOST)) {
    if (typeof value !== "object" || value === null) continue;
    const { stage, source, brought } = value as Record<string, unknown>;
    if (!STAGES.includes(stage as FactsStage)) continue;
    out[card] = {
      stage: stage as FactsStage,
      ...(typeof source === "string" ? { source } : {}),
      ...(typeof brought === "number" && Number.isInteger(brought) && brought >= 0 ? { brought } : {}),
    };
  }
  return out;
}

export const useFactsLatch = create<FactsLatch>()(
  persist(
    (set) => ({
      byCard: {},
      keep: (cardId, shown) =>
        set((s) => {
          if (sameShown(s.byCard[cardId], shown)) return s;
          const { [cardId]: _old, ...rest } = s.byCard;
          return { byCard: Object.fromEntries([...Object.entries(rest), [cardId, shown]].slice(-MOST)) };
        }),
    }),
    {
      name: "sylo.chat.facts-card",
      storage: createJSONStorage(() => safe),
      version: 1,
      partialize: ({ byCard }) => ({ byCard }),
      merge: (held, current) => ({ ...current, byCard: readKept((held as { byCard?: unknown } | null)?.byCard) }),
    },
  ),
);
