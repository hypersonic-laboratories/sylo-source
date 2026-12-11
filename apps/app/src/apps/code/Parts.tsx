/**
 * The small pieces Remote's screens share: the top bar, a session's mark, an empty or unwell state, and the unread rule.
 *
 *   ┌───────────────────────────────────────┐
 *   │ (‹)  Sessions                   (⚙)(✎) │   Bar: a glass back circle, the title, what acts on the right
 *   └───────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, GlassIconButton, Text } from "@/ui";
import type { CodeState } from "./model";

const sym = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/**
 * The top bar of Remote's own screens (the sessions, its settings, the first state): a glass back circle, the title, and what acts on the right. A thread
 * has the chat's own header instead (RemoteThread.tsx).
 */
export function Bar({
  title,
  right,
  front = false,
}: {
  title: string;
  right?: ReactNode /** Remote's first screen: nowhere to go back to. */;
  front?: boolean;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
      <View style={styles.side}>
        {front ? null : <GlassIconButton symbol="chevron.backward" fallback="arrow_back" label={t`Back`} onPress={leaveTo} raised />}
      </View>
      <View style={styles.titles} accessibilityRole="header">
        <Text variant="headline" align="center">
          {title}
        </Text>
      </View>
      <View style={[styles.side, styles.sideEnd]}>{right}</View>
    </View>
  );
}

/** Back from one of Remote's own screens: where the person came from, or, with nowhere to go back to (a link), Remote's front. */
export function leaveTo(): void {
  if (router.canGoBack()) router.back();
  else router.replace("/code");
}

/** A session's one mark, the first that is true (Sylo RS's rule): working spins, a question that waits on you is amber, a reply you have not seen is blue. */
export function Mark({ state, unread }: { state: CodeState; unread: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (state === "working") return <ActivityIndicator size="small" color={colors.text.secondary} style={styles.mark} accessibilityLabel={t`Working`} />;
  if (state === "asking") {
    return (
      <View style={styles.mark} accessibilityLabel={t`Needs you`}>
        <View style={[styles.dot, { backgroundColor: colors.status.warningSolid }]} />
      </View>
    );
  }
  if (state === "needs_computer") {
    return (
      <View style={styles.mark} accessibilityLabel={t`Waiting at your computer`}>
        <SymbolView name={sym("desktopcomputer", "desktop_windows")} size={16} tintColor={colors.status.warningSolid} />
      </View>
    );
  }
  if (state === "offline") {
    return (
      <View style={styles.mark} accessibilityLabel={t`Mac idle`}>
        <View style={[styles.ring, { borderColor: colors.presence.offline }]} />
      </View>
    );
  }
  if (unread) {
    return (
      <View style={styles.mark} accessibilityLabel={t`New reply`}>
        <View style={[styles.dot, { backgroundColor: colors.accent.solid }]} />
      </View>
    );
  }
  if (state === "ended" || state === "waiting") {
    return (
      <View style={styles.mark} accessibilityLabel={t`Done`}>
        <SymbolView name={sym("checkmark.circle", "check_circle")} size={16} tintColor={colors.text.tertiary} />
      </View>
    );
  }
  return <View style={styles.mark} />;
}

/** A calm block for a state with nothing to list: what this place is, what fills it, and at most one act. */
export function Notice({
  icon,
  title,
  line,
  action,
  onAction,
  second,
  onSecond,
  tone = "plain",
  below,
}: {
  icon: SymbolViewProps["name"];
  title: string;
  line: string;
  action?: string;
  onAction?: () => void;
  second?: string;
  onSecond?: () => void;
  tone?: "plain" | "warn";
  /** Under the words and the acts: a control that belongs to the notice (the Mac's own switch). */
  below?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <View style={[styles.disc, { backgroundColor: tone === "warn" ? colors.status.warningSubtle : colors.bg.sunken }]}>
        <SymbolView name={icon} size={22} weight="regular" tintColor={tone === "warn" ? colors.status.warningText : colors.text.secondary} />
      </View>
      <Text variant="headline" align="center" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="subheadline" color="secondary" align="center" style={styles.noticeLine}>
        {line}
      </Text>
      {action && onAction ? <Button label={action} onPress={onAction} block={false} style={styles.noticeAction} /> : null}
      {second && onSecond ? <Button label={second} variant="ghost" onPress={onSecond} block={false} /> : null}
      {below}
    </View>
  );
}

export const icons: Record<
  "computer" | "key" | "plug" | "chat" | "new" | "wrench" | "check" | "chevronRight" | "chevronDown" | "stop" | "send" | "folder" | "archive" | "unarchive",
  SymbolViewProps["name"]
> = {
  computer: sym("desktopcomputer", "desktop_windows"),
  key: sym("key", "key"),
  plug: sym("bolt.horizontal", "bolt"),
  chat: sym("text.bubble", "chat_bubble"),
  new: sym("square.and.pencil", "edit_square"),
  wrench: sym("wrench", "build"),
  check: sym("checkmark.circle", "check_circle"),
  chevronRight: sym("chevron.right", "chevron_right"),
  chevronDown: sym("chevron.down", "expand_more"),
  stop: sym("stop.fill", "stop"),
  send: sym("arrow.up", "arrow_upward"),
  folder: sym("folder", "folder"),
  archive: sym("archivebox", "archive"),
  unarchive: sym("tray.and.arrow.up", "unarchive"),
};

const MARK = 22;

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingBottom: 8, gap: 8, minHeight: 56 },
  side: { minWidth: layout.hit * 2 + 8, flexDirection: "row", alignItems: "center", justifyContent: "flex-start", gap: 8 },
  sideEnd: { justifyContent: "flex-end" },
  titles: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center" },
  mark: { width: MARK, height: MARK, alignItems: "center", justifyContent: "center" },
  dot: { width: 10, height: 10, borderRadius: 5 },
  ring: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  notice: { alignItems: "center", gap: 8, paddingHorizontal: 32, paddingVertical: 40 },
  disc: { width: 52, height: 52, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  noticeLine: { maxWidth: 340 },
  noticeAction: { marginTop: 12 },
});
