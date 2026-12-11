/**
 * Where a document opens: beside the chat on a wide desktop or web window (the docked reader, ./ReaderDock.web.tsx), and over it, full screen,
 * everywhere else (the /document route, ./DocumentScreen.tsx). One call, whichever it is:
 *
 *   openDocument(turn, id)                                  // a card's tap
 *   openDocument(turn, id, { from: { label, href } })       // from a task's timeline: the reader says where it came from, Back returns there
 *
 * The dock is the right side panel (@/ui/side-panel), the one container the live browser and the details open in, at the one width the person
 * chose for it. Expanded, it fills the page and the chat waits under it.
 */
import { type Href, router } from "expo-router";
import { Dimensions, Platform } from "react-native";
import { create } from "zustand";

import { useDeskSidebar } from "@/features/sidechats/deskSidebar";
import { shellGeometry } from "@/nav/sylonav/layout";
import { panelFits } from "@/ui/side-panel/geometry";

export type FromTask = { label: string; href: string };
type Opened = { turn: string; id: string; from?: FromTask };

type DockState = {
  opened: Opened | null;
  expanded: boolean;
};

export const useReaderDock = create<DockState>()(() => ({ opened: null, expanded: false }));

export const closeDock = () => useReaderDock.setState({ opened: null, expanded: false });
export const toggleExpanded = () => useReaderDock.setState((s) => ({ expanded: !s.expanded }));

/** Whether the right side panel has the room beside the chat at this window (the page is the window less the sidebar; Your Sylo's panel gives way). */
export function dockFits(): boolean {
  const windowW = Dimensions.get("window").width;
  return Platform.OS === "web" && panelFits(windowW, shellGeometry(windowW, false, useDeskSidebar.getState().open).main);
}

export function openDocument(turn: string, id: string, opts: { from?: FromTask } = {}) {
  if (dockFits()) {
    useReaderDock.setState({ opened: { turn, id, ...(opts.from ? { from: opts.from } : null) } });
    return;
  }
  const from = opts.from ? `&from=${encodeURIComponent(opts.from.label)}&via=${encodeURIComponent(opts.from.href)}` : "";
  router.push(`/document?turn=${encodeURIComponent(turn)}&id=${encodeURIComponent(id)}${from}` as Href);
}
