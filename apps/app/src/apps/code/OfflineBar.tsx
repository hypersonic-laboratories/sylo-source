/**
 * What the top of a thread says while its computer (or the link to your Sylo) is away: a small card under the header, over the rows and touching none of them.
 * What is on screen stays, the field stays open, and the words written now wait in the outbox and go, in order, when it is back (./store.ts `flushQueued`).
 */
import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";

/** How long a computer must be away before the thread says so: a reconnect inside it shows nothing. */
export const OFFLINE_BAR_AFTER_MS = 2000;

/** True once `on` has held for `ms` without a break. */
export function useHeldFor(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

/** The gap kept under the bar (it sits flush under the header): the list starts this far below the card, so the first row is never under it. */
export const BAR_GAP = 8;

export function OfflineBar({
  computer,
  unreachable,
  top,
  onHeight,
}: {
  readonly computer: string;
  readonly unreachable: boolean;
  readonly top: number;
  /** The card's measured height, which the list's top inset follows while the bar shows. */
  readonly onHeight: (height: number) => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const words = unreachable
    ? t`Can’t reach your Sylo. What you send goes when you’re back online.`
    : t`${computer} is offline. What you send goes when it’s back.`;
  return (
    <View pointerEvents="none" style={[styles.wrap, { top }]}>
      <View
        testID="code-offline-bar"
        onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card, borderRadius: radius.card }]}
      >
        <Text variant="footnote" color="secondary" align="center">
          {words}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center", paddingHorizontal: 16 },
  card: { maxWidth: 520, paddingHorizontal: 14, paddingVertical: 8, borderCurve: "continuous" },
});
