/**
 * The web modal's left pane: "Settings", the tabs, and Sign out at the foot (the founder's reference).
 *
 *   Settings
 *   ⚙  General          ← the lit tab: a filled rounded highlight
 *   ⧉  Connectors
 *   …
 *   ⎋  Sign out           ← at the foot, always
 *
 * - A vertical tablist (WAI-ARIA tabs): Tab enters on the lit tab and leaves to the page; the arrows,
 *   Home and End move between tabs and open each (roving focus: arrow keys inside
 *   composites). Enter and Space open the focused one too.
 * - A tab switch keeps General at the bottom of Settings' stack ([General] or [General, tab]), so
 *   Back, and a window narrowed into the phone's pages, both land on Settings' list.
 * - The tabs sit in groups under quiet labels (./tabs.ts `TAB_GROUPS`): your Sylo's name, Vault, Security; help has a gap, not a label.
 * - Hover only on fine pointers. No motion: a tab switch is instant.
 */
import { useLingui } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

import { concentric, radius, useTheme } from "@/design";
import { CallsSoonSheet } from "@/features/calls/CallsSoonSheet";
import { useCallsComingSoon } from "@/features/calls/live";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";

import { CALLS_SOON } from "../soon";

import { groupTabs, groupTitle, LOG_OUT_ICON, type SettingsTab, type SettingsTabId, tabTitle, useSettingsTabs } from "./tabs";

/** Under this card height the tabs close up (34 pt rows), so the groups, the title and Sign out still fit. */
const COMPACT_BELOW = 590;

/** The pane's inset around the tabs; a tab's corner nests inside the card's (28 − 12). */
const PAD = 12;
const TAB_CORNER = concentric(radius.panel, PAD);

/** Hover is for a mouse or a trackpad, never a finger (hover gated to fine pointers). */
const FINE_POINTER = Platform.OS === "web" && typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Open a tab: General is Settings' first page; any other tab sits on it. */
export function openTab(t: SettingsTab) {
  router.dismissTo("/settings" as Href);
  if (t.id !== "general") router.push(t.href);
}

export function Sidebar({ tab, height }: { tab: SettingsTabId | null; height: number }) {
  const { colors } = useTheme();
  const { t: say } = useLingui();
  const tabs = useSettingsTabs();
  const name = useAgentName();
  // Phone calls while they are tested: greyed, and a press opens the Coming soon sheet instead of the tab (features/calls/live)
  const callsSoon = useCallsComingSoon();
  const [callsSheet, setCallsSheet] = useState(false);
  const soon = (t: SettingsTab) => callsSoon && t.id === "phone";
  // the arrows open each tab they reach, so they pass over one that is coming soon
  const opens = tabs.filter((t) => !soon(t));
  // a short window (a laptop with its browser's bars): the tabs close up so all ten and Sign out fit
  const compact = height < COMPACT_BELOW;

  const go = (t: SettingsTab) => {
    if (t.id === tab) {
      // the tab's own page again (from a page pushed inside it, e.g. a card's page in Wallet)
      router.dismissTo(t.href);
      return;
    }
    openTab(t);
  };

  // roving focus: the arrows move between tabs and open each (automatic activation)
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const i = opens.findIndex((t) => t.id === tab);
    const to =
      e.key === "ArrowDown"
        ? i + 1
        : e.key === "ArrowUp"
          ? i < 0
            ? opens.length - 1
            : i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? opens.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = opens[(to + opens.length) % opens.length];
    // the web only (the sidebar is the web's): each tab carries its id as the element's
    document.getElementById(tabElementId(next.id))?.focus();
    openTab(next);
  };

  return (
    <View style={[styles.side, { height }]}>
      <Text variant="title.2" accessibilityRole="header" style={styles.title}>
        {say`Settings`}
      </Text>
      {/* tall windows show every tab; a short one scrolls them, with Sign out still at the foot */}
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
        <View role="tablist" aria-orientation="vertical" aria-label={say`Settings`} {...({ onKeyDown } as object)} style={styles.tabs}>
          {groupTabs(tabs).map((group) => {
            const label = groupTitle(group.key, name);
            return (
              <Fragment key={group.key}>
                {/* a quiet label over the group (a screen reader hears each tab by its own name), or a gap where the group has none */}
                {label ? (
                  <Text variant="footnote" color="tertiary" numberOfLines={1} aria-hidden style={[styles.groupLabel, compact && styles.groupLabelCompact]}>
                    {label}
                  </Text>
                ) : group.key !== "general" ? (
                  <View style={compact ? styles.groupGapCompact : styles.groupGap} />
                ) : null}
                {group.tabs.map((t) => (
                  <SideRow
                    key={t.id}
                    id={tabElementId(t.id)}
                    icon={t.icon}
                    title={tabTitle(t.id)}
                    selected={t.id === tab}
                    // with none lit (a page no tab owns) the first is the way in, so the tabs stay reachable by Tab
                    tabbable={t.id === tab || (tab === null && t === tabs[0])}
                    compact={compact}
                    soon={soon(t)}
                    onPress={() => (soon(t) ? setCallsSheet(true) : go(t))}
                  />
                ))}
              </Fragment>
            );
          })}
        </View>
      </ScrollView>
      <View style={[styles.foot, { borderTopColor: colors.separator }]}>
        <SideRow
          icon={LOG_OUT_ICON}
          title={say`Sign out`}
          selected={false}
          compact={compact}
          onPress={() => router.push("/settings/logout" as Href)}
          hint={say`Asks first`}
          button
        />
      </View>
      {callsSheet ? <CallsSoonSheet onClose={() => setCallsSheet(false)} /> : null}
    </View>
  );
}

