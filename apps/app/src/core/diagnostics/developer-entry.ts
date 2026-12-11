// The tap that counts towards the developer screen: a title's press handler, which opens the screen on the tenth quick tap with a light haptic
// on phones. In every build: the screen shows only content-free facts about this person's own app and Sylo.

import { ImpactFeedbackStyle, impactAsync } from "expo-haptics";
import { type Href, router } from "expo-router";
import { Platform } from "react-native";
import { NO_TAPS, type Taps, tapped } from "./taps.ts";

export const DEVELOPER_ROUTE = "/settings/developer";

let taps: Taps = NO_TAPS;

export function tapForDeveloper(): void {
  const next = tapped(taps, Date.now());
  taps = next.taps;
  if (!next.opens) {
    return;
  }
  if (Platform.OS !== "web") {
    impactAsync(ImpactFeedbackStyle.Light).catch(() => undefined);
  }
  router.push(DEVELOPER_ROUTE as Href);
}
