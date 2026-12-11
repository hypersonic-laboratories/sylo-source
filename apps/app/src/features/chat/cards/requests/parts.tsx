/**
 * What the request cards share (a code, a sign-in, which card pays, its security code, a file), so
 * the asks read as one family inside the chat's card language (../parts: CardHead, Actions, Note).
 *
 *   const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);   // Appear once; one beam moves
 *   <SiteLine site={site} text="To your phone ending 42 · works until 6:52 PM" />
 *   <BrandPlate brand="Visa" />  ·  cardName(card) → "Visa ···· 4242"
 *   <Tray><Tile>…</Tile>…</Tray>                                        // a saved login, a chosen file
 *
 * - The beam: every ask waits with the needs-you comet; only the light arbiter's owner (the newest
 *   open ask in the newest reply on screen) moves it, the rest hold still at rest strength.
 * - `SiteLine` is CardHead's own "where" row with words of our choosing: when the title already
 *   names the site ("torontohydro.com sent you a code"), "on torontohydro.com" under it would say it
 *   twice, so the disc carries the site and the line carries the facts. A line that wraps keeps its
 *   disc on its first line.
 * - The brand plate is a card's wordmark set in type on a white plate (no logo images), the third-
 *   party plate: white in both themes, with its own hairline rim.
 * - A tile in a tray (the key of a saved login, a document) is raised in both themes: white on the
 *   light tray, a step up (`bg.muted`) on the dark one, where the surface colour would read as a hole
 *   (dark mode gets its own numbers).
 */
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";

import { concentric, radius, typeScale, useTheme, type ViewStyleProp } from "@/design";
import type { VaultCard } from "@/mock/cards/types";
import type { SiteRef } from "@/mock/events";
import { LetterDisc, Text } from "@/ui";

import { useOwnsLight } from "../../light";
import { CARD_PAD, unbroken, useFirstLine } from "../parts";
import { FRESH_CARD } from "../props";

/** A card waiting on you: it Appears if it just arrived, and its beam moves only for the light's owner. */
export function useAsk(turnId: string, cardId: string, at: number, answered: boolean) {
  // why an initializer: the one place a render may read the clock (seeded and scrolled-back cards sit still)
  const [fresh] = useState(() => !answered && Date.now() - at < FRESH_CARD);
  const owns = useOwnsLight("approval", turnId, cardId);
  return { fresh, beam: { active: !answered, moving: owns && !answered } };
}

/** CardHead's "where" row, with its own words: the site's disc, then the facts ("To your phone ending 42 · …"). */
export function SiteLine({ site, text }: { site?: SiteRef; text: string }) {
  const disc = useFirstLine(typeScale.footnote.lineHeight, 16);
  return (
    <View style={styles.where}>
      {site ? <LetterDisc domain={site.domain} size={16} style={{ marginTop: disc }} /> : null}
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.flex}>
        {unbroken(text, true)}
      </Text>
    </View>
  );
}

/** "Visa ···· 4242": a Vault card as anyone but you sees it (masked digits are four middle dots). */
export function cardName(card: Pick<VaultCard, "brand" | "last4">) {
  return `${card.brand} ···· ${card.last4}`;
}

// a card's own ink on its white plate (a physical object, the same in both themes, like LetterDisc's clay)
const WORDMARK: Record<VaultCard["brand"], { text: string; color: string; size: number; weight?: "700" | "800"; italic?: boolean; spacing?: number }> = {
  Visa: { text: "VISA", color: "#1A1F71", size: 11, italic: true, spacing: 0.3 },
  // the long one: lighter and smaller, so all ten letters sit inside the plate's 36 pt
  Mastercard: { text: "mastercard", color: "#231F20", size: 5.2, weight: "700" },
  Amex: { text: "AMEX", color: "#016FD0", size: 9.5, spacing: 0.3 },
};
const PLATE_RIM = "inset 0 0 0 1px rgba(0,0,0,.12)";
const PLATE_FILL = "#FFFFFF";
/**
 * The wordmark is set at twice its size in a box twice the plate's width, then drawn at half: a
 * long mark ("mastercard") fits without an ellipsis in every renderer (web has no
 * adjustsFontSizeToFit, and Chrome won't set type under 6 px), and stays crisp.
 */
const MARK_SCALE = 2;

/** The card's wordmark, set in type on a white 36×24 plate. Decorative: the row says the brand in words. */
export function BrandPlate({ brand }: { brand: VaultCard["brand"] }) {
  const mark = WORDMARK[brand];
  return (
    <View style={styles.plate} accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.markBox}>
        <Text
          variant="caption2"
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          style={{
            color: mark.color,
            fontSize: mark.size * MARK_SCALE,
            lineHeight: (mark.size + 2) * MARK_SCALE,
            fontWeight: mark.weight ?? "800",
            fontStyle: mark.italic ? "italic" : "normal",
            letterSpacing: (mark.spacing ?? 0) * MARK_SCALE,
          }}
        >
          {mark.text}
        </Text>
      </View>
    </View>
  );
}

/** A sunken tray inside the panel (a saved login, a chosen file), concentric with the panel. */
export function Tray({ children, accessibilityLabel }: { children: ReactNode; accessibilityLabel?: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tray, { backgroundColor: colors.bg.sunken }]} accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel}>
      {children}
    </View>
  );
}

/** A tile raised out of a tray (the key of a saved login, a document): see the file's note on its fill. */
export function Tile({ children, style }: { children: ReactNode; style?: ViewStyleProp }) {
  const { colors, isDark } = useTheme();
  return <View style={[styles.tile, { backgroundColor: isDark ? colors.bg.muted : colors.bg.surface }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  // the disc rides the first line of a line that wraps (useFirstLine)
  where: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  plate: {
    width: 36,
    height: 24,
    overflow: "hidden",
    borderRadius: 5,
    borderCurve: "continuous",
    backgroundColor: PLATE_FILL,
    boxShadow: PLATE_RIM,
    alignItems: "center",
    justifyContent: "center",
  },
  // twice the plate, drawn at half (see MARK_SCALE), centred on it
  markBox: { width: 36 * MARK_SCALE, alignItems: "center", transform: [{ scale: 1 / MARK_SCALE }] },
  // concentric with the panel it sits in (28 − 20), like the card's Detail
  tray: {
    borderRadius: concentric(radius.panel, CARD_PAD),
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  tile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
});
