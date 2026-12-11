/**
 * The parts of a routine's page, which opens on how the routine stands and asks nothing of the person:
 *
 *   ROUTINE                                              Done
 *   Morning plan                                  (bold, tap to rename)
 *   ● Next run in 16 min
 *     Tue, 3 Nov at 8:00 AM
 *   ┌ Instructions ────────────────────────────────── › ┐   what it does, in a sentence; opens the words
 *   ┌ Schedule ──────────── 💬 ┐ ┌ Last run ───────── › ┐   Schedule opens Chat with the start of a sentence; Last run opens the runs
 *   Pause                                              ( o)
 *   Signed on your iPhone, Oct 29. Reads your notes and your chat.
 *   Delete routine
 *
 * Nothing long is on the first screen. A page of its own (the words, the runs) opens inside the sheet, with a Back at its head. These parts only draw: the page
 * in ./RoutineSheet.tsx holds the draft and does what the person asks.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Field, PressableScale, Text, useWell } from "@/ui";
import { lastRunLine, type RunFact, ranNowLine, ranWords } from "./facts";
import type { DetailStatus, RoutineDetail } from "./model";

const CHEVRON: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };
const BACK: SymbolViewProps["name"] = { ios: "chevron.left", android: "chevron_left", web: "chevron_left" };
const CHAT: SymbolViewProps["name"] = { ios: "bubble.left", android: "chat_bubble", web: "chat_bubble" };
const OK: SymbolViewProps["name"] = { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" };

/** The state dot: green while it runs, amber while it is paused or changing, red when something did not go through. */
const openedWords = (opened: string): string => t`Opened ${opened}`;

function Dot({ tone }: { tone: DetailStatus["tone"] }) {
  const { colors } = useTheme();
  const fill = tone === "success" ? colors.status.successSolid : tone === "warning" ? colors.status.warningSolid : colors.status.dangerSolid;
  return <View style={[styles.dot, { backgroundColor: fill }]} />;
}

