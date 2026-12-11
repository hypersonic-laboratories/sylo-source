/**
 * The Remote sidebar's computer switch, in the Sessions header: a pill naming the chosen computer that opens a menu of All and every linked computer. Each computer
 * says how it stands in words under its name (./readiness.ts: amber for what only the person can fix, grey for away and for a limit that ends by itself), and the
 * pill carries a dot while some other computer needs the person. With All chosen and more than one computer linked, a strip under the header names each computer that
 * needs the person, one tap to choose it.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { FloatScope, radius, useTheme } from "@/design";
import { SECTION_H } from "@/features/sidechats/sidebar-layout";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text, useWell } from "@/ui";
import { ALL, type Machine, pickMachine } from "./machine";
import { needsPerson, readinessWords, showsStrip, type Tone } from "./readiness";
import { useClock } from "./useClock";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

interface Entry {
  readonly id: string;
  readonly label: string;
  readonly machine?: Machine | undefined;
  readonly count: number;
}

/** The mark of a computer: a ring when it is offline, an amber dot when it needs access, nothing otherwise. */
function Mark({ machine }: { machine: Machine | undefined }) {
  const { colors } = useTheme();
  const tone = machine ? toneOf(machine) : "none";
  if (tone === "away") return <View style={[styles.ring, { borderColor: colors.presence.offline }]} />;
  if (tone === "attention") return <View style={[styles.dot, { backgroundColor: colors.status.warningSolid }]} />;
  if (tone === "wait") return <View style={[styles.dot, { backgroundColor: colors.presence.offline }]} />;
  return null;
}

const toneOf = (m: Machine): Tone => readinessWords(m.readiness, m.label, 0).tone;
const machineStatus = (m: Machine, now: number): string | undefined => readinessWords(m.readiness, m.label, now).status;

/** The colour of a computer's words under its name: amber for what only the person can fix, quiet otherwise. */
function useStatusColor() {
  const { colors } = useTheme();
  return (m: Machine | undefined) => (m && toneOf(m) === "attention" ? colors.status.warningText : colors.text.tertiary);
}

const entryLabel = (e: Entry) => {
  const status = e.machine ? machineStatus(e.machine, Date.now()) : undefined;
  const count = e.count;
  return status ? t`${e.label}, ${status}, ${count} sessions` : t`${e.label}, ${count} sessions`;
};

export function MachinePicker({ machines, pick, total }: { machines: Machine[]; pick: string; total: number }) {
  useLanguageUpdates();
  // no computer yet: the sidebar says so itself and draws no picker
  if (machines.length === 0) return null;
  const entries: Entry[] = [{ id: ALL, label: t`All`, count: total }, ...machines.map((m) => ({ id: m.id, label: m.label, machine: m, count: m.count }))];
  const current = entries.find((e) => e.id === pick) ?? entries[0]!;
  return <MenuButton entries={entries} current={current} strip={showsStrip(current.id, ALL, machines.length)} />;
}

/** One pill in the section's header naming the chosen computer in full that opens the list of computers under it, each with its state word, count and mark. */
function MenuButton({ entries, current, strip }: { entries: Entry[]; current: Entry; strip: boolean }) {
  const { colors } = useTheme();
  const well = useWell();
  const [open, setOpen] = useState(false);
  // the dot is for a computer that needs access and is not the one being shown: with All chosen every computer is shown, but the pill names no one, so it still counts
  const now = useClock(true, 60_000);
  const needing = entries.filter((e) => e.machine && needsPerson(e.machine.readiness) && e.id !== current.id);
  const names = needing.map((e) => e.label).join(" · ");
  const shown = current.id === ALL ? t`all computers` : current.label;
  const label = needing.length > 0 ? t`Showing ${shown}, ${names} needs you` : t`Showing ${shown}`;
  return (
    <View style={styles.layer}>
      <View style={styles.head}>
        <PressableScale
          testID="machine-menu"
          onPress={() => setOpen(!open)}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={open ? t`Closes the list of computers` : t`Chooses which computer’s sessions to list`}
          accessibilityState={{ expanded: open }}
          style={styles.menuHit}
        >
          <View style={[styles.menuButton, { backgroundColor: well }]}>
            <Text variant="footnote" numberOfLines={1} style={[styles.menuWord, { color: colors.text.primary }]}>
              {current.id === ALL ? t`All` : current.label}
            </Text>
            {needing.length > 0 && !open ? <View style={[styles.dot, { backgroundColor: colors.status.warningSolid }]} /> : null}
            <SymbolView name={sym(open ? "chevron.up" : "chevron.down", open ? "expand_less" : "expand_more")} size={12} tintColor={colors.text.tertiary} />
          </View>
        </PressableScale>
      </View>
      {strip && !open ? <Strip entries={entries.filter((e) => e.machine && needsPerson(e.machine.readiness))} now={now} /> : null}
      {open ? (
        <FloatScope>
          <MachineList entries={entries} current={current} now={now} close={() => setOpen(false)} />
        </FloatScope>
      ) : null}
    </View>
  );
}

