/**
 * LiveMark: the small "Live" pill (a red dot and the word) shown beside a picture, never over it, only while the page is moving on screen
 * (`isLive`, ./waiting.ts: the cloud's video, or a person's own Chrome's pictures while they keep coming). A still and a connecting box have none, so a
 * person can tell a moving page from a photograph of one. It is read as "Live" and says nothing else.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

/** The dot's red, readable on the takeover's dark bar and on a light sheet alike. */
export const LIVE_DOT = "#E5484D";

export function LiveMark({ ink, fill, testID = "live-mark" }: { ink: string; fill: string; testID?: string }) {
  useLanguageUpdates();
  return (
    <View accessible accessibilityLabel={t`Live`} accessibilityRole="text" testID={testID} style={[styles.pill, { backgroundColor: fill }]}>
      <View style={styles.dot} />
      <Text variant="caption" maxFontSizeMultiplier={1.4} style={[styles.word, { color: ink }]}>
        <Trans>Live</Trans>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 7, paddingRight: 9, paddingVertical: 3, borderRadius: radius.full },
  dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: LIVE_DOT },
  word: { fontWeight: "600" },
});
