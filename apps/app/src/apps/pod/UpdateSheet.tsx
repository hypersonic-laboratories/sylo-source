/**
 * The one sheet an update from the Hub opens behind when it asks for more than the person allowed (client protocol rule 1087): the app's name, "It also wants to:" and one plain line for
 * each new thing. Update installs the version that waits and allows what it adds; Not now opens the version that is installed. Like the grant sheet it is a page of the app's route.
 */
import { t } from "@lingui/core/macro";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/design";
import { Block } from "@/features/hub/detail-parts";
import { gutterFor } from "@/features/hub/gutter";
import { T } from "@/features/hub/look";
import { useLanguageUpdates } from "@/i18n/updates";
import { usePageColumn } from "@/nav/frame";
import { Button } from "@/ui";
import type { PodItemInfo } from "./index";
import { addLine } from "./update";

const GUTTER = gutterFor(false);

export function UpdateSheet({
  item,
  update,
  busy,
  failed,
  onUpdate,
  onNotNow,
}: {
  item: PodItemInfo;
  update: NonNullable<PodItemInfo["update"]>;
  busy: boolean;
  failed: boolean;
  onUpdate: () => void;
  onNotNow: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const column = usePageColumn();
  const title = item.title;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="update-sheet" accessibilityViewIsModal>
      <ScrollView style={styles.fill} contentContainerStyle={[column, { paddingTop: insets.top + 24, paddingBottom: 16 }]} showsVerticalScrollIndicator={false}>
        <View style={{ paddingHorizontal: GUTTER, gap: 4 }}>
          <T kind="t2" accessibilityRole="header">
            {t`${title} has an update`}
          </T>
          <T kind="sub" tone="secondary">
            {t`It also wants to:`}
          </T>
        </View>
        <Block title={t({ message: "New", context: "what an update adds" })} pad={GUTTER} testID="update-adds">
          <View style={styles.lines}>
            {update.adds.map((add) => (
              <T key={`${add.kind}:${add.what}:${add.to ?? ""}`} kind="body" style={styles.line}>
                {addLine(add)}
              </T>
            ))}
          </View>
        </Block>
      </ScrollView>
      <View style={[column, styles.actions, { paddingBottom: insets.bottom + 16, borderTopColor: colors.separator }]}>
        {failed ? (
          <View accessibilityRole="alert">
            <T kind="foot" tone="danger" align="center" testID="update-error">
              {t`Couldn't save, try again`}
            </T>
          </View>
        ) : null}
        <Button label={t`Update`} variant="accent" loading={busy} onPress={onUpdate} testID="update-accept" />
        <Button label={t`Not now`} variant="soft" onPress={onNotNow} testID="update-not-now" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  lines: { gap: 10 },
  line: { lineHeight: 21 },
  actions: { paddingHorizontal: GUTTER, paddingTop: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
});
