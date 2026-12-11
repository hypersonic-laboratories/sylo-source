/**
 * A block's lists: a `Checklist` (steps, packing, to-dos) and a `Timeline` (a day's plan, an itinerary). Each is a quiet card of the answers' family
 * (./answer-card): glass over a picture or the Sylo sky.
 *
 *   ╭──────────────────────────────────────────╮
 *   │ (clay) Before Friday               1 of 4│  Checklist: the checklist picture, the title, how many are ticked; rows you can tick, split
 *   │ (✓) ~~Passport~~                         │  by hairlines. Ticks are this device's alone and only visual: nothing is sent, nothing is
 *   │ ( ) Adapter, EU plug                     │  saved past the app's run.
 *   ╰──────────────────────────────────────────╯
 *   ╭──────────────────────────────────────────╮
 *   │ (clay) 5 stops                           │  Timeline: the calendar, how many stops and from when to when (a timeline has no title)
 *   │        09:00 to 20:00                    │
 *   │ 09:00  Breakfast at Dear Breakfast       │  times in their own column, bold; a hairline between the steps. Where a time is long or the
 *   │        Book a table, it fills by 9:30    │  text is large, the time sits over its title instead.
 *   │ ──────────────────────────────────────── │
 *   │ 11:30  Tram 28 to Graça                  │
 *   ╰──────────────────────────────────────────╯
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { useFirstLine } from "../cards/parts";
import { ANSWER_ART } from "./answer-art";
import { useAnswerCard } from "./answer-card";
import { timelineStacks } from "./blocks";
import { LinkedText } from "./LinkedText";
import { tick, useTicks } from "./state";

const BOX = 22;
const ART = 40;
const CARD_X = 16;
const CHECK = { ios: "checkmark", android: "check", web: "check" } as const;

export function UiChecklist({ blockKey, title, items }: { blockKey: string; title: string; items: readonly string[] }) {
  useLanguageUpdates();
  const { card } = useAnswerCard();
  const ticked = useTicks(blockKey);
  const done = items.filter((_, i) => ticked.has(i)).length;
  return (
    <View style={[...card, styles.card]}>
      <View style={styles.head} accessible accessibilityRole="header" accessibilityLabel={t`${title}, ${done} of ${{ length: items.length }} ticked`}>
        <Image source={ANSWER_ART.list} style={styles.art} contentFit="contain" accessible={false} />
        <Text variant="title.card" style={styles.flex}>
          {title}
        </Text>
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          <Trans>
            {done} of {items.length}
          </Trans>
        </Text>
      </View>
      <View>
        {items.map((item, i) => (
          <CheckRow key={i} text={item} on={ticked.has(i)} first={i === 0} onPress={() => tick(blockKey, i)} />
        ))}
      </View>
    </View>
  );
}

function CheckRow({ text, on, first, onPress }: { text: string; on: boolean; first: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const down = useFirstLine(typeScale.body.lineHeight, BOX);
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressLarge"
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={text}
      style={[styles.check, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
    >
      <Animated.View
        style={[
          styles.box,
          { marginTop: down, borderColor: on ? colors.accent.solid : colors.border.strong, backgroundColor: on ? colors.accent.solid : "transparent" },
          styles.ink,
        ]}
      >
        {on ? <SymbolView name={CHECK} size={12} weight="bold" tintColor="#FFFFFF" /> : null}
      </Animated.View>
      <Text variant="body" color={on ? "tertiary" : "primary"} style={[styles.flex, on ? styles.done : null]}>
        {text}
      </Text>
    </PressableScale>
  );
}

type Step = { when: string; title: string; detail?: string };

export function UiTimeline({ steps }: { steps: readonly Step[] }) {
  useLanguageUpdates();
  const { card } = useAnswerCard();
  const fontScale = useFontScale();
  const [room, setRoom] = useState(0);
  const stacked = timelineStacks(
    steps.map((s) => s.when),
    fontScale,
    room || 320,
  );
  // the time column fits the widest time at this size (tabular figures run ~9 pt at 14, bold)
  const widest = steps.reduce((n, s) => Math.max(n, [...s.when].length), 0);
  const timeW = Math.ceil(Math.max(46, widest * 9) * Math.min(fontScale, 1.35));
  // a timeline has no title: the card says how many stops, and from when to when
  const first = steps[0]?.when ?? "";
  const last = steps[steps.length - 1]?.when ?? "";
  const span = steps.length > 1 && first !== "" && last !== "" ? t`${first} to ${last}` : undefined;
  return (
    <View style={[...card, styles.card]} onLayout={(e) => setRoom(e.nativeEvent.layout.width - CARD_X * 2)}>
      <View style={styles.head}>
        <Image source={ANSWER_ART.plan} style={styles.art} contentFit="contain" accessible={false} />
        <View style={styles.flex}>
          <Text variant="title.card" accessibilityRole="header">
            {/* its own words: "# stops" elsewhere counts a flight's layovers, which reads otherwise in Spanish and Korean */}
            {t({ context: "the places in a day's plan", message: plural(steps.length, { one: "# stop", other: "# stops" }) })}
          </Text>
          {span ? (
            <Text variant="footnote" color="secondary" style={styles.tabular}>
              {span}
            </Text>
          ) : null}
        </View>
      </View>
      <View>
        {steps.map((step, i) => (
          <StepRow key={i} step={step} first={i === 0} stacked={stacked} timeW={timeW} />
        ))}
      </View>
    </View>
  );
}

function StepRow({ step, first, stacked, timeW }: { step: Step; first: boolean; stacked: boolean; timeW: number }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.step, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
      accessible
      accessibilityLabel={[step.when, step.title, step.detail].filter(Boolean).join(", ")}
    >
      {stacked ? null : (
        <Text variant="subheadline.strong" style={[styles.tabular, { width: timeW }]}>
          {step.when}
        </Text>
      )}
      <View style={styles.flex}>
        {stacked ? (
          <Text variant="footnote" color="secondary" style={[styles.tabular, styles.strong]}>
            {step.when}
          </Text>
        ) : null}
        <LinkedText variant="body">{step.title}</LinkedText>
        {step.detail ? (
          <LinkedText variant="footnote" color="secondary" style={styles.detail}>
            {step.detail}
          </LinkedText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  card: { alignSelf: "stretch", paddingTop: 14, paddingHorizontal: CARD_X, paddingBottom: 4, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 2 },
  art: { width: ART, height: ART },
  check: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 11, minHeight: 44 },
  box: { width: BOX, height: BOX, borderRadius: BOX / 2, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  ink: { transitionProperty: ["backgroundColor", "borderColor"], transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  done: { textDecorationLine: "line-through" },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 10 },
  detail: { marginTop: 2 },
});
