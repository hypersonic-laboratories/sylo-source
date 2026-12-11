import { useEffect, useState } from "react";
import { Appearance, Image, Platform, StyleSheet, View } from "react-native";

import { firstFrame } from "@/core/chat/first-frame";
import { coversChat } from "./splash";

// the launch screen's own picture and colours (app.json's expo-splash-screen), at the size Android draws it (measured on a phone: the cube
// is 0.89 of the 76 pt asked for, the system keeps it in an icon area), so the hand-over from it is the same pixels
const MARK = require("@/assets/images/splash-icon.png");
const MARK_WIDTH = 67.5;
const MARK_HEIGHT = Math.round((MARK_WIDTH * 514) / 456);
const BACKGROUND = { light: "#FFFFFF", dark: "#0B0B0C" } as const;

/**
 * The launch screen, drawn by the app over the chat while its kept messages are being laid out (core/chat/first-frame.ts). It goes in one
 * frame, with no fade: the chat under it is already at its newest message.
 */
export function LaunchCover() {
  const [isHeld, setHeld] = useState(() => Platform.OS !== "web" && coversChat() && firstFrame.state().kind === "holding");
  useEffect(() => firstFrame.onReveal(() => setHeld(false)), []);
  if (!isHeld) return null;
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: Appearance.getColorScheme() === "dark" ? BACKGROUND.dark : BACKGROUND.light }]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Image source={MARK} style={{ width: MARK_WIDTH, height: MARK_HEIGHT }} resizeMode="contain" fadeDuration={0} />
    </View>
  );
}

const styles = StyleSheet.create({ cover: { alignItems: "center", justifyContent: "center" } });
