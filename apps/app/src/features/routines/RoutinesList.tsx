/**
 * RoutinesList: the rows of Tasks' Routines section (../things/RoutinesSection.tsx draws its heading), from a view (./model.ts) and nothing else: what
 * your Sylo does at set times, soonest first, each with when it runs and when it runs next.
 *
 *   Morning plan                                     in 3 h
 *   Every day at 7:30 AM
 *   Comes with Sylo
 *   Heads-up                                         Paused
 *   Every day at 10:00 AM, 12:00 PM and 2:00 PM
 *   Comes with Sylo
 *   ＋ New routine
 *     Say what and when, in Chat.
 *
 * - A row opens the routine's page (./RoutineSheet.tsx: how it stands, its words, its runs, Pause, Delete; its schedule is changed in Chat); nothing in the list stops, pauses or changes one.
 * - A request that waits for the person's signature is the first row, marked "Waiting for your signature"; it is no routine yet, so on a device that can sign, it opens its card in
 *   Chat (the dock above the composer). On other devices it is a status only.
 * - What comes with Sylo says so under its times. A paused one says Paused where its next time would be, and one being deleted says Deleting.
 * - Every state has words: no routines core on this device, not listed on this connection, none yet, the account-wide pause, waiting on a device (and
 *   what to do, if anything), a delete that didn't go through.
 * - Nothing moves when the section opens. A row's change of place, and a deleted routine leaving, use Things' beat (`settle`, no overshoot); Reduce Motion:
 *   fades and cuts.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SymbolViewProps } from "expo-symbols";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { radius, useTheme } from "@/design";
import { Note } from "@/features/chat/cards/parts";
import { useListMotion } from "@/features/things/motion";
import { MARK_COL, MARK_GAP } from "@/features/things/row-layout";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";
import { titleWords } from "../../fx/plain-title";
import { useFontScale } from "../../ui/useFontScale";
import { defaultCaption, inOrder, type RoutineRow, type RoutinesView, rowLabel } from "./model";

const NEW: SymbolViewProps["name"] = { ios: "plus", android: "add", web: "add" };
const HELD: SymbolViewProps["name"] = { ios: "pause.circle", android: "pause_circle", web: "pause_circle" };
const WAITS: SymbolViewProps["name"] = { ios: "hourglass", android: "hourglass_empty", web: "hourglass_empty" };

export type RoutinesListProps = {
  view: RoutinesView;
  /** A routine's row: opens its page. */
  onSelect: (id: string) => void;
  /** A request waiting for a signature: opens its card. */
  onWaiting: (cardId: string) => void;
  /** The new routine's row: the start of a request, into Chat's message box (never sent). */
  onNew: () => void;
};

export function RoutinesList({ view, onSelect, onWaiting, onNew }: RoutinesListProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { settle: reflow, exit } = useListMotion();
  const rows = inOrder(view);

  return (
    // what's here when the section opens sits still; only later changes move
    <LayoutAnimationConfig skipEntering>
      <View>
        {view.notice ? (
          <View style={[styles.notice, { backgroundColor: colors.bg.surface }]} accessibilityLiveRegion="polite" aria-live="polite">
            <Note glyph={HELD} text={view.notice} tone="secondary" />
          </View>
        ) : null}

        {rows.map((row) => (
          <Animated.View key={row.id} layout={reflow} exiting={exit}>
            <Row row={row} onSelect={onSelect} onWaiting={onWaiting} />
          </Animated.View>
        ))}

        {view.empty ? (
          <Animated.View layout={reflow} style={styles.empty}>
            <Text variant="subheadline" color="tertiary" wholeWords>
              {`${view.empty.title}. ${view.empty.line}`}
            </Text>
          </Animated.View>
        ) : null}

        {view.canStart ? (
          <Animated.View layout={reflow}>
            <PressableScale
              onPress={onNew}
              pressScale="pressLarge"
              accessibilityRole="button"
              accessibilityLabel={t`New routine. Say what and when, in Chat.`}
              accessibilityHint={t`Opens Chat with the start of a message. Nothing is sent.`}
              style={styles.new}
            >
              <View style={styles.newMark}>
                <SymbolView name={NEW} size={16} weight="semibold" tintColor={colors.text.secondary} />
              </View>
              <View style={styles.body}>
                <Text variant="callout" color="secondary">
                  <Trans>New routine</Trans>
                </Text>
                <Text variant="footnote" color="tertiary">
                  <Trans>Say what and when, in Chat.</Trans>
                </Text>
              </View>
            </PressableScale>
          </Animated.View>
        ) : null}
      </View>
    </LayoutAnimationConfig>
  );
}

