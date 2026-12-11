import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { duration, ease, ms, type Style, useReducedMotion } from "@/design";
import { type LeavingState, leavingStart, leavingStep } from "./leaving-step";

/** How long the empty chat waits for a list that never says it has come to rest (a long history's first layout takes seconds in a debug build); Remote's wait layer has a number of its own (apps/code/threadWait.ts). */
export const HOLD_MAX = 4000;

/**
 * The empty chat leaving as the first message arrives (items 0 → some). It holds, whole, over a list
 * that's still laying itself out (measured: ~4 blank frames in a dev build when it went at once, and
 * ~3 when it left on a timer), and fades out once the list is painted where it opens (`listShown`), so
 * your message comes in under it. Going back to empty shows it at once.
 *
 * Returns `phase`: `holding` (on top, still), `fading` (its exit, 150 ms) or `none` (gone); and `washed`: whether the empty state's wash holds with it (./leaving-step.ts).
 */
export function useEmptyLeaving(hasItems: boolean, listShown: boolean, emptyDefined: boolean) {
  const [state, setState] = useState<LeavingState>(() => leavingStart(hasItems, emptyDefined));
  const next = leavingStep(state, hasItems, listShown, emptyDefined);
  if (next !== state) setState(next);
  const phase = next.phase;
  useEffect(() => {
    if (phase === "none") return;
    const t = setTimeout(
      () => setState((s) => (s.phase !== phase ? s : { ...s, phase: phase === "holding" ? "fading" : "none" })),
      phase === "holding" ? HOLD_MAX : duration.quick + 50,
    );
    return () => clearTimeout(t);
  }, [phase]);
  return { phase, washed: next.washed };
}

/**
 * Tells `onDrawn` once per list (`listKey`) when its rows are on screen with nothing laid over them (`drawn`). It runs in a layout effect: whatever the caller
 * does in answer (RemoteThread shows its header and composer) is rendered before the browser paints, in the same frame as the rows.
 */
export function useDrawn(drawn: boolean, listKey: string | undefined, onDrawn: (() => void) | undefined) {
  const told = useRef<{ readonly key: string | undefined } | null>(null);
  useLayoutEffect(() => {
    if (!drawn || (told.current !== null && told.current.key === listKey)) return;
    told.current = { key: listKey };
    onDrawn?.();
  }, [drawn, listKey, onDrawn]);
}

/**
 * A layer that leaves when `fading` turns on: out in 150 ms (`out`), 4 pt up; Reduce Motion: the fade
 * alone. A shared value, not a CSS animation: one added to a view already on screen didn't run on iOS.
 * Once it is out it is taken out of the layout too (`display: none`, a beat before its owner unmounts it): a skeleton inside plays its own
 * exit when it unmounts, drawn a second time over the rows by Reanimated's web exit (a clone put in the nearest positioned parent) unless it has no layout to be put in.
 */
export function ExitLayer({ fading, style, pointerEvents, children }: { fading: boolean; style: Style; pointerEvents?: "none" | "auto"; children: ReactNode }) {
  const reduced = useReducedMotion();
  const k = useSharedValue(1);
  const [out, setOut] = useState(false);
  useEffect(() => {
    // back to showing: whole again and in the layout (rows gone to none inside the exit leave the empty state to come back)
    if (!fading) {
      k.set(1);
      setOut(false);
      return;
    }
    k.set(withTiming(0, { duration: ms(duration.quick), easing: ease.out }));
    const t = setTimeout(() => setOut(true), ms(duration.quick) + OUT_AFTER_MS);
    return () => clearTimeout(t);
  }, [fading, k]);
  const exit = useAnimatedStyle(() => ({ opacity: k.get(), transform: [{ translateY: reduced ? 0 : -4 * (1 - k.get()) }] }));
  return (
    <Animated.View pointerEvents={pointerEvents} style={[style, exit, out ? styles.out : null]}>
      {children}
    </Animated.View>
  );
}

/** How long after its fade a layer is taken out of the layout: before its owner unmounts it (`duration.quick` + 50). */
const OUT_AFTER_MS = 20;
const styles = StyleSheet.create({ out: { display: "none" } });
