import type { PropsWithChildren } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";

/**
 * The thread's column on the web. The chat's KeyboardColumn subscribes to AppState's "focus", which react-native-web throws on, and a browser has no on-screen
 * keyboard to lift for: the column is a plain view and the composer pad is its closed one, as the old chat's web transcript does.
 */
export function KeyboardColumn({ style, children }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  return <View style={style}>{children}</View>;
}

export function useComposerPad(closed: number, _opened: number): { paddingBottom: number } {
  return { paddingBottom: closed };
}
