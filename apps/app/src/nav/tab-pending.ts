/**
 * The tab a press has chosen before the router has caught up (Android). A switch through the router re-renders the shell and every tab
 * and runs the focus effects of the two it touches: 100-300 ms of JS before anything of the new tab is drawn. A press instead names the
 * tab here first, in a commit that touches only the tab bar and the five tab frames (which one is in front), and asks the router for the
 * same tab right after. The page is on screen a frame after the touch; the router's own state, and what follows from it, lands behind it.
 *
 * Only a tab that has already rendered can be pending (preloaded or visited: `tabPreload.there`), so the frame in front is never empty.
 * It is dropped when the router reaches that tab, or after `PENDING_MS` if it never does (the router refused), so the screen
 * and the router cannot stay apart.
 */
import { create } from "zustand";

import { tabPreload } from "./tab-preload";
import type { AppId } from "./tabs";

/** Longest the screen may be ahead of the router. */
export const PENDING_MS = 1500;

export const usePendingTab = create<{ id: AppId | null }>(() => ({ id: null }));

let timer: ReturnType<typeof setTimeout> | undefined;

/** Put `id` in front now; false when its page isn't there yet (a first visit before the preload), so the router's switch is the first draw. */
export function pendTab(id: AppId): boolean {
  if (!tabPreload.there.has(id)) return false;
  usePendingTab.setState({ id });
  clearTimeout(timer);
  timer = setTimeout(dropPendingTab, PENDING_MS);
  return true;
}

export function dropPendingTab(): void {
  clearTimeout(timer);
  timer = undefined;
  if (usePendingTab.getState().id !== null) usePendingTab.setState({ id: null });
}

/** The router now shows `tab`: the pending one is done if it was that one. */
export function routerReached(tab: AppId | null): void {
  const { id } = usePendingTab.getState();
  if (id !== null && id === tab) dropPendingTab();
}

/** Which app is in front: the pending one, else the router's. */
export function frontApp<T extends string | null>(router: T, pending: AppId | null): T | AppId {
  return pending ?? router;
}
