// The takeover's right-hand panel on a wide window: the chat shrinks to the page left of it instead of lying under it. The panel
// is drawn by the /browser route over the chat, so what the chat needs to know (how much of its page is taken) is kept here, set by the
// takeover while its panel is up and read by the chat's frame (cards/artifacts/ReaderDock.web.tsx), its column (useChatColumn) and the cards
// that must keep their pictures playing beside it.
import { create } from "zustand";

/** From this window width the takeover is a right-hand panel beside the chat, not the phone's full screen. */
export const WIDE = 900;
/** The panel's share of the window (610 of 1350), and what it keeps between. */
const PANEL_SHARE = 0.45;
const PANEL_MIN = 480;
const PANEL_MAX = 760;

/** The panel's width in a window `windowW` wide. Pure. */
export function takeoverPanelWidth(windowW: number): number {
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, windowW * PANEL_SHARE)));
}

/** How much of the chat's page the takeover's panel takes now: 0 while there is none. */
export const useTakeoverDock = create<{ width: number }>(() => ({ width: 0 }));

export function setTakeoverDock(width: number): void {
  if (useTakeoverDock.getState().width !== width) {
    useTakeoverDock.setState({ width });
  }
}

/**
 * Where a real task's browser is drawn once it has closed: in the right-hand panel beside the chat while the window has room for one, else on a page
 * of its own. A page of its own is a layer over the whole window, so a window that grew from a phone's width with it open kept covering the chat
 * until it was closed; the panel leaves the chat where it is, as the live view's does.
 */
export function closedBrowserPlace({ live, closed, fits }: { live: boolean; closed: boolean; fits: boolean }): "panel" | "page" {
  return live && closed && fits ? "panel" : "page";
}
