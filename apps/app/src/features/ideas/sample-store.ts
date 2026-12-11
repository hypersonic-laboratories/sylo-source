/**
 * The sample-data build's ideas: the samples (./sample-data.ts) and what a person can do with them, kept as your Sylo would keep it. Not
 * persisted: a relaunch starts again.
 *
 *   useIdeaSamples.getState().take("idea-0")   // leaves the list, with Undo
 *   useIdeaSamples.getState().load("empty")    // dev: stand the list in one of its states
 */
import { create } from "zustand";

import { clockNow } from "../things/time";
import { knownIdeas, startIdeas } from "./sample-data";
import type { Idea, IdeasPhase } from "./shape";
import { allStarters, starterIdea } from "./starters";
import { WORDS } from "./words";

const HOUR = 3_600_000;

export type IdeaSampleSet = "default" | "new" | "empty" | "loading" | "offline";

type Undo = { words: string; ids: string[] };

type IdeaSamples = {
  base: IdeasPhase;
  /** Every idea the set holds, best first. */
  all: Idea[];
  /** The ones that have left the list: taken up, or turned down. */
  gone: string[];
  liked: string[];
  readAt: number | null;
  undo: Undo | null;
  load: (set: IdeaSampleSet) => void;
  like: (id: string, say?: boolean) => void;
  dismiss: (id: string) => void;
  take: (id: string) => void;
  restore: () => void;
  forgetUndo: () => void;
};

export function sampleSet(set: IdeaSampleSet, now: number): Pick<IdeaSamples, "base" | "all" | "readAt"> {
  switch (set) {
    case "new":
      // the five your Sylo writes, then the starter ideas the app itself adds (./starters.ts), as a new account's list is
      return { base: "new", all: [...startIdeas(now), ...allStarters().map((starter) => starterIdea(starter, now))], readAt: null };
    case "empty":
      return { base: "ready", all: [], readAt: null };
    case "loading":
      return { base: "loading", all: [], readAt: null };
    case "offline":
      return { base: "offline", all: knownIdeas(now), readAt: now - 3 * HOUR };
    default:
      return { base: "ready", all: knownIdeas(now), readAt: null };
  }
}

export const useIdeaSamples = create<IdeaSamples>()((set, get) => ({
  ...sampleSet("default", clockNow()),
  gone: [],
  liked: [],
  undo: null,
  load: (which) => set({ ...sampleSet(which, clockNow()), gone: [], liked: [], undo: null }),
  like: (id, say = false) =>
    set((s) =>
      s.liked.includes(id)
        ? { liked: s.liked.filter((x) => x !== id), undo: null }
        : { liked: [...s.liked, id], undo: say ? { words: WORDS.liked, ids: [id] } : null },
    ),
  dismiss: (id) => set((s) => ({ gone: [...s.gone, id], undo: { words: WORDS.dismissed, ids: [id] } })),
  take: (id) => set((s) => ({ gone: [...s.gone, id], liked: s.liked.includes(id) ? s.liked : [...s.liked, id], undo: { words: WORDS.took, ids: [id] } })),
  // Let's do it counts as a thumbs up, so Undo puts the thumb back as it was
  restore: () => {
    const undo = get().undo;
    if (!undo) return;
    set((s) => ({
      gone: s.gone.filter((id) => !undo.ids.includes(id)),
      liked: undo.words === WORDS.took || undo.words === WORDS.liked ? s.liked.filter((id) => !undo.ids.includes(id)) : s.liked,
      undo: null,
    }));
  },
  forgetUndo: () => set({ undo: null }),
}));
