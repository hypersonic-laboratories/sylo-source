/**
 * A list item's marker ("1.", "36.", "•"): its own Text beside the item's words, laid out by ./list-marker (no width of its own, its text padded to two
 * digits with figure spaces, never shrunk), so a marker of any width stays on one line and the words start at one edge. The padding is a nested,
 * non-selectable span (user-select none on the web and the desktop), so a drag across a list copies "1." and not a figure space before it.
 */
import { Text as PadText } from "react-native";
import { type TypeToken, typeScale } from "../design/typography";
import { Text } from "../ui/Text";
import { useFontScale } from "../ui/useFontScale";
import { markerParts, markerStyle } from "./list-marker";

/** The type size RN draws a text at: the token's size times the person's text scale, held where the token caps it. */
export function fontPxOf(variant: TypeToken, fontScale: number): number {
  const { fontSize, maxFontSizeMultiplier: cap } = typeScale[variant];
  return fontSize * (cap ? Math.min(fontScale, cap) : fontScale);
}

export function ListMarker({ marker, ordered, variant }: { readonly marker: string; readonly ordered: boolean; readonly variant: TypeToken }) {
  const fontScale = useFontScale();
  const { pad, marker: shown } = markerParts(marker, ordered);
  return (
    <Text
      variant={variant}
      color={ordered ? "secondary" : "tertiary"}
      style={[markerStyle(ordered, fontPxOf(variant, fontScale)), ordered ? { fontVariant: ["tabular-nums"] } : null]}
      accessible={false}
    >
      {pad === "" ? null : <PadText selectable={false}>{pad}</PadText>}
      {shown}
    </Text>
  );
}
