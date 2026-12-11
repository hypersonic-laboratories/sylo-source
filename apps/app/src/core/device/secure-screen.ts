// A screen that shows recovery words (or the offer of a saved Kit) stays out of screenshots and the recents list while it is up: Android's
// FLAG_SECURE through the Kit store's module. iOS has no flag that stops a screenshot, so there the app switcher's snapshot is covered instead
// (`useBackgrounded` tells the screen to draw its cover), and so is a screen being recorded or mirrored (`useScreenCaptured`, UIScreen.isCaptured).
// Nothing on the web or the desktop app, which have no module.
import { useEffect, useState } from "react";
import { AppState } from "react-native";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes platform-kit.native.ts on phones and platform-kit.ts on the web.
import { platformKit } from "./platform-kit";

/** How many screens want the window secure now: it is only released when the last one goes. */
let holders = 0;

export function useSecureScreen(on = true): void {
  useEffect(() => {
    if (!on) {
      return;
    }
    const kit = platformKit();
    if (kit === undefined) {
      return;
    }
    holders += 1;
    kit.setSecure(true);
    return () => {
      holders -= 1;
      if (holders === 0) {
        kit.setSecure(false);
      }
    };
  }, [on]);
}

/** Whether the screen is being recorded, mirrored or AirPlayed (iOS; always false elsewhere): the words are covered while it is. */
export function useScreenCaptured(): boolean {
  const [captured, setCaptured] = useState(false);
  useEffect(() => platformKit()?.watchCapture?.(setCaptured), []);
  return captured;
}

/** Whether the words must be covered now: the app is out of the foreground (the app switcher's snapshot is taken then) or the screen is captured. */
export function useBackgrounded(): boolean {
  const [away, setAway] = useState(false);
  const captured = useScreenCaptured();
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setAway(state !== "active"));
    return () => sub.remove();
  }, []);
  return away || captured;
}
