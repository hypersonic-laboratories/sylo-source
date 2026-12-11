/**
 * A press that is a tap, not the start of a swipe. React Native's Pressable decides on release, and a fast swipe over a press target in a
 * scroll view can reach it as a release (the list scrolls and the target still fires), so a target that opens something checks how far the
 * finger travelled: past the touch slop it was a swipe, whatever its duration, and the press is dropped. ./tap-slop.test.ts holds the numbers.
 */
import { useCallback, useRef } from "react";
import type { GestureResponderEvent } from "react-native";

/** pt a finger may travel and still be a tap (Android's touch slop is 8 dp, UIKit's 10 pt). */
export const TAP_SLOP = 10;

export type Point = { x: number; y: number };

/** Whether the finger went from `from` to `to` far enough that it was a swipe, not a tap. */
export function isSwipe(from: Point, to: Point, slop: number = TAP_SLOP): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > slop;
}

const at = (e: GestureResponderEvent): Point => ({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });

/**
 * Props for a press target (spread them on a Pressable or PressableScale) and the `onPress` to give it: `onTap` runs only when the touch
 * stayed within the slop of where it began, from touch-down to release.
 */
export function useTapOnly(onTap: () => void) {
  const down = useRef<Point | null>(null);
  const swiped = useRef(false);
  const onTouchStart = useCallback((e: GestureResponderEvent) => {
    down.current = at(e);
    swiped.current = false;
  }, []);
  const onTouchMove = useCallback((e: GestureResponderEvent) => {
    if (down.current !== null && isSwipe(down.current, at(e))) swiped.current = true;
  }, []);
  const onPress = useCallback(
    (e: GestureResponderEvent) => {
      // a press without a touch-down (an accessibility click) has nothing to measure and is a tap
      const moved = swiped.current || (down.current !== null && isSwipe(down.current, at(e)));
      down.current = null;
      swiped.current = false;
      if (!moved) onTap();
    },
    [onTap],
  );
  return { onTouchStart, onTouchMove, onPress };
}
