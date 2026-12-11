/**
 * The provider tiles of Settings › Model: the app's own AssistantLogo for the three it already draws (Claude, OpenAI's knot, Gemini), and the same tile
 * recipe for the rest (Grok: xAI's mark, white on black; OpenRouter: its mark, white on its indigo; Sylo: the app icon). Paths are bundled, never
 * fetched (AssistantLogo's rule). The Local model: the same tile with a computer in place of a mark (graphite, white glyph). Decorative: the name is
 * beside it.
 */
import { Image } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { useTheme } from "@/design";
import { AssistantLogo } from "@/features/mepedia/AssistantLogo";

import type { ConnectionId } from "./model-connections";

const XAI =
  "M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z";
const OPENROUTER =
  "M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z";

const COMPUTER: SymbolViewProps["name"] = { ios: "desktopcomputer", android: "computer", web: "computer" };

/** The Local model's tile: a computer on graphite. `dim`: not set up yet (the phone's row). */
export function LocalLogo({ size = 48, dim = false }: { size?: number; dim?: boolean }) {
  const { isDark } = useTheme();
  return (
    <View
      accessible={false}
      style={[
        styles.tile,
        { width: size, height: size, borderRadius: Math.round(size * 0.27), backgroundColor: isDark ? "#2C2C30" : "#1D1D1F", opacity: dim ? 0.45 : 1 },
      ]}
    >
      <SymbolView name={COMPUTER} size={Math.round(size * 0.52)} tintColor="#FFFFFF" />
    </View>
  );
}

export function ProviderLogo({ id, size = 48 }: { id: ConnectionId; size?: number }) {
  const { colors, isDark } = useTheme();
  const corner = Math.round(size * 0.27);
  if (id === "anthropic") {
    return <AssistantLogo from="Claude" size={size} />;
  }
  if (id === "openai" || id === "chatgpt") {
    return <AssistantLogo from="ChatGPT" size={size} />;
  }
  if (id === "google") {
    return <AssistantLogo from="Gemini" size={size} />;
  }
  if (id === "local") {
    return <LocalLogo size={size} />;
  }
  if (id === "sylo") {
    return (
      <View style={[styles.tile, { width: size, height: size, borderRadius: corner }]} accessible={false}>
        <Image source={require("@/assets/images/icon.png")} style={{ width: size, height: size }} contentFit="cover" transition={0} />
      </View>
    );
  }
  const grok = id === "xai";
  const mark = Math.round(size * (grok ? 0.5 : 0.58));
  return (
    <View
      accessible={false}
      style={[
        styles.tile,
        { width: size, height: size, borderRadius: corner, backgroundColor: grok ? "#000000" : "#6566F1" },
        grok && isDark && { boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` },
      ]}
    >
      <Svg width={mark} height={mark} viewBox="0 0 24 24">
        <Path d={grok ? XAI : OPENROUTER} fill="#FFFFFF" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous", overflow: "hidden" },
});