/** The list of computers under the pill: it lies over the sessions, so on the Sylo sky it takes its own opaque ground (FloatScope). */
function MachineList({ entries, current, now, close }: { entries: Entry[]; current: Entry; now: number; close: () => void }) {
  const { colors, elevation } = useTheme();
  const statusColor = useStatusColor();
  return (
    <View style={[styles.menu, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]} accessibilityRole="menu">
      {entries.map((e) => {
        const on = e.id === current.id;
        const status = e.machine ? machineStatus(e.machine, now) : undefined;
        const away = e.machine !== undefined && toneOf(e.machine) === "away";
        return (
          <PressableScale
            key={e.id}
            testID={`machine-${e.id}`}
            onPress={() => {
              pickMachine(e.id);
              close();
            }}
            pressScale="pressSmall"
            accessibilityRole="menuitem"
            accessibilityLabel={entryLabel(e)}
            accessibilityState={{ selected: on }}
            style={[styles.menuRow, away ? styles.dimmed : null]}
          >
            <View style={styles.check}>{on ? <SymbolView name={sym("checkmark", "check")} size={14} tintColor={colors.text.primary} /> : null}</View>
            <View style={styles.rowIcon}>
              <SymbolView
                name={e.id === ALL ? sym("square.stack", "stack") : sym("desktopcomputer", "desktop_windows")}
                size={20}
                tintColor={colors.text.secondary}
              />
              {e.machine && toneOf(e.machine) !== "none" ? (
                <View style={[styles.iconMark, { backgroundColor: colors.bg.surface }]}>
                  <Mark machine={e.machine} />
                </View>
              ) : null}
            </View>
            <View style={styles.grow}>
              <Text variant="subheadline" numberOfLines={1} style={{ color: away ? colors.text.tertiary : colors.text.primary }}>
                {e.id === ALL ? t`All computers` : e.label}
              </Text>
              {status ? (
                <Text variant="footnote" numberOfLines={1} style={{ color: statusColor(e.machine) }}>
                  {status}
                </Text>
              ) : null}
            </View>
            <Text variant="footnote" style={[styles.count, { color: colors.text.tertiary }]}>
              {e.count}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

/** B with the strip: what only the person can fix stays in view under the header, one line a computer, so the pill's dot is never the only sign. */
function Strip({ entries, now }: { entries: Entry[]; now: number }) {
  const { colors } = useTheme();
  if (entries.length === 0) return null;
  return (
    <View style={[styles.strip, { backgroundColor: colors.status.warningSubtle }]}>
      {entries.map((e) => {
        const stripStatus = e.machine ? (machineStatus(e.machine, now) ?? "") : "";
        return (
          <PressableScale
            key={e.id}
            testID={`strip-${e.id}`}
            onPress={() => pickMachine(e.id)}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`${e.label}, ${stripStatus}`}
            style={styles.stripRow}
          >
            <View style={[styles.dot, { backgroundColor: colors.status.warningSolid }]} />
            <Text variant="footnote" style={[styles.grow, { color: colors.text.primary }]}>
              <Text variant="footnote" style={{ fontWeight: "600", color: colors.text.primary }}>
                {e.label}
              </Text>
              {stripStatus ? ` · ${stripStatus}` : ""}
            </Text>
            <SymbolView name={sym("chevron.right", "chevron_right")} size={11} tintColor={colors.status.warningText} />
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { width: 7, height: 7, borderRadius: 4 },
  ring: { width: 7, height: 7, borderRadius: 4, borderWidth: 1.5 },
  // the pill alone, at the start where the list's name stood (the groups under it name themselves)
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    paddingStart: 4,
    paddingEnd: 16,
    paddingTop: 4,
    minHeight: SECTION_H,
  },
  // above the groups after it, so its menu floats over them
  layer: { zIndex: 20 },
  dimmed: { opacity: 0.55 },
  // the touch target is 44 high and the pill inside it stays 32
  menuHit: { minHeight: 44, justifyContent: "center", flexShrink: 0 },
  menuButton: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, minHeight: 32, borderRadius: radius.full },
  menuWord: { fontWeight: "600" },
  // over the list under it, not pushing it down: the sidebar's other menus float the same way
  menu: { position: "absolute", top: "100%", start: 4, end: 8, zIndex: 20, borderRadius: 14, paddingVertical: 4 },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, minHeight: 44, paddingVertical: 4 },
  check: { width: 16, alignItems: "center" },
  grow: { flexGrow: 1, flexShrink: 1 },
  count: { minWidth: 18, textAlign: "right" },
  strip: { marginHorizontal: 16, marginBottom: 8, borderRadius: 12, paddingVertical: 2 },
  stripRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, minHeight: 44 },
  rowIcon: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  iconMark: { position: "absolute", bottom: -1, right: -3, width: 11, height: 11, borderRadius: 6, alignItems: "center", justifyContent: "center" },
});
