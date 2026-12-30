/**
 * Settings › Phone calls › Calls: every call your Sylo kept for you, newest first (client protocol, rule 710), each a row that opens its
 * detail: how it went, its recording and its transcript.
 *
 *   ( All | Not answered )                                     the calls nobody picked up
 *   TODAY
 *   ┌ (✓) Booked with BlueWave Pool Service     3:42 (▶) ┐   the glyph's disc takes the outcome's light; ▶ only where a recording is kept
 *   │     Pool cleaning · 3:12 PM                          │
 *   │ (☎) Bloor Dental didn’t answer                       │   no length for a call that never connected
 *   └──────────────────────────────────────────────────────┘
 *   YESTERDAY · EARLIER
 *   Show older calls                                          while older ones follow
 *
 * - A row opens the call; ▶ opens it playing. Calls are grouped by day (./history.ts groupByDay), outcome in words first, the business and time under it.
 * - The filter keeps the calls nobody picked up: no answer, a busy line, a voicemail left (isUnanswered).

 * - Read when the page opens, and again when the connection comes back. What was read stays when a later read fails; one line says why.
 * - A call deleted from its detail is gone from the list at once, with Undo for a few seconds before the delete goes.
 *
 * Dev: /settings/calls?calls=<features/calls/sample.ts SAMPLE_CALLS_STATES> (ready, empty, loading, more, offline, locked, refused).
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { CALL_GLYPHS, callToneColor } from "@/features/call/glyphs";
import { Empty } from "@/features/library/parts";
import { CONTROL_AIR } from "@/features/settings/page-air";
import { ErrorLine, Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Segmented, Text } from "@/ui";
import { useSampleCallsRoute } from "./dev";
import { type CallFilter, type CallRow, dayWord, filterCalls, groupByDay, listRow, noneWords, type ReadStatus } from "./history";
import { useCalls, useShownCalls } from "./store";
import { ROW_PLAY } from "./targets";
import { DeleteUndo } from "./UndoToast";

/** Where a row's words start: after its disc (16 + 32 + 12). */
const DISC = 32;
const DISC_INSET = 16 + DISC + 12;

/** Why the list isn't read, in one line. */
export function readLine(status: ReadStatus, name: string): string | undefined {
  switch (status) {
    case "offline":
      return t`Not connected. Your calls show once you are.`;
    case "unsupported":
      return t`${name} can’t keep calls yet.`;
    case "locked":
      return t`${name} is asleep. Open the app on your phone.`;
    case "refused":
      return t`${name} couldn’t read your calls. Try again later.`;
    default:
      return undefined;
  }
}

export function CallsScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  useSampleCallsRoute(useLocalSearchParams<{ calls?: string }>().calls);
  const driven = useCalls((s) => s.driver !== null);
  const list = useShownCalls();
  const now = useMinute();
  useEffect(() => {
    if (driven) useCalls.getState().refresh();
  }, [driven]);

  const [filter, setFilter] = useState<CallFilter>("all");
  const shown = filterCalls(list.calls, filter);
  const problem = driven ? readLine(list.status, name) : t`Not connected. Your calls show once you are.`;
  const empty = list.status === "ready" && list.calls.length === 0;
  return (
    <View style={styles.fill}>
      <SettingsPage title={t`Calls`}>
        {problem && list.calls.length > 0 ? <ErrorLine text={problem} style={styles.problem} /> : null}
        {list.calls.length > 0 ? (
          <>
            <View style={styles.filter}>
              <Segmented
                label={t`Show`}
                options={[
                  { id: "all" as const, label: t({ message: "All", context: "all calls" }) },
                  { id: "unanswered" as const, label: t`Not answered` },
                ]}
                value={filter}
                onChange={setFilter}
              />
            </View>
            {shown.length > 0 ? (
              groupByDay(shown, now).map((day) => (
                <Group key={day.name} title={dayWord(day.name)} inset={DISC_INSET}>
                  {day.calls.map((ref) => (
                    <CallRowView key={ref.callId} row={listRow(ref, now, true)} />
                  ))}
                </Group>
              ))
            ) : (
              <Text variant="subheadline" color="secondary" align="center" style={styles.none} accessibilityLiveRegion="polite">
                {noneWords(filter, list.more)}
              </Text>
            )}
          </>
        ) : empty ? (
          <Empty
            title={t`No calls yet`}
            body={t`Calls ${name} makes for you show here, with their recordings and transcripts.`}
            art="chat-first"
            clay="chats"
          />
        ) : (
          <View style={styles.empty} accessibilityLiveRegion="polite">
            <Text variant="subheadline" color="secondary" align="center">
              {problem ?? t`Loading your calls…`}
            </Text>
          </View>
        )}
        {list.more ? (
          <Group>
            <Row
              key="older"
              title={list.asking ? t`Loading…` : t`Show older calls`}
              tone="action"
              busy={list.asking}
              onPress={() => useCalls.getState().more()}
            />
          </Group>
        ) : null}
      </SettingsPage>
      <DeleteUndo />
    </View>
  );
}

function CallRowView({ row }: { row: CallRow }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const tint = callToneColor(row.tone, colors);
  const href = `/settings/calls/${row.callId}` as Href;
  return (
    <View style={styles.row}>
      <PressableScale
        onPress={() => router.push(href)}
        pressScale="pressLarge"
        accessibilityRole="link"
        accessibilityLabel={row.label}
        accessibilityHint={row.audio ? t`Opens the call and its recording` : t`Opens the call`}
        containerStyle={styles.open}
        style={styles.openFace}
      >
        <View style={[styles.disc, { backgroundColor: tint.face }]}>
          <SymbolView name={CALL_GLYPHS[row.glyph]} size={15} weight="semibold" tintColor={tint.ink} />
        </View>
        <View style={styles.words}>
          <Text variant="body" numberOfLines={2}>
            {row.title}
          </Text>
          <Text variant="footnote" color="secondary">
            {row.line}
          </Text>
        </View>
        {row.length === undefined ? null : (
          <Text variant="footnote" color="secondary" style={styles.length}>
            {row.length}
          </Text>
        )}
      </PressableScale>
      {row.audio ? (
        <PressableScale
          onPress={() => router.push({ pathname: href as never, params: { play: "1" } })}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Play the recording. ${{ title: row.title }}`}
          style={styles.playHit}
        >
          <View style={[styles.play, { backgroundColor: colors.accent.solid }]}>
            <SymbolView name={{ ios: "play.fill", android: "play_arrow", web: "play_arrow" }} size={14} tintColor={colors.text.inverse} />
          </View>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** The time, again each minute: "Today, 3:12 PM" turns into "Yesterday" past midnight. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: "center", justifyContent: "center" },
  empty: { marginTop: 48, gap: 6, paddingHorizontal: 24 },
  problem: { marginTop: CONTROL_AIR },
  filter: { marginTop: CONTROL_AIR },
  none: { marginTop: 40 },
  row: { flexDirection: "row", alignItems: "center", paddingEnd: 12 },
  open: { flex: 1, minWidth: 0 },
  openFace: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingStart: 16, paddingEnd: 4, paddingVertical: 12 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  length: { fontVariant: ["tabular-nums"] },
  playHit: ROW_PLAY.hit,
  play: ROW_PLAY.disc,
});
