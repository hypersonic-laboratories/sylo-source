/**
 * The side panel's state: the width the person dragged it to (kept on this device) and the panels open now (./stack.ts). The page reads `room`
 * to make way for the panel; a panel reads its standing to show, wait or close.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

import { parseChosenWidth } from "./geometry";
import { type PanelEntry, panelStanding, registerPanel, setAway, setExpanded, unregisterPanel } from "./stack";

const KEY = "sylo.panel.width";

type PanelState = {
  /** The width the person chose by dragging or with the keys, null until they have. */
  chosen: number | null;
  stack: readonly PanelEntry[];
  /** Where the page starts (past the sidebar), told by the shell: what the panel leaves the page is the window less this less the panel. */
  start: number;
  /** The width the panel in front opens at while the person has chosen none (a coding session's side panel opens tight), null for the usual 480. */
  opensAt: number | null;
};

export const usePanelStore = create<PanelState>()(() => ({ chosen: parseChosenWidth(kv.getString(KEY)), stack: [], start: 0, opensAt: null }));

/** The width follows the pointer while it drags: on screen at once, kept when it lets go (`chooseWidth`). */
export function dragWidth(width: number) {
  usePanelStore.setState({ chosen: width });
}

/** Keeps the person's width, here and on this device. */
export function chooseWidth(width: number) {
  usePanelStore.setState({ chosen: width });
  kv.set(KEY, String(width));
}

/** Back to the width it opens at. */
export function resetWidth() {
  usePanelStore.setState({ chosen: null });
  kv.remove(KEY);
}

/** The width the panel in front opens at while the person has chosen none; null: the usual. */
export function setOpensAt(width: number | null) {
  if (usePanelStore.getState().opensAt !== width) usePanelStore.setState({ opensAt: width });
}

export function setPanelPageStart(start: number) {
  if (usePanelStore.getState().start !== start) usePanelStore.setState({ start });
}

export function openPanel(entry: Pick<PanelEntry, "id" | "kind" | "away"> & { quiet?: boolean }) {
  usePanelStore.setState((s) => ({ stack: registerPanel(s.stack, entry) }));
}
export function closePanel(id: string) {
  usePanelStore.setState((s) => ({ stack: unregisterPanel(s.stack, id) }));
}
/** Its screen is off show (a hidden tab) or back: an away panel takes no room and no Escape (./stack.ts). */
export function awayPanel(id: string, away: boolean) {
  usePanelStore.setState((s) => ({ stack: setAway(s.stack, id, away) }));
}
export function expandPanel(id: string, expanded: boolean) {
  usePanelStore.setState((s) => ({ stack: setExpanded(s.stack, id, expanded) }));
}

/** What a panel does now (./stack.ts `panelStanding`). */
export function usePanelStanding(id: string): "show" | "wait" | "close" {
  return usePanelStore((s) => panelStanding(s.stack, id));
}

/** How each open panel closes itself, for what must clear the edge (Your Sylo's panel takes the same one), and how it leaves when it only has to give way. */
const closers = new Map<string, { close: () => void; giveWay?: () => void }>();
export function setPanelCloser(id: string, close: (() => void) | null, giveWay?: () => void) {
  if (close) closers.set(id, giveWay ? { close, giveWay } : { close });
  else closers.delete(id);
}
/**
 * The two ways a panel leaves, read through refs so each call sees its latest props: `close` is its `onDismiss`, and `giveWay` (for Your Sylo's
 * page) is its `onGiveWay`, or `onDismiss` when it has none, so every panel gives way and only the ones with a way of their own use it.
 */
export function wayOut(dismiss: { current: () => void }, giveWay: { current: (() => void) | undefined }): [close: () => void, giveWay: () => void] {
  return [() => dismiss.current(), () => (giveWay.current ?? dismiss.current)()];
}

/**
 * Closes every panel that is on show: the one in front and the live browser waiting behind it. Your Sylo's page opens on the same edge, so all of
 * them give way, each by its own `giveWay` where it has one (a panel swapped out earlier closes itself once it is in front again, so it needs no call). True when one was closed.
 */
export function closeSidePanels(): boolean {
  let closed = false;
  for (const e of [...usePanelStore.getState().stack].reverse()) {
    if (e.dropped || e.away === true) continue;
    const closer = closers.get(e.id);
    if (closer === undefined) continue;
    (closer.giveWay ?? closer.close)();
    closed = true;
  }
  return closed;
}
