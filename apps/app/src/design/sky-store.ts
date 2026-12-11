/**
 * The sky now, for the "Sylo" appearance: one clock for the app, read by what draws the sky (ui/SkyBackdrop) and what fades into it (ui/EdgeFade).
 * Kept apart from the theme on purpose: the sky moves every few minutes, and a theme change draws the whole app again, so the theme reads only the
 * words' tone (which flips twice a day) and the sky's colours stay here.
 *
 *   useSkyClock(on, dim)          // ThemeProvider, once: runs while the Sylo appearance is chosen
 *   useSky((s) => s.sky?.tone)    // anything that needs the sky
 */
import { useEffect } from "react";
import { AppState } from "react-native";
import { create } from "zustand";

import { type SkyState, sameSky, skyAt } from "./sky";

export const useSky = create<{ sky: SkyState | null }>(() => ({ sky: null }));

/** How often the sky is looked at again: every three minutes. Two keys are at least 75 minutes apart and turn across the middle half of that, so a
 * three-minute step is a few levels of colour, too small to see; looking each minute would redraw the sky twice as often for nothing. */
const EVERY_MS = 180_000;

/** Dev, on the web: `?skyAt=HH:MM` holds the sky at that time of day (to look at every part of the day without waiting for it). */
function devTime(): Date | null {
  if (!__DEV__ || typeof location === "undefined") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(new URLSearchParams(location.search).get("skyAt") ?? "");
  if (!m) return null;
  const d = new Date();
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return d;
}

/** Sets the sky for this moment, unless it looks the same as the one shown (no redraw for nothing). */
export function lookAtSky(dim: boolean, now = devTime() ?? new Date()): void {
  const next = skyAt(now, { dim });
  const was = useSky.getState().sky;
  if (was === null || !sameSky(was, next)) useSky.setState({ sky: next });
}

/** Runs the sky's clock while `on`: every three minutes, at once when the app comes back to the front, and as the system's dark mode changes (`dim`). */
export function useSkyClock(on: boolean, dim: boolean): void {
  useEffect(() => {
    if (!on) {
      useSky.setState({ sky: null });
      return;
    }
    lookAtSky(dim);
    const timer = setInterval(() => lookAtSky(dim), EVERY_MS);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") lookAtSky(dim);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [on, dim]);
}
