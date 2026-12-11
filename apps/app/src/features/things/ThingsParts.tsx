/**
 * What Things' two layouts share around the list: the list's small print, the empty state, what the list says when it can't be read, and
 * the Undo toast. Every word and every act comes from the screen's source (./shape.ts).
 */
import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { announce, useScreenFocused, useTheme } from "@/design";
import { unbroken } from "@/features/chat/cards/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { SyloPresence } from "@/presence";
import { EmptyArt, useEmptyArt } from "@/presence/media/EmptyArt";
import { Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import type { ThingsSource } from "./shape";

/** Undo for the last change that can be taken back, wherever it was made. Nothing shows where nothing can be. */
export function ThingsToast({ undo, only, bottom }: { undo: ThingsSource["undo"] /** Only for this thing (its own page). */; only?: string; bottom: number }) {
  useLanguageUpdates();
  const shown = undo && (only === undefined || undo.thingId === only) ? undo : null;
  return <Toast message={shown?.message ?? null} action={{ label: t`Undo`, onPress: () => undo?.run() }} onDone={() => undo?.dismiss()} bottom={bottom} />;
}

/** What closes the list: its small print, where the build has any. Nothing at all where it has none. */
export function Footnote({ source, empty }: { source: ThingsSource; empty: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const footnote = source.words.footnote(empty);
  if (!footnote) return null;
  return (
    <View style={styles.section}>
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
        {unbroken(footnote, true)}
      </Text>
    </View>
  );
}

/** Empty: what this place is and what fills it. The hedgehog's idle life is the one loop; filmed, its scene in clay. */
export function Empty({ words }: { words: ThingsSource["words"] }) {
  useLanguageUpdates();
  const art = useEmptyArt();
  return (
    <View style={styles.empty}>
      {art ? <EmptyArt name="things-empty" /> : <SyloPresence size={96} />}
      <Text variant="title.2" align="center" accessibilityRole="header" style={styles.emptyTitle}>
        {words.emptyTitle}
      </Text>
      <Text variant="callout" color="secondary" align="center" lineBreakStrategyIOS="push-out" style={styles.emptyLede}>
        {unbroken(words.emptyLede, true)}
      </Text>
    </View>
  );
}

/**
 * The list can't be read right now: why, in words, in place of the lede's promise. What was last read still shows under it. Heard when it
 * comes: a live region on Android and the web, spoken on iOS (which reads none), and only while its screen is the one on screen.
 */
export function Unavailable({ words }: { words: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const focused = useScreenFocused();
  const toldRef = useRef<string | null>(null);
  useEffect(() => {
    if (toldRef.current === words) return;
    toldRef.current = words;
    if (focused) announce(words, { shownIn: "live-region" });
  }, [words, focused]);
  return (
    <View style={[styles.unavailable, { backgroundColor: colors.bg.sunken }]} accessibilityLiveRegion="polite" {...LIVE} accessible accessibilityLabel={words}>
      <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
        {unbroken(words, true)}
      </Text>
    </View>
  );
}

/** react-native-web: a polite live region, as accessibilityLiveRegion is on Android. */
const LIVE = { "aria-live": "polite" } as object;

const styles = StyleSheet.create({
  section: { marginTop: 28 },
  rule: { height: StyleSheet.hairlineWidth, marginBottom: 16 },
  empty: { alignItems: "center", paddingTop: 32 },
  emptyTitle: { marginTop: 24 },
  emptyLede: { marginTop: 8, maxWidth: 340 },
  unavailable: { marginTop: 12, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 16, borderCurve: "continuous", maxWidth: 520 },
});
