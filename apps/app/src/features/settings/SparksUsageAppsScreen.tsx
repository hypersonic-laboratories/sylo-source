/**
 * What each Hub app's work used of this week's Sparks: behind the Hub apps row of Where your Sparks went. One row for each app that used any, with its Sparks and its
 * share of the apps' Sparks, opening the app's page in the Hub. The numbers are the answer's own `byApp` (client protocol, rule 933), the `apps` row made of its
 * parts, and the same Sparks each app's page in the Hub shows, so the row, this list and the page cannot tell different Sparks.
 *
 *   310K                        ← Sparks your Hub apps used this week
 *   Meeting notes                    310K · 62%     ›
 *
 * - Numbers about each app's work, never about what it was: no message, query, name or page of the person's is told here (rule 934).
 * - Dev: /settings/sparks-usage-apps?state=empty (the sample-data build).
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { useTheme } from "@/design";
import { RollingNumber } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { appUsageHref } from "../hub/app-usage-route";
import { useAppFaces } from "../hub/use-app-faces";
import { AppTile } from "../library/storage/parts";
import { BLOCK_AIR } from "./page-air";
import { Group, Row, SettingsPage } from "./parts";
import { useOpenPlace } from "./shell/context";
import { amount } from "./sparks";
import { useLiveUsage } from "./sparks-live";
import { appRowsOf, type UsageReading, useUsageStore } from "./sparks-usage";

export function SparksUsageAppsScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ state?: string }>();
  useLiveUsage();
  const open = useOpenPlace();
  const face = useAppFaces();
  const live = useUsageStore((s) => s.reading);
  const reading: UsageReading = __DEV__ && MOCK && params.state === "empty" ? { state: "ready", used: 0, rows: [], apps: [] } : live;
  const rows = useMemo(() => (reading.state === "ready" ? appRowsOf(reading.apps, face) : []), [reading, face]);
  const total = rows.reduce((sum, row) => sum + row.sparks, 0);
  const totalAmount = amount(total);

  return (
    <SettingsPage
      title={t`Hub apps`}
      footer={
        MOCK
          ? t`A sample week, so you can see how this looks.`
          : t`This shows what each app’s work used, and nothing of what it was about. A Spark costs the same whichever app uses it.`
      }
    >
      <View style={styles.hero}>
        {reading.state === "ready" ? (
          <>
            <RollingNumber
              value={amount(total)}
              variant="numeric.display"
              accessibilityLabel={t`${totalAmount} Sparks used by your Hub apps this week`}
              surface={colors.bg.grouped}
            />
            <Text variant="subheadline" color="secondary">
              {total === 0 ? t`No app has used any Sparks this week` : t`Sparks your Hub apps used this week`}
            </Text>
          </>
        ) : (
          <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
            {reading.state === "unsupported" ? t`Your Sylo can’t break the week down yet. It will once it is updated.` : t`Counting this week’s Sparks…`}
          </Text>
        )}
      </View>

      {rows.length > 0 ? (
        <Group title={t`Each app`}>
          {rows.map((row) => {
            const name = row.name;
            const sparks = amount(row.sparks);
            const spoken = row.share.spoken;
            return (
              <Row
                key={row.app}
                leading={<AppTile name={row.name} id={row.app} />}
                title={row.name}
                detail={`${sparks} · ${row.share.text}`}
                {...(row.page === undefined
                  ? {}
                  : { chevron: true, onPress: () => open(appUsageHref(row.page as string)), accessibilityHint: t`Opens this app’s usage` })}
                accessibilityLabel={t`${name}, ${sparks} Sparks, ${spoken} of what your Hub apps used this week`}
              />
            );
          })}
        </Group>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  hero: { marginTop: BLOCK_AIR, paddingHorizontal: 16, gap: 2 },
});
