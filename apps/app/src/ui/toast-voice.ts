import { AccessibilityInfo } from "react-native";

import { announce } from "../core/platform/announce";

/**
 * How a toast's words reach a screen reader. Polite is the long-standing way (the live region, plus an announcement while one is on). A failure is assertive: the live
 * region is assertive and iOS speaks it at high priority, so it is heard now, not queued behind what the person is already listening to. The live region speaks for
 * Android and the web (`shownIn`), so only iOS needs the call.
 */
export function toastVoice(assertive: boolean): { liveRegion: "polite" | "assertive"; speak: (words: string) => void } {
  return {
    liveRegion: assertive ? "assertive" : "polite",
    speak: (words) => (assertive ? announce(words, { assertive: true, shownIn: "live-region" }) : AccessibilityInfo.announceForAccessibility(words)),
  };
}
