/**
 * Settings → What your Sylo learned: the short notes it keeps on how to work with the person, written by itself twice a day from a look back
 * over their chat. A plain list in two groups, newest first, each note with the day it was learned and a Forget; Forget all asks first. Above them,
 * and above the line that says what the notes are, the standing instructions the person gave in chat, to read: a word to their Sylo changes one,
 * so they have no button.
 *
 *   What Sylo learned
 *   What you told Sylo
 *   ┌ Never book a flight that leaves before 9am.                          ┐
 *   │ You said this yesterday                                              │
 *   └──────────────────────────────────────────────────────────────────────┘
 *   Sylo looks back over your chats twice a day and keeps a few short notes on how to work with you. …
 *   How to work with you
 *   ┌ Keeps messages short and plain, with the answer first.        Forget ┐
 *   │ Learned 3 days ago                                                   │
 *   └──────────────────────────────────────────────────────────────────────┘
 *   Your apps and commands
 *   ┌ Uses the shopping list command for groceries, not the notes.  Forget ┐
 *   └──────────────────────────────────────────────────────────────────────┘
 *   Last looked back today at 9:41 AM
 *   ┌ Forget all ┐   (asks: Forget all 7 notes? · Forget all · Keep them)
 *
 * States, each in the page's own words (./model): the first read on its way (a quiet skeleton), nothing yet, offline, a locked Sylo (open the
 * app on your phone), busy or unavailable with Try again, an older Sylo that needs an update. A list already read stays through a refresh that fails.
 * Forget on one note hides it at once and says so with an Undo for a few seconds; only then is it forgotten for good. Forget all asks first.
 *
 * Dev, in the sample-data build only: ?state=list|told|empty|loading|sealed|busy|unavailable|offline|unsupported (./store DevState).
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce } from "@/design";
import { clockNow } from "@/features/things/time";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Skeleton, SkeletonText, Text } from "@/ui";
import { LOADING_BLOCK } from "../activity/layout";
import { PageNote, PROBLEM_ICON } from "../PageNote";
import { NOTE } from "../page-air";
import { ErrorLine, Group, Row, SettingsPage } from "../parts";
import { type LearnedGroup, learnedGroups, learnedWords, type Problem, problemWords, reflectedLabel, timeOf, toldRows } from "./model";
import { useLearned } from "./store";

/** The empty page's mark: the one on Settings' own row to it. */
const EMPTY_ICON = { ios: "lightbulb", android: "lightbulb", web: "lightbulb" };

