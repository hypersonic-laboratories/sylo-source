/**
 * HeldDock: an action your Sylo is about to take under a pre-approval, as one line at the conversation's end with the other asks (client protocol,
 * rule 806; ../asks/ChatAsks.tsx): what goes out from which account and in how many seconds, with Cancel; then the receipt every ask ends in
 * ("Pre-approved: sent" with Change settings, which opens that account's pre-approval in Settings, or that nothing was sent), which stays in the
 * conversation (../asks/kept.ts). The same 20 seconds on every device; Cancel from any of them stops it.
 *
 *   ( ✈  Sending email in 17 s              Cancel )
 *   (    From ana@example.com                     )
 *   (✓ Pre-approved: sent   Change settings)
 *   ╭ composer ──────────────────────────────────╮
 *
 * - Heard from the first time this dock is drawn for the chat, for the chat's life (./held-lines.ts): one that went out before then is in the
 *   conversation, as your Sylo says it.
 * - A line that ended stays a while (12 s once sent, 6 s otherwise), then goes; the newest three stand. The lines are the chat's (./held-lines.ts), kept
 *   past this dock, so a hold's Cancel is never lost to the dock being drawn again.
 * - Screen readers hear it arrive and how it ended, not each second.
 * - While it waits, Cancel carries a fuse (ui/Fuse.tsx, polish #18): a ring that burns down to the moment it goes, from the share of the hold still left
 *   when this device first hears of it (a hold another device started arrives part burnt).
 */

import { t } from "@lingui/core/macro";
import { HOLD_MS } from "@sylo/protocol/client/preapproval";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, ReduceMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { distance, radius, useReducedMotion, useTheme } from "@/design";
import { openPreapproval, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { Fuse } from "@/ui/Fuse";
import { swapExit } from "@/ui/swap";
import { useApprovalsChat } from "../approval/source";
import { AskColumn } from "../asks/AskColumn";
import { useCardGround } from "../cards/ground";
import { Receipt } from "../cards/Receipt";
import { appearStyle } from "../motion";
import { endMark, type HeldChat, useHeldLines } from "./held-lines";
import { heldFrom, heldSaid, heldWords } from "./words";

const SEND = { ios: "paperplane", android: "send", web: "send" } as SymbolViewProps["name"];

export function HeldDock({ onGrow }: { onGrow?: () => void }) {
  useLanguageUpdates();
  const chat = useApprovalsChat() as HeldChat | undefined;
  // the chat's own lines, kept past this dock (./held-lines.ts): drawn again, a hold's Cancel is still here
  const lines = useHeldLines(chat);
  const [now, setNow] = useState(() => Date.now());
  const connectors = useConnectorsState(useConnectorsSource());

  // the seconds left, while one waits
  const waiting = lines.some((line) => line.state === "holding");
  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [waiting]);

  const shown = useRef(0);
  useEffect(() => {
    if (lines.length > shown.current) onGrow?.();
    shown.current = lines.length;
  }, [lines.length, onGrow]);

  const reduced = useReducedMotion();
  const { colors, elevation } = useTheme();
  // glass over a picture or the Sylo sky, as every card in the conversation is (../cards/ground)
  const ground = useCardGround("surface");
  if (lines.length === 0) return null;
  return (
    <AskColumn>
      {lines.map((line) => {
        const provider = connectors.accounts.find((account) => account.id === line.connection)?.provider;
        const holding = line.state === "holding";
        const action = holding
          ? { label: t`Cancel`, hint: t`Stops it: nothing is sent`, onPress: () => chat?.cancelHeld?.(line.heldId) }
          : line.state === "sent" && provider !== undefined
            ? { label: t`Change settings`, hint: t`Opens this account's pre-approval in Settings`, onPress: () => openPreapproval(provider) }
            : undefined;
        if (!holding) {
          // ended: the receipt every ask ends in, the same capsule its kept copy is (../cards/Receipt)
          return (
            <Animated.View key={line.heldId} collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
              <Receipt mark={endMark(line)} text={heldWords(line, now)} {...(action ? { actions: [action] } : {})} />
            </Animated.View>
          );
        }
        return (
          <Animated.View key={line.heldId} style={appearStyle(reduced)} exiting={swapExit(reduced ? 0 : distance.micro)}>
            <View style={[styles.chip, { backgroundColor: ground.ground }, ground.edge ?? { boxShadow: elevation.card }]}>
              <SymbolView name={SEND} size={16} tintColor={colors.text.secondary} />
              <View style={styles.words} accessible accessibilityLabel={heldSaid(line, now)}>
                <Text variant="footnote" style={styles.head}>
                  {heldWords(line, now)}
                </Text>
                {heldFrom(line) ? (
                  <Text variant="footnote" color="secondary" numberOfLines={1} ellipsizeMode="middle">
                    {heldFrom(line)}
                  </Text>
                ) : null}
              </View>
              {action ? (
                <PressableScale
                  onPress={action.onPress}
                  pressScale="pressSmall"
                  accessibilityRole="button"
                  accessibilityLabel={action.label}
                  accessibilityHint={action.hint}
                  style={styles.action}
                >
                  <HeldFuse until={line.until} color={colors.accent.text} />
                  <Text variant="footnote" style={[styles.actionWords, { color: colors.accent.text }]}>
                    {action.label}
                  </Text>
                </PressableScale>
              ) : null}
            </View>
          </Animated.View>
        );
      })}
    </AskColumn>
  );
}

/** Cancel's fuse: the share of the hold left now, burning down to nothing at `until`. */
function HeldFuse({ until, color }: { until: number; color: string }) {
  const [first] = useState(() => Math.min(1, Math.max(0, (until - Date.now()) / HOLD_MS)));
  const left = useSharedValue(first);
  useEffect(() => {
    const ms = Math.max(0, until - Date.now());
    left.set(Math.min(1, ms / HOLD_MS));
    left.set(withTiming(0, { duration: ms, easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
  }, [until, left]);
  return <Fuse left={left} color={color} />;
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingStart: 14,
    paddingEnd: 6,
    paddingVertical: 6,
    borderRadius: radius.card,
    borderCurve: "continuous",
  },
  words: { flex: 1 },
  // "Sending in 18 s" counts down: its figures keep one width, so the words after them hold still
  head: { fontWeight: "500", fontVariant: ["tabular-nums"] },
  action: { minHeight: 44, minWidth: 44, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  actionWords: { fontWeight: "600" },
});
