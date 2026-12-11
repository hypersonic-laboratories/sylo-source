/**
 * What the Library's two layouts share (LibraryScreen, LibraryWide): the route's params, the list's
 * first read (and `?state=loading`), and the dev setup.
 */
import { useEffect, useState } from "react";

import { markFrame, markStart } from "@/core/perf/marks";
import { useMarkReady } from "@/core/perf/use-ready";
import { haptic, setA11yOverride } from "@/design";
import { setDevCompanion } from "@/features/chat/browser/live/use-task";
import { setDevClock } from "@/features/things/time";

import type { LibraryDevSet } from "./mock";
import { useStorageDev } from "./storage/dev";
import { useLibrary } from "./store";

const DEV_SETS: readonly LibraryDevSet[] = ["default", "empty", "pages"];

export type LibraryParams = {
  state?: string;
  arrive?: string;
  filter?: string;
  q?: string;
  open?: string;
  autoplay?: string;
  y?: string;
  rm?: string;
  at?: string;
  select?: string;
  view?: string;
  folder?: string;
  selecting?: string;
  sheet?: string;
  look?: string;
  delay?: string;
  /** Dev, the sample-data build: the sample storage situation (./storage/dev.ts) and, on the wide web, the inspector open on a view (./storage/Inspector.tsx). */
  storage?: string;
  inspector?: string;
  clear?: string;
  /** Dev, the sample-data build: reads as a browser's companion, which can't write the Drive (./drive-writes.ts). */
  companion?: string;
};

/**
 * The list's first read: the store's (here at once in this build; the backend's first fetch holds
 * it); dev: `?state=loading` holds it too, and `&arrive=<ms>` lands it.
 */
export function useArrival(params: LibraryParams): boolean {
  const [devLoading, setDevLoading] = useState(() => __DEV__ && params.state === "loading");
  useEffect(() => {
    if (!devLoading || !params.arrive) return;
    const t = setTimeout(() => setDevLoading(false), Number(params.arrive) || 1500);
    return () => clearTimeout(t);
  }, [devLoading, params.arrive]);
  const loading = useLibrary((s) => s.loading) || devLoading;
  // the speed suite (core/perf/marks): the Library is opened by address or from another screen, so its run starts when its screen mounts
  const read = useLibrary((s) => s.live);
  useEffect(() => {
    markStart("library");
    return markFrame("library", "paint");
  }, []);
  useMarkReady("library", !loading);
  useMarkReady("tab.library", !loading);
  useEffect(() => (read ? markFrame("library", "read") : undefined), [read]);
  return loading;
}

/** Dev setup shared by both layouts: the set, the clock, Reduce Motion, the delete script. */
export function useLibraryDev(params: LibraryParams) {
  useStorageDev(params.storage);
  // pin the clock before the first read (`?at=9:41` matches the simulator's frozen status bar)
  useState(() => setDevClock(params.at));
  useState(() => {
    if (__DEV__ && params.companion === "1") setDevCompanion(true);
  });
  useState(() => {
    if (!__DEV__) return;
    const set = DEV_SETS.find((s) => s === params.state);
    if (set || params.at) useLibrary.getState().load(set ?? "default");
  });
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    if (params.autoplay !== "delete") return;
    // the page has settled, the first item goes (as a hold on its page would), the Toast reads, Undo
    const later = Number(params.delay) || 0;
    const first = () => useLibrary.getState().items[0]?.id;
    const ts = [
      setTimeout(() => {
        const id = first();
        if (!id) return;
        haptic("heavy");
        useLibrary.getState().remove([id]);
      }, 2400 + later),
      setTimeout(() => {
        haptic("commit");
        useLibrary.getState().undo();
      }, 6000 + later),
    ];
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
