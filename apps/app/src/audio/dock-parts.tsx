/** The small drawn parts of the global player: a cover until a real one is drawn, and a round control with the word a screen reader says. */
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView, type SymbolViewProps } from "expo-symbols";

import { radius, useTheme } from "@/design";
import { PressableScale } from "@/ui";

export const sym = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** A soft colour from the title, so a list of items reads as items and not as a column of the same square. */
export function Cover({ title, size = 40 }: { title: string; size?: number }) {
  const { isDark } = useTheme();
  let hash = 0;
  for (const ch of title) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  }
  const [a, b] = isDark ? [`hsl(${hash}, 32%, 30%)`, `hsl(${(hash + 40) % 360}, 36%, 20%)`] : [`hsl(${hash}, 55%, 78%)`, `hsl(${(hash + 40) % 360}, 60%, 68%)`];
  return (
    <LinearGradient
      colors={[a, b]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: radius.tile, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView name={sym("music.note", "music_note")} size={Math.round(size * 0.4)} tintColor={isDark ? "rgba(255,255,255,.6)" : "rgba(255,255,255,.92)"} />
    </LinearGradient>
  );
}

/** A round 44-point control on the dock's own ground. */
export function DockControl({
  symbol,
  fallback,
  label,
  onPress,
  size = 44,
  glyph = 22,
  tone = "primary",
  testID,
}: {
  symbol: string;
  fallback: string;
  label: string;
  onPress: () => void;
  size?: number;
  glyph?: number;
  tone?: "primary" | "secondary";
  testID?: string;
}) {
  const { colors } = useTheme();
  const tint = tone === "secondary" ? colors.text.secondary : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      haptic="select"
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      style={{ width: size, height: size, borderRadius: radius.full, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView name={sym(symbol, fallback)} size={glyph} tintColor={tint} />
    </PressableScale>
  );
}
