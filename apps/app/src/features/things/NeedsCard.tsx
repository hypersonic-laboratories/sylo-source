/**
 * NeedsCard: a thing that is waiting on you. The one object on the page (everything else is a row
 * or a receipt): weight follows what it needs from you.
 *
 *   ╭─────────────────────────────────────────╮  radius 28 panel, bg.surface + card rim; the
 *   │ ◉ Lisbon, Oct 12–15            9:12 AM  │  needs-you comet laps the NEWEST one only (the
 *   │ TAP 1331 is my pick: nonstop, $620 …    │  page's one moving light); older ones
 *   │ (T)(A)(S) 6 steps · 3 sites             │  hold their light still at rest strength
 *   │      [ Answer in Chat ]                 │  ink: puts the draft in the composer, never sends
 *   ╰─────────────────────────────────────────╯
 *
 * Tapping the card opens the thing; the button hands it to Chat. Money is never decided here: the
 * slide and the biometric check live on the approval in Chat.
 */

import { t } from "@lingui/core/macro";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { duration, type HapticToken, colors as palette, radius, scale, spring, tween, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { unbroken, useFirstLine } from "@/features/chat/cards/parts";
import { Beam } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DiscStack, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { type Derived, needsWords, spokenThing } from "./derive";
import { MARK_COL, STACK_AT } from "./row-layout";
import { thingTitle } from "./run-title";
import type { ThingAct } from "./shape";
import { ThingMark } from "./ThingMark";
import { short } from "./time";
import type { Thing } from "./types";

const PAD = 20;
/** The text column's indent: the mark and the gap beside it (the line, meta and reply sit under the title). */
const INDENT = MARK_COL + 12;
/** A 16 pt site disc with its 1.5 pt ring each side. */
const DISC_BOX = 19;

// Web: the open region is a plain Pressable (a button can't hold the reply button), so the browser
// drew its own square ring tight around the words, cutting the time. Keyboard focus rings the card
// instead, in its own shape: 3 pt of `border.focus`, 2 pt out, as PressableScale's faces
const WEB = Platform.OS === "web";
const FOCUS_CSS = `
[data-needs-open]:focus-visible { outline: none; }
[data-needs-card="light"]:has(> [data-needs-open]:focus-visible) { outline: 3px solid ${palette.light.border.focus}; outline-offset: 2px; }
[data-needs-card="dark"]:has(> [data-needs-open]:focus-visible) { outline: 3px solid ${palette.dark.border.focus}; outline-offset: 2px; }
@media (forced-colors: active) { [data-needs-card]:has(> [data-needs-open]:focus-visible) { outline-color: Highlight; } }
`;
if (WEB && typeof document !== "undefined" && !document.getElementById("sylo-needs-focus")) {
  const el = document.createElement("style");
  el.id = "sylo-needs-focus";
  el.textContent = FOCUS_CSS;
  document.head.appendChild(el);
}
/** react-native-web turns `dataSet` into data-* attributes (the hooks the stylesheet above keys on). */
const OPEN_WEB = WEB ? ({ dataSet: { needsOpen: "" } } as object) : null;

export type NeedsCardProps = {
  thing: Thing;
  derived: Derived;
  now: number;
  /** This card owns the page's moving light (the newest thing that needs you, on screen). */
  lit: boolean;
  onOpen: () => void;
  /** The card's one act (the screen's source says which); null where there is none to offer. */
  act: ThingAct | null;
};

export function NeedsCard({ thing, derived, now, lit, onOpen, act }: NeedsCardProps) {
  useLanguageUpdates();
  const { colors, elevation, scheme } = useTheme();
  const stacked = useFontScale() > STACK_AT;
  // the mark and the discs sit level with their line's first row at every text size
  const markTop = useFirstLine(typeScale.headline.lineHeight, MARK_COL);
  const discTop = useFirstLine(typeScale.footnote.lineHeight, DISC_BOX);
  // a thing whose line carries no time (a run's label) shows none
  const when = derived.lineAt === null ? null : short(derived.lineAt, now);
  // the card sinks as one object (the beam with it, so the light never leaves the edge) when its open
  // region is pressed; the reply is its own button beside it, never nested inside (web: no button in a button)
  const press = useSharedValue(1);
  const sink = useAnimatedStyle(() => ({ transform: [{ scale: press.get() }] }));
  return (
    <Animated.View style={sink}>
      <Beam variant="comet" radius={radius.panel} moving={lit} style={styles.beam}>
        <View
          style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}
          {...(WEB ? ({ dataSet: { needsCard: scheme } } as object) : null)}
        >
          <Pressable
            {...OPEN_WEB}
            onPress={onOpen}
            // the press beat: compress on touch-down, release on `snap`; stays under Reduce Motion
            onPressIn={() => press.set(withTiming(scale.pressLarge, tween(duration.pressIn, "out")))}
            onPressOut={() => press.set(withSpring(1, spring("snap")))}
            accessibilityRole="button"
            accessibilityLabel={spokenThing(thing, needsWords(thing), derived.metaSpoken)}
            accessibilityHint={t`Opens it`}
            style={styles.open}
          >
            {/* the time sits on the title's first baseline; from xxxLarge it moves under the title, so the
                title wraps between words instead of breaking inside one ("Lis / bon") */}
            <View style={styles.head}>
              <View style={[styles.mark, { paddingTop: markTop }]}>
                <ThingMark state="needs" />
              </View>
              <Text variant="headline" lineBreakStrategyIOS="push-out" style={styles.title}>
                {unbroken(thingTitle(thing), true)}
              </Text>
              {stacked || when === null ? null : (
                <Text variant="footnote" color="tertiary" style={styles.tabular}>
                  {when}
                </Text>
              )}
            </View>
            {stacked && when !== null ? (
              <Text variant="footnote" color="tertiary" style={[styles.indent, styles.tabular]}>
                {when}
              </Text>
            ) : null}
            {thing.line ? (
              <Text variant="callout" lineBreakStrategyIOS="push-out" style={styles.indent}>
                {unbroken(thing.line, true)}
              </Text>
            ) : null}
            {derived.sites.length || derived.meta ? (
              <View style={styles.meta}>
                {derived.sites.length ? <DiscStack domains={derived.sites} size={16} ring={colors.bg.surface} style={{ marginTop: discTop }} /> : null}
                <Text variant="footnote" color="tertiary" style={[styles.metaText, styles.tabular]}>
                  {derived.meta}
                </Text>
              </View>
            ) : null}
          </Pressable>
          {/* a reply under a message: a compact ink capsule in the text column (ink acts), not a full-width slab */}
          {act ? (
            <View style={styles.actions}>
              <InkPill label={act.label} onPress={act.run} haptic="select" busy={act.busy} accessibilityHint={act.hint} />
            </View>
          ) : null}
        </View>
      </Beam>
    </Animated.View>
  );
}

