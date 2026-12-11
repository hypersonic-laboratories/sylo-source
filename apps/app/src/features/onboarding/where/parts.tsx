/**
 * The parts every page of where your Sylo lives stands on: the page (the way back, a clay picture, a centred heading, the body, and the
 * button pinned at the bottom on a phone or under the words on a wide window), the choice card with its clay picture, the list of steps
 * with where each stands, and the download link with Copy.
 */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect, useRef } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { copyLabel } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { layout, radius, springs, tween, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { BrandHeading, Clay, type ClayName, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../../ui/useFontScale";
import { StepBack, StepTop } from "../StepTop";
import { WideRoom } from "../WideRoom";
import { useWideStep, WIDE } from "../wide";
import { SETUP, shownUrl } from "./words";

/** A page of the step: `art` the clay picture over the heading, `badge` a line above it ("Picked up where you left off"). */
export function WherePage({
  art,
  badge,
  eyebrow,
  title,
  lede,
  footer,
  onBack,
  column = layout.onboardingColumn,
  align,
  children,
}: {
  art?: ClayName;
  badge?: string;
  eyebrow?: string;
  title: string;
  lede?: string;
  footer?: ReactNode;
  onBack?: () => void;
  /** The column's width: wider for two cards side by side on a wide window. */
  column?: number;
  /** The heading's alignment: centred for a page whose body is centred too, as the sign-in's is. */
  align?: "start" | "center";
  children?: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [scrolled, onScroll] = useScrolled();
  const wide = useWideStep();
  const width = { maxWidth: column };
  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }]}>
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scroll, wide && WIDE.scroll]}
      >
        <View style={[wide ? styles.contentWide : styles.content, { paddingTop: insets.top, paddingBottom: wide ? 0 : 24 }]}>
          {/* inside the content, which takes the free height itself on a wide window (contentWide grows) */}
          <WideRoom above padded={WIDE.scroll.paddingVertical + insets.top} />
          <View style={[styles.column, width]}>
            <StepTop onBack={onBack} />
            {badge ? <Badge line={badge} /> : null}
            {art ? <Clay name={art} size={wide ? 128 : 112} pop style={styles.art} /> : null}
            <BrandHeading eyebrow={eyebrow} title={title} lede={lede} size="compact" align={align} />
            <View style={styles.body}>{children}</View>
            {wide && footer ? <View style={[WIDE.under, styles.under]}>{footer}</View> : null}
          </View>
          <WideRoom />
        </View>
      </ScrollView>
      <StatusVeil shown={scrolled} />
      {onBack ? <StepBack onBack={onBack} /> : null}
      {wide || !footer ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={[styles.column, styles.under]}>{footer}</View>
        </View>
      )}
    </View>
  );
}

const GLYPHS = {
  check: { ios: "checkmark", android: "check", web: "check" },
  more: { ios: "chevron.forward", android: "chevron_right", web: "chevron_right" },
  link: { ios: "link", android: "link", web: "link" },
  bolt: { ios: "bolt", android: "bolt", web: "bolt" },
  lock: { ios: "lock", android: "lock", web: "lock" },
  sparkles: { ios: "sparkles", android: "auto_awesome", web: "auto_awesome" },
  laptop: { ios: "laptopcomputer", android: "laptop", web: "laptop" },
} as const;

export function Glyph({ name, size, color }: { name: keyof typeof GLYPHS; size: number; color: string }) {
  return <SymbolView name={GLYPHS[name]} size={size} weight="semibold" tintColor={color} />;
}

/** A small rounded line over the heading, for a page that came back. */
function Badge({ line }: { line: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.accent.subtle }]} accessibilityRole="text">
      <Glyph name="check" size={13} color={colors.accent.text} />
      <Text variant="footnote" color="accent">
        {line}
      </Text>
    </View>
  );
}

/**
 * One choice, as a card: its clay picture large on top, its title and one line under it, and a radio mark in the corner. Picked, the ring
 * draws in and the picture gives a small happy hop; under Reduce Motion only the ring changes. A card that opens already picked (the cloud,
 * to start with) is simply there: the hop answers a press, and played as the page came in it was a second motion under the page's own fade.
 * `wide`: two cards side by side, a larger picture.
 * `detail`: a small line under a hairline, with its glyph (on a wide window, level with its neighbour's at the foot). `badge`: a choice not
 * open yet ("Coming soon"): the pill takes the radio's corner and a press tells more (a button, never dimmed and never a dead tap).
 */