export function LearnedScreen() {
  useLanguageUpdates();
  const { state } = useLocalSearchParams<{ state?: string }>();
  // dev: the page on a pretend session, stood up before the first paint
  useLayoutEffect(() => useLearned.getState().setDev(state), [state]);
  const name = useAgentName();
  // made again when the language changes
  const locale = i18n.locale;
  const words = useMemo(() => learnedWords(name), [name, locale]);
  const all = useLearned((s) => s.lines);
  const told = useLearned((s) => s.told);
  const reflected = useLearned((s) => s.reflected);
  const status = useLearned((s) => s.status);
  const problem = useLearned((s) => s.problem);
  const forgetting = useLearned((s) => s.forgetting);
  const forgetFailed = useLearned((s) => s.forgetFailed);
  const load = useLearned((s) => s.load);
  const forgetSoon = useLearned((s) => s.forgetSoon);
  const forget = useLearned((s) => s.forget);
  const pending = useLearned((s) => s.pending);
  const queued = useLearned((s) => s.queued);
  const undo = useLearned((s) => s.undo);
  // the note waiting out its time, and the ones whose forget is on its way, are hidden already
  const lines = useMemo(() => all.filter((line) => line.id !== pending && !queued.includes(line.id)), [all, pending, queued]);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    void load();
  }, [load]);
  const now = clockNow();
  const groups = useMemo(() => learnedGroups(lines, clockNow()), [lines, locale]);
  const rules = useMemo(() => toldRows(told, clockNow()), [told, locale]);
  const last = timeOf(reflected);
  const lastLine = last === undefined ? undefined : reflectedLabel(last, now);
  // the question goes when there is nothing left to ask about
  const count = lines.length;
  useEffect(() => {
    if (count < 2) setAsking(false);
  }, [count]);
  useEffect(() => {
    if (pending !== undefined) announce(words.forgotten);
  }, [pending, words]);

  return (
    <SettingsPage title={words.title} scrollEndKey={asking ? "ask" : undefined}>
      {rules.length > 0 ? (
        <Group title={words.toldTitle} note={words.toldNote} plain>
          {rules.map((rule) => (
            <Row key={rule.id} title={rule.text} line={rule.said} />
          ))}
        </Group>
      ) : null}
      <Text variant="footnote" color="secondary" style={styles.note}>
        {words.note}
      </Text>
      {pending !== undefined ? (
        <Group plain>
          <Row title={words.forgotten} action={{ label: words.undo, name: words.undoName, onPress: undo }} />
        </Group>
      ) : null}
      {groups.length > 0 ? (
        <>
          {groups.map((group) => (
            <Notes key={group.key} group={group} forgetLabel={words.forget} forgetting={forgetting} onForget={forgetSoon} />
          ))}
          {problem !== undefined ? <ErrorLine text={problemWords(name)[problem].title} style={styles.error} /> : null}
          {forgetFailed ? <ErrorLine text={words.forgetFailed} style={styles.error} /> : null}
          {lastLine !== undefined ? (
            <Text variant="footnote" color="tertiary" style={styles.note}>
              {lastLine}
            </Text>
          ) : null}
          {count > 1 ? (
            <Group plain>
              {asking
                ? [
                    <Row key="ask" title={words.askTitle(count)} line={words.askLine} />,
                    <Row
                      key="yes"
                      tone="danger"
                      title={words.askYes}
                      busy={forgetting === "all"}
                      onPress={() => void forget("all")}
                      accessibilityHint={t`Forgets every note. It can’t be undone.`}
                    />,
                    <Row key="no" tone="action" title={words.askNo} onPress={() => setAsking(false)} />,
                  ]
                : [
                    <Row
                      key="all"
                      tone="danger"
                      title={words.forgetAll}
                      onPress={() => setAsking(true)}
                      disabled={forgetting !== undefined}
                      accessibilityHint={t`Asks you first`}
                    />,
                  ]}
            </Group>
          ) : null}
        </>
      ) : (
        <Empty status={status} problem={problem} name={name} empty={words.empty} loading={words.loading} lastLine={lastLine} onAgain={() => void load()} />
      )}
    </SettingsPage>
  );
}

/** One group of notes. */
function Notes({
  group,
  forgetLabel,
  forgetting,
  onForget,
}: {
  group: LearnedGroup;
  forgetLabel: string;
  forgetting: number | "all" | undefined;
  onForget: (id: number) => void;
}) {
  return (
    <Group title={group.title} plain>
      {group.rows.map((row) => (
        <Row
          key={row.id}
          title={row.text}
          line={row.learned}
          action={{
            label: forgetLabel,
            name: row.forgetName,
            onPress: () => onForget(row.id),
            busy: forgetting === row.id,
            disabled: forgetting !== undefined,
            tone: "danger",
          }}
        />
      ))}
    </Group>
  );
}

/** No list to draw: the first read on its way, nothing yet, or why there is none. */
function Empty({
  status,
  problem,
  name,
  empty,
  loading,
  lastLine,
  onAgain,
}: {
  status: string;
  problem: Problem | undefined;
  name: string;
  empty: string;
  loading: string;
  lastLine: string | undefined;
  onAgain: () => void;
}) {
  if (status === "problem" && problem !== undefined) return <ProblemNote why={problem} name={name} onAgain={onAgain} />;
  if (status === "ready") {
    return <PageNote icon={EMPTY_ICON} line={empty} foot={lastLine} />;
  }
  return (
    <View style={styles.loading}>
      <Skeleton
        loading
        label={loading}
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

function ProblemNote({ why, name, onAgain }: { why: Problem; name: string; onAgain: () => void }) {
  useLanguageUpdates();
  const words = problemWords(name)[why];
  const { title, line } = words;
  useEffect(() => announce(t`${title}. ${line}`, { shownIn: "live-region" }), [words]);
  return <PageNote icon={PROBLEM_ICON} title={title} line={line} action={words.again ? { label: t`Try again`, onPress: onAgain } : undefined} />;
}

const styles = StyleSheet.create({
  note: NOTE,
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
  error: { marginHorizontal: 16, marginTop: 12 },
});
