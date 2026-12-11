/**
 * The desktop window's title row (./title-row.ts): the desktop app's window on a Mac, wide enough for the rail. Windows and Linux keep their system's title bar.
 */

import { useWindowDimensions } from "react-native";

import { DESKTOP } from "./desktop";
import { hasRail } from "./sylonav/layout";

export const TITLE_ROW_H = 52;

const MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);

/** Whether this window draws the title row now (it goes with the rail: a window narrowed to a phone's width has the bar, and the row's room is the page's again). */
export function useTitleRow(): boolean {
  const { width } = useWindowDimensions();
  return DESKTOP && MAC && hasRail(width);
}

/** The same, read once (not following the window's width): for what is laid out before React (CSS). */
export function titleRowOn(): boolean {
  return DESKTOP && MAC && typeof window !== "undefined" && hasRail(window.innerWidth);
}

/** Where Back, Forward and the sidebar's button start in the row: just past the rail, where the lights end; in full screen, where the lights were. */
export const STEPS_AFTER_LIGHTS = 76 + 4;
export const STEPS_FULL_SCREEN = 16;

/**
 * Whether the Mac window is in full screen now (its lights hidden), following it in and out. A window in full screen fills the screen and its lights go (the
 * overlay title bar has nothing to draw): the window's size says so, with no permission to ask. Read as the window's size changes (the hook draws again then).
 */
export function useFullScreen(): boolean {
  const { width, height } = useWindowDimensions();
  return DESKTOP && MAC && typeof window !== "undefined" && width >= window.screen.width && height >= window.screen.height;
}

/**
 * Whether the Mac window's traffic lights stand over the page now, at any width: the desktop app on a Mac, not in full screen. A page that draws no title row
 * of its own (onboarding: features/onboarding/WindowDrag) keeps its corner clear of them and lets its top drag the window.
 */
export function useMacLights(): boolean {
  const full = useFullScreen();
  return DESKTOP && MAC && !full;
}

/** Where the row's Back, Forward and sidebar's button start (window x). */
export function useStepsLeft(): number {
  return useFullScreen() ? STEPS_FULL_SCREEN : STEPS_AFTER_LIGHTS;
}
