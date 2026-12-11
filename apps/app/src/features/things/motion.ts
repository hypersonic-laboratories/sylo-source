/**
 * Things motion, from the motion tokens only. The list is a tab (100+/day): nothing animates when it
 * mounts or when you switch to it. Motion is spent on one occasional event, the one you cause:
 * a thing changing group (Stop watching, Mark done, Undo).
 *
 * One beat in three parts (old content leaves, the shell settles, new content arrives):
 * - thingExit:  it leaves its old place first, quickly, travelling less: 150 ms, 4 pt up, never delayed.
 * - thingReflow: 80 ms later (`micro`, the exit is mostly gone) everything between settles into the
 *   gap on `settle` (0.28 s, ζ 1, no overshoot), so a leaving row never ghosts over the row sliding up.
 * - thingEnter: 250 ms in (`fast`, once the gap has mostly opened) it arrives in its new group:
 *   `Appear` (8 pt rise + fade, `fast` 250 on `out`). The whole move reads in ~0.5 s (occasional tier).
 *   Purpose: spatial consistency (you see where it went). Reduce Motion: the calm twin is fades and a
 *   cut, in the same order (no travel, each fade ≤ 200 ms): the old row fades
 *   in `quick`, then the rows change place at once (`thingSettle`: no travel, and never a row moving
 *   under one still fading), then the new row fades in `quick`. Nothing overlaps.
 * - swapIn / swapOut: a line swapped in place (a pod line, a thing's state): the old one
 *   rises 4 and fades, the new one rises from 4 after `swapGap`, both `quick` on `swap`; fades only
 *   under Reduce Motion.
 *
 * Every animation takes `reduced` itself and says ReduceMotion.Never, as the root's ReducedMotionConfig
 * does for the whole app: the calm twin is chosen here, never by Reanimated's own system check.
 * Builders are module-level worklets (layout animation builders at module scope). A view
 * that carries one of these never also sets `opacity` itself (README gotcha 4).
 *
 * The web runs only Reanimated's built-in layout animations (a worklet warns "Couldn't load
 * entering/exiting animation" and the row just appears), so there each beat is its built-in fade at
 * the same time and delay, without the few points of travel.
 */
import { useMemo } from "react";
import { Platform } from "react-native";
import { FadeIn, FadeOut, LinearTransition, ReduceMotion, withDelay, withTiming } from "react-native-reanimated";

import { distance, duration, ease, ms, springs, useReducedMotion, useScreenFocused } from "@/design";

const WEB = Platform.OS === "web";
const webIn = (time: number, wait: number) => FadeIn.duration(time).delay(wait).reduceMotion(ReduceMotion.Never);
const webOut = (time: number) => FadeOut.duration(time).reduceMotion(ReduceMotion.Never);

function thingEnter(reduced: boolean) {
  // durations are read here, on the JS thread, so the dev MOTION_SCALE reaches them (the UI thread holds a copy)
  const time = ms(reduced ? duration.quick : duration.fast);
  // why `fast` 250: by then the `settle` reflow has opened ~3/4 of the gap, so the arriving row never
  // fades in over a row still sliding (under Reduce Motion: once the rows have changed place)
  const wait = ms(reduced ? duration.quick : duration.fast);
  const rise = reduced ? 0 : distance.base;
  if (WEB) return webIn(time, wait);
  return () => {
    "worklet";
    const cfg = { duration: time, easing: ease.out, reduceMotion: ReduceMotion.Never };
    return {
      initialValues: { opacity: 0, transform: [{ translateY: rise }] },
      animations: {
        opacity: withDelay(wait, withTiming(1, cfg), ReduceMotion.Never),
        transform: [{ translateY: withDelay(wait, withTiming(0, cfg), ReduceMotion.Never) }],
      },
    };
  };
}

function thingExit(reduced: boolean) {
  // why 150 / 4 pt: exits are ~60% of the enter and travel less
  const time = ms(duration.quick);
  const lift = reduced ? 0 : -distance.micro;
  if (WEB) return webOut(time);
  return () => {
    "worklet";
    const cfg = { duration: time, easing: ease.out, reduceMotion: ReduceMotion.Never };
    return {
      initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
      animations: { opacity: withTiming(0, cfg), transform: [{ translateY: withTiming(lift, cfg) }] },
    };
  };
}

/**
 * The rows settling into a gap (or opening one): `thingReflow` on `settle`, or under Reduce Motion a
 * change of place at once, after the exit's fade (no travel, and no row sliding under a fading one).
 */
