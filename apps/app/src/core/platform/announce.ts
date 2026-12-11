/**
 * The one way the app speaks to a screen reader, the same call on every platform:
 *
 *   announce("Tap to copy");                         // after whatever is being read
 *   announce("That code didn't work.", { assertive: true });   // now
 *
 * - iOS: VoiceOver, through `announceForAccessibilityWithOptions` (queued behind the current speech, or high priority when assertive).
 * - Android: TalkBack, through `announceForAccessibility` (Android has one politeness: it queues).
 * - Web (the desktop apps' windows too): a visually hidden live region mounted once, polite or assertive (./live-announcer.ts).
 *
 * `shownIn` is for a line that is also drawn on the screen in a node that already speaks when it changes, so the same words are not said twice:
 *   - "live-region": the line sits in a node with `accessibilityLiveRegion`. Android and the web read those, so only iOS (which ignores them) speaks it here.
 *   - "alert": the line sits in a node with `accessibilityRole="alert"`. A browser reads those on its own, so the web stays silent here; Android does not, so it speaks.
 * A line that changes on the screen without either of those (a button's own word, a count, a toast) takes neither and is spoken everywhere.
 */
import { AccessibilityInfo, Platform } from "react-native";

import { announceOnWeb } from "./live-announcer.ts";

export type AnnounceOptions = { assertive?: boolean; shownIn?: "live-region" | "alert" };

/** What each platform's voice is, so a test can stand in for them. */
export type Voices = {
  ios(message: string, assertive: boolean): void;
  android(message: string): void;
  web(message: string, assertive: boolean): void;
};

/** Says `message` through the voice of `os`, unless the screen already says it (`shownIn`). Pure: the platform and its voices come in. */
export function speak(os: string, voices: Voices, message: string | null | undefined, { assertive = false, shownIn }: AnnounceOptions = {}): void {
  if (!message) {
    return;
  }
  if (os === "ios") {
    voices.ios(message, assertive);
  } else if (os === "android") {
    if (shownIn !== "live-region") {
      voices.android(message);
    }
  } else if (os === "web") {
    if (shownIn === undefined) {
      voices.web(message, assertive);
    }
  }
}

const VOICES: Voices = {
  ios(message, assertive) {
    try {
      AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: !assertive, priority: assertive ? "high" : "default" });
    } catch {
      AccessibilityInfo.announceForAccessibility(message);
    }
  },
  android(message) {
    AccessibilityInfo.announceForAccessibility(message);
  },
  web(message, assertive) {
    announceOnWeb(message, { assertive });
  },
};

/** Speak a message to VoiceOver, TalkBack or a browser's screen reader (errors immediately, status changes politely). See the top of this file. */
export function announce(message: string | null | undefined, options: AnnounceOptions = {}): void {
  speak(Platform.OS, VOICES, message, options);
}
