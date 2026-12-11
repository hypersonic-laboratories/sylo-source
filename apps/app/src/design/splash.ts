/**
 * The native launch screen and the first frame of JS are one continuous image.
 *
 * The launch screen draws the closed logo (assets/images/splash-icon.png) at 76 pt, centred. Arrival draws the same mark at
 * the same place on its first frame, so where a dev launch opens straight onto it the launch screen is held until Arrival has drawn it,
 * then released with no fade. Any other first screen (signing in, where every walk starts) releases it on the root's first layout.
 *
 * A returning person's first screen is the chat, and its header and composer would stand over an empty list while the device's keys open
 * (the kept chat can't be read before). The launch screen is released on the root's first layout as ever, onto the same mark drawn by the
 * app (LaunchCover.tsx), which stays until the kept chat is drawn at its newest message, or there is none to draw, or the app opens
 * elsewhere, or the cap runs out (core/chat/first-frame.ts). Releasing the native screen onto a chat made Android draw the chat, then
 * the launch screen again for three frames, then the chat: its hand-over only shows when what is under it differs from it.
 */
import * as SplashScreen from "expo-splash-screen";
import { Platform } from "react-native";

import { firstFrame } from "@/core/chat/first-frame";
import { getLaunchRoute } from "@/dev/launch-route";
import { useOnboarding } from "@/state/onboarding";

const native = Platform.OS !== "web";
let held = false;
let released = false;

/** Call once at module scope in the root layout. */
export function holdSplash() {
  if (!native || held) return;
  held = true;
  SplashScreen.preventAutoHideAsync().catch(() => {});
  SplashScreen.setOptions({ fade: false });
  // why: never hold the app hostage; 2.5 s is past any local first render
  setTimeout(releaseSplash, 2500);
  firstFrame.begin();
}

/** The root's first layout: the launch screen leaves unless Arrival is the first screen; a dev route's own screen needs no cover. */
export function onRootLaidOut() {
  if (arrivalOwnsSplash()) return;
  if (__DEV__ && getLaunchRoute()) firstFrame.send({ kind: "away" });
  releaseSplash();
}

/** Release on the next frame, so whatever was just laid out is on screen underneath. */
export function releaseSplash() {
  if (!native || released) return;
  released = true;
  requestAnimationFrame(() => SplashScreen.hide());
}

/**
 * True when Arrival is the first screen, so Arrival owns the release: only a dev launch straight onto it. Arrival is the intro after sign-in
 * now, so a walk from the start opens on signing in, which the root's first layout reveals (LaunchCover covers it until the session is read).
 */
export function arrivalOwnsSplash() {
  const route = __DEV__ ? getLaunchRoute() : null;
  return route?.startsWith("/arrival") ?? false;
}

/**
 * Whether the app's own launch mark (LaunchCover) covers the chat while its kept messages are laid out: where the app opens on the chat, a
 * person past onboarding, or a dev launch onto any route but Arrival (which says it is away). A walk still under way opens on one of its
 * steps, never the chat, so nothing would end a cover held over it.
 */
export function coversChat() {
  const route = __DEV__ ? getLaunchRoute() : null;
  if (route) return !route.startsWith("/arrival");
  return useOnboarding.getState().onboarded;
}
