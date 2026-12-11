/** The Feed's pieces that aren't posts: the one small control over the list, the line for what became of an update, and the page for a feed with nothing to show. */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button } from "@/ui/Button";
import { PressableScale } from "@/ui/PressableScale";
import { Text } from "@/ui/Text";
import { TopicIcon } from "./TopicIcon";
import { WebHit } from "./WebHit";
import type { FeedStateWords } from "./words";

/**
 * What became of the last update, muted, over the list. Heard when it comes (a polite live region). A line for an update that did not finish carries
 * one quiet way to ask again.
 */
export function Notice({ words, retry }: { words: string; retry?: { label: string; onPress: () => void } | undefined }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.notice, retry !== undefined && styles.noticeRow, { backgroundColor: colors.bg.sunken }]}
      accessibilityLiveRegion="polite"
      {...(retry === undefined ? { accessible: true, accessibilityLabel: words } : {})}
    >
      <Text variant="subheadline" color="secondary" style={styles.noticeWords}>
        {words}
      </Text>
      {retry === undefined ? null : (
        <PressableScale onPress={retry.onPress} pressScale="pressSmall" hitSlop={STEER_SLOP} accessibilityRole="button" accessibilityLabel={retry.label}>
          <WebHit slop={STEER_SLOP} />
          <Text variant="subheadline" color="accent">
            {retry.label}
          </Text>
        </PressableScale>
      )}
    </View>
  );
}

/** The control is 32 pt tall; its target is 44. */
const STEER_SLOP = { top: 6, bottom: 6, left: 4, right: 4 };

/** Opens the Feed instructions sheet (/feed-instructions). */
const openInstructions = () => router.push("/feed-instructions");

/**
 * The one thing over the feed, small, so the posts start at once. Not customized yet: a small "Customize feed" button (the sheet opens with
 * the starting words in it). Customized: one tappable line of what the feed covers, in the person's own words, which opens the same sheet to
 * edit them.
 */
export function CustomizeFeed({ covers }: { covers: string | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const customized = covers !== undefined && covers.trim() !== "";
  return (
    <PressableScale
      onPress={openInstructions}
      pressScale="pressSmall"
      hitSlop={STEER_SLOP}
      accessibilityRole="button"
      accessibilityLabel={customized ? t`Your feed covers: ${covers}. Edit` : t`Customize feed`}
      containerStyle={styles.steerHit}
      style={[styles.steer, { backgroundColor: colors.bg.sunken }]}
    >
      <WebHit slop={STEER_SLOP} />
      <SymbolView name={{ ios: "slider.horizontal.3", android: "tune", web: "tune" }} size={15} weight="medium" tintColor={colors.text.secondary} />
      <Text variant="body" color="secondary" numberOfLines={1} style={styles.steerWords}>
        {customized ? covers : t`Customize feed`}
      </Text>
    </PressableScale>
  );
}

/** A feed with no posts to show, and why. `busy` has no lede: its title is the whole line, with Try again. */
export function StatePage({ words, onAction }: { words: FeedStateWords; onAction: () => void }) {
  return (
    <View style={styles.state}>
      <TopicIcon icon="spark" size={96} />
      <Text variant="title.2" align="center" accessibilityRole="header" style={styles.title}>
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
  notice: { paddingVertical: 12, paddingHorizontal: 16, borderRadius: 16, borderCurve: "continuous", alignSelf: "stretch" },
  noticeRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  noticeWords: { flexShrink: 1 },
  steerHit: { alignSelf: "flex-start", maxWidth: "100%" },
  steer: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingHorizontal: 12, borderRadius: 16, borderCurve: "continuous" },
  steerWords: { flexShrink: 1 },
  state: { alignItems: "center", paddingTop: 48, gap: 8 },
  title: { marginTop: 8 },
  lede: { maxWidth: 340, marginBottom: 16 },
});
