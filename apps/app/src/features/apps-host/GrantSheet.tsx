/**
 * The sheet an app opens behind: before a pod app's view loads (its first open, and when a new version asks for more) the person sees its tile, name, where it came from, what it
 * can and cannot do, and each capability it asks for with the app's own reason. What reaches their data, their Mac, their accounts or the browser is listed first and marked.
 * Allow sends the whole set shown; Not now leaves the app closed. The sheet is a page of the app's route (not a modal), so the view is never made before the answer.
 *
 *   <GrantSheet app={{ title, subtitle, label }} can={…} cannot={…} capabilities={sheetCapabilities(manifest)} onAllow={…} onNotNow={…} tile={<PodTile … />} />
 */

import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/design";
import { Block, Hair } from "@/features/hub/detail-parts";
import { T } from "@/features/hub/look";
import { useLanguageUpdates } from "@/i18n/updates";
import { usePageColumn } from "@/nav/frame";
import { Button } from "@/ui";
import { Capability, GUTTER, ItemHead, KeyRow, Lines } from "./item-parts";
import type { SheetCapability } from "./manifest";

export interface GrantSheetProps {
  title: string;
  /** The app's own line under its name, as the Hub page has it. */
  subtitle?: string;
  /** The source line: "Made by your Sylo", "From github.com/o/r", "From a file". */
  source: string;
  tile: ReactNode;
  can: readonly string[];
  cannot: readonly string[];
  capabilities: readonly SheetCapability[];
  /** The keys the app declares, each with whether it is set; the sheet lists them and opens the Keys sheet. Setting one is not required to Allow. */
  keys?: readonly { readonly name: string; readonly label: string; readonly set: boolean }[];
  onKeys?: () => void;
  /** For an app that asks for Drive: the folders to choose from and what is chosen. Whole Drive or only the folders picked; Allow waits for a pick. */
  drive?: {
    readonly folders: readonly string[];
    readonly whole: boolean;
    readonly picked: readonly string[];
    readonly onWhole: (whole: boolean) => void;
    readonly onToggle: (folder: string) => void;
  };
  /** Shown while the answer is being sent. */
  busy?: boolean;
  /** What to say when the Allow was not kept; shown above the buttons. */
  error?: string;
  onAllow: () => void;
  onNotNow: () => void;
}

export function GrantSheet({
  title,
  subtitle,
  source,
  tile,
  can,
  cannot,
  capabilities,
  keys = [],
  onKeys,
  drive,
  busy = false,
  error,
  onAllow,
  onNotNow,
}: GrantSheetProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const column = usePageColumn();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="grant-sheet" accessibilityViewIsModal>
      <ScrollView style={styles.fill} contentContainerStyle={[column, { paddingTop: insets.top + 24, paddingBottom: 16 }]} showsVerticalScrollIndicator={false}>
        <ItemHead tile={tile} title={title} subtitle={subtitle} source={source} />
        <Lines heading={t`What it can do`} lines={can} mark="can" testID="grant-can" />
        <Lines heading={t`What it cannot do`} lines={cannot} mark="cannot" testID="grant-cannot" />
        {capabilities.length === 0 ? null : (
          <Block title={t`What it may use`} pad={GUTTER} flush testID="grant-use">
            {capabilities.map((each, index) => (
              <View key={each.api}>
                {index === 0 ? null : <Hair inset={16} />}
                <Capability each={each} />
              </View>
            ))}
          </Block>
        )}
        {drive === undefined ? null : (
          <Block title={t`Which part of your Drive`} pad={GUTTER} testID="grant-drive">
            <View style={styles.choices}>
              <Button
                label={t`Only some folders`}
                variant={drive.whole ? "soft" : "accent"}
                size="compact"
                block={false}
                onPress={() => drive.onWhole(false)}
                testID="grant-drive-some"
              />
              <Button
                label={t`Whole Drive`}
                variant={drive.whole ? "accent" : "soft"}
                size="compact"
                block={false}
                onPress={() => drive.onWhole(true)}
                testID="grant-drive-whole"
              />
            </View>
            {drive.whole ? null : drive.folders.length === 0 ? (
              <T kind="foot" tone="tertiary" style={styles.driveNote}>
                {t`Your Drive has no folders yet. Choose the whole Drive, or allow it later.`}
              </T>
            ) : (
              <View style={[styles.choices, styles.driveNote]}>
                {drive.folders.map((folder) => (
                  <Button
                    key={folder}
                    label={folder}
                    variant={drive.picked.includes(folder) ? "accent" : "soft"}
                    size="compact"
                    block={false}
                    onPress={() => drive.onToggle(folder)}
                    accessibilityLabel={drive.picked.includes(folder) ? t`${folder}, chosen` : t`${folder}, not chosen`}
                    testID={`grant-folder-${folder}`}
                  />
                ))}
              </View>
            )}
          </Block>
        )}
        {keys.length === 0 ? null : (
          <Block title={t`Keys it uses`} pad={GUTTER} flush testID="grant-keys">
            {keys.map((each, index) => (
              <View key={each.name}>
                {index === 0 ? null : <Hair inset={16} />}
                <KeyRow each={each} onPress={onKeys} />
              </View>
            ))}
          </Block>
        )}
        {keys.length === 0 ? null : (
          <View style={[styles.helper, { paddingHorizontal: GUTTER + 4 }]}>
            <T kind="foot" tone="tertiary">
              {t`You type each key on this device. It is never shown again, and the app never holds it.`}
            </T>
          </View>
        )}
      </ScrollView>
      <View style={[column, styles.actions, { paddingBottom: insets.bottom + 16, borderTopColor: colors.separator }]}>
        {error === undefined ? null : (
          <View accessibilityRole="alert">
            <T kind="foot" tone="danger" align="center" testID="grant-error">
              {error}
            </T>
          </View>
        )}
        <Button
          label={t`Allow`}
          variant="accent"
          loading={busy}
          dimmed={drive !== undefined && !drive.whole && drive.picked.length === 0}
          onPress={onAllow}
          testID="grant-allow"
        />
        <Button label={t`Not now`} variant="soft" onPress={onNotNow} testID="grant-not-now" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  driveNote: { marginTop: 12 },
  helper: { marginTop: 10 },
  actions: {
    paddingHorizontal: GUTTER,
    paddingTop: 12,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
