/**
 * CallAskBlock: what your Sylo asks you mid-call, drawn once at the foot of the chat (features/call/ask-fold.ts says which row draws it): the
 * question, its quick replies stacked, how long the business holds, and that a reply in the chat works too. It stands in for your
 * Sylo's message and its choice card, which say the same; the call's card above keeps to the call and its time.
 *
 *   ╭────────────────────────────────────────╮
 *   │ (?) Sylo needs you            1:06 left │
 *   │ BlueWave can start Thursday at 9 AM or  │
 *   │ Friday at 2 PM. Which works?            │
 *   │ [        Thursday 9 AM         ]        │  one reply to a line, full width, however many and however long
 *   │ [         Friday 2 PM          ]        │
 *   │ [         Either works         ]        │
 *   │ Or reply in the chat.                   │
 *   ╰────────────────────────────────────────╯
 *
 * A quick reply answers the ask's choice card, as a tap on it does (it approves nothing, rule 37); once the call takes the answer the block
 * goes, and the chosen reply shows as the person's message.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce } from "@/core/platform/announce";
import { haptic, radius, useTheme } from "@/design";
import { askLeft } from "@/features/call/model";
import { useCall } from "@/features/call/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useOwnsLight } from "../../light";
import { CardShell } from "../CardShell";

const ASK_GLYPH = { ios: "questionmark.bubble", android: "contact_support", web: "contact_support" } as const;
/** How long before the business stops holding a screen reader is told the ask again, once (ms). */
const NEAR_END_MS = 15_000;

export function CallAskBlock({ callId, turnId, name }: { callId: string; turnId: string; name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const ask = useCall((s) => (s.calls[callId]?.call.state === "asking" ? s.calls[callId]?.call.ask : undefined));
  const moving = useOwnsLight("approval", turnId);
  const [picked, setPicked] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // the clock runs only while there is an ask to count down: the block stays mounted after it goes, and its interval ticked on for good
  const asking = ask !== undefined;
  useEffect(() => {
    if (!asking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [asking]);
  // the countdown is not a live region (read out every second, it talked over everything): a screen reader hears the ask again once, near its end
  const nearEnd = ask !== undefined && ask.until - now <= NEAR_END_MS;
  const told = useRef<number | null>(null);
  useEffect(() => {
    if (!nearEnd || !ask || told.current === ask.id) return;
    told.current = ask.id;
    const left = askLeft(ask.until, Date.now());
    announce(t`${name} needs you. ${{ question: ask.question }} ${left}.`);
  }, [nearEnd, ask, name]);
  if (!ask) return null;
  const left = askLeft(ask.until, now);
  return (
    <CardShell
      outcome={null}
      receipts={{}}
      beam={{ active: picked === null, moving }}
      shape="panel"
      accessibilityLabel={t`${name} needs you. ${{ question: ask.question }} ${left}.`}
    >
      <View style={styles.head}>
        <View style={[styles.disc, { backgroundColor: colors.status.warningSubtle }]}>
          <SymbolView name={ASK_GLYPH} size={16} weight="semibold" tintColor={colors.status.warningText} />
        </View>
        <Text variant="subheadline.strong" style={styles.flex}>
          {t`${name} needs you`}
        </Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {left}
        </Text>
      </View>
      <Text variant="body">{ask.question}</Text>
      {ask.options.length > 0 ? (
        <View style={styles.column} accessibilityRole="list">
          {ask.options.map((option) => {
            const chosen = picked === option;
            return (
              <PressableScale
                key={option}
                onPress={
                  picked === null
                    ? () => {
                        haptic("select");
                        setPicked(option);
                        useCall.getState().answer(callId, { ask: ask.id, reply: option });
                      }
                    : undefined
                }
                disabled={picked !== null}
                accessibilityRole="button"
                accessibilityLabel={option}
                accessibilityState={{ selected: chosen, disabled: picked !== null }}
                containerStyle={styles.cell}
                style={[
                  styles.reply,
                  { backgroundColor: colors.accent.subtle, opacity: picked !== null && !chosen ? 0.45 : 1 },
                  chosen ? { boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` } : null,
                ]}
              >
                <Text variant="subheadline.strong" color="accent" align="center">
                  {option}
                </Text>
              </PressableScale>
            );
          })}
        </View>
      ) : null}
      <Text variant="footnote" color="tertiary">
        {picked === null ? t`Or reply in the chat.` : t`Sent. They’re holding.`}
      </Text>
    </CardShell>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  disc: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  column: { gap: 8 },
  cell: { alignSelf: "stretch" },
  reply: { minHeight: 46, borderRadius: radius.full, paddingHorizontal: 16, paddingVertical: 10, alignItems: "center", justifyContent: "center" },
});
