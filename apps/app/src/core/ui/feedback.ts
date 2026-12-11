import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

import { announce } from "../platform/announce.ts";

/** Speaks a line that just appeared on screen. iOS reads no live region, so it's said there; elsewhere the line's live region says it. */
export function say(line: string): void {
  announce(line, { shownIn: "live-region" });
}

/** A code that was refused is felt as well as read; never the only feedback, and nothing on the web. */
export function feelRefused(): void {
  if (Platform.OS !== "web") {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
  }
}
