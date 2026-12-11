/**
 * What just happened in the guide, for the creature to react to once: told by whatever saw it (the guide, its connect sheet, the import
 * page opened from it), heard by the guide's bubble. In memory only: a relaunch opens on the record's own line (./tasks `opening`).
 *
 *   tellGuide({ kind: "skipped", task: "connect" });
 *   const latest = useGuideNews();   // { seq, news } or undefined
 */
import { useSyncExternalStore } from "react";

import type { GuideNews } from "./tasks";

export type GuideHeard = { readonly seq: number; readonly news: GuideNews };

let latest: GuideHeard | undefined;
const listeners = new Set<() => void>();

export function tellGuide(news: GuideNews): void {
  latest = { seq: (latest?.seq ?? 0) + 1, news };
  for (const listener of [...listeners]) listener();
}

/** The last thing told, if anything was since the app started (or since the guide was last finished). */
export function guideNews(): GuideHeard | undefined {
  return latest;
}

/** The guide is finished: nothing told before is news to a later one. */
export function forgetGuideNews(): void {
  latest = undefined;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGuideNews(): GuideHeard | undefined {
  return useSyncExternalStore(subscribe, guideNews, guideNews);
}
