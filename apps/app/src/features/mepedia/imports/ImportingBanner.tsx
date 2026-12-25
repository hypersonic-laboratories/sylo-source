/**
 * The import's bar, slim, at the top of Mepedia while memories are being brought in, and after, until it is let go of: one line of what is
 * happening, a thin track under it, and a press anywhere on it opens the Import in progress view (/mepedia/importing). Nothing here blocks
 * anything: the person goes on using the app, and the bar goes on filling.
 *
 *   ┌ [logo]  Reading 42 of 150 · 31 facts                      › ┐
 *   │ ████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * - The track is the import's real fraction (./live-view). Its words are the server's status (./status-view). Where there is nothing to count yet (no chunks known, a paste of one part) it
 *   has no fill and the line says what is happening, never an invented number.
 * - A finished import keeps the bar with its outcome ("922 facts on 310 pages") and a way to let it go; one still going has none.
 * - Mounted only where there is something to say: `ImportingBanner` asks the cheap question first, so no notes or pages are read for it
 *   while nothing is importing.
 */

import { t } from "@lingui/core/macro";
import { router, useGlobalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { announce, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { AssistantLogo } from "../AssistantLogo";
import { barLabel, type ImportLive, titleOf } from "./live-view";
import { importingHref } from "./routes";
import { dismissImport, useImportCandidate, useImportLive } from "./use-import-live";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ ? (require("./dev-live") as typeof import("./dev-live")) : undefined;

/** The bar when there is an import to say anything of; nothing otherwise. */
export function ImportingBanner() {
  const candidate = useImportCandidate();
  // dev, sample-data build only: the bar in a made-up state for a headless capture (./dev-live)
  const { importbar } = useGlobalSearchParams<{ importbar?: string }>();
  const made = typeof importbar === "string" ? samples?.devBar(importbar) : undefined;
  if (made !== undefined) return <Bar view={made} />;
  return candidate ? <LiveBar /> : null;
}

function LiveBar() {
  const view = useImportLive();
  return view === undefined ? null : <Bar view={view} />;
}

/** The bar's title: the server's for the import (what is going on, and once it is over what came of it), the device's own while it is only sending. */
export const bannerTitle = (view: Pick<ImportLive, "phase" | "title" | "going">): string => titleOf(view);

export function Bar({ view, onOpen = () => router.push(importingHref(view.source)) }: { view: ImportLive; onOpen?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fill = useSharedValue(view.fraction ?? 0);
  useEffect(() => {
    fill.set(reduced ? (view.fraction ?? 0) : withTiming(view.fraction ?? 0, { duration: 260 }));
  }, [view.fraction, reduced, fill]);
  const track = useAnimatedStyle(() => ({ width: `${Math.round(fill.get() * 1000) / 10}%` }));
  useEffect(() => {
    announce(barLabel(view));
    // said once for each import and each phase, not for each count
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.key, view.phase]);
  const ended = view.phase === "done" || view.phase === "cut" || view.phase === "stopped" || view.phase === "failed" || view.phase === "forgotten";
  const now = view.fraction === undefined ? undefined : Math.round(view.fraction * 100);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      <View style={styles.row}>
        <PressableScale
          onPress={onOpen}
          haptic="select"
          pressScale="pressLarge"
          accessibilityRole="button"
          accessibilityLabel={barLabel(view)}
          accessibilityHint={t`Opens the import in progress`}
          containerStyle={styles.grow}
          style={styles.words}
        >
          {view.from !== undefined ? (
            <AssistantLogo from={view.from} size={28} />
          ) : (
            <View style={[styles.mark, { backgroundColor: colors.bg.sunken }]} accessible={false}>
              <SymbolView
                name={{ ios: "square.and.arrow.down", android: "download", web: "download" }}
                size={14}
                weight="semibold"
                tintColor={colors.text.secondary}
              />
            </View>
          )}
          <View style={styles.grow}>
            {ended ? (
              <Text variant="footnote" color="secondary" numberOfLines={1}>
                {bannerTitle(view)}
              </Text>
            ) : null}
            <Text variant="subheadline.strong" numberOfLines={1} style={styles.tabular}>
              {view.line}
            </Text>
          </View>
          {(view.going && view.fraction === undefined) || view.phase === "writing" ? (
            <ActivityIndicator size="small" color={colors.text.secondary} accessible={false} />
          ) : null}
          {ended ? null : (
            <SymbolView
              name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
              size={12}
              weight="semibold"
              tintColor={colors.text.tertiary}
            />
          )}
        </PressableScale>
        {ended && view.source !== undefined ? (
          <PressableScale
            onPress={() => dismissImport(view.source ?? "")}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Dismiss`}
            hitSlop={8}
            style={[styles.dismiss, { backgroundColor: colors.bg.sunken }]}
          >
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={11} weight="bold" tintColor={colors.text.secondary} />
          </PressableScale>
        ) : null}
      </View>
      <View
        style={[styles.track, { backgroundColor: colors.bg.sunken }]}
        accessibilityRole="progressbar"
        accessibilityValue={now === undefined ? undefined : { min: 0, max: 100, now }}
      >
        <Animated.View style={[styles.fill, { backgroundColor: ended && view.phase !== "done" ? colors.text.tertiary : colors.accent.solid }, track]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 10,
    gap: 6,
    marginTop: 4,
    marginBottom: 12,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1 },
  words: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  mark: { width: 28, height: 28, borderRadius: 8, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
  dismiss: { width: 28, height: 28, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  track: { height: 3, borderRadius: 2, overflow: "hidden" },
  fill: { height: 3, borderRadius: 2 },
});
