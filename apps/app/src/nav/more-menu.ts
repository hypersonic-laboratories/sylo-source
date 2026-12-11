/**
 * The iPhone bar's More: what its last spot is, and lists, when the app in front is not one of the bar's five. Pure: no React, no platform, so the
 * rules are tested as they are (./more-menu.test.ts); nav/NativeShell.ios.tsx draws from it.
 *
 * On a phone UIKit's own More tab and its black page of rows look out of place; a custom drop-down menu with the other options takes their
 * place. UIKit builds that tab only when its bar is given a sixth item, which the shell never
 * does (nav/systemBar.ts). So More is OURS: with a full dock, the app in front that isn't docked takes the last spot (it has to be an item: UIKit can
 * only show the route in front as one), and that spot is drawn as More, lit while the app is in front. A tap on it does not switch tabs (the item's
 * native selection is prevented): it opens the menu the rest of the app's menus are (nav/sylonav/BarMenu), hung above the spot, with the apps the bar is
 * not showing. Some apps have no list of apps of their own to leave by (Sylo Code's sidebar is its sessions), and this is the way out of them.
 */
import type { SymbolViewProps } from "expo-symbols";

import type { RowFrame } from "@/features/sidechats/menu-place";

import type { SystemBarRow } from "./systemBar";

/** The system symbol the More spot draws: the three dots UIKit's own More has. */
export const MORE_SYMBOL = "ellipsis";

/**
 * The apps the menu lists, in order: the docked apps the bar is not drawing (the one whose place the app in front took), then the sidebar's apps. The app
 * in front is left out (these are the OTHER places to go), and so is anything listed twice.
 */
export function moreApps<T extends string>({
  docked,
  drawn,
  sidebar,
  front,
}: {
  docked: readonly T[];
  drawn: readonly T[];
  sidebar: readonly T[];
  front: T | null;
}): T[] {
  const shown = new Set<T>(drawn);
  const out: T[] = [];
  for (const id of [...docked.filter((d) => !shown.has(d)), ...sidebar]) {
    if (id !== front && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Where the More spot is on screen: the last of the bar's `items` equal places (the system bar's row: nav/systemBar.ts `systemBarRow`). */
export function moreAnchor(row: SystemBarRow, screenHeight: number, items: number): RowFrame {
  const width = row.rowW / Math.max(1, items);
  return { x: row.side + row.rowW - width, y: screenHeight - row.bottom - row.bar, width, height: row.bar };
}

/** A system symbol for an app's row in the menu (the bar's own icons are Sylo's symbol sets, which a menu row cannot draw). */
const SYMBOLS: Record<string, SymbolViewProps["name"]> = {
  chat: "bubble.left",
  ideas: "lightbulb",
  feed: "newspaper",
  today: "calendar",
  things: "checklist",
  library: "folder",
  mepedia: "book",
  code: "chevron.left.forwardslash.chevron.right",
  remote: "desktopcomputer",
  hub: "square.grid.2x2",
};

/** An app's symbol in the menu; `fallback` for an app with none of its own (a pod app, a Hub tool). */
export function menuSymbol(id: string, fallback: SymbolViewProps["name"]): SymbolViewProps["name"] {
  return SYMBOLS[id] ?? fallback;
}
