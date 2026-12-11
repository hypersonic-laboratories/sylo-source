/**
 * Settings → Data controls → Activity: the person's own log of what was done to their things, newest first. A plain list gathered by day, each
 * row one sentence and the time; a tap opens the event in the shared detail panel (./ActivitySheet). Always on: nothing here is a setting.
 *
 *   Activity
 *   A private record of what you and your Sylo did to your things, kept for a year.
 *   Today
 *   ┌ Your Sylo signed in to github.com                              9:20 AM  › ┐
 *   │ You set autonomy to Proactive                                  8:05 AM  › │
 *   └─────────────────────────────────────────────────────────────────────────┘
 *   Yesterday
 *   ┌ Your Sylo tried to sign in to news.ycombinator.com, and it was declined … ┐
 *   └─────────────────────────────────────────────────────────────────────────┘
 *   ┌ Load older ┐
 *
 * States, each in the page's own words (./model PROBLEM_WORDS): the first read on its way (a quiet skeleton), nothing yet, offline, a locked Sylo
 * ("unlock your Sylo on your phone", Try again reads it again), busy or unavailable with Try again, an older Sylo that needs an update. A list already read stays through a
 * refresh that fails. Load older asks for the page below the oldest held, for as long as the Sylo says there is more.
 *
 * Dev, in the sample-data build only: ?state=list|more|empty|loading|sealed|busy|unavailable|offline|unsupported (./store DevState).
 */

import { t } from "@lingui/core/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { announce } from "@/design";
import { clockNow } from "@/features/things/time";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { ErrorLine, Group, Row, SettingsPage } from "../parts";
import { LOADING_BLOCK, NOTE_BLOCK } from "./layout";
import { ACTIVITY_WORDS, activityDays, PROBLEM_WORDS, type Problem } from "./model";
import { useActivity } from "./store";

/** Where an event opens. */
export const activityEventHref = (seq: number): Href => `/settings/activity-event?seq=${seq}` as Href;

export function ActivityScreen() {
  useLanguageUpdates();
  const { state } = useLocalSearchParams<{ state?: string }>();
  // dev: the page on a pretend session, stood up before the first paint
  useLayoutEffect(() => useActivity.getState().setDev(state), [state]);
  const entries = useActivity((s) => s.entries);
  const more = useActivity((s) => s.more);
  const status = useActivity((s) => s.status);
  const problem = useActivity((s) => s.problem);
  const paging = useActivity((s) => s.paging);
  const pagingFailed = useActivity((s) => s.pagingFailed);
  const load = useActivity((s) => s.load);
  const loadMore = useActivity((s) => s.loadMore);
  useEffect(() => {
    void load();
  }, [load]);
  const name = useAgentName();
  const locale = i18n.locale;
  const days = useMemo(() => activityDays(entries, clockNow(), sentenceCase(name)), [entries, name, locale]);

  return (
    <SettingsPage title={ACTIVITY_WORDS.title}>
      <Text variant="footnote" color="secondary" style={styles.note}>
        {ACTIVITY_WORDS.note}
      </Text>
      {days.length > 0 ? (
        <>
          {days.map((day) => (
            <Group key={day.key} title={day.title} plain>
              {day.rows.map((row) => (
                <Row key={row.seq} title={row.text} line={row.time} chevron href={activityEventHref(row.seq)} accessibilityHint={t`Shows the details`} />
              ))}
            </Group>
          ))}
          {problem !== undefined ? <ErrorLine text={PROBLEM_WORDS[problem].title} style={styles.error} /> : null}
          {more ? (
            <Group plain>
              <Row tone="action" title={ACTIVITY_WORDS.older} busy={paging} onPress={() => void loadMore()} />
            </Group>
          ) : null}
          {pagingFailed ? <ErrorLine text={ACTIVITY_WORDS.olderFailed} style={styles.error} /> : null}
        </>
      ) : (
        <Empty status={status} problem={problem} onAgain={() => void load()} />
      )}
    </SettingsPage>
  );
}

/** No list to draw: the first read on its way, nothing yet, or why there is none. */
function Empty({ status, problem, onAgain }: { status: string; problem: Problem | undefined; onAgain: () => void }) {
  useLanguageUpdates();
  if (status === "problem" && problem !== undefined) return <ProblemNote why={problem} onAgain={onAgain} />;
  if (status === "ready") {
    return (
      <View style={styles.block} accessibilityLiveRegion="polite">
        <Text variant="subheadline" color="secondary">
          {ACTIVITY_WORDS.empty}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.loading}>
      <Skeleton
        loading
        label={ACTIVITY_WORDS.loading}
        bones={
          <View style={styles.bones}>
            <SkeletonText variant="body" widths={["72%"]} />
            <SkeletonText variant="body" widths={["58%"]} />
            <SkeletonText variant="body" widths={["66%"]} />
            <SkeletonText variant="body" widths={["48%"]} />
          </View>
        }
      >
        {null}
      </Skeleton>
    </View>
  );
}

function ProblemNote({ why, onAgain }: { why: Problem; onAgain: () => void }) {
  useLanguageUpdates();
  const words = PROBLEM_WORDS[why];
  const { title, line } = words;
  useEffect(() => announce(t`${title}. ${line}`, { shownIn: "live-region" }), [words]);
  return (
    <View style={styles.block} accessibilityLiveRegion="polite">
      <Text variant="headline" accessibilityRole="header">
        {words.title}
      </Text>
      <Text variant="subheadline" color="secondary">
        {words.line}
      </Text>
      {words.again ? <Button variant="secondary" block={false} label={t`Try again`} onPress={onAgain} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginBottom: 20 },
  block: NOTE_BLOCK,
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
  error: { marginHorizontal: 16, marginBottom: 12 },
});
