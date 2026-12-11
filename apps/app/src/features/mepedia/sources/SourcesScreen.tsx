/**
 * Sources (/mepedia/sources): where your Sylo learned what it knows, newest first, the last week together and then by month. Every row is the same
 * (./view `sourceRow`): the source's emoji and what it is called, and under it what kind it is, when, and how many facts rest on it. A tap goes to
 * the source itself (./go): Chat on the message, or its own screen, which holds the link up top and then the facts; a deleted one says so and goes nowhere.
 * The facts list and the Memory sheet no longer lead here: it is a segment of the tab's front, and the screen is the address of the same list.
 *
 *   This week
 *   📥  Imported from ChatGPT                         ›
 *       Import · Yesterday, 9:41 AM · 148 facts
 *   💬  Main chat
 *       Message · Tue, 3:25 PM · 2 facts
 *   September
 *   💬  Side chat · Lisbon trip
 *       Message · Deleted 12 Sep · 1 fact kept
 */

import { t } from "@lingui/core/macro";
import { Stack } from "expo-router";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Text } from "@/ui";
import { useGoToSource } from "./go";
import { SourceLine } from "./SourceLine";
import type { SourcesSource } from "./source";
import { useSourceQuotes } from "./use-source-quotes";
import { useSourcesState, useThreadTitle, useWatchSources } from "./use-sources";
import { listable, sourceSections, sourcesBehind, sourcesNotice } from "./view";

export function SourcesScreen({ source }: { source: SourcesSource }) {
  useLanguageUpdates();
  return (
    <SettingsPage title={t`Sources`}>
      <Stack.Screen options={{ title: t`Sources` }} />
      <SourcesList source={source} />
    </SettingsPage>
  );
}

/** The list itself, for the screen and for the tab's front, where it is a segment (../front). */
export function SourcesList({ source }: { source: SourcesSource }) {
  useLanguageUpdates();
  const name = useAgentName();
  const now = useNow();
  useWatchSources(source);
  const state = useSourcesState(source);
  const threadTitle = useThreadTitle();
  const go = useGoToSource();
  const listed = useMemo(() => listable(state.sources), [state.sources]);
  const quotes = useSourceQuotes(listed);
  // an import's row says what the server says of it (its status line): no count of its own
  const sections = useMemo(() => sourceSections(listed, now, { threadTitle, quotes }), [listed, now, threadTitle, quotes]);
  const notice = sourcesNotice(state.status, listed.length, name);
  const behind = sourcesBehind(state.status, name);

  return (
    <>
      {notice ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Text variant="headline">{notice.title}</Text>
          <Text variant="subheadline" color="secondary">
            {notice.line}
          </Text>
          {notice.again ? <Button label={notice.again} variant="secondary" block={false} onPress={() => source.refresh()} /> : null}
        </View>
      ) : null}
      {behind ? (
        <Text variant="footnote" color="tertiary" style={styles.behind}>
          {behind}
        </Text>
      ) : null}
      {sections.map((section) => (
        <Group key={section.key} title={section.title}>
          {section.rows.map((row) => (
            <View key={row.id} style={styles.line}>
              <SourceLine
                emoji={row.emoji}
                quote={row.quote}
                title={row.title}
                pieces={row.pieces}
                label={row.label}
                onPress={row.deleted ? undefined : () => go(row.source)}
                hint={t`Opens the source`}
              />
            </View>
          ))}
        </Group>
      ))}
      {state.more ? (
        <Group>
          <Row title={t`Show older sources`} tone="action" busy={state.loadingMore} onPress={() => source.loadMore()} />
        </Group>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // the shared source row is drawn for a flat list: the card gives it the same side room as its other rows
  line: { paddingHorizontal: 16 },
  notice: { paddingHorizontal: 16, paddingVertical: 24, gap: 8 },
  behind: { paddingHorizontal: 16, paddingBottom: 8 },
});
