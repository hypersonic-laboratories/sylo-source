/**
 * Where a starter's button is pressed from, for ./starter-press.ts: the page's address, and whether the to-do is open as a dialog over the list
 * (ThingSheet, on every platform), which a button that goes to another place must close first or it opens behind it.
 *
 * The address is read when a button is pressed, never subscribed to by the screens that have it: `usePathname` re-renders its component on every
 * route change, and the Tasks tab stays mounted under the other tabs, so a screen reading it drew its whole list again on every tab switch
 * nobody saw. One leaf (`PathWatch`, in the list's screen) holds the address; it draws nothing, so what re-renders is nothing.
 */
import { usePathname } from "expo-router";

import { frontPanel } from "@/ui/side-panel/stack";
import { usePanelStore } from "@/ui/side-panel/store";
import { isDetailPath } from "./list-path";
import type { PressFrom } from "./shape";

let now = "/things";

/** The route's address now (without its search), for a press or a push; never a render's input. */
export function pathNow(): string {
  return now;
}

/** Keeps `pathNow` current. Draws nothing: mount it once, in the Tasks list's screen. */
export function PathWatch(): null {
  now = usePathname();
  return null;
}

/** A task's own page is the route, and a detail of it is in front on the page's right (the side panel): a row pressed now replaces it. */
export function dockedDetail(): boolean {
  return isDetailPath(now) && frontPanel(usePanelStore.getState().stack)?.kind === "detail";
}

export function usePressFrom(): PressFrom {
  return {
    get path() {
      return now;
    },
    get dialog() {
      return now !== "/things";
    },
    // a task's page is open on the right of the page (the side panel, a wide web window): what a row opens replaces it
    get docked() {
      return dockedDetail();
    },
  };
}