/** How the routine stands, as the page's headline: "Next run in 16 min" over the moment, or "Paused" over what resuming does. */
export function StatusBlock({ status, pending }: { status: DetailStatus; pending?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.status} accessibilityLiveRegion="polite" aria-live="polite">
      <View style={styles.statusRow}>
        <Dot tone={status.tone} />
        <View style={styles.flex}>
          <Text variant="title.3" wholeWords>
            {status.headline}
          </Text>
          {status.line ? (
            <Text variant="subheadline" color="secondary">
              {status.line}
            </Text>
          ) : null}
        </View>
      </View>
      {pending ? (
        <Text variant="footnote" style={{ color: colors.accent.text }}>
          {pending}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The routine's name, as plain bold words until it is tapped: a name is read far more than it is changed, so the page opens without a text box on it. A tap turns
 * it into the field, focused; leaving the field turns it back.
 */
export function TitleLine({ title, onChange }: { title: string; onChange: ((title: string) => void) | undefined }) {
  useLanguageUpdates();
  const [editing, setEditing] = useState(false);
  if (onChange === undefined) {
    return (
      <Text variant="title.2" accessibilityRole="header" wholeWords>
        {title}
      </Text>
    );
  }
  // an untitled routine has no words to show: it opens the field at once
  if (editing || title === "") {
    return (
      <Field
        value={title}
        onChangeText={onChange}
        onBlur={() => setEditing(false)}
        autoFocus={editing}
        placeholder={t`Name`}
        maxLength={80}
        accessibilityLabel={t`Name`}
        returnKeyType="done"
        onSubmitEditing={() => setEditing(false)}
      />
    );
  }
  return (
    <PressableScale
      onPress={() => setEditing(true)}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`Name: ${title}`}
      accessibilityHint={t`Rename it`}
    >
      <Text variant="title.2" accessibilityRole="header" wholeWords>
        {title}
      </Text>
    </PressableScale>
  );
}

/** A summary card: what it is about over its value, in the well a sheet's cards use. A card with an `onPress` opens something; one without is only said. */
export function Tile({
  label,
  lead,
  trail = CHEVRON,
  lines,
  clamp = 3,
  onPress,
  hint,
  slot,
}: {
  label: string;
  lead?: ReactNode;
  trail?: SymbolViewProps["name"];
  lines: readonly string[];
  clamp?: number;
  onPress: (() => void) | undefined;
  hint?: string;
  /** In a row of cards each takes an equal share, and the row is as tall as its tallest. */
  slot?: boolean;
}) {
  const { colors } = useTheme();
  const well = useWell();
  const body = (
    <>
      <View style={styles.tileHead}>
        {lead}
        <Text variant="footnote" color="tertiary" style={styles.flex}>
          {label}
        </Text>
        {onPress ? <SymbolView name={trail} size={11} weight="semibold" tintColor={colors.text.tertiary} /> : null}
      </View>
      {lines.map((line, index) => (
        <Text
          key={line}
          variant={index === 0 ? "headline" : "subheadline"}
          color={index === 0 ? "primary" : "secondary"}
          numberOfLines={clamp}
          wholeWords={index === 0}
        >
          {line}
        </Text>
      ))}
    </>
  );
  const joined = lines.join(", ");
  const face = [styles.tile, { backgroundColor: well }];
  return onPress ? (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={t`${label}: ${joined}`}
      accessibilityHint={hint}
      containerStyle={slot ? styles.slot : styles.full}
      style={[...face, styles.fill]}
    >
      {body}
    </PressableScale>
  ) : (
    <View accessible accessibilityLabel={t`${label}: ${joined}`} style={[slot ? styles.slot : styles.full, ...face]}>
      {body}
    </View>
  );
}

function RunGlyph() {
  const { colors } = useTheme();
  return <SymbolView name={OK} size={15} weight="semibold" tintColor={colors.status.successText} />;
}

/**
 * What the last run says: when it ran and what it opened, or that it has not run yet. `ranNow` is a run now newer than the newest receipt run (`ranNowAfter`):
 * it leaves no receipt, so the tile says only when and that it was a run now.
 */
export function LastRunTile({ runs, ranNow, now, onPress }: { runs: readonly RunFact[]; ranNow?: number; now: number; onPress: () => void }) {
  useLanguageUpdates();
  const last = runs[0];
  const none = last === undefined && ranNow === undefined;
  const lines =
    ranNow !== undefined
      ? [ranWords(ranNow, now), ranNowLine()]
      : last === undefined
        ? [t`Not yet`, t`It runs at its next time.`]
        : [ranWords(last.at, now), lastRunLine(last)];
  return (
    <Tile
      slot
      label={t`Last run`}
      lead={none ? undefined : <RunGlyph />}
      lines={lines.filter((line): line is string => line !== undefined)}
      onPress={none ? undefined : onPress}
      hint={t`Shows its recent runs`}
    />
  );
}

/** The glyph on Schedule's right edge: it leaves for Chat, where the change is said in words. */
export const SCHEDULE_TRAIL = CHAT;

/** A page of its own inside the sheet, with a Back to the routine at its head. */
export function PageHead({ title, onBack }: { title: string; onBack: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.pageHead}>
      <PressableScale onPress={onBack} pressScale="pressLarge" accessibilityRole="button" accessibilityLabel={t`Back to the routine`} style={styles.back}>
        <SymbolView name={BACK} size={15} weight="semibold" tintColor={colors.accent.text} />
        <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
          <Trans>Routine</Trans>
        </Text>
      </PressableScale>
      <Text variant="headline" accessibilityRole="header" style={styles.pageTitle}>
        {title}
      </Text>
      <View style={styles.back} />
    </View>
  );
}

/** The recent runs, newest first: when each ran, and what it opened. */
export function RunsPage({ runs, ranNow, now, onBack }: { runs: readonly RunFact[]; ranNow?: number; now: number; onBack: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.page}>
      <PageHead title={t`Runs`} onBack={onBack} />
      {ranNow === undefined ? null : (
        <View style={styles.run}>
          <RunGlyph />
          <View style={styles.flex}>
            <Text variant="subheadline.strong">{ranWords(ranNow, now)}</Text>
            <Text variant="footnote" color="secondary">
              {ranNowLine()}
            </Text>
          </View>
        </View>
      )}
      {runs.length === 0 && ranNow === undefined ? (
        <Text variant="subheadline" color="secondary">
          <Trans>It hasn't run yet. It runs at its next time.</Trans>
        </Text>
      ) : (
        runs.map((run) => (
          <View key={run.id} style={styles.run}>
            <RunGlyph />
            <View style={styles.flex}>
              <Text variant="subheadline.strong">{ranWords(run.at, now)}</Text>
              {run.opened ? (
                <Text variant="footnote" color="secondary">
                  {openedWords(run.opened)}
                </Text>
              ) : null}
            </View>
          </View>
        ))
      )}
    </View>
  );
}

/** What the routine does, in full, which the person can change. */
export function WordsPage({
  detail,
  value,
  onChange,
  onBack,
}: {
  detail: Pick<RoutineDetail, "canEdit">;
  value: string;
  onChange: (words: string) => void;
  onBack: () => void;
}) {
  useLanguageUpdates();
  return (
    <View style={styles.page}>
      <PageHead title={t`Instructions`} onBack={onBack} />
      {detail.canEdit ? (
        <Field value={value} onChangeText={onChange} multiline maxLength={2000} accessibilityLabel={t`What it does`} inputStyle={styles.words} />
      ) : (
        <Text variant="subheadline" wholeWords>
          {value}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 2 },
  status: { gap: 8 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  tile: { borderRadius: radius.card, padding: 14, gap: 4 },
  tileHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  // the press target is the hit area, which stretches to the row's height; its face fills it, so cards in a row are one height
  fill: { flexGrow: 1 },
  full: { width: "100%" },
  slot: { flex: 1, flexBasis: 0, minWidth: 140 },
  pageHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { minWidth: 84, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4 },
  pageTitle: { textAlign: "center" },
  page: { gap: 12 },
  run: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 4 },
  words: { minHeight: 260, textAlignVertical: "top" },
});
