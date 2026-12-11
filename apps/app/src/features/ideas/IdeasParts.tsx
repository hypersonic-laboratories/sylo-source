/** Ideas' pieces that aren't cards: the line over the list while offline, the card a new person sees, and the page for a list with nothing to show. */
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";

import { TopicIcon } from "../feed/TopicIcon";
import type { IdeasStateWords } from "./words";
import { SHARPER } from "./words";

/** What is true of the list right now, muted, over it. Heard when it comes (a polite live region). */
export function Notice({ words }: { words: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.notice, { backgroundColor: colors.bg.sunken }]} accessibilityLiveRegion="polite" accessible accessibilityLabel={words}>
      <Text variant="subheadline" color="secondary">
        {words}
      </Text>
    </View>
  );
}

/**
 * A new person's first note: ideas get better with a few words from them. Never a blocking screen. It sits flat on the page in the list's own
 * rhythm (a row, not a panel), its one act a small pill, so it takes no more of the first screen than an idea does.
 */
export function SharperCard({ onAct }: { onAct: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.card}>
      <Text variant="subheadline.strong" accessibilityRole="header">
        {SHARPER.title}
      </Text>
      <Text variant="subheadline" color="secondary">
        {SHARPER.lede}
      </Text>
      <PressableScale
        onPress={onAct}
        pressScale="pressSmall"
        hitSlop={SMALL_SLOP}
        accessibilityRole="button"
        accessibilityLabel={SHARPER.action}
        style={[styles.small, { backgroundColor: colors.bg.sunken }]}
      >
        <Text variant="subheadline.strong">{SHARPER.action}</Text>
      </PressableScale>
    </View>
  );
}

/** A 32 pt pill's target is 44 pt. */
const SMALL_SLOP = { top: 6, bottom: 6, left: 4, right: 4 };

/** A list with no ideas to show, and why. Offline offers Try again. */
export function StatePage({ words, onAction }: { words: IdeasStateWords; onAction: () => void }) {
  return (
    <View style={styles.state}>
      <TopicIcon icon="spark" size={96} />
      <Text variant="title.3" align="center" accessibilityRole="header" style={styles.title}>
        {words.title}
      </Text>
      {words.lede === undefined ? null : (
        <Text variant="callout" color="secondary" align="center" style={styles.lede}>
          {words.lede}
        </Text>
      )}
      {words.action === undefined ? null : <Button variant="secondary" block={false} label={words.action} onPress={onAction} />}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, borderCurve: "continuous", alignSelf: "stretch", marginBottom: 8 },
  card: { paddingTop: 8, paddingBottom: 16, gap: 4, alignItems: "flex-start" },
  small: { minHeight: 32, paddingHorizontal: 14, marginTop: 8, borderRadius: 16, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  state: { alignItems: "center", paddingTop: 48, gap: 8 },
  title: { marginTop: 8 },
  lede: { maxWidth: 340, marginBottom: 16 },
});
