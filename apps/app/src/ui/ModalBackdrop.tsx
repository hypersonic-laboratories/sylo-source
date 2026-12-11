import { BlurView } from "expo-blur";
import { Platform, Pressable, StyleSheet, View } from "react-native";

import { backdropBlur, useReduceTransparency, useTheme } from "@/design";

/**
 * The backdrop of every modal and sheet: the page beneath blurred (`backdropBlur`) and dimmed by the shared scrim (`colors.bg.scrim`), so
 * what is in front stands clear of it. A click on it dismisses; it is no control (never in the Tab order). Reduce Transparency: the dim alone.
 * Android draws the dim alone as well: a modal there is a window of its own with no page in it to blur, so its scrim carries the contrast.
 */
/** The extra dim on Android, over the shared scrim. */
const ANDROID_VEIL = { backgroundColor: "rgba(0,0,0,0.5)" } as const;

export function ModalBackdrop({ onPress, style, flat = false }: { onPress?: () => void; style?: object; flat?: boolean }) {
  const { colors, isDark } = useTheme();
  // `flat`: the dim alone, where the caller blurs the page itself (the celebration blurs the whole app, ../features/stickers/celebrate/CelebrationCover)
  const solid = useReduceTransparency() || flat;
  const fill = [StyleSheet.absoluteFill, { backgroundColor: colors.bg.scrim }, style];
  const click = onPress ? ({ onClick: onPress } as object) : null;
  if (Platform.OS === "web") {
    const filter = solid ? undefined : `blur(${backdropBlur}px) saturate(1.1)`;
    return <View style={[fill, { backdropFilter: filter, WebkitBackdropFilter: filter } as object]} {...click} />;
  }
  return (
    <Pressable accessible={false} onPress={onPress} style={fill}>
      {Platform.OS === "ios" && !solid ? (
        <BlurView pointerEvents="none" intensity={Math.min(100, backdropBlur * 4)} tint={isDark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      ) : null}
      {/* Android: no page to blur in a window of its own, so a second veil carries what the blur does elsewhere */}
      {Platform.OS === "android" ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, ANDROID_VEIL]} /> : null}
    </Pressable>
  );
}
