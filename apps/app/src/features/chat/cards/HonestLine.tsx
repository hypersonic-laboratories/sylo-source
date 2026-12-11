/**
 * The honest line under a card: what you do and what Sylo can't, or how long it waits ("You send it from Messages. Sylo can't send texts or see your
 * messages."; "Sylo waits until 3:41 PM. Unanswered, nothing is done."), small and centred. One row when it fits; when it can't, each sentence takes a
 * row of its own (./note-lines), so no row ends mid-thought. The phone cards (./phone) and the confirm cards (../confirm) share it.
 *
 *            ☝ You send it from Messages.
 *       Sylo can’t send texts or see your messages.
 *
 * - Whether it fits is measured, not guessed: a hidden copy of the whole line at the card's width, against one line of the same type (onTextLayout never
 *   fires on the web, and a line grows with the text size). Until it is measured it takes a row per sentence, as a phone draws it.
 * - Read as one thing: the whole line, once.
 */
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { typeScale, useTheme } from "@/design";
import { Text, useFirstLine } from "@/ui";
import { noteSentences } from "./note-lines";

/** The glyph's size and its room before the words, in points. */
const GLYPH = 12;
const GAP = 6;

export function HonestLine({ glyph, text, tone = "tertiary" }: { glyph?: SymbolViewProps["name"]; text: string; tone?: "tertiary" | "danger" }) {
  const { colors } = useTheme();
  const tint = tone === "danger" ? colors.status.dangerText : colors.text.tertiary;
  const down = useFirstLine(typeScale.caption.lineHeight, GLYPH);
  const [line, setLine] = useState(0);
  const [whole, setWhole] = useState(0);
  // the whole line is one row when its copy is no taller than one line of the same type
  const fits = line > 0 && whole > 0 && whole < line * 1.5;
  const rows = fits ? [text] : noteSentences(text);
  return (
    <View style={styles.note} accessible accessibilityLabel={text}>
      {rows.map((row, i) => (
        <View key={`${i}:${row}`} style={styles.row}>
          {i === 0 && glyph ? <SymbolView name={glyph} size={GLYPH} tintColor={tint} style={{ marginTop: down }} /> : null}
          <Text variant="caption" align="center" lineBreakStrategyIOS="push-out" style={[styles.words, { color: tint }]}>
            {row}
          </Text>
        </View>
      ))}
      <View style={styles.measure} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text variant="caption" onLayout={(e) => setLine(e.nativeEvent.layout.height)}>
          <Trans>A</Trans>
        </Text>
        <View style={styles.row}>
          {glyph ? <View style={styles.glyphRoom} /> : null}
          <Text variant="caption" style={styles.words} onLayout={(e) => setWhole(e.nativeEvent.layout.height)}>
            {text}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { alignSelf: "stretch" },
  row: { flexDirection: "row", justifyContent: "center", alignItems: "flex-start", gap: GAP },
  words: { flexShrink: 1, minWidth: 0 },
  glyphRoom: { width: GLYPH },
  measure: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
});
