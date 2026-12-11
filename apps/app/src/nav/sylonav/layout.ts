/**
 * Where the shell's pieces sit, as arithmetic (compute, don't measure; identical on Android and web, and never a frame late the way a measured bar height is):
 * the page beside the rail and the sidebar (`shellGeometry`, `hasRail`), Your Sylo's panel (`panel`), and the width of the bar's capsule (`capsuleMax`).
 *
 * The bar's own place (its bottom edge, and the inset the screens clear) is not here: it depends on the system's home-gesture strip as well as the safe area,
 * so it has one reader, `useNavBottom()` and `useNavInset()` in ./gesture-inset.ts, and the arithmetic under them is private to that file.
 */
import { Platform } from "react-native";

import { HAS_TAB_BAR } from "@/nav/tabs";
import { RELEASE } from "@/release";

import { deskStart } from "./desk";

export { capsuleMax, DIVIDER_W, fitsAside } from "./bar-size";

/**
 * Your Sylo's panel (web ≥ 600): the right sidebar a tap on Sylo opens.
 * Beside the page while the page keeps at least `minMain` (the page pads by its width, so nothing
 * rests under it); narrower than that it lies over the page's edge, over a scrim.
 */
export const panel = {
  /** Its width, the divider included: the phone's column (Your Sylo is designed at 402). */
  width: 400,
  /** The least the page keeps beside it (the medium breakpoint: below it a page is a phone's). */
  minMain: 600,
} as const;

export type ShellGeometry = {
  /** The sidebar sits beside the page (a wide web window): the page starts after it while it is open. */
  sidebar: boolean;
  /** Where Your Sylo's panel sits while it's open (null: closed, or no panel on this platform). */
  panel: "beside" | "over" | null;
  /** The page's width: the window, less the sidebar and a panel beside it. */
  main: number;
  /** Where the page starts: past the sidebar while it's open (./desk.ts), else 0. */
  start: number;
};

/**
 * The shell's geometry from the window, whether Your Sylo's panel is open and whether the sidebar is (pure, never measured). A wide web window (the
 * browser and the desktop window alike) has the sidebar beside the page; a phone, and a window narrower than ./desk.ts's breakpoint, has it under the
 * app, and the page is the window.
 */
export function shellGeometry(windowW: number, panelOpen: boolean, deskOpen = false, deskW?: number): ShellGeometry {
  const deskAt = Platform.OS === "web" && RELEASE.chat.sideChats && HAS_TAB_BAR ? deskStart(windowW, deskOpen, deskW) : null;
  if (deskAt === null) return { sidebar: false, panel: null, main: windowW, start: 0 };
  const free = windowW - deskAt;
  const shell = { sidebar: true, start: deskAt };
  if (!panelOpen) return { ...shell, panel: null, main: free };
  return free - panel.width >= panel.minMain ? { ...shell, panel: "beside", main: free - panel.width } : { ...shell, panel: "over", main: free };
}

/** Whether the window has the rail down its left edge, and no bottom bar: a wide window, the browser and the desktop window alike (shellGeometry's `sidebar`). */
export function hasRail(windowW: number): boolean {
  return shellGeometry(windowW, false).sidebar;
}