export function ChoiceCard({
  art,
  title,
  line,
  selected,
  wide = false,
  go = false,
  badge,
  detail,
  detailGlyph = "lock",
  onPress,
}: {
  art: ClayName;
  title: string;
  line: string;
  selected: boolean;
  wide?: boolean;
  /** A way to go rather than a choice to make: a press opens it, and the corner carries an arrow in place of the radio mark. */
  go?: boolean;
  badge?: string;
  detail?: string;
  detailGlyph?: "bolt" | "lock";
  onPress: () => void;
}) {
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const hop = useSharedValue(0);
  const tilt = useSharedValue(0);
  // what it was at the last render that drew: the hop is for becoming picked, never for opening picked
  const was = useRef(selected);
  useEffect(() => {
    const picked = selected && !was.current;
    was.current = selected;
    if (!picked || reduced) return;
    // on Sylo's out curve: the timing's own default eases in, which UI never does
    hop.set(withSequence(withTiming(1, tween(140, "out")), withSpring(0, springs.pop)));
    tilt.set(withSequence(withTiming(-7, tween(110, "out")), withTiming(6, tween(150, "out")), withSpring(0, springs.snap)));
  }, [selected, reduced, hop, tilt]);
  const artStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -6 * hop.get() }, { scale: 1 + 0.06 * hop.get() }, { rotate: `${tilt.get()}deg` }],
  }));
  // a phone fits both cards, their details and the button without a scroll: the picture gives up the room the details take
  const size = wide ? 184 : detail ? 88 : 148;
  // With large text the corner pill grows into the picture, so it sits above the picture instead, centred, where it can grow.
  const inFlow = useFontScale() > 1.3;
  const button = go || badge !== undefined;
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      accessibilityRole={button ? "button" : "radio"}
      accessibilityState={button ? undefined : { checked: selected }}
      accessibilityLabel={[badge ? `${title}, ${badge}.` : `${title}.`, line, detail].filter(Boolean).join(" ")}
      containerStyle={wide ? styles.cardWideHit : undefined}
      style={[
        styles.card,
        wide && styles.cardWide,
        {
          backgroundColor: colors.bg.surface,
          boxShadow: elevation.card,
          borderColor: selected ? colors.accent.solid : "transparent",
        },
      ]}
    >
      {badge && inFlow ? <Soon line={badge} inFlow /> : null}
      <Animated.View style={[{ width: size, height: size }, artStyle]}>
        <Clay name={art} size={size} />
      </Animated.View>
      <View style={styles.words}>
        <Text variant="headline">{title}</Text>
        <Text variant="subheadline" color="secondary" align="center">
          {line}
        </Text>
      </View>
      {detail ? (
        <View style={[styles.detail, wide && styles.detailWide, { borderTopColor: colors.border.subtle }]}>
          <Glyph name={detailGlyph} size={14} color={colors.text.tertiary} />
          <Text variant="footnote" color="tertiary" style={styles.detailText}>
            {detail}
          </Text>
        </View>
      ) : null}
      {badge ? inFlow ? null : <Soon line={badge} /> : go ? <Go /> : <Radio on={selected} />}
    </PressableScale>
  );
}

/**
 * A choice not open yet: a quiet pill in the radio's corner, at full contrast (it is news, not a disabled state). `inFlow`: above the picture
 * instead, for large text, where the corner has no room.
 */
function Soon({ line, inFlow = false }: { line: string; inFlow?: boolean }) {
  const { colors, isDark } = useTheme();
  return (
    <View style={[inFlow ? styles.soonInFlow : styles.soon, { backgroundColor: isDark ? colors.bg.muted : colors.bg.sunken }]}>
      <Glyph name="sparkles" size={12} color={colors.text.primary} />
      <Text variant="caption.strong">{line}</Text>
    </View>
  );
}

function Go() {
  const { colors } = useTheme();
  return (
    <View style={styles.go}>
      <Glyph name="more" size={14} color={colors.text.tertiary} />
    </View>
  );
}

function Radio({ on }: { on: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.radio, on ? { backgroundColor: colors.accent.solid, borderColor: colors.accent.solid } : { borderColor: colors.border.strong }]}>
      {on ? <Glyph name="check" size={13} color="#FFFFFF" /> : null}
    </View>
  );
}

export type StepState = "done" | "now" | "next";

function stepLabel(line: string, state: StepState): string {
  if (state === "done") return t`${line}, done`;
  return state === "now" ? t`${line}, under way` : line;
}

