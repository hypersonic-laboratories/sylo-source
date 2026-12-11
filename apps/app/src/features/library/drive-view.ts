/**
 * The Drive's view, the grid or the list, the same on every device of the person: kept with their preferences (`driveView`, client protocol rule 1000, with
 * the capability `drive_folders`), local first as the Mepedia graph's is (features/mepedia/graph/use-graph-view.ts): `setView` shows at once and is sent until
 * your Sylo shows it back; the device's copy is a cache (the key the Library's own view always used, so a choice made before carries over), and what your Sylo
 * says wins, except for a change this device made that it has not shown back yet. In the sample build, signed out or on a Sylo without the capability, the
 * view is only this device's.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";

import { usePrefsView } from "@/core/chat/use-chat";
import { useSession } from "@/session/session";
import { kv } from "@/state/storage";

/** The Drive's view, the grid or the list (kept with the person's preferences, `driveView`). */
export type DriveView = "grid" | "list";

export const DEFAULT_DRIVE_VIEW: DriveView = "grid";
/** The Library's own view lived here before it was kept on the account. */
export const VIEW_KEY = "sylo.library.view";
const OWED_KEY = "sylo.library.view.owed";

/** What this device keeps: the last view it knew, and whether a change of the person's still waits for your Sylo to show it back. */
export type DriveViewCache = { readonly view: DriveView | undefined; readonly owed: boolean };

export type DriveViewInput = {
  /** The view as the session shows it: your Sylo's word with this device's own change over it. */
  shown: DriveView | undefined;
  /** The view as your Sylo last said it. */
  held: DriveView | undefined;
  cache: DriveViewCache;
  /** Whether the first sync of a connection that carries the view is over, so no word from your Sylo means it holds none. */
  synced: boolean;
  /** Whether this run of the app made the change the cache owes. */
  placed?: boolean;
};

export type DriveViewState = {
  view: DriveView;
  ready: boolean;
  /** What the cache should now hold, when that differs from what it holds. */
  cache?: DriveViewCache;
  /** A change this device owes your Sylo that the session no longer holds (the app was closed before it was shown back): send it again. */
  send?: DriveView;
};

/** The view to show and what the cache and the session should do about it: the same rules as the graph's view, for these two words. */
export function driveViewState({ shown, held, cache, synced, placed = false }: DriveViewInput): DriveViewState {
  // this run sent the change, your Sylo took it and now says another view: a later choice on another device, which wins
  const overtaken = placed && synced && shown === held && held !== undefined && held !== cache.view;
  const owed = cache.owed && cache.view !== undefined && !overtaken;
  const view = owed ? cache.view : (shown ?? cache.view);
  const stillOwed = owed && held !== cache.view;
  const next: DriveViewCache = { view: owed ? cache.view : (held ?? cache.view), owed: stillOwed };
  const changed = next.view !== cache.view || next.owed !== cache.owed;
  const send = stillOwed && synced && shown !== cache.view ? cache.view : undefined;
  return {
    view: view ?? DEFAULT_DRIVE_VIEW,
    ready: view !== undefined || synced,
    ...(changed ? { cache: next } : {}),
    ...(send === undefined ? {} : { send }),
  };
}

const asView = (word: string | undefined): DriveView | undefined => (word === "list" || word === "grid" ? word : undefined);

type CacheStore = DriveViewCache & { set: (next: DriveViewCache) => void };

/** The device's copy, in the Library's old key, so a view chosen before this carries over. */
export const useDriveViewCache = create<CacheStore>()((set) => ({
  view: asView(kv.getString(VIEW_KEY)),
  owed: kv.getString(OWED_KEY) === "1",
  set: (next) => {
    if (next.view === undefined) kv.remove(VIEW_KEY);
    else kv.set(VIEW_KEY, next.view);
    if (next.owed) kv.set(OWED_KEY, "1");
    else kv.remove(OWED_KEY);
    set({ view: next.view, owed: next.owed });
  },
}));

const noStore = () => () => undefined;
/** The connection this run of the app last changed the view on, so a change the cache owes was handed to that session. */
let placedIn: object | undefined;

export function useDriveView(): { view: DriveView; setView: (view: DriveView) => void } {
  const store = useSession((s) => s.chat);
  const prefs = usePrefsView(store);
  const cachedView = useDriveViewCache((s) => s.view);
  const owed = useDriveViewCache((s) => s.owed);
  const hasSynced = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.getSnapshot().hasSynced === true);
  const takes = store?.takesPrefs === true && store.takesDriveFolders;
  const synced = hasSynced && takes;
  const placed = store !== undefined && placedIn === store;

  const state = useMemo(
    () =>
      driveViewState({
        shown: takes ? prefs.shown?.driveView : undefined,
        held: takes ? prefs.held?.driveView : undefined,
        cache: { view: cachedView, owed },
        synced,
        placed,
      }),
    [prefs.shown, prefs.held, takes, cachedView, owed, synced, placed],
  );
  useEffect(() => {
    if (state.cache !== undefined) useDriveViewCache.getState().set(state.cache);
    if (state.send !== undefined) store?.setPrefs({ driveView: state.send });
  }, [store, state]);

  const setView = useCallback(
    (next: DriveView) => {
      if (store?.takesPrefs && store.takesDriveFolders) {
        placedIn = store;
        // the session holds the change first, so no render sees the cache owing a change the session does not hold
        store.setPrefs({ driveView: next });
        useDriveViewCache.getState().set({ view: next, owed: true });
      } else {
        useDriveViewCache.getState().set({ view: next, owed: false });
      }
    },
    [store],
  );

  return { view: state.view, setView };
}

/** Forgets what this device kept of the view (the person signed out), so the next person's Drive opens in their own. */
export function forgetDriveView(): void {
  placedIn = undefined;
  useDriveViewCache.getState().set({ view: undefined, owed: false });
}
