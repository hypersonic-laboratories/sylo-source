/**
 * Empty chat: what this place is, what fills it, one way in.
 * The hedgehog at 96 in its pod window (its idle breathes, then rests: the screen's one loop), the question, and clay
 * starters from the site's errands: a two-column grid of equal 52 pt tiles on the 16 pt gutter, four
 * at first (the stack must look finished above the composer without a scroll), "More ideas" for the
 * other four.
 *
 * A starter only offers words: it fills the composer and focuses it, and YOU send
 * (offered text is never auto-sent, starters included).
 *
 * Motion: each chip Appears and its clay pops (`clayPop` on `plush`, the one place clay may
 * overshoot), 40 ms apart for the first six, the rest with the sixth (the stagger cap).
 * Pressing a chip sinks it (.97) while its clay lifts and tilts (`clayPress`: 1.06, −4° on `snap`,
 * back on `settle`). Reduce Motion: fades only.
 *
 * Large text: the group is centred in the room while it fits and scrolls when it doesn't (at AX5 it
 * is three screens tall); from xxLarge text the starters are one column, so a label never breaks
 * inside a word ("Boo / k a hotel").
 *
 * Stickers: while the empty chat shows, its Sylo stands in for the header's bust (hidden here) as where a kept sticker flies.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring } from "react-native-reanimated";
import { claySize, duration, layout, ms, radius, springs, useReducedMotion, useScreenFocused, useTheme, type ViewStyleProp } from "@/design";
import { useAutonomy } from "@/features/onboarding/autonomy/promise";
import { useStickerTarget } from "@/features/stickers/celebrate/use-sticker-target";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useActiveLocale } from "@/i18n/updates";
import { FLIGHT_PROMPT } from "@/mock/prompts";
import { SyloPresence } from "@/presence";
import { EmptyArt, useEmptyArt } from "@/presence/media/EmptyArt";
import { RestingIdleProvider } from "@/presence/media/surface";
import { useOnboarding } from "@/state/onboarding";
import { type ClayName, clayAssets, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { unbroken } from "./cards/parts";
import { appearStyle } from "./motion";
import { useChatColumn } from "./useChatColumn";

export type Starter = { clay: ClayName; label: string; prompt: string };

const errandStarters = (): Starter[] => [
  { clay: "task-flight", label: t`Find a flight`, prompt: FLIGHT_PROMPT },
  { clay: "task-hotel", label: t`Book a hotel`, prompt: t`Find me a hotel in Lisbon for October 12–15, near the river, under $250 a night.` },
  { clay: "task-table", label: t`Reserve a table`, prompt: t`Book a table for four this Friday at 8 PM, somewhere quiet near me.` },
  { clay: "task-inbox", label: t`Clear the inbox`, prompt: t`Go through my inbox and tell me what actually needs me today.` },
  { clay: "task-form", label: t`Fill in a form`, prompt: t`Fill in the travel reimbursement form with my Lisbon receipts.` },
  { clay: "task-appointment", label: t`Move an appointment`, prompt: t`Move my dentist appointment to any morning next week.` },
  { clay: "task-price", label: t`Watch a price`, prompt: t`Watch the Sony WH-1000XM6 and tell me if it drops under $400.` },
  { clay: "task-tickets", label: t`Get tickets`, prompt: t`Find two tickets for the Raptors home game next Saturday, lower bowl.` },
];

export const starters = (): Starter[] => errandStarters();

// the compiler keeps the subtitle and the starters' words it made once for the life of the component, and a memoized element of the screen holds this one:
// it starts over when the language changes (the key is read from the provider, so it draws no more often than before)
export function EmptyState(props: { onStarter: (s: Starter) => void; pop?: boolean }) {
  return <EmptyStateBody key={useActiveLocale()} {...props} />;
}

function EmptyStateBody({ onStarter, pop = true }: { onStarter: (s: Starter) => void; pop?: boolean }) {
  const promise = useAutonomy().short;
  // a kept sticker flies into Sylo here (the header's bust is hidden while the chat is empty)
  const sylo = useRef<View>(null);
  const squash = useStickerTarget("bust", sylo, useScreenFocused());
  // the first-chat scene is the hedgehog's: it greets in your Sylo's place only when your Sylo is the hedgehog
  const hedgehog = useOnboarding((s) => s.species === "hedgehog" && s.bot === null);
  const art = useEmptyArt() && hedgehog;
  return (
    // centred while it fits, scrolled when it doesn't (large text); the scroll never bounces a group that fits
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.wrap}
      showsVerticalScrollIndicator={false}
      alwaysBounceVertical={false}
      keyboardShouldPersistTaps="handled"
    >
      <Animated.View ref={sylo} style={squash} collapsable={false}>
        {/* the face breathes and then rests, as the header's does (presence/media/surface.ts) */}
        {art ? (
          <EmptyArt name="chat-first" size={120} />
        ) : (
          <RestingIdleProvider value>
            <SyloPresence size={96} ring="none" glow={false} />
          </RestingIdleProvider>
        )}
      </Animated.View>
      <Text variant="title.2" align="center" style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="push-out">
        <Trans>What can I take off your plate?</Trans>
      </Text>
      {/* in Sylo’s own voice, and never promising more than the autonomy you chose */}
      <Text variant="callout" color="secondary" align="center" style={styles.lede} lineBreakStrategyIOS="push-out">
        {/* the last two words held together: centred, iOS left "yes." alone on the last line (XL text),
            push-out or not */}
        {unbroken(t`Ask me to find, book, buy or keep an eye on something. You’ll see every step. ${promise}`, true)}
      </Text>
      <Starters onStarter={onStarter} pop={pop} style={styles.grid} />
    </ScrollView>
  );
}

