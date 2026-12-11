/**
 * Whether the person sent the Feed's first-day card away ("Not now"): kept in the device's sealed cache so a relaunch does not bring it back, and gone with
 * the account on sign-out. Saving a brief of their own ends the card by itself (the feed is then no longer on its starting words).
 */
import { create } from "zustand";

import { keepInCache } from "../../core/cache/cache";
import { onSessionEnd } from "../ideas/live-store";

export const FEED_START_SLOT = "feed-start";

export interface FeedStartSlot {
  readonly v: 1;
  readonly hidden: boolean;
}

export const isFeedStartSlot = (value: unknown): value is FeedStartSlot =>
  typeof value === "object" && value !== null && Reflect.get(value, "v") === 1 && typeof Reflect.get(value, "hidden") === "boolean";

export const useFeedStart = create<{ hidden: boolean; hide: () => void; reset: () => void }>()((set) => ({
  hidden: false,
  hide: () => set({ hidden: true }),
  reset: () => set({ hidden: false }),
}));

onSessionEnd(() => useFeedStart.getState().reset());

keepInCache(useFeedStart, FEED_START_SLOT, {
  pick: (s): FeedStartSlot => ({ v: 1, hidden: s.hidden }),
  isValue: isFeedStartSlot,
  hasLive: (s) => s.hidden,
  restore: (kept) => useFeedStart.setState({ hidden: kept.hidden }),
  worth: (kept) => kept.hidden,
});
