/**
 * What this device did to the starter ideas (./starters.ts): the ones taken up or turned down, which stay off the list, and the thumbs up. The starters are
 * the app's own, so no other device and no Sylo hears of this; it is kept in the device's sealed cache (core/cache) so a relaunch does not bring back what
 * the person sent away, and it goes with the account when they sign out. Nothing is kept on the web, which has no cache: a reload shows them again.
 */
import { create } from "zustand";

import { keepInCache } from "../../core/cache/cache";
import { onSessionEnd } from "./live-store";
import { allStarters } from "./starters";

export const STARTER_SLOT = "ideas-starters";
export const STARTER_VERSION = 1;

/** What is kept. */
export interface StarterSlot {
  readonly v: typeof STARTER_VERSION;
  /** Ids of starters taken up or turned down. */
  readonly gone: readonly string[];
  /** Ids of starters with a thumb up. */
  readonly liked: readonly string[];
}

const ids = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 2 * allStarters().length && value.every((id) => typeof id === "string");
/** The ids this build knows: a later build that renames or drops one starter must not bring back every one the person sent away. */
const known = (list: readonly string[]) => list.filter((id) => allStarters().some((s) => s.id === id));

/** Whether a value read back is a kept state of this version: lists of ids. */
export function isStarterSlot(value: unknown): value is StarterSlot {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "v") === STARTER_VERSION &&
    ids(Reflect.get(value, "gone")) &&
    ids(Reflect.get(value, "liked"))
  );
}

type StarterState = StarterSlot & {
  /** Taken up or turned down: off the list. */
  leave: (id: string) => void;
  /** Undo: back on the list, and a thumb that Let's do it gave goes again when `unlike` says so. */
  bring: (id: string, unlike?: boolean) => void;
  like: (id: string, liked: boolean) => void;
  reset: () => void;
};

const fresh = { v: STARTER_VERSION, gone: [], liked: [] } as const;

export const useStarterState = create<StarterState>()((set) => ({
  ...fresh,
  leave: (id) => set((s) => (s.gone.includes(id) ? s : { gone: [...s.gone, id] })),
  bring: (id, unlike = false) => set((s) => ({ gone: s.gone.filter((x) => x !== id), liked: unlike ? s.liked.filter((x) => x !== id) : s.liked })),
  like: (id, liked) => set((s) => ({ liked: liked ? (s.liked.includes(id) ? s.liked : [...s.liked, id]) : s.liked.filter((x) => x !== id) })),
  reset: () => set({ ...fresh }),
}));

onSessionEnd(() => useStarterState.getState().reset());

keepInCache<StarterState, StarterSlot>(useStarterState, STARTER_SLOT, {
  pick: (s) => ({ v: STARTER_VERSION, gone: s.gone, liked: s.liked }),
  isValue: isStarterSlot,
  hasLive: (s) => s.gone.length > 0 || s.liked.length > 0,
  restore: (kept) => useStarterState.setState({ gone: known(kept.gone), liked: known(kept.liked) }),
});
