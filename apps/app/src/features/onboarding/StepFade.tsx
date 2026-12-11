/**
 * A step coming into view on the web, where the stack draws no transition of its own. A phone's stack pushes or fades each step (screens/(onboarding)/_layout.tsx),
 * but the web build (the website and the desktop app's window) cut from one step to the next in a frame: the intro's wash and creature gone, the
 * question there. So on the web a step that comes into view fades in from the canvas, as the phone's `fade` does; a step the phone shows at once
 * (`animation: "none"`: Make it yours carrying the creature up from the egg) appears at once here too. Reduce Motion keeps a shorter fade: a cut
 * explains nothing.
 *
 *   <Stack screenLayout={({ options, children }) => <StepFade animation={options.animation}>{children}</StepFade>} />
 *
 * Only on mount: a step the browser's Back brings back was never unmounted, and shows as it was left.
 *
 * Leaving the walk for the app is the same change of place (app/_layout.tsx fades `(app)` in on a phone): `AppArrival` fades the app in on the web
 * when it opens after a walk in this session, and never on an ordinary launch, which opens on the app itself.
 *
 *   <Stack screenLayout={({ route, children }) => (route.name === "(app)" ? <AppArrival>{children}</AppArrival> : children)} />
 */
import { type ReactNode, useState } from "react";
import { Platform, StyleSheet } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, ms, useReducedMotion } from "@/design";

const FADE = { from: { opacity: 0 }, to: { opacity: 1 } };

/** Whether a step with this stack animation fades in on the web: every one but a step the stack shows at once. */
export function fadesIn(animation: string | undefined, platform: string = Platform.OS): boolean {
  return platform === "web" && animation !== "none";
}

/** Set once the walk was on screen in this session (screens/(onboarding)/_layout.tsx): the app opening after it fades in. */
let walked = false;

/** The onboarding stack is on screen. */
export function noteWalk(): void {
  walked = true;
}

/** Whether the walk was on screen in this session: the app opening now opens straight after it (Chat's first moments, features/chat/greeting-hold.ts). */
export function cameFromWalk(): boolean {
  return walked;
}

/** The app, coming into view: fades in on the web after a walk in this session, as the phone's stack fades it in. */
export function AppArrival({ children }: { children: ReactNode }) {
  // decided once, as it mounts: the walk ending later never fades an app already there
  const [fade] = useState(() => walked);
  return <StepFade animation={fade ? "fade" : "none"}>{children}</StepFade>;
}

export function StepFade({ animation, children }: { animation: string | undefined; children: ReactNode }) {
  const reduced = useReducedMotion();
  if (!fadesIn(animation)) return children;
  return (
    <Animated.View
      style={[
        styles.fill,
        {
          animationName: FADE,
          animationDuration: ms(reduced ? duration.quick : duration.fast),
          animationTimingFunction: cssEase.out,
          animationFillMode: "both",
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