function thingSettle(reduced: boolean) {
  return reduced ? CALM_SETTLE : thingReflow;
}

// why `micro` 80: the exit's fade (`out`) is down to ~12% by then; waiting out its whole 150 ms left an
// empty gap hanging for six frames before the rows changed place
//
// why no animation at all on Android: a 1 ms layout animation ends there before its first frame and never
// commits the final frame, so the rows after a section that opens (Mepedia's What I know) stayed put and drew under it
// (measured: 1, 16 and 32 ms stick, 120 ms lands). With no layout animation the final layout just commits; the cost is that
// a row that leaves fades while the rows below take its place at once, not 80 ms later
const CALM_SETTLE = Platform.OS === "android" ? undefined : LinearTransition.delay(duration.micro).duration(1).reduceMotion(ReduceMotion.Never);

/** The gap closes on `settle`, a beat after the exit (callers under Reduce Motion: `thingSettle`). */
const thingReflow = LinearTransition.delay(duration.micro)
  .springify()
  .stiffness(springs.settle.stiffness)
  .damping(springs.settle.damping)
  .mass(1)
  .reduceMotion(ReduceMotion.Never);

/** The incoming line of an in-place swap: from 4 below after the swap gap; a fade only under Reduce Motion. */
function swapIn(reduced: boolean) {
  const time = ms(duration.quick);
  const gap = ms(duration.swapGap);
  const rise = reduced ? 0 : distance.micro;
  if (WEB) return webIn(time, gap);
  return () => {
    "worklet";
    const cfg = { duration: time, easing: ease.swap, reduceMotion: ReduceMotion.Never };
    return {
      initialValues: { opacity: 0, transform: [{ translateY: rise }] },
      animations: {
        opacity: withDelay(gap, withTiming(1, cfg), ReduceMotion.Never),
        transform: [{ translateY: withDelay(gap, withTiming(0, cfg), ReduceMotion.Never) }],
      },
    };
  };
}

/** The outgoing line of an in-place swap: up 4 and out in `quick`; a fade only under Reduce Motion. */
function swapOut(reduced: boolean) {
  const time = ms(duration.quick);
  const lift = reduced ? 0 : -distance.micro;
  if (WEB) return webOut(time);
  return () => {
    "worklet";
    const cfg = { duration: time, easing: ease.swap, reduceMotion: ReduceMotion.Never };
    return {
      initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
      animations: { opacity: withTiming(0, cfg), transform: [{ translateY: withTiming(lift, cfg) }] },
    };
  };
}

/**
 * The beats a screen plays, only while its screen is in front: the one way to get an `entering`, `exiting` or `layout` animation for a list, a section or a
 * line swapped in place (the builders above are not exported, so a screen cannot play one of its own).
 *
 * A tab is mounted before it is seen and stays mounted behind the one in front, and a change that reaches it there (a routine made in Chat while Tasks is
 * behind it, a page saved in Chat while Library is) must just commit. A layout animation started on a hidden screen is cut off before its last frame on
 * Android, and the rows stayed where it left them (a new row drawn over the first one, an empty gap under the list) until the app was started again.
 * Nothing is animated for a change that nobody is looking at (every field is `undefined`, which Reanimated reads as no animation); the next look finds the
 * list as it is. `reduced` is Reduce Motion, for what the screen does besides.
 *
 * The beats are made again only when one of those changes: each is a new worklet, and a new `entering`, `exiting` or `layout` on a view sends its
 * config to the UI thread again, so a list that drew its rows again (the clock, a thumb) sent every row's beats with them. A screen reads this once
 * and hands it down where it can (./ThingsGroups.tsx), so its rows hold no focus listener each.
 */
export function useListMotion() {
  const reduced = useReducedMotion();
  const seen = useScreenFocused();
  // dev: a new MOTION_SCALE (`?slow=`) makes them again on the next draw, as it did when they were made on every draw
  const pace = ms(1);
  return useMemo(() => listMotion(reduced, seen), [reduced, seen, pace]);
}

export type ListMotion = ReturnType<typeof useListMotion>;

function listMotion(reduced: boolean, seen: boolean) {
  return {
    reduced,
    settle: seen ? thingSettle(reduced) : undefined,
    enter: seen ? thingEnter(reduced) : undefined,
    exit: seen ? thingExit(reduced) : undefined,
    swapIn: seen ? swapIn(reduced) : undefined,
    swapOut: seen ? swapOut(reduced) : undefined,
  };
}