/**
 * A compact ink capsule for an act inside a card or a notice (a reply in Chat, Try again): 40 pt, where
 * the page's own control is 50 (a reply, not the page's main act; the hit slop keeps it ≥ 44). Its
 * corner is half a ONE-line face at the text size, so a label that wraps at accessibility sizes keeps
 * round ends on a taller face (as Button's pillRadius) instead of a stadium with its words against the
 * curve. Busy keeps the label, dimmed, and its width; the caller shows the spinner beside it.
 */
export function InkPill({
  label,
  onPress,
  haptic,
  busy = false,
  accessibilityHint,
  style,
}: {
  label: string;
  onPress: () => void;
  haptic?: HapticToken;
  busy?: boolean;
  accessibilityHint?: string;
  style?: ViewStyleProp;
}) {
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const corner = Math.max(PILL, typeScale["subheadline.strong"].lineHeight * fontScale + PILL_PAD * 2) / 2;
  return (
    <PressableScale
      onPress={busy ? undefined : onPress}
      disabled={busy}
      haptic={busy ? undefined : haptic}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy }}
      containerStyle={[styles.pillHit, style]}
      style={[styles.pill, { borderRadius: corner, backgroundColor: colors.bg.inverse, boxShadow: elevation.pill }]}
    >
      <Text variant="subheadline.strong" align="center" style={{ color: colors.text.inverse, opacity: busy ? 0.45 : 1 }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** The compact capsule's height and the least air over and under its label (20 pt line + 2 × 10 = 40). */
const PILL = 40;
const PILL_PAD = 10;

const styles = StyleSheet.create({
  beam: { borderRadius: radius.panel, borderCurve: "continuous" },
  // why PAD − 2 on top: the title's cap height sits 2 pt below its line box, so the ink reads PAD from the edge
  card: { borderRadius: radius.panel, borderCurve: "continuous", padding: PAD, paddingTop: PAD - 2 },
  open: { gap: 8 },
  head: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  mark: { alignSelf: "flex-start" },
  title: { flex: 1, minWidth: 0 },
  indent: { marginStart: INDENT },
  meta: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginStart: INDENT, marginTop: 2 },
  metaText: { flexShrink: 1 },
  // the reply sits in the text column, like a reply under a message (calmer than a full-width slab)
  actions: { marginTop: 20, marginStart: INDENT },
  pillHit: { alignSelf: "flex-start", maxWidth: "100%" },
  pill: { minHeight: PILL, paddingVertical: PILL_PAD, paddingHorizontal: 18, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
});
