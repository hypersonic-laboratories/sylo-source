/**
 * NotifyDock: the one quiet card that offers notifications, above the composer, at the first moment they matter (core/notifications/offer.ts).
 *
 *   ╭ Turn on notifications so Sylo can tell you when this is done. ╮
 *   ╰ [ Turn on ]  Not now ─────────────────────────────────────────╯
 *   ╭ composer ──────────────────────────────────────────╮
 *
 * - The system's prompt shows only when the person presses Turn on. Not now (or Turn on) ends the card for good: it is shown once on this
 *   device and never comes back, by a timer or at the next task. Settings keeps a Notifications row for the person who wants it later.
 * - It sits where the dock cards sit and gives its room back when it goes; a screen reader hears it once as it arrives.
 */
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { offerIsMoot, offerLine, offerNotNow, offerTurnOn } from "@/core/notifications/offer-words";
import { useNotifications } from "@/core/notifications/use-notifications";
import { announce, distance, layout, radius, useReducedMotion, useTheme } from "@/design";
import { useBarInset } from "@/nav/barInset";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import { Button, Text } from "@/ui";
import { swapExit } from "@/ui/swap";
import { appearStyle } from "../motion";
import { notNow, turnOn } from "./offer-actions";
import { useOffer } from "./offer-store";

export function NotifyDock({ onGrow, answered = false }: { onGrow?: () => void; answered?: boolean }) {
  const open = useOffer((s) => s.open);
  const close = useOffer((s) => s.close);
  const name = useAgentName();
  const reduced = useReducedMotion();
  const { colors, elevation } = useTheme();
  const barInset = useBarInset();
  // The phone is asked again whenever the app comes forward (use-notifications.ts), so a person who allowed notifications in the phone's settings finds the card gone.
  const permission = useNotifications(useSession((s) => s.notifications)).permission;
  const moot = offerIsMoot(permission);
  const words = open === undefined || moot ? undefined : offerLine(open, name, answered);
  useEffect(() => {
    if (moot && open !== undefined) close();
  }, [moot, open, close]);
  const heard = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (words === undefined) {
      heard.current = undefined;
      return;
    }
    onGrow?.();
    if (heard.current === words) return;
    heard.current = words;
    if (Platform.OS === "android") AccessibilityInfo.announceForAccessibility(words);
    else if (Platform.OS !== "web") announce(words);
  }, [words, onGrow]);
  if (words === undefined) return null;
  // the dock sits in the composer's column, as the approval dock does: on iOS that takes the system bar's edges
  const columnPad = Platform.OS === "ios" ? barInset : layout.gutter.compact;
  return (
    <View style={[styles.dock, { marginHorizontal: -columnPad }]}>
      <Animated.View
        style={[appearStyle(reduced), styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}
        exiting={swapExit(reduced ? 0 : distance.micro)}
        accessibilityRole="alert"
        testID="notify-dock"
      >
        <Text variant="subheadline">{words}</Text>
        <View style={styles.actions}>
          <Button variant="secondary" size="card" block={false} label={offerTurnOn()} onPress={() => turnOn(close, useSession.getState().notifications)} />
          <Button variant="ghost" size="card" block={false} label={offerNotNow()} onPress={() => notNow(close)} haptic={null} />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { marginBottom: 8, paddingHorizontal: layout.gutter.compact },
  card: { gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderRadius: radius.card, borderCurve: "continuous" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, marginStart: -4 },
});