/** One routine: its title, when it runs, where it came from or how it stands, and when it runs next at the right, as one element. */
const nextSoon = (when: string): string => t`Next ${when}`;

function Row({ row, onSelect, onWaiting }: { row: RoutineRow; onSelect: (id: string) => void; onWaiting: (cardId: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const waiting = row.waiting;
  const press = row.detail ? () => onSelect(row.id) : waiting?.canOpen ? () => onWaiting(waiting.cardId) : undefined;
  // a state the next time can't say: paused, or on its way out
  const state = row.soon === undefined && row.status !== "" ? row.status : undefined;
  // at big text the time would take the width the title needs: it goes under the title instead of beside it
  const stacked = fontScale > STACK_AT;
  const when =
    row.soon !== undefined ? (
      <Text variant="subheadline" color="secondary" style={styles.tabular}>
        {row.soon}
      </Text>
    ) : state !== undefined ? (
      <Text variant="subheadline" color={row.statusTone === "problem" ? "danger" : "tertiary"}>
        {state}
      </Text>
    ) : null;
  return (
    <PressableScale
      onPress={press}
      disabled={!press}
      pressScale="pressLarge"
      accessibilityRole={press ? "button" : undefined}
      accessibilityLabel={`${rowLabel(row)}${row.origin === "default" ? `. ${defaultCaption()}` : ""}${row.soon === undefined ? "" : `. ${nextSoon(row.soon)}`}`}
      accessibilityHint={
        press ? (waiting ? t`Opens its card in Chat, to sign it or say not now` : t`Shows what it does, and change, pause or delete it`) : undefined
      }
      style={styles.row}
    >
      <View style={styles.body}>
        <Text variant="headline" wholeWords>
          {titleWords(row.title)}
        </Text>
        {row.line ? (
          <Text variant="subheadline" color="secondary" wholeWords>
            {row.line}
          </Text>
        ) : null}
        {row.origin === "default" ? (
          <Text variant="footnote" color="tertiary" style={styles.caption}>
            {defaultCaption()}
          </Text>
        ) : null}
        {stacked && when ? <View style={styles.stackedWhen}>{when}</View> : null}
        {row.needs ? (
          <View style={styles.needs}>
            <Note glyph={WAITS} text={row.needs} />
          </View>
        ) : null}
      </View>
      {stacked ? null : <View style={styles.next}>{when}</View>}
      {press ? (
        // on the title's first line, at any text size
        <View style={[styles.chevron, { marginTop: Math.max(0, (TITLE_LINE * fontScale - CHEVRON) / 2) }]}>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={13}
            weight="semibold"
            tintColor={colors.text.tertiary}
          />
        </View>
      ) : null}
    </PressableScale>
  );
}

/** The chevron, and the headline line it sits on (22 pt, growing with the text). */
const CHEVRON = 16;
const TITLE_LINE = 22;
/** From this text size up, a row's next time sits under its title (a multiple of the usual size). */
const STACK_AT = 1.3;
/** Where the words start: in the rows' text column, under the section's heading and level with the notes under it. */
const WORDS = MARK_COL + MARK_GAP;

const styles = StyleSheet.create({
  notice: { borderRadius: radius.card, borderCurve: "continuous", padding: 16, marginTop: 8, marginStart: WORDS },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 10, paddingStart: WORDS },
  body: { flex: 1, minWidth: 0, gap: 2 },
  caption: { marginTop: 2 },
  needs: { marginTop: 4 },
  stackedWhen: { marginTop: 2 },
  // when it runs next, on the title's line, right-aligned so the times line up down the list
  next: { alignItems: "flex-end", paddingTop: 1, flexShrink: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  chevron: { width: CHEVRON, height: CHEVRON, alignItems: "center", justifyContent: "center" },
  empty: { paddingStart: WORDS, paddingTop: 4, paddingBottom: 10, maxWidth: 520 },
  new: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingVertical: 6 },
  newMark: { width: WORDS - 12, alignItems: "flex-start", paddingStart: 2 },
});
