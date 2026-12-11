/**
 * One source as a row, the same wherever a source is listed (the tab's Recent sources, the Sources list and a page's Sources): its emoji on a disc,
 * the person's own words where it is a message (a line or two, cut with an ellipsis), what it is called, and under it what kind it is, when, and how
 * many facts rest on it, with the chevron at the end. A row that opens nothing (a deleted source) draws no chevron and is no button. A page's numbered
 * reference carries its footnote number before the disc.
 *
 *   (💬)  I'm allergic to penicillin, and my sister Ana…       ›
 *         Main chat
 *         Message · Today, 1:17 PM · 2 facts
 *
 *   (📄)  Sylo guide                                           ›      a source with no words of the person's leads with its name
 *         Article · Today · 18 facts
 */
import { SymbolView } from "expo-symbols";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { PiecesLine } from "@/features/settings/parts";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { AX_TOP } from "../PageRow";
import { SourceEmoji } from "./SourceEmoji";

export type SourceLineProps = {
  emoji: string;
  /** What the person said, where the row has their words (a message): it leads, a line or two, and `title` goes under it. */
  quote?: string | undefined;
  title: string;
  /** The second line in its pieces, the least important last: a narrow row drops whole pieces from the end. */
  pieces: readonly string[];
  /** The row read aloud as one thing. */
  label: string;
  /** Where a press goes; absent, the row is plain text with no chevron. */
  onPress?: (() => void) | undefined;
  hint?: string | undefined;
  /** A reference's footnote number, drawn before the disc. */
  lead?: number | undefined;
  /** A followed footnote lights its row for a moment. */
  lit?: boolean;
  /** Opens outside Sylo (a web page): an arrow out instead of the chevron. */
  external?: boolean;
  onLayout?: ((e: LayoutChangeEvent) => void) | undefined;
};

export function SourceLine({ emoji, quote, title, pieces, label, onPress, hint, lead, lit = false, external = false, onLayout }: SourceLineProps) {
  const { colors } = useTheme();
  const tall = useFontScale() >= AX_TOP;
  const body = (
    <>
      {lead === undefined ? null : (
        <Text variant="footnote" color="secondary" style={styles.lead}>
          {`${lead}.`}
        </Text>
      )}
      <View style={[styles.disc, { backgroundColor: colors.bg.sunken }]}>
        <SourceEmoji emoji={emoji} />
      </View>
      <View style={styles.words}>
        {quote === undefined ? (
          <Text variant="body" numberOfLines={1}>
            {title}
          </Text>
        ) : (
          <>
            <Text variant="body" numberOfLines={2} ellipsizeMode="tail">
              {quote}
            </Text>
            <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.name}>
              {title}
            </Text>
          </>
        )}
        {pieces.length > 0 ? <PiecesLine pieces={pieces} color="tertiary" /> : null}
      </View>
      {onPress === undefined ? null : (
        <SymbolView
          name={
            external
              ? { ios: "arrow.up.right", android: "open_in_new", web: "open_in_new" }
              : { ios: "chevron.right", android: "chevron_right", web: "chevron_right" }
          }
          size={13}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      )}
    </>
  );
  const style = [styles.line, tall && styles.lineTall, lit ? { backgroundColor: colors.accent.subtle } : null];
  return (
    <View onLayout={onLayout}>
      {onPress === undefined ? (
        <View accessible accessibilityLabel={label} style={style}>
          {body}
        </View>
      ) : (
        <PressableScale onPress={onPress} pressScale="pressLarge" accessibilityRole="link" accessibilityLabel={label} accessibilityHint={hint} style={style}>
          {body}
        </PressableScale>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 10, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: radius.tag },
  lineTall: { alignItems: "flex-start" },
  lead: { width: 22, textAlign: "right", fontVariant: ["tabular-nums"] },
  disc: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  name: { marginTop: 2 },
});
