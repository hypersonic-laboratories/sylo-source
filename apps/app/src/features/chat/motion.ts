/**
 * Chat motion vocabulary, built from the motion tokens only.
 *
 * Mount-time motion is expressed as Reanimated CSS animations (run once on mount, on the UI thread,
 * immune to a parent's reflow). Inside Legend List cells, layout animations (`entering`/`layout`)
 * proved unreliable — a reflowing cell cut them — so the transcript uses these instead.
 *
 * - appearStyle: `Appear` = 8 pt rise + fade, `fast` 250 on `out`. RM: fade only.
 * - sendStyle: your message from the composer: 16 pt rise, 0.96 → 1 from its corner, `fast` 250. RM: fade only.
 * - tickStyle: a sub-action arriving under its step: 4 pt (`micro`), `quick` 150.
 * - leaveStyle: exits are quick and travel less: 150 ms, 4 pt up (toward the receipt), never delayed.
 * - settleHome: a FLIP hand-off — content that just moved in layout starts where it was and settles
 *   home on the `settle` spring (0.28 s, ζ 1; no overshoot). RM: a 150 ms `out` tween.
 */
import { withSpring, withTiming } from "react-native-reanimated";

import { cssEase, distance, duration, ease, ms, springs } from "@/design";

const RISE = (d: number) => ({ from: { opacity: 0, transform: [{ translateY: d }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } });
const FADE = { from: { opacity: 0 }, to: { opacity: 1 } };
const SINK = { from: { opacity: 1, transform: [{ translateY: 0 }] }, to: { opacity: 0, transform: [{ translateY: -distance.micro }] } };
const FADE_OUT = { from: { opacity: 1 }, to: { opacity: 0 } };

/** `Appear` as a mount-time style. */
export function appearStyle(reduced: boolean, delay = 0, rise: number = distance.base) {
  return {
    animationName: reduced ? FADE : RISE(rise),
    animationDuration: ms(duration.fast),
    animationDelay: ms(delay),
    animationFillMode: "both" as const,
    animationTimingFunction: cssEase.out,
  };
}

const SEND = {
  from: { opacity: 0, transform: [{ translateY: distance.toast }, { scale: 0.96 }] },
  to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
};

/**
 * `Send`: your message coming up from the composer into place, as a sent text does: 16 pt rise and a touch of
 * growth from its own corner, `fast` 250 on `out`. RM: fade only.
 */
export function sendStyle(reduced: boolean) {
  return { ...appearStyle(reduced), animationName: reduced ? FADE : SEND, transformOrigin: "bottom right" };
}

/** A sub-action ticking in under its step. */
export function tickStyle(reduced: boolean) {
  return { ...appearStyle(reduced, 0, distance.micro), animationDuration: ms(duration.quick) };
}

/** Leaving: quick, small travel, never delayed. */
export function leaveStyle(reduced: boolean) {
  return {
    animationName: reduced ? FADE_OUT : SINK,
    animationDuration: ms(duration.quick),
    animationFillMode: "both" as const,
    animationTimingFunction: cssEase.out,
  };
}

/** FLIP release: from wherever it was held, settle home on `settle` (RM: 150 ms `out`, no overshoot). */
export function settleHome(reduced: boolean) {
  "worklet";
  return reduced ? withTiming(0, { duration: ms(duration.quick), easing: ease.out }) : withSpring(0, springs.settle);
}