/** Steps with where each stands: a tick when done, a spinner for the one under way, an empty ring for those to come. */
export function StepList({
  steps,
  numbered = false,
}: {
  steps: readonly { readonly line: string; readonly state: StepState; readonly sub?: string }[];
  /** Instructions to follow in order: numbers in place of the marks. */
  numbered?: boolean;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  return (
    <View style={[styles.list, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]} accessibilityRole="list">
      {steps.map((step, i) => (
        <View
          key={step.line}
          style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border.subtle }]}
          accessible
          accessibilityLabel={stepLabel(step.line, step.state)}
        >
          <View style={styles.mark}>
            {numbered ? (
              <View style={[styles.number, { backgroundColor: colors.bg.sunken }]}>
                <Text variant="footnote" color="secondary">
                  {i + 1}
                </Text>
              </View>
            ) : step.state === "done" ? (
              <View style={[styles.tick, { backgroundColor: colors.status.successSolid }]}>
                <Glyph name="check" size={12} color="#FFFFFF" />
              </View>
            ) : step.state === "now" ? (
              <ActivityIndicator size="small" color={colors.text.secondary} />
            ) : (
              <View style={[styles.ring, { borderColor: colors.border.strong }]} />
            )}
          </View>
          <View style={styles.rowWords}>
            <Text variant={step.state === "now" ? "subheadline.strong" : "subheadline"} color={step.state === "next" && !numbered ? "tertiary" : "primary"}>
              {step.line}
            </Text>
            {step.sub ? (
              <Text variant="footnote" color="tertiary">
                {step.sub}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

/** The download link as the person reads it out, with Copy, which says Copied for a moment. */
export function LinkRow({ url }: { readonly url: string }) {
  const shown = shownUrl(url);
  const { colors } = useTheme();
  // quiet: the link's word is a live region, which reads "Copied" itself
  const { phase, copy } = useCopy(undefined, { quiet: true });
  return (
    <View style={[styles.link, { backgroundColor: colors.bg.sunken }]}>
      <Glyph name="link" size={16} color={colors.text.secondary} />
      <Text variant="body" style={styles.linkText} selectable>
        {shown}
      </Text>
      <PressableScale
        onPress={() => void copy(url)}
        accessibilityRole="button"
        accessibilityLabel={phase === "idle" ? `${SETUP.copy} ${shown}` : copyLabel(phase, SETUP.copy)}
        style={styles.copy}
      >
        <Text variant="subheadline.strong" color="accent" accessibilityLiveRegion="polite">
          {copyLabel(phase, SETUP.copy)}
        </Text>
      </PressableScale>
    </View>
  );
}

/** A small pill with a dot: "Online". */
export function StatusPill({ line }: { line: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.pill, { backgroundColor: colors.status.successSubtle }]}>
      <View style={[styles.dot, { backgroundColor: colors.status.successSolid }]} />
      <Text variant="footnote" style={{ color: colors.status.successText }}>
        {line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { flexGrow: 1, justifyContent: "center", paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", alignSelf: "center" },
  art: { alignSelf: "center", marginBottom: 12 },
  body: { marginTop: 24, gap: 12 },
  under: { gap: 8, maxWidth: 360, width: "100%", alignSelf: "center" },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.full,
    marginBottom: 12,
  },
  card: {
    alignItems: "center",
    gap: 8,
    paddingTop: 14,
    paddingBottom: 18,
    paddingHorizontal: 24,
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: 2,
  },
  cardWideHit: { flex: 1 },
  cardWide: { flex: 1, paddingTop: 22, paddingBottom: 24, gap: 12 },
  words: { alignItems: "center", gap: 2 },
  detail: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    alignSelf: "stretch",
    marginTop: 4,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  // two cards side by side: each detail at its card's foot, so the hairlines line up
  detailWide: { marginTop: "auto" },
  // one line sits centred under the words; a line that wraps reads from its glyph
  detailText: { flexShrink: 1, textAlign: "left" },
  soon: {
    position: "absolute",
    top: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  soonInFlow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  radio: {
    position: "absolute",
    top: 14,
    right: 14,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  go: { position: "absolute", top: 14, right: 14, height: 22, justifyContent: "center" },
  list: { borderRadius: radius.card, borderCurve: "continuous", paddingHorizontal: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 10 },
  mark: { width: 22, alignItems: "center" },
  tick: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  number: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  ring: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5 },
  rowWords: { flex: 1, gap: 2 },
  link: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14, borderRadius: radius.row, borderCurve: "continuous", minHeight: 48 },
  linkText: { flex: 1 },
  copy: { minHeight: 44, minWidth: 64, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "center", paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.full },
  dot: { width: 7, height: 7, borderRadius: 4 },
});
