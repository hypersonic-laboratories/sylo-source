/**
 * The 40 pt tile at a row's start (the disc scale's 40 beside two lines; rows inset their hairlines
 * to PLATE_INSET). Every Settings row's icon is a GlyphPlate (parts.tsx draws it), top cards and lower rows alike.
 * Decorative: the row says what it is.
 *
 *   <LetterPlate letter="W" ink="#0B7A55" />          // another company's app: its letter in its ink on white
 *   <GlyphPlate icon={{ ios: 'laptopcomputer', … }} /> // our own thing (a device, texts and calls)
 *
 * A third party's plate is white in both themes with its own hairline rim (as the email
 * ProviderPlate and the chat cards' brands: type, never a logo image).
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { radius, typeScale, useTheme } from "@/design";
import { Text } from "@/ui";

const SIZE = 40;
const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

export function LetterPlate({ letter, ink }: { letter: string; ink: string }) {
  return (
    <View style={[styles.plate, styles.white]} {...HIDDEN}>
      <Text variant="headline" maxFontSizeMultiplier={1} style={[styles.letter, { color: ink }]}>
        {letter}
      </Text>
    </View>
  );
}

/** The one tile for a row's icon (Settings' every list): `tint` for a command that ends something (red). */
export function GlyphPlate({ icon, tint }: { icon: SymbolViewProps["name"]; tint?: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.plate, { backgroundColor: colors.bg.sunken }]} {...HIDDEN}>
      <SymbolView name={icon} size={20} weight="regular" tintColor={tint ?? colors.text.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { width: SIZE, height: SIZE, borderRadius: radius.tile, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  // a white tile in both themes, its own rim so it holds its edge on a white card
  white: { backgroundColor: "#FFFFFF", boxShadow: "inset 0 0 0 1px rgba(0,0,0,.12)" },
  letter: { fontSize: typeScale["title.2"].fontSize, lineHeight: 25, fontWeight: "700" },
});
