/**
 * In-place line swaps as Reanimated layout animations: the old line rises −8 and
 * fades; the new one rises from +8 after `swapGap` 50; both `quick` 150 on `swap`. Pass travel 0
 * under Reduce Motion (the fade stays, the travel goes).
 *
 *   <Animated.View key={line} entering={swapEnter(travel)} exiting={swapExit(travel)}>…
 */
import { Platform } from "react-native";
import { FadeIn, FadeOut, withDelay, withTiming } from "react-native-reanimated";

import { duration, ease, ms } from "../design/motion";

/**
 * The web: Reanimated runs only its predefined layout animations there (a custom worklet warns "Couldn't
 * load entering/exiting animation" and the line just appears), so the same beat as its built-in fades:
 * the new line in after the swap gap, the old one out, both `quick`.
 */
const WEB = Platform.OS === "web";

/**
 * One builder per travel (and dev pace): a screen that swaps a line as you type (sign-in, Make it yours) asked for a new one on every keystroke, and
 * a new `exiting` sends Reanimated its config again each time. Only two travels are used (0 and 8), so the cache stays that small.
 */
const made = new Map<string, unknown>();
function once<T>(kind: string, travel: number, make: () => T): T {
  // the dev MOTION_SCALE (`?slow=`) makes them again, as a new pace changes every duration
  const key = `${kind}|${travel}|${ms(1)}`;
  if (!made.has(key)) made.set(key, make());
  return made.get(key) as T;
}

export function swapEnter(travel: number) {
  return once("in", travel, () => makeEnter(travel));
}

export function swapExit(travel: number) {
  return once("out", travel, () => makeExit(travel));
}

function makeEnter(travel: number) {
  if (WEB) return FadeIn.duration(ms(duration.quick)).delay(ms(duration.swapGap));
  return () => {
    "worklet";
    const cfg = { duration: ms(duration.quick), easing: ease.swap };
    return {
      initialValues: { opacity: 0, transform: [{ translateY: travel }] },
      animations: {
        opacity: withDelay(ms(duration.swapGap), withTiming(1, cfg)),
        transform: [{ translateY: withDelay(ms(duration.swapGap), withTiming(0, cfg)) }],
      },
    };
  };
}

function makeExit(travel: number) {
  if (WEB) return FadeOut.duration(ms(duration.quick));
  return () => {
    "worklet";
    const cfg = { duration: ms(duration.quick), easing: ease.swap };
    return {
      initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
      animations: { opacity: withTiming(0, cfg), transform: [{ translateY: withTiming(-travel, cfg) }] },
    };
  };
}
