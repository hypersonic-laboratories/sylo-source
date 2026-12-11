/**
 * Which way the screen may turn on Android and iOS: a phone stays in portrait, a tablet or an unfolded foldable (smallest width ≥ 600dp) turns to any
 * side and uses the full width.
 *
 * Why at runtime: the manifest's screenOrientation is one value for every screen size, and `portrait` pillarboxes an unfolded foldable into a
 * narrow column on Android 15 and older (Android 16 ignores it on large screens for an app targeting 36). The activity handles the fold's size
 * change without restarting, so the answer is read again whenever the screen's size changes. The screen, not the window: a tablet in split
 * view has a narrow window and is still a tablet.
 *
 * On iOS the Info.plist lists the sides the iPhone may reach at all (portrait and both landscapes, so the viewer can turn) and the screen-orientation
 * plugin starts the app upright (app.json); this lock keeps a phone upright outside the viewer and lets an iPad turn.
 */
import { lockAsync, OrientationLock, unlockAsync } from "expo-screen-orientation";
import { useEffect, useState } from "react";
import { Dimensions } from "react-native";

import { isLargeScreen, turnRule } from "./screen-size.ts";

function largeNow(): boolean {
  const { width, height } = Dimensions.get("screen");
  return isLargeScreen(width, height);
}

/** How many screens ask for the screen to turn freely at once, so one closing does not lock a phone upright under another still open. */
let allowed = 0;

/** The lock the screen's size and the open screens call for (`turnRule`): the one place that decides, so a fold under an open viewer does not undo it. */
function lockNow(large: boolean): Promise<void> {
  switch (turnRule(large, allowed > 0)) {
    case "free":
      return unlockAsync();
    case "sensor":
      return lockAsync(OrientationLock.DEFAULT);
    default:
      return lockAsync(OrientationLock.PORTRAIT_UP);
  }
}

export function useScreenOrientation(): void {
  const [large, setLarge] = useState(largeNow);
  useEffect(() => {
    const sub = Dimensions.addEventListener("change", ({ screen }) => setLarge(isLargeScreen(screen.width, screen.height)));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    // a failed lock leaves the screen free to turn, which only means a phone can reach landscape
    lockNow(large).catch(() => {});
  }, [large]);
}

/**
 * While the screen that holds this is up, a phone may turn to landscape, as its sensor says (the system's auto-rotate setting, or the iPhone's rotation
 * lock, still decides whether it does): a task's browser page is wider than it is tall, and watching or driving it is better on the long side. The upright lock comes back when the screen
 * goes (a failed lock leaves the screen free to turn, which only means a phone can reach landscape).
 */
export function useLandscapeAllowed(): void {
  useEffect(() => {
    allowed += 1;
    lockNow(largeNow()).catch(() => {});
    return () => {
      allowed -= 1;
      if (allowed === 0) {
        lockNow(largeNow()).catch(() => {});
      }
    };
  }, []);
}
