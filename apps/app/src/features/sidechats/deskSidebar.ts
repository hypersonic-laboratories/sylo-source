/**
 * The wide window's sidebar (SideDrawer.web.tsx, the web and the desktop window alike): open beside the page unless the person put it away (the bar's ☰,
 * or ⌘\), which the window remembers. On a phone it's never open, so the page's geometry (nav/sylonav/layout.ts) sees none.
 */
import { Platform, useWindowDimensions } from "react-native";
import { create } from "zustand";

import { chooseDeskWidth, DESK_MAX, DESK_MIN, desk, deskStart } from "@/nav/sylonav/desk";
import { kv } from "@/state/storage";

const KEY = "sylo.desk.sidebar";
const WIDTH_KEY = "sylo.desk.width";

/** The width the window remembers, when it is one the sidebar can take. */
function keptWidth(): number {
  const n = Number(kv.getString(WIDTH_KEY));
  return Number.isFinite(n) && n >= DESK_MIN && n <= DESK_MAX ? n : desk.width;
}

export const useDeskSidebar = create<{ open: boolean; width: number }>()(() => {
  const width = keptWidth();
  chooseDeskWidth(width);
  return { open: Platform.OS === "web" && kv.getString(KEY) !== "closed", width };
});

/** The person dragged the sidebar's edge: the page's geometry takes it at once; `keep` once they let go, so the window remembers it. */
export function setDeskWidth(width: number, keep: boolean) {
  const w = Math.round(Math.min(Math.max(width, DESK_MIN), DESK_MAX));
  chooseDeskWidth(w);
  useDeskSidebar.setState({ width: w });
  if (!keep) return;
  if (w === desk.width) kv.remove(WIDTH_KEY);
  else kv.set(WIDTH_KEY, String(w));
}

export function setDeskSidebar(open: boolean) {
  useDeskSidebar.setState({ open });
  if (open) kv.remove(KEY);
  else kv.set(KEY, "closed");
}

/** Whether the desktop window's sidebar is open: what the page's geometry takes (`shellGeometry`'s third argument). */
export function useDeskOpen(): boolean {
  return useDeskSidebar((s) => s.open);
}

/**
 * The width the person dragged the sidebar to: `shellGeometry`'s fourth argument. Passed, not read inside it: the compiler keeps a geometry for as long as its
 * arguments stay the same, so a width it never saw would leave the page where the sidebar's edge was.
 */
export function useDeskWidth(): number {
  return useDeskSidebar((s) => s.width);
}

/** The desktop window shows its sidebar open beside the page at this width: Chat's ≡ Chats has nothing to open. */
export function useDeskShown(): boolean {
  const { width } = useWindowDimensions();
  return useDeskOpen() && deskStart(width, true) !== null;
}
