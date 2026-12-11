import { type PropsWithChildren, useEffect, useSyncExternalStore } from "react";
import { AppState, Keyboard, Platform, type StyleProp, TextInput, type ViewStyle } from "react-native";
import { KeyboardController, KeyboardEvents, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { SyloInsets } from "../../../modules/sylo-insets";
import { createLiftKeeper, keyboardReading, LIFT_SETTLE_MS, REAPPLY_MS } from "./keyboard-lift";

/**
 * The chat column: its bottom edge is lifted by exactly the keyboard's height and by nothing else, so the list and the composer in it
 * share one layout and the composer is always the column's last child, docked to the tab bar's top or to the keyboard's (Sylo RS's
 * KeyboardAvoid, which has never floated). The height is keyboard-controller's `height` (the keyboard less the navigation bar, 0 when it is
 * down), one number measured once, frame by frame with the keyboard; `useKeyboardLift` repairs it against the window's keyboard when a frame is lost.
 */
export function KeyboardColumn({ style, children }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  const { height } = useKeyboardLift();
  const lift = useAnimatedStyle(() => ({ paddingBottom: Math.max(-height.get(), 0) }));
  const off = useStylesOff();
  return <Animated.View style={[style, off ? null : lift]}>{children}</Animated.View>;
}

/**
 * The two styles that read the keyboard (the column's lift here, the composer's pad below) are taken off for REAPPLY_MS and put back: Reanimated attaches a style
 * anew with its current values and applies them. Only ever done with the keyboard down and the lift at 0, where the styles off are the styles on (the column's padding
 * is 0; the composer's is its closed pad), so nothing moves.
 */
let stylesOff = false;
let putBack: ReturnType<typeof setTimeout> | undefined;
const offWatchers = new Set<() => void>();
const watchOff = (watcher: () => void) => {
  offWatchers.add(watcher);
  return () => void offWatchers.delete(watcher);
};
const isOff = () => stylesOff;
function setOff(on: boolean) {
  stylesOff = on;
  for (const watcher of offWatchers) watcher();
}
function reapply() {
  if (putBack !== undefined) clearTimeout(putBack);
  setOff(true);
  putBack = setTimeout(() => {
    putBack = undefined;
    setOff(false);
  }, REAPPLY_MS);
}
function useStylesOff() {
  return useSyncExternalStore(watchOff, isOff, isOff);
}

/**
 * The controller's lift, kept honest (./keyboard-lift.ts). The keyboard is the window's, as the system has it at the moment of each check
 * (`SyloInsets.ime()`; the keyboard-controller's latch only on iOS, the web and a binary without it). While the lift is not zero it is checked every half
 * second, and a lift under a window with no keyboard is written to 0; a keyboard event of either library, the app coming forward or the window regaining
 * focus starts a check, and the window coming back also redraws the column from the lift as it is (a dialog over ours can leave it standing at the keyboard's old
 * top with every value reading right: keyboard-lift.ts `redraw`). At rest nothing is scheduled.
 */
const textFieldFocused = () => TextInput.State.currentlyFocusedInput() != null;

export function useKeyboardLift() {
  const lift = useReanimatedKeyboardAnimation();
  const { height, progress } = lift;
  useEffect(() => {
    const keeper = createLiftKeeper({
      read: () => ({ height: height.get(), progress: progress.get() }),
      keyboard: () => keyboardReading(SyloInsets?.ime?.(), KeyboardController, textFieldFocused),
      write: (fix) => {
        height.set(fix.height);
        progress.set(fix.progress);
      },
      reapply,
    });
    const soon = () => keeper.wake(LIFT_SETTLE_MS);
    // a window over ours had the focus: check the lift now, and apply the column's styles again once it has held still (keyboard-lift.ts `redraw`)
    const back = () => {
      keeper.wake();
      keeper.redraw();
    };
    const subs = [
      Keyboard.addListener("keyboardDidHide", soon),
      Keyboard.addListener("keyboardDidShow", soon),
      KeyboardEvents.addListener("keyboardDidHide", soon),
      KeyboardEvents.addListener("keyboardDidShow", soon),
      KeyboardEvents.addListener("keyboardWillHide", soon),
      KeyboardEvents.addListener("keyboardWillShow", soon),
      // Android's alone: the iPhone has no such event, and asking it for one is an error there (a red screen in a development build)
      ...(Platform.OS === "android" ? [AppState.addEventListener("focus", back)] : []),
      AppState.addEventListener("change", (s) => {
        if (s === "active") back();
      }),
    ];
    keeper.wake();
    return () => {
      keeper.stop();
      for (const s of subs) s.remove();
    };
  }, [height, progress]);
  return lift;
}

/** The composer's own bottom padding as the keyboard comes up: `closed` (above the tab bar) to `opened` (a gap above the keyboard), on the UI thread. */
export function useComposerPad(closed: number, opened: number) {
  const { progress } = useReanimatedKeyboardAnimation();
  const pad = useAnimatedStyle(() => ({ paddingBottom: closed + (opened - closed) * Math.min(1, Math.max(0, progress.get())) }), [closed, opened]);
  // off, the closed pad as a plain style: at rest (the only time it is off) it is what the animated one holds
  return useStylesOff() ? { paddingBottom: closed } : pad;
}
