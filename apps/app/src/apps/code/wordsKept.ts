/** The person's words are kept in the app's sealed cache (core/cache): wiped with it at sign-out. Apart from ./words.ts so the store and its tests need no native storage. */
import { keepInCache } from "@/core/cache/cache";

import { afterRestart, bounded, isKeptWords, type KeptWords, useWords, WORDS_SLOT } from "./words";

const VERSION = 1;

/** Keeps the store in its slot: merged under anything already said when the cache opens, written a moment after each change. */
export function keepWords(): () => void {
  return keepInCache(useWords, WORDS_SLOT, {
    renamedFrom: "remote-words",
    pick: (state): KeptWords => ({ v: VERSION, runs: state.runs }),
    isValue: isKeptWords,
    restore: (kept) =>
      useWords.setState((s) => ({
        runs: bounded({
          ...Object.fromEntries(Object.entries(kept.runs).map(([key, run]) => [key, { ...run, sent: afterRestart(run.sent, run.host, key) }])),
          ...s.runs,
        }),
      })),
    hasLive: () => false,
    worth: (value) => Object.keys(value.runs).length > 0,
  });
}
