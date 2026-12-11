/**
 * One app's usage, from "View usage" on its page and from the Sparks rows that list apps (./app-usage-route.ts): how it stands, and the Sparks its work used today
 * and in the person's Sparks week ("This week": the window the Sparks meter counts, which starts over at their own renewal), in Settings' own grouped rows. Addressed by the entry's id (`/hub/usage?id=meeting-notes`). Only the Sparks are said, never what the
 * work was about. An app that is not added says so, and an id the Hub doesn't list says that.
 */
import { router, useLocalSearchParams } from "expo-router";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import type { AppPageEntry } from "./catalogue";
import { HubFrame, leaveHub, useGutter } from "./frame";
import { SparkIcon } from "./icons";
import { T } from "./look";
import { Header, Picture } from "./parts";
import { sparksWords, standingTone } from "./standing";
import { type HubActions, useHubActions } from "./use-actions";
import { useHub } from "./use-hub";
import { shelvesFor } from "./use-shelves";
import { HUB_LINES } from "./words";

export function HubUsage() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const hub = useHub();
  const shelves = hub.status === "ready" ? shelvesFor(hub.catalogue) : undefined;
  const actions = useHubActions(shelves?.souls ?? []);
  const entry = shelves?.apps.find((each) => each.id === id);
  return <UsageView entry={entry} actions={actions} loading={hub.status === "loading"} />;
}

/** The page drawn from an entry (or none) and what the person's Sylo says of it, so each state of it can be shown as it is. */
export function UsageView({ entry, actions, loading = false }: { entry: AppPageEntry | undefined; actions: HubActions; loading?: boolean }) {
  useLanguageUpdates();
  const gutter = useGutter();
  const { colors } = useTheme();
  const status = entry === undefined ? undefined : actions.status(entry);
  const added = entry !== undefined && actions.has(entry);
  const sparks = status?.sparks;
  const tile = (child: ReactNode) => <View style={[styles.tile, { backgroundColor: colors.accent.subtle }]}>{child}</View>;
  return (
    <HubFrame testID="hub-usage-page" grouped header={<Header onBack={() => (router.canGoBack() ? router.back() : leaveHub())} />}>
      <View style={[styles.page, { paddingHorizontal: gutter }]}>
        {entry === undefined ? (
          <T kind="body" tone="secondary" testID="hub-usage-missing">
            {loading ? HUB_LINES.loading : HUB_LINES.notHere}
          </T>
        ) : (
          <>
            <View style={styles.lead}>
              <Picture entry={entry} size={60} />
              <View style={styles.words}>
                <T kind="t2" accessibilityRole="header">
                  {entry.title}
                </T>
                <T kind="foot" tone={added && status !== undefined ? standingTone(status.state) : "tertiary"} style={{ fontWeight: "500" }}>
                  {!added ? HUB_LINES.usageNotAdded : status === undefined ? HUB_LINES.standsAdded : HUB_LINES.standing[status.state]}
                </T>
              </View>
            </View>
            {added ? (
              <View style={styles.group}>
                <Group title={HUB_LINES.usageSparks} inset={68} note={sparks === undefined ? HUB_LINES.usageNoneNote : HUB_LINES.usageNote}>
                  {sparks === undefined ? (
                    <Row leading={tile(<SparkIcon size={19} color={colors.accent.text} />)} title={HUB_LINES.usageNone} />
                  ) : (
                    [
                      <Row
                        key="today"
                        leading={tile(<SparkIcon size={19} color={colors.accent.text} />)}
                        title={HUB_LINES.usageToday}
                        detail={sparksWords(sparks.today)}
                      />,
                      <Row
                        key="week"
                        leading={tile(<SparkIcon size={19} color={colors.accent.text} />)}
                        title={HUB_LINES.usageWeek}
                        detail={sparksWords(sparks.week)}
                      />,
                    ]
                  )}
                </Group>
              </View>
            ) : null}
          </>
        )}
      </View>
    </HubFrame>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 8 },
  lead: { flexDirection: "row", alignItems: "center", gap: 14 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  group: { marginTop: 20 },
  tile: { width: 40, height: 40, borderRadius: 11, alignItems: "center", justifyContent: "center" },
});
