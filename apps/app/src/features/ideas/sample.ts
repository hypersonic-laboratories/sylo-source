/**
 * Ideas for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1): the samples (./sample-store.ts) through the same interface a signed-in build's
 * ideas come through (./shape.ts). Nothing here is reachable from a signed-in build (./source.ts picks by `MOCK`).
 */
import { useEffect, useMemo } from "react";

import { type IdeaSampleSet, useIdeaSamples } from "./sample-store";
import type { IdeasSource } from "./shape";

/** How long an Undo is offered before the line lets go of it. */
const UNDO_MS = 60_000;

export function useSampleIdeas(): IdeasSource {
  const s = useIdeaSamples();
  const { undo, forgetUndo } = s;
  useEffect(() => {
    if (undo === null) return;
    const t = setTimeout(forgetUndo, UNDO_MS);
    return () => clearTimeout(t);
  }, [undo, forgetUndo]);
  return useMemo(() => {
    const ideas = s.all.filter((i) => !s.gone.includes(i.id)).map((i) => (s.liked.includes(i.id) ? { ...i, rating: "up" as const } : i));
    return {
      phase: s.base === "loading" || s.base === "offline" ? s.base : ideas.length === 0 ? "empty" : s.base,
      ideas,
      readAt: s.readAt,
      writing: false,
      nextAt: null,
      undo: undo ? { words: undo.words, run: () => useIdeaSamples.getState().restore(), dismiss: () => useIdeaSamples.getState().forgetUndo() } : null,
      like: (id, say) => useIdeaSamples.getState().like(id, say),
      dismiss: (id) => useIdeaSamples.getState().dismiss(id),
      take: (id) => useIdeaSamples.getState().take(id),
      retry: () => useIdeaSamples.getState().load("default"),
    };
  }, [s.base, s.all, s.gone, s.liked, s.readAt, undo]);
}

export type { IdeaSampleSet };
