/**
 * Pressing the tab you are on while it shows its own page scrolls that page to the top, as the system tab bar does (iOS does it itself for
 * the scroll view that is a screen's first view; this is the same on Android and the web). Pure: no navigator, no platform.
 *
 *   useScrollTop("feed", scrollRef);                        // a tab's screen, once (./useScrollTop.ts)
 *   const act = retapAction(tabHref, pathname);            // the bar, on a press of the tab it is on
 *   if (act.kind === "top") scrollTabToTop(id);
 *
 * A tab whose page does not scroll (Chat: its transcript stays where it is) registers nothing, and the press does nothing there.
 */
import { rootToPopTo, type TabId } from "./tab-table";

const tops = new Map<TabId, () => void>();

/** A tab's screen says how to scroll it to the top. Returns the undo. A later registration for the same tab replaces the earlier one. */
export function registerScrollTop(tab: TabId, scrollToTop: () => void): () => void {
  tops.set(tab, scrollToTop);
  return () => {
    if (tops.get(tab) === scrollToTop) tops.delete(tab);
  };
}

/** Scroll the tab's page to the top. False when the tab has none registered. */
export function scrollTabToTop(tab: TabId): boolean {
  const top = tops.get(tab);
  if (!top) return false;
  top();
  return true;
}

export type Retap = { kind: "pop"; to: string } | { kind: "top" } | { kind: "none" };

/**
 * What a press on the tab you are already on does: with one of its pages open (`/things/<id>`) it goes back to the tab's own page; on the
 * page itself it scrolls to the top; with something else over the app (Settings) it does nothing.
 */
export function retapAction(tabHref: string, pathname: string): Retap {
  const root = rootToPopTo(tabHref, pathname);
  if (root !== null) return { kind: "pop", to: root };
  if (pathname === tabHref) return { kind: "top" };
  return { kind: "none" };
}
