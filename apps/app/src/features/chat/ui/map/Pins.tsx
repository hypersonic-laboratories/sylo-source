/**
 * The map's two marks, drawn by the card so the three surfaces (iOS, Android, web) look alike: a lettered pin, coral and larger when it is the spot on the card, and the anchor's ringed
 * dot. A pin is one 40 by 46 box whose foot is the point it marks (its bottom middle), so a surface that anchors a marker by its bottom, or lays it over a canvas by a translate, puts
 * it right. A pin can be tapped, which selects its spot.
 */
import { Pressable, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Text } from "@/ui";

export const CORAL = "#E5603E";
export const CORAL_DARK = "#FF8A63";
export const PIN_WIDTH = 40;
export const PIN_HEIGHT = 46;
export const ANCHOR_SIZE = 18;

export function Pin({ letter, selected, label, onPress }: { letter: string; selected: boolean; label: string; onPress?: () => void }) {
  const { colors, scheme } = useTheme();
  const accent = scheme === "dark" ? CORAL_DARK : CORAL;
  const d = selected ? 36 : 26;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      hitSlop={{ top: 8, bottom: 2, left: 8, right: 8 }}
      style={[styles.box, { zIndex: selected ? 10 : 2 }]}
    >
      <View
        style={[
          styles.disc,
          {
            width: d,
            height: d,
            borderRadius: d / 2,
            backgroundColor: selected ? accent : colors.bg.surface,
            borderWidth: selected ? 3 : 1.5,
            borderColor: selected ? "#fff" : scheme === "dark" ? "rgba(255,255,255,.55)" : "rgba(17,18,23,.35)",
          },
        ]}
      >
        <Text variant={selected ? "headline" : "caption.strong"} style={{ color: selected ? "#fff" : colors.text.primary, fontWeight: "700" }}>
          {letter}
        </Text>
      </View>
      <View style={[styles.foot, { backgroundColor: selected ? accent : "transparent" }]} />
    </Pressable>
  );
}

/** Where the spots are near: a ringed dot, never a letter. */
export function AnchorDot({ name }: { name: string }) {
  const { colors } = useTheme();
  return (
    <View accessible accessibilityLabel={name} style={styles.anchorHalo} pointerEvents="none">
      <View style={[styles.anchorDot, { backgroundColor: colors.accent.solid }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: PIN_WIDTH, height: PIN_HEIGHT, alignItems: "center", justifyContent: "flex-end" },
  disc: { alignItems: "center", justifyContent: "center", boxShadow: "0 2px 6px rgba(0,0,0,.35)", marginBottom: 4 },
  foot: { position: "absolute", bottom: 1, width: 8, height: 8, transform: [{ rotate: "45deg" }], zIndex: -1 },
  anchorHalo: {
    width: ANCHOR_SIZE,
    height: ANCHOR_SIZE,
    borderRadius: ANCHOR_SIZE / 2,
    backgroundColor: "rgba(47,126,192,.25)",
    alignItems: "center",
    justifyContent: "center",
  },
  anchorDot: { width: 11, height: 11, borderRadius: 6, borderWidth: 2, borderColor: "#fff" },
});
