/**
 * The app a task is making, drawn in the chat where the task's chip would stand (./started.ts): its tile and name, and under it "Building…" while the draft is open,
 * "Installed · Open" once it is among the person's apps (the card opens it), or "Couldn’t install" with the reason when the task ended with none (the card opens the task).
 * The same muted rounded surface as the chip, so the thread holds still as the app goes from one to the next.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { usePodApps } from "@/apps/registry";
import { radius, useTheme } from "@/design";
import { PodTile } from "@/features/apps/PodTile";
import { taskHref } from "@/features/background/task";
import { Tile } from "@/features/hub/look";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { appCardOf } from "./app-card";
import type { AssistantItem } from "./store";

type Started = NonNullable<AssistantItem["started"]>;
const TILE = 40;

export function AppCard({ started }: { started: Started & { app: NonNullable<Started["app"]> } }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pod = usePodApps().find((each) => each.id === started.app.id);
  const card = appCardOf(started.app, started.title, pod?.name);
  const go = () => router.push((card.open ?? taskHref(started.runId)) as Href);
  const name = card.name;
  const label = card.state === "installed" ? t`${name}, installed. Open` : card.state === "failed" ? t`${name}, couldn’t install` : t`${name}, building`;
  return (
    <View style={styles.row}>
      <PressableScale
        onPress={go}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={card.open === undefined ? t`Opens the task` : t`Opens the app`}
        pressScale="press"
        testID="app-card"
        containerStyle={styles.hit}
        style={[styles.card, { backgroundColor: colors.bg.muted }]}
      >
        {pod === undefined ? (
          <Tile size={TILE} kind="app">
            <Text variant="headline" color="secondary">
              {name.charAt(0).toUpperCase()}
            </Text>
          </Tile>
        ) : (
          <PodTile app={pod} size={TILE} />
        )}
        <View style={styles.words}>
          <Text variant="subheadline" color="primary" numberOfLines={1} style={styles.name}>
            {name}
          </Text>
          {card.state === "building" ? (
            <Text variant="footnote" color="secondary" testID="app-card-state">
              <Trans>Building…</Trans>
            </Text>
          ) : card.state === "installed" ? (
            <Text variant="footnote" color="secondary" testID="app-card-state">
              <Trans>Installed</Trans>
              {" · "}
              <Text variant="footnote" color="accent">
                <Trans>Open</Trans>
              </Text>
            </Text>
          ) : (
            <Text variant="footnote" color="secondary" numberOfLines={2} testID="app-card-state">
              <Text variant="footnote" color="danger">
                <Trans>Couldn’t install</Trans>
              </Text>
              {card.why === undefined ? "" : `: ${card.why}`}
            </Text>
          )}
        </View>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "stretch" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    maxWidth: "100%",
    minHeight: 56,
    paddingVertical: 8,
    paddingLeft: 8,
    paddingRight: 16,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
  },
  words: { flexShrink: 1, gap: 1 },
  name: { flexShrink: 1 },
  hit: { maxWidth: "100%" },
});