const FIRST = 4;
/** From xxLarge text (1.235) a half-width tile breaks "appointment" mid-word: one column instead. */
const ONE_COLUMN = 1.2;

type StartersProps = { onStarter: (s: Starter) => void; pop?: boolean; style?: ViewStyleProp };

export function Starters(props: StartersProps) {
  return <StartersBody key={useActiveLocale()} {...props} />;
}

function StartersBody({ onStarter, pop = true, style }: StartersProps) {
  useLanguageUpdates();
  const [more, setMore] = useState(false);
  const { colors } = useTheme();
  // two equal columns of the transcript column, on the gutter (one at large text sizes). The row fills the room it is given and stops at the column's width
  // (computed, so it's right on its first frame); the tiles are shares of the row, so a window resized under them (the sidebar's edge being dragged) reflows
  // them with the page on every frame, never at the release of the drag
  const fontScale = useFontScale();
  const colW = useChatColumn();
  const single = fontScale >= ONE_COLUMN;
  const shown = more ? starters() : starters().slice(0, FIRST);
  return (
    <View style={[styles.starters, style]}>
      <View style={[styles.tiles, { maxWidth: colW }]} accessibilityLabel={t`Starters`}>
        {shown.map((s, i) => (
          <Chip
            key={s.clay}
            share={single ? styles.whole : styles.half}
            starter={s}
            // the first four arrive with the message; "More ideas" adds the rest at once (a set
            // revealed together changes together)
            delay={pop && i < FIRST ? i * duration.stagger : i >= FIRST ? 0 : -1}
            onPress={() => onStarter(s)}
          />
        ))}
      </View>
      {!more ? (
        <PressableScale
          onPress={() => setMore(true)}
          accessibilityLabel={t`More ideas`}
          accessibilityHint={t`Shows four more starters`}
          containerStyle={styles.moreHit}
          style={styles.more}
        >
          <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
            <Trans>More ideas</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

function Chip({ starter, delay, share, onPress }: { starter: Starter; delay: number; share: ViewStyleProp; onPress: () => void }) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const reduced = useReducedMotion();
  const pop = delay >= 0;
  const k = useSharedValue(pop && !reduced ? 0 : 1); // clayPop 0 → 1
  const press = useSharedValue(0); // clayPress 0 → 1
  // mount: the clay pops on `plush` after the chip's stagger slot
  useMountEffect(() => {
    if (!pop || reduced) return;
    k.set(withDelay(ms(delay + 60), withSpring(1, springs.plush)));
  });
  const clayStyle = useAnimatedStyle(() => {
    const p = k.get();
    const q = press.get();
    return {
      transform: [{ scale: (0.9 + 0.1 * p) * (1 + 0.06 * q) }, { rotate: `${-4 * (1 - p) - 4 * q}deg` }],
    };
  });
  const size = claySize.chip;
  return (
    <Animated.View style={[share, pop ? appearStyle(reduced, delay) : null]}>
      <PressableScale
        onPress={onPress}
        onPressIn={() => press.set(withSpring(1, springs.snap))}
        onPressOut={() => press.set(withSpring(0, springs.settle))}
        haptic="select"
        accessibilityLabel={starter.label}
        accessibilityHint={t`Puts this errand in the message box`}
        containerStyle={styles.fill}
        style={[styles.chip, { backgroundColor: isDark ? colors.bg.surface : colors.bg.sunken, boxShadow: isDark ? elevation.card : "none" }]}
      >
        <Animated.View style={[{ width: size, height: size }, clayStyle]}>
          <Image source={clayAssets[starter.clay].source} style={{ width: size, height: size }} contentFit="contain" transition={0} />
        </Animated.View>
        <Text variant="subheadline.strong" numberOfLines={2} style={styles.chipLabel}>
          {starter.label}
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

function useMountEffect(fn: () => void) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(fn, []);
}

const GAP = 8;
const styles = StyleSheet.create({
  scroll: { flex: 1, alignSelf: "stretch" },
  // the bust's "new" dot, at the round window's top right (14 pt in from the box's corner is on the circle)
  // grows to the room, so a group that fits is centred in it (the transcript's empty box centres too)
  wrap: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: layout.gutter.compact, paddingVertical: 16 },
  title: { marginTop: 24 },
  lede: { marginTop: 8, maxWidth: 320 },
  grid: { marginTop: 28 },
  starters: { alignSelf: "stretch", alignItems: "center" },
  tiles: { width: "100%", flexDirection: "row", flexWrap: "wrap", gap: GAP, justifyContent: "flex-start" },
  whole: { width: "100%" },
  // two to a row: each grows from 40% to half the row less the gap; a lone last tile stops at half
  half: { flexBasis: "40%", flexGrow: 1, maxWidth: "50%" },
  fill: { alignSelf: "stretch" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingStart: 10,
    paddingEnd: 12,
    paddingVertical: 6,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
  },
  chipLabel: { flex: 1 },
  moreHit: { alignSelf: "center", marginTop: 4 },
  more: { minHeight: layout.hit, paddingHorizontal: 12, justifyContent: "center" },
});
