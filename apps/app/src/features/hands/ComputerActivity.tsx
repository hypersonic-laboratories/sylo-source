/**
 * This Mac's activity inside Computer use (Settings): every step your Sylo took here, in one compact list.
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Group, QuietLine, Row, TextAction } from "@/features/settings/parts";
import { Segmented } from "@/features/settings/Segmented";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import {
  ACTIVITY_FILTERS,
  type ActivityFilter,
  type ActivityRow,
  activityRows,
  byDay,
  emptyLine,
  filtered,
  filterWords,
  unreadLine,
  wantsOlder,
} from "./activity";
import { readActivity, readOlder, useActivity } from "./activity-store";
import { useHands } from "./store";

const ICON = 16;
const RECENT = 5;

function useLog(filter: ActivityFilter) {
  const state = useHands((s) => s.state);
  const { entries, read, reading, more } = useActivity();
  const version = state?.version;
  useEffect(() => {
    if (version !== undefined) void readActivity();
  }, [version]);
  const rows = useMemo(() => activityRows(entries), [entries]);
  const shownRows = useMemo(() => filtered(rows, filter), [rows, filter]);
  const days = useMemo(() => byDay(shownRows, Date.now()), [shownRows]);
  const shown = shownRows.length;
  const pulled = useRef(0);
  useEffect(() => {
    pulled.current = 0;
  }, [filter]);
  useEffect(() => {
    if (read === "ok" && !reading && wantsOlder(shown, more, pulled.current)) {
      pulled.current += 1;
      void readOlder();
    }
  }, [read, reading, shown, more]);
  const all = useMemo(() => filtered(rows, "all"), [rows]);
  return { all, days, read, reading, more };
}

/** Time, app, label, and a verdict only when it isn't a plain "Allowed". */
function Line({ row }: { row: ActivityRow }) {
  const { colors } = useTheme();
  const said = `${row.time}, ${row.app}: ${row.label}${row.chip ? `. ${row.chip.word}` : ""}`;
  const verdict = row.chip && row.outcome !== "allowed" ? row.chip : undefined;
  const ink = verdict?.tone === "warning" ? colors.status.warningText : colors.text.tertiary;
  return (
    <View role="listitem" style={styles.line} accessible accessibilityLabel={said}>
      <Text variant="footnote" color="tertiary" style={styles.time}>
        {row.time}
      </Text>
      {row.icon ? (
        <Image source={{ uri: row.icon }} style={styles.icon} resizeMode="contain" accessibilityIgnoresInvertColors />
      ) : (
        <View style={styles.icon}>
          <SymbolView
            name={row.folder ? { ios: "folder", android: "folder", web: "folder" } : { ios: "app", android: "apps", web: "apps" }}
            size={ICON}
            tintColor={colors.text.tertiary}
          />
        </View>
      )}
      <Text variant="subheadline" numberOfLines={1} style={styles.label}>
        {row.label}
      </Text>
      {verdict ? (
        <Text variant="footnote" numberOfLines={1} style={[styles.verdict, { color: ink }]}>
          {verdict.word}
        </Text>
      ) : null}
    </View>
  );
}

function Filter({ filter, set }: { filter: ActivityFilter; set: (f: ActivityFilter) => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.filters}>
      <Segmented
        id="activity-filter"
        label={t`Show`}
        value={filter}
        onChange={set}
        options={ACTIVITY_FILTERS.map((value) => ({ value, label: filterWords()[value] }))}
      />
    </View>
  );
}

/** The whole log, by day, under its filter. */
function Full({ log, filter, set, onLess }: { log: ReturnType<typeof useLog>; filter: ActivityFilter; set: (f: ActivityFilter) => void; onLess: () => void }) {
  useLanguageUpdates();
  const name = useAgentName();
  const { days, read, reading, more } = log;
  return (
    <View>
      <Filter filter={filter} set={set} />
      {read === "failed" ? (
        <View>
          <QuietLine text={unreadLine()} />
          <TextAction label={t`Try again`} onPress={() => void readActivity()} busy={reading} />
        </View>
      ) : null}
      {days.length === 0 && read !== undefined && !(more && reading) ? <QuietLine text={lastWordsTogether(emptyLine(filter, name))} /> : null}
      {days.map((day) => (
        <Group key={day.key} title={day.title} plain>
          {day.rows.map((row) => (
            <Line key={row.seq} row={row} />
          ))}
        </Group>
      ))}
      {more && read === "ok" ? (
        <View style={styles.more}>
          <TextAction label={t`Show earlier`} onPress={() => void readOlder()} busy={reading} />
        </View>
      ) : null}
      <View style={styles.more}>
        <TextAction label={t`Show less`} onPress={onLess} />
      </View>
    </View>
  );
}

/**
 * The card under Computer use's status: the last few steps, then Show all, which opens the whole log (by day, with All, Asked and Blocked) in
 * its place. ⌘⇧A opens Computer use with it already open (`?show=activity`).
 */
export function ComputerActivity() {
  useLanguageUpdates();
  const name = useAgentName();
  const asked = useLocalSearchParams<{ show?: string }>().show === "activity";
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [open, setOpen] = useState(asked);
  useEffect(() => {
    if (asked) setOpen(true);
  }, [asked]);
  // one read of the log, whichever of the two is showing; the filter only matters once it is open
  const log = useLog(open ? filter : "all");
  if (open) return <Full log={log} filter={filter} set={setFilter} onLess={() => setOpen(false)} />;
  const empty = log.read !== undefined && log.all.length === 0;
  return (
    <Group title={t`Recent activity`} plain>
      {empty ? (
        <View key="none" style={styles.line}>
          <Text variant="subheadline" color="tertiary">
            {lastWordsTogether(emptyLine("all", name))}
          </Text>
        </View>
      ) : (
        log.all.slice(0, RECENT).map((row) => <Line key={row.seq} row={row} />)
      )}
      {log.all.length > 0 ? <Row key="all" title={t`Show all activity`} expanded={false} onPress={() => setOpen(true)} /> : null}
    </Group>
  );
}

const styles = StyleSheet.create({
  filters: { marginHorizontal: 16, marginTop: 4, marginBottom: 4, alignItems: "flex-start" },
  line: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36, paddingVertical: 6, paddingHorizontal: 16 },
  time: { width: 62, fontVariant: ["tabular-nums"] },
  icon: { width: ICON, height: ICON, alignItems: "center", justifyContent: "center" },
  label: { flex: 1, minWidth: 0 },
  verdict: { flexShrink: 0 },
  more: { marginTop: 4, marginHorizontal: 8, alignItems: "flex-start" },
});
