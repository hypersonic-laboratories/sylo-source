/**
 * The quiet strip over the composer while your Sylo's computer is away (./home-chat.ts `homeStrip`): one line saying how it is, never a
 * gate. The thread above it stays readable and the composer under it keeps working; what is written waits for the computer, and each message
 * says so under it. A disk nearly full there adds its hint; a browser that must sign in again gets the way back in beside its line, as the
 * signed-out strip does (./SignedOut.tsx).
 */
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { Button, Text } from "@/ui";

import type { HomeStrip as Strip } from "./home-chat";

const LAPTOP = { ios: "laptopcomputer", android: "laptop_mac", web: "laptop_mac" } as const;

export function HomeStrip({ strip, onSignIn }: { strip: Strip; onSignIn: () => void }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.strip, { backgroundColor: colors.bg.sunken }, strip.kind === "pair" ? styles.withButton : null]}
      accessibilityRole={strip.kind === "state" ? "summary" : "alert"}
      accessibilityLiveRegion="polite"
    >
      {strip.kind === "pair" ? null : <SymbolView name={LAPTOP} size={16} tintColor={colors.text.secondary} style={styles.glyph} />}
      <View style={styles.words}>
        <Text variant="footnote" color="secondary">
          {strip.line}
        </Text>
        {strip.kind === "disk" ? (
          <Text variant="footnote" color="tertiary">
            {strip.hint}
          </Text>
        ) : null}
      </View>
      {strip.kind === "pair" ? <Button variant="secondary" size="card" block={false} label={strip.action} onPress={onSignIn} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    // as wide as the composer under it: the column it sits in already keeps the gutter
    marginBottom: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
    borderCurve: "continuous",
  },
  // the button's own padding carries the strip's end, as the signed-out strip's does
  withButton: { paddingVertical: 8, paddingRight: 8 },
  glyph: { width: 16, height: 16 },
  words: { flex: 1, gap: 2 },
});
