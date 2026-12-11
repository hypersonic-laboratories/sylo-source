import { Platform, Pressable, StyleSheet, View } from "react-native";

/**
 * The backdrop: a tap or click on it dismisses, but it is no control.
 *
 * Web: a plain view with `onClick`, never a Pressable (react-native-web's Pressable is a focusable control, which would put it in the Tab order and where focus lands first).
 * Phones: a view's `onClick` is a web prop that React Native never delivers (a probe on an Android emulator saw no call at all), so the touch is a Pressable there, hidden from
 * a screen reader (its menus have their own way out: Close, Back, the escape gesture).
 */
export function Backdrop({ color, onPress, style }: { color: string; onPress?: () => void; style?: object }) {
  const fill = [StyleSheet.absoluteFill, { backgroundColor: color }, style];
  if (Platform.OS === "web") return <View style={fill} {...(onPress ? ({ onClick: onPress } as object) : null)} />;
  if (!onPress) return <View style={fill} />;
  return <Pressable accessible={false} importantForAccessibility="no" onPress={onPress} style={fill} />;
}
