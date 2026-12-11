/**
 * The last `bundles` frame that said `on: true`, kept in the device's sealed cache (gone with the account on sign-out), so the apps stay listed across a reconnect, a restart
 * and a pod that cannot open its registry for a while. Only a frame that says otherwise (`on: false`, or a list without the item) changes what is shown.
 */

import type { BundlesFrame } from "@sylo/protocol/client/frames";
import { bundlesFrameSchema } from "@sylo/protocol/client/pod-bundles";
import { create } from "zustand";

import { keepInCache } from "../core/cache/cache";
import { onSessionEnd } from "../features/ideas/live-store";
import { resetPodApps } from "./pod-apps";

export const PODS_KEPT_SLOT = "pod-apps";

interface Slot {
  readonly v: 1;
  readonly frame: BundlesFrame;
}

const isSlot = (value: unknown): value is Slot =>
  typeof value === "object" && value !== null && Reflect.get(value, "v") === 1 && bundlesFrameSchema.safeParse(Reflect.get(value, "frame")).success;

export const useKeptBundles = create<{ frame: BundlesFrame | undefined; keep: (frame: BundlesFrame | undefined) => void }>()((set) => ({
  frame: undefined,
  keep: (frame) => set({ frame }),
}));

// the next person to sign in is never shown the last one's apps
onSessionEnd(() => {
  useKeptBundles.getState().keep(undefined);
  resetPodApps();
});

keepInCache(useKeptBundles, PODS_KEPT_SLOT, {
  // nothing kept is written as an empty `on: false` frame, so a list a frame took away is not restored by the next launch
  pick: (s): Slot => ({ v: 1, frame: s.frame ?? { type: "bundles", on: false, items: [] } }),
  isValue: isSlot,
  hasLive: (s) => s.frame !== undefined,
  restore: (kept) => useKeptBundles.setState({ frame: kept.frame.on ? kept.frame : undefined }),
});
