/**
 * The root layout's two lines about the launch screen's hold (core/chat/first-frame.ts): a launch that settles away from the chat says so, and
 * why the hold ended is written down (the app's log, and the console for the phone harness, `SYLO_LAUNCH`).
 */
import { useSegments } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

import { firstFrame, type Reveal } from "@/core/chat/first-frame";
import { appLog } from "@/core/diagnostics/app-log";
import { currentScreen } from "@/core/diagnostics/route-pattern";
import { launchPlace } from "./launch-place";

/** Why the launch screen left, and on which screen: a `stuck` is the backstop firing, a screen nobody thought to signal from, so it is a warning. */
export function recordReveal(by: Reveal, route: string, ms: number): void {
  // the phone harness reads this from logcat, as it reads SYLO_BENCH
  console.log(`SYLO_LAUNCH reveal ${by} ${route} ${ms}`);
  appLog.record(by === "stuck" ? "launch.cover_stuck" : "launch.cover", { by, route, ms });
}

/**
 * Used once, by the root layout. `started`: the root stack is rendered (the session was read), so the route the segments name is on screen.
 * Only a native launch has a hold (`holdSplash` begins it), so the web neither sends nor writes anything.
 */
export function useLaunchPlace(started: boolean): void {
  const place = launchPlace(useSegments() as readonly string[], started);
  // the router settled on somewhere other than the chat: the chat is never mounted there, so the hold has no kept chat to wait for
  useEffect(() => {
    if (Platform.OS !== "web" && place === "elsewhere") firstFrame.send({ kind: "away" });
  }, [place]);
  // how long the hold lasted, from its start: a `stuck` in the field says how long the launch screen stayed
  useEffect(
    () => (Platform.OS === "web" ? undefined : firstFrame.onReveal((by) => recordReveal(by, currentScreen() ?? "root", Math.round(firstFrame.heldMs())))),
    [],
  );
}
