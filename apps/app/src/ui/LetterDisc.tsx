/**
 * LetterDisc: a source shown as its first letter on a clay-pastel disc (KyKu SiteDisc).
 * The phone never fetches favicons, so it never contacts the sites Sylo visited (privacy, shown).
 *
 *   <LetterDisc domain="tap.pt" />
 *   <DiscStack domains={['tap.pt', 'aircanada.com', 'skyscanner.net']} ring={colors.bg.sunken} />
 *
 * The fill is seeded from the domain (seeded, not random) over the measured clay palette,
 * so a site keeps its colour everywhere. Ink letter on pastel: >= 7:1 on every fill.
 * Hidden from assistive tech: the row beside it says the site in words.
 */
import { StyleSheet, View } from "react-native";

import type { ViewStyleProp } from "../design/styles";
import { Text } from "./Text";

// clay palette: powder blue, blush, lilac clay, peach, cream, slate, mauve, coral clay
const CLAY = ["#B3CEE3", "#EDC8BD", "#CDB2D0", "#EBAF9B", "#F3E4D5", "#93ADC8", "#BB94A6", "#EC997F"] as const;
const INK = "#111217";

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** "www.aircanada.com" -> "A". */
export function siteLetter(domain: string) {
  const host = domain.replace(/^www\./, "");
  return (host[0] ?? "?").toUpperCase();
}

export function siteFill(domain: string) {
  return CLAY[hash(domain.replace(/^www\./, "")) % CLAY.length];
}

export type LetterDiscProps = {
  domain: string;
  size?: number;
  /** A ring in the colour behind the disc, so stacked discs read as separate coins. */
  ring?: string;
  style?: ViewStyleProp;
};

// 16: the disc scale is 16 / 24 / 32 / 40 (the cards' inline size); callers pass the larger steps
export function LetterDisc({ domain, size = 16, ring, style }: LetterDiscProps) {
  const ringW = ring ? 1.5 : 0;
  return (
    <View
      style={[
        styles.disc,
        {
          width: size + ringW * 2,
          height: size + ringW * 2,
          borderRadius: size,
          backgroundColor: siteFill(domain),
          borderWidth: ringW,
          borderColor: ring ?? "transparent",
        },
        style,
      ]}
      // decorative: the words beside it name the site (a lone "A" read aloud is noise); aria-hidden
      // too, since react-native-web ignores the native props
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <Text
        variant="caption2"
        maxFontSizeMultiplier={1}
        style={{ color: INK, fontSize: Math.round(size * 0.56), lineHeight: Math.round(size * 0.7), fontWeight: "700" }}
      >
        {siteLetter(domain)}
      </Text>
    </View>
  );
}

/** Up to 4 discs overlapping by 6 pt, first on top (KyKu SourcesRow). */
export function DiscStack({ domains, size = 16, ring, style }: { domains: string[]; size?: number; ring: string; style?: ViewStyleProp }) {
  const shown = domains.slice(0, 4);
  return (
    <View style={[styles.stack, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {shown.map((d, i) => (
        <LetterDisc key={d} domain={d} size={size} ring={ring} style={{ marginStart: i === 0 ? 0 : -6, zIndex: shown.length - i }} />
      ))}
    </View>
  );
}

/**
 * SiteChip: a source as its name, "bbc.com", on the same seeded clay as its disc: a lone letter said
 * nothing about where Sylo looked. One line, ending in an ellipsis when it has no room (never wider
 * than `maxWidth`). Decorative for assistive tech, like the disc: the row beside it says the site.
 */
export function SiteChip({ domain, maxWidth = 128, style }: { domain: string; maxWidth?: number; style?: ViewStyleProp }) {
  return (
    <View
      style={[styles.chip, { backgroundColor: siteFill(domain), maxWidth }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <Text variant="caption" maxFontSizeMultiplier={1.3} numberOfLines={1} ellipsizeMode="tail" style={{ color: INK, fontWeight: "500" }}>
        {domain.replace(/^www\./, "")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { height: 20, paddingHorizontal: 8, borderRadius: 10, justifyContent: "center", flexShrink: 0, borderCurve: "continuous" },
  disc: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  stack: { flexDirection: "row", alignItems: "center" },
});
