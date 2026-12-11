/**
 * What Remote's settings page draws while its screen is on the way (the web's cold visit to /code/settings): its own bar, with its title in place and the back
 * circle's room, and the bones of its sections (a heading and a plate of rows each), from the first frame (no delay). The page's bar is apps/code/Parts `Bar`
 * and its sections are apps/code/SettingsScreen's, so the page comes into the same places; it is kept in the first chunk, so it draws before Remote's chunk is here.
 * A tab's title over a list's bones was the wrong page for ~300 ms before this.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { Text } from "@/ui";
import { Skeleton, SkeletonCard, SkeletonText } from "@/ui/Skeleton";

/** The page's sections: the lines of the words under each row's title, in the order the page draws them. */
const SECTIONS = [2, 1, 3] as const;

export function SettingsWait() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.fill} testID="code-settings-wait">
      <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
        <View style={styles.side} />
        <View style={styles.title} accessibilityRole="header">
          <Text variant="headline" align="center">
            <Trans>Code settings</Trans>
          </Text>
        </View>
        <View style={styles.side} />
      </View>
      <PageFrame>
        <Skeleton
          loading
          label={t`Loading Code settings`}
          delay={0}
          exit="cut"
          bones={SECTIONS.map((lines, i) => (
            <View key={i} style={styles.group}>
              <SkeletonText variant="footnote" widths={["34%"]} style={styles.heading} />
              <SkeletonCard radius={radius.card} padding={16}>
                <SkeletonText variant="headline" widths={["46%"]} />
                <SkeletonText variant="footnote" lines={lines} widths={["92%", "78%", "56%"]} style={styles.words} />
              </SkeletonCard>
            </View>
          ))}
        >
          {null}
        </Skeleton>
      </PageFrame>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // the page's Bar (apps/code/Parts): the same padding, minimum height and side room, so the title stands where the page's own will
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingBottom: 8, gap: 8, minHeight: 56 },
  side: { minWidth: layout.hit * 2 + 8 },
  title: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center" },
  group: { marginTop: 24 },
  heading: { marginHorizontal: 16, marginBottom: 6 },
  words: { marginTop: 4 },
});
