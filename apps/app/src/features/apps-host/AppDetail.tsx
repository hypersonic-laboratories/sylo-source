/**
 * An installed pod app's detail page (Manage apps ⋯ › Details, the Apps, skills & souls page, `/apps/a-<id>?view=details`), drawn from the same parts as the permission sheet and the
 * Hub's page: its tile, name and source; a strip of figures (Sparks this week, the room it keeps, last used); what it can and cannot do; what it may use, sensitive first, each with
 * the app's own reason and a Revoke that takes just that capability back; its keys; when it runs; and what it did lately: the capability, when, whether it went through, never a word of
 * what it handled.
 *
 *   <AppDetail title source tile can cannot capabilities keys activity usage onRevoke onKeys onOpen onDone />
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
import { Capability, Facts, GUTTER, ItemHead, itemStyles, type KeyLine, KeyRow, Lines } from "./item-parts";
import type { SheetCapability } from "./manifest";

export interface DetailCapability extends SheetCapability {
  /** The person holds it now. */
  readonly allowed: boolean;
  /** "Only in Notes, Taxes" for a Drive capability limited to folders. */
  readonly scope?: string;
}

/** One call in the activity list: what it was and when, in words. */
export interface ActivityLine {
  readonly key: string;
  readonly label: string;
  readonly when: string;
}

export interface AppDetailProps {
  title: string;
  /** The app's own line under its name. */
  subtitle?: string;
  source: string;
  tile: ReactNode;
  can?: readonly string[];
  cannot?: readonly string[];
  capabilities: readonly DetailCapability[];
  /** The app's declared keys, each with whether it is set. Absent for an app with none. */
  keys?: readonly KeyLine[];
  onKeys?: () => void;
  /** When the app runs: a line, and a button that signs its schedules again where they only run while Sylo is open. Absent for an app with no schedule to speak of. */
  schedule?: { readonly line: string; readonly keep?: { readonly label: string; readonly busy: boolean; readonly onPress: () => void } };
  /** Undefined while the pod has not answered. */
  activity: readonly ActivityLine[] | undefined;
  usage: { readonly sparksWeek: string; readonly storage: string; readonly lastUsed: string };
  onRevoke: (api: string) => void;
  /** Present for an app that can leave. */
  onUninstall?: () => void;
  onOpen: () => void;
  onDone: () => void;
}

function Line({ label, value }: { label: string; value: string }) {
  useLanguageUpdates();
  return (
    <View style={styles.row} accessible accessibilityLabel={t`${label}, ${value}`}>
      <T kind="sub" style={styles.grow}>
        {label}
      </T>
      <T kind="sub" tone="secondary">
        {value}
      </T>
    </View>
  );
}

export function AppDetail({
  title,
  subtitle,
  source,
  tile,
  can = [],
  cannot = [],
  capabilities,
  keys = [],
  onKeys,
  schedule,
  activity,
  usage,
  onRevoke,
  onUninstall,
  onOpen,
  onDone,
}: AppDetailProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const column = usePageColumn();
  return (
    <View style={[itemStyles.fill, { backgroundColor: colors.bg.canvas }]} testID="app-detail">
      <ScrollView
        style={itemStyles.fill}
        contentContainerStyle={[column, { paddingTop: insets.top + 24, paddingBottom: 24 }]}
        showsVerticalScrollIndicator={false}
      >
        <ItemHead tile={tile} title={title} subtitle={subtitle} source={source} />
        <Facts
          facts={[
            { key: t`Sparks a week`, value: usage.sparksWeek },
            { key: t`Room kept`, value: usage.storage },
            { key: t`Last used`, value: usage.lastUsed },
          ]}
        />
        {onUninstall === undefined ? null : (
          <View style={[styles.actions, { paddingHorizontal: GUTTER }]}>
            <Button label={t`Uninstall`} variant="danger" size="compact" block={false} onPress={onUninstall} testID="detail-uninstall" />
          </View>
        )}
        <Lines heading={t`What it can do`} lines={can} mark="can" testID="detail-can" />
        <Lines heading={t`What it cannot do`} lines={cannot} mark="cannot" testID="detail-cannot" />
        {capabilities.length === 0 ? (
          <Block title={t`What it may use`} pad={GUTTER}>
            <T kind="sub" tone="secondary">
              {t`This app asks for nothing beyond itself.`}
            </T>
          </Block>
        ) : (
          <Block title={t`What it may use`} pad={GUTTER} flush testID="detail-use">
            {capabilities.map((each, index) => (
              <View key={each.api}>
                {index === 0 ? null : <Hair inset={16} />}
                <Capability each={each.scope === undefined ? each : { ...each, note: each.scope }} held={each.allowed} onRevoke={() => onRevoke(each.api)} />
              </View>
            ))}
          </Block>
        )}
        {keys.length === 0 || onKeys === undefined ? null : (
          <Block title={t`Keys it uses`} pad={GUTTER} flush testID="detail-keys-block">
            {keys.map((each, index) => (
              <View key={each.name}>
                {index === 0 ? null : <Hair inset={16} />}
                <KeyRow each={each} onPress={onKeys} />
              </View>
            ))}
          </Block>
        )}
        {schedule === undefined ? null : (
          <Block title={t`When it runs`} pad={GUTTER} testID="detail-schedule">
            <T kind="sub">{schedule.line}</T>
            {schedule.keep === undefined ? null : (
              <View style={styles.actions}>
                <Button
                  label={schedule.keep.label}
                  variant="soft"
                  size="compact"
                  block={false}
                  loading={schedule.keep.busy}
                  onPress={schedule.keep.onPress}
                  testID="detail-keep-running"
                />
              </View>
            )}
          </Block>
        )}
        <Block title={t`What it did lately`} note={t`Only what it called and when. What it handled is not kept here.`} pad={GUTTER} testID="detail-activity">
          {activity === undefined ? (
            <T kind="sub" tone="secondary">
              {t`Checking…`}
            </T>
          ) : activity.length === 0 ? (
            <T kind="sub" tone="secondary">
              {t`Nothing yet.`}
            </T>
          ) : (
            <View style={styles.rows}>
              {activity.map((entry) => (
                <Line key={entry.key} label={entry.label} value={entry.when} />
              ))}
            </View>
          )}
        </Block>
      </ScrollView>
      <View style={[column, styles.bar, { paddingBottom: insets.bottom + 16, borderTopColor: colors.separator }]}>
        <Button label={t`Open`} variant="accent" onPress={onOpen} testID="detail-open" />
        <Button label={t`Done`} variant="soft" onPress={onDone} testID="detail-done" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  rows: { gap: 10 },
  actions: { flexDirection: "row", gap: 8, marginTop: 12 },
  bar: { paddingHorizontal: GUTTER, paddingTop: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
});
