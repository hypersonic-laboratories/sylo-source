// How Remote's screens reach the layout's wait (./threadWait.ts): a context the layout provides. A screen drawn outside the layout (a test, a story) has none, and its calls are no-ops.
import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";

import type { Wait, WaitWhy } from "./threadWait";
import { held } from "./threadWait";

export const WaitContext = createContext<Wait | undefined>(undefined);

/** The layout's wait, if there is one. */
export const useWait = (): Wait | undefined => useContext(WaitContext);

/** Whether the thread is hidden under the layer now. */
export function useHeld(wait: Wait): boolean {
  return useSyncExternalStore(
    wait.subscribe,
    () => held(wait.get()),
    () => held(wait.get()),
  );
}

/** Whether `key`'s wait is over (true outside a layout). */
export function useReleased(key: string): boolean {
  const wait = useWait();
  return useSyncExternalStore(
    wait?.subscribe ?? NEVER,
    () => wait === undefined || wait.get().released.includes(key),
    () => true,
  );
}
const NEVER = () => () => {};

/** Says which session is on show, before the frame is painted (a switch raises the layer before the new thread can be seen). */
export function usePublishTarget(key: string | undefined): void {
  const wait = useWait();
  useLayoutEffect(() => {
    if (wait !== undefined && key !== undefined) wait.waitFor(key);
  }, [wait, key]);
}

/** The wait of `key` is over, as soon as `when` is true (a layout effect: the frame it happens in is the frame the thread is first seen in). */
export function useReleaseWhen(key: string, when: boolean, why: WaitWhy): void {
  const wait = useWait();
  useLayoutEffect(() => {
    if (wait !== undefined && when) wait.release(key, why);
  }, [wait, key, when, why]);
}

/** This screen is a page that is not a thread: the layer comes down for the visit. */
export function useLeaveWait(when = true): void {
  const wait = useWait();
  useLayoutEffect(() => {
    if (when) wait?.leave();
  }, [wait, when]);
}

/** Whether the layer stands, and which time it went up (the cap's timer belongs to one). */
export function useStanding(wait: Wait): { readonly standing: boolean; readonly episode: number } {
  const standing = useSyncExternalStore(
    wait.subscribe,
    () => wait.get().standing,
    () => wait.get().standing,
  );
  const episode = useSyncExternalStore(
    wait.subscribe,
    () => wait.get().episode,
    () => wait.get().episode,
  );
  return { standing, episode };
}

/** What the thread under the layer says to the eye, the hand and a screen reader: nothing (it is laid out, not on screen). */
export const HIDDEN = {
  style: { flex: 1, opacity: 0 },
  props: { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true },
} as const;
