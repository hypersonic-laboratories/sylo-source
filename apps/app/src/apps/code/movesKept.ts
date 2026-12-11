/** Which sessions have a move waiting for the run to end ("Waiting for them to finish") is kept in the sealed cache beside the outbox, so a reload does not lose it. */
import { keepInCache } from "@/core/cache/cache";

import { useMoves } from "./data/moves";

export const MOVES_SLOT = "code-moves";
const MOST = 200;

export interface KeptMoves {
  readonly v: 1;
  readonly queued: Readonly<Record<string, true>>;
}

export const isKeptMoves = (value: unknown): value is KeptMoves =>
  typeof value === "object" &&
  value !== null &&
  (value as KeptMoves).v === 1 &&
  typeof (value as KeptMoves).queued === "object" &&
  (value as KeptMoves).queued !== null &&
  Object.values((value as KeptMoves).queued).every((each) => each === true);

export function keepMoves(): () => void {
  let last: { of: MovesQueued; value: KeptMoves } | undefined;
  return keepInCache(useMoves, MOVES_SLOT, {
    pick: (state): KeptMoves => {
      if (last?.of !== state.queued) last = { of: state.queued, value: { v: 1, queued: state.queued } };
      return last.value;
    },
    isValue: isKeptMoves,
    restore: (kept) =>
      useMoves.setState((s) => ({ queued: Object.fromEntries(Object.entries({ ...kept.queued, ...s.queued }).slice(-MOST)) as Record<string, true> })),
    hasLive: () => false,
  });
}
type MovesQueued = KeptMoves["queued"];