/** A tab's element id (focus moves by it; the pane can name its tab). */
export const tabElementId = (id: SettingsTabId) => `settings-tab-${id}`;

function SideRow({
  id,
  icon,
  title,
  selected,
  tabbable = selected,
  onPress,
  hint,
  button = false,
  compact = false,
  soon = false,
}: {
  id?: string;
  icon: SettingsTab["icon"];
  title: string;
  selected: boolean;
  /** In the Tab order (roving focus): the lit tab. */
  tabbable?: boolean;
  onPress: () => void;
  hint?: string;
  button?: boolean;
  compact?: boolean;
  /** Coming soon: greyed with the words at its end, and still pressed (its press says so); its words carry it to a screen reader. */
  soon?: boolean;
}) {
  const { colors, isDark } = useTheme();
  const [hovered, setHovered] = useState(false);
  // the lit tab: a filled highlight that reads on the pane in both themes (a raised white in light,
  // a lifted grey in dark); hover is the quieter step of the same
  const lit = isDark ? colors.bg.muted : colors.bg.surface;
  const hover = isDark ? colors.bg.surface : colors.bg.muted;
  const glyphTint = soon ? colors.text.disabled : (selected && colors.text.primary) || colors.text.secondary;
  return (
    <PressableScale
      nativeID={id}
      onPress={onPress}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      pressScale="pressLarge"
      accessibilityRole={button ? "button" : "tab"}
      accessibilityLabel={soon ? CALLS_SOON.label(title) : title}
      accessibilityHint={soon ? CALLS_SOON.hint : hint}
      accessibilityState={button ? undefined : { selected }}
      // react-native-web reads aria-* props, not accessibilityState: the lit tab says so on the web too
      aria-selected={button ? undefined : selected}
      // roving focus: only the lit tab is in the Tab order; the arrows reach the rest
      {...(button ? null : { focusable: tabbable, tabIndex: tabbable ? 0 : -1 })}
      style={[
        styles.row,
        compact && styles.rowCompact,
        selected ? { backgroundColor: lit, boxShadow: isDark ? undefined : `0 0 0 1px ${colors.border.subtle}` } : hovered ? { backgroundColor: hover } : null,
      ]}
    >
      <SymbolView name={icon} size={20} weight="regular" tintColor={glyphTint} />
      <Text variant="callout" style={[styles.label, soon ? { color: colors.text.disabled } : null]} numberOfLines={1}>
        {title}
      </Text>
      {soon ? (
        <Text variant="footnote" color="tertiary" numberOfLines={1}>
          {CALLS_SOON.detail}
        </Text>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  // the title's line centred 32 below the card's top, as the pane's title (its top is 64 tall)
  side: { width: 260, paddingTop: 18, paddingBottom: PAD },
  // on the tabs' glyph edge (the pane's 12 + a tab's 12)
  title: { marginHorizontal: PAD * 2, marginBottom: 10 },
  list: { flex: 1 },
  listContent: { paddingHorizontal: PAD, paddingBottom: 8 },
  tabs: { gap: 2 },
  // on the tabs' words (a tab's 12 + its 20 glyph + 12), a breath above its group and closer to it than to the group before
  groupLabel: { marginTop: 10, marginBottom: 2, paddingHorizontal: PAD },
  groupLabelCompact: { marginTop: 6, marginBottom: 0 },
  groupGap: { height: 10 },
  groupGapCompact: { height: 6 },
  foot: { paddingHorizontal: PAD, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 36,
    paddingHorizontal: PAD,
    paddingVertical: 6,
    borderRadius: TAB_CORNER,
    borderCurve: "continuous",
  },
  rowCompact: { minHeight: 34, paddingVertical: 5 },
  label: { flex: 1 },
});
