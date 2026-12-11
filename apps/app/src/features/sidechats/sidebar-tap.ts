/**
 * What a ☰ that opens the sidebar does on a touch: the tap is a gesture, which runs on the UI thread, so the drawer starts moving in the frame the finger
 * lifts whatever JS is doing (a reply being drawn kept the press waiting behind the render). The drawer registers its worklet (./drawer-motion.ts); with
 * none (the web's panel, a drawer not on screen) the tap hands `toggle` to JS. The press is the accessibility click (TalkBack's double-tap), which has no
 * touch of its own, and every touch the gesture let go: a press held past a tap's half second, or a tap cut off mid-way, is still a press of ☰. Only a
 * touch the gesture took is left to it (it already moved the drawer).
 *
 *   const sidebar = useSidebarTap(toggle);
 *   <GestureDetector gesture={sidebar.tap}><Pressable onPressIn={sidebar.pressIn} onPress={sidebar.press} onPressOut={sidebar.pressOut} … /></GestureDetector>
 */
import { useRef } from "react";
import { useTapGesture } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useDrawerToggle } from "./drawer-motion";

/**
 * Whether a press of ☰ moves the drawer: not when its touch was the tap gesture's (that moved it in the frame the finger lifted); yes for a touch the
 * gesture let go, and for a screen reader's click. Staging build 11 on an iPhone ignored every touch, taken or not: a slow tap did nothing.
 */
export function pressActs(touched: boolean, gestureTook: boolean): boolean {
  return !(touched && gestureTook);
}

/** The press's reach past the button's edge (ui/PressableScale.tsx `hitSlop`): the gesture reaches as far, so every touch the press can get begins it. */
export const TAP_SLOP = 8;

export function useSidebarTap(toggle: () => void, onClick?: () => void) {
  const ui = useDrawerToggle((s) => s.toggle);
  const touched = useRef(false);
  // whether the gesture took the touch now under way: cleared when a touch begins and set when the gesture takes it, both on the UI thread before
  // the press is heard, and read back in JS synchronously. Only the gesture writes it: a write from JS lands on the UI thread whenever it gets
  // there, and could clear the mark of a touch the gesture took meanwhile
  const took = useSharedValue(false);
  const tap = useTapGesture({
    maxDistance: 20,
    // a touch in the press's reach outside the circle begins the gesture too, so it never finds an earlier touch's mark (Android starts a gesture
    // only inside its view's bounds)
    hitSlop: TAP_SLOP,
    onBegin: () => {
      "worklet";
      took.set(false);
    },
    onActivate: () => {
      "worklet";
      took.set(true);
      if (ui) ui();
      else scheduleOnRN(toggle);
    },
  });
  return {
    tap,
    pressIn: () => {
      touched.current = true;
    },
    press: () => {
      const wasTouch = touched.current;
      touched.current = false;
      if (!pressActs(wasTouch, took.get())) return;
      if (!wasTouch) onClick?.();
      toggle();
    },
    pressOut: () => {
      setTimeout(() => {
        touched.current = false;
      }, 0);
    },
  };
}
