/**
 * The view the Mepedia graph opens in, kept on the person's account so every device opens in the one they chose last (client protocol, rule 1000).
 *
 *   const { view, setView, ready } = useGraphView();   // view: "pages" | "facts"
 *
 * Local first, as the apps record is (apps/record.ts): `setView` shows at once and is sent until your Sylo shows it back; the device's copy is only a cache
 * that shows the last view before the first sync, and what your Sylo then says wins. `ready` is true once your Sylo or the cache has said something, or the
 * first sync is over with nothing said (the default, "pages"): a screen waits for it only to avoid a flash of the wrong view. Below client protocol 1.158 (an
 * older Sylo) the choice stays on this device, and goes to your Sylo the first time it takes it.
 *
 * The pure part is in ./graph-view.ts.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { usePrefsView } from "@/core/chat/use-chat";
import { useSession } from "@/session/session";
import { zustandStorage } from "@/state/storage";

import { type GraphView, type GraphViewCache, graphViewState, liveWord } from "./graph-view";

export type { GraphView } from "./graph-view";

type CacheStore = GraphViewCache & {
  set: (next: GraphViewCache) => void;
  /** Forgets the cache: at sign-out, so the next person's graph opens from their own account. */
  clear: () => void;
};

/** The device's copy of the view (the cache of rule 1000), and whether a change of the person's waits to be shown back by your Sylo. */
export const useGraphViewCache = create<CacheStore>()(
  persist(
    (set) => ({
      view: undefined,
      owed: false,
      set: (next) => set({ view: next.view, owed: next.owed }),
      clear: () => set({ view: undefined, owed: false }),
    }),
    {
      name: "sylo.mepedia.graph-view",
      storage: zustandStorage,
      version: 1,
      partialize: ({ view, owed }) => ({ view, owed }),
    },
  ),
);

/** Forgets what this device kept of the view (the person signed out). */
export function forgetGraphView(): void {
  placedIn = undefined;
  const ending = useSession.getState().chat;
  if (ending !== undefined) signedOut.add(ending);
  useGraphViewCache.getState().clear();
}

const noStore = () => () => {};

/** The connection this run of the app last changed the view on (so a change the cache owes was handed to that session, not left over from an earlier run or lost with a connection that was rebuilt). */
let placedIn: object | undefined;

/** The connections of a session ended here: one still mounted holds the person's view, and none of it may go back into the cache. */
const signedOut = new WeakSet<object>();

/** The graph's view and the way to change it. Re-renders only when the view or `ready` changes. */
export function useGraphView(): { view: GraphView; setView: (next: GraphView) => void; ready: boolean } {
  const store = useSession((s) => s.chat);
  const prefs = usePrefsView(store);
  const live = store !== undefined && !signedOut.has(store);
  const cachedView = useGraphViewCache((s) => s.view);
  const owed = useGraphViewCache((s) => s.owed);
  const takes = live && store?.takesPrefs === true;
  // Only after the first sync does a missing word from your Sylo mean it holds none, and only then is anything owed to it sent.
  const hasSynced = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.getSnapshot().hasSynced === true);
  const synced = hasSynced && takes;
  const placed = store !== undefined && placedIn === store;

  const state = useMemo(
    () =>
      graphViewState({
        shown: liveWord(prefs.shown?.mepediaGraph, live),
        held: liveWord(prefs.held?.mepediaGraph, live),
        cache: { view: cachedView, owed },
        synced,
        placed,
      }),
    [prefs.shown, prefs.held, live, cachedView, owed, synced, placed],
  );
  useEffect(() => {
    // an effect from a render before sign-out must not write back what the person left
    if (store !== undefined && signedOut.has(store)) return;
    if (state.cache !== undefined) {
      useGraphViewCache.getState().set(state.cache);
    }
    if (state.send !== undefined && live) {
      store?.setPrefs({ mepediaGraph: state.send });
    }
  }, [store, live, state]);

  const setView = useCallback(
    (next: GraphView) => {
      if (store === undefined || signedOut.has(store)) return;
      placedIn = store;
      // the session holds the change first, so that no render sees the cache owing a change the session does not hold
      store.setPrefs({ mepediaGraph: next });
      useGraphViewCache.getState().set({ view: next, owed: true });
    },
    [store],
  );

  return { view: state.view, setView, ready: state.ready };
}
