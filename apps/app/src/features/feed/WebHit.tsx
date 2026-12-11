/**
 * The web's hit slop: react-native-web ignores a Pressable's `hitSlop`, so a small control there is as small as it looks. Put this inside
 * the control to make it reach `top`, `bottom`, `left` and `right` points past its box (a 44 pt target for a 13 pt time); it takes no room
 * and draws nothing. The phones have the real hitSlop, so it renders nothing there.
 */
import { Platform, StyleSheet, View } from "react-native";

type Slop = { top: number; bottom: number; left: number; right: number };

export function WebHit({ slop }: { slop: Slop }) {
  if (Platform.OS !== "web") return null;
  return <View style={[styles.slop, { top: -slop.top, bottom: -slop.bottom, left: -slop.left, right: -slop.right }]} />;
}

const styles = StyleSheet.create({ slop: { position: "absolute" } });
