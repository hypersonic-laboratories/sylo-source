/**
 * The keyboard's part of the call screen's room, on iOS and Android. The screen's column ends where the keyboard begins: the chat's own lift
 * (../chat/KeyboardColumn.tsx, measured frame by frame on the UI thread and repaired from React Native's own keyboard events) is its bottom padding,
 * and the dock under it keeps a small gap above the keyboard, or the safe area and a margin when none is up (stage.ts bottomPad). The room the screen
 * then fits itself to is that column's own measured height (CallScreen.tsx), so the keyboard, the safe areas and the text size all arrive in one number.
 *
 * Expo 57 draws every Android window edge to edge and never resizes it for the keyboard, so there is one path for Android 14 and 15.
 * The web has its own source (./keyboard-room.web.ts).
 */
import type { ComponentProps } from "react";
import type Animated from "react-native-reanimated";
import { useAnimatedStyle } from "react-native-reanimated";
import { useComposerPad, useKeyboardLift } from "../chat/KeyboardColumn";

/** A style for the screen's animated views: the column's and the dock's change with the keyboard. */
export type RoomStyle = ComponentProps<typeof Animated.View>["style"];

export type KeyboardRoom = {
  /** The column's style: its bottom padding is the keyboard's lift. */
  readonly column: RoomStyle;
  /** The dock's own bottom padding: the safe area and a margin, a small gap above the keyboard while it is up. */
  readonly dock: RoomStyle;
  /** A keyboard of this height drawn as a neutral block (the web's dev `kb` parameter only), else 0. */
  readonly simulated: number;
};

export function useKeyboardRoom(insets: { readonly bottom: number }, _simulated = 0): KeyboardRoom {
  const { height } = useKeyboardLift();
  const column = useAnimatedStyle(() => ({ paddingBottom: Math.max(-height.get(), 0) }));
  const dock = useComposerPad(insets.bottom + 12, 8);
  return { column, dock, simulated: 0 };
}
