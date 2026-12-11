/**
 * Button (ink acts, blue is you, the gradient commits).
 *
 *   <Button label="Continue" onPress={next} />                         // ink pill, 50 pt
 *   <Button variant="deep" size="hero" label="Get started" shimmer />  // once per flow
 *   <Button variant="secondary" label="Use password" />
 *   <Button variant="ghost" label="Not now" />
 *   <Button variant="danger" label="Forget" />                         // takes something away: a red-tinted face, red words
 *   <Button variant="accent" label="Try" />                            // the one act a page leads with: a blue capsule, white words (the App Store's Get)
 *   <Button variant="soft" label="Save" />                             // every other answer on that page: a grey capsule, blue words (the App Store's Open, View, Share)
 *   <Button variant="soft" size="compact" label="See details" />       // in a card or a row: a 32 pt capsule, pressed at 44
 *   <Button label="Continue" loading />                                // keeps its label and width; dims and spins only once the wait has lasted 150 ms
 *   <Button label="Approve" loading busyLabel="Approving…" />          // a wait worth reading: spinner and words centred, the face unchanged
 *   <Button label="Continue" dimmed onPress={validate} />              // looks unavailable, still answers
 *   <Button label={copyLabel(phase, "Copy")} swap={copyRoom("Copy")} /> // a label that changes in place: Copy → Copied crossfades (ui/SwapWords)
 *
 * Unavailable is a style of its own (bg.muted, text.disabled, no shadow), never opacity on the ink
 * pill (that reads as a grey slab with a ghost shadow). `dimmed` keeps the button pressable so the
 * screen can validate on submit and point at the problem (never disable Send to signal
 * invalid input); `disabled` is for truly unavailable actions. The fill, rim and label ink crossfade 150 ms `out`.
 *
 * Hover (a mouse or trackpad pointer: web, iPad; react-native-web never fires it for touch): ink
 * steps to its pressed ink, deep takes a faint lift of light, secondary darkens its rim over a
 * sunken fill, ghost shows its pill. Never on an unavailable or busy button. Keyboard focus draws
 * PressableScale's ring.
 *
 * A label is never cut: it hugs its words (or wraps between them), and is measured again once the app's face is in (design/fontsReady.ts).
 *
 * Composition: PressableScale (a11y + press beat) > [deep: glow layer + LinearGradient + shimmer]
 *   > Row(leading?, label) + spinner (absolute, so the width never changes).
 */
import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { accentHover } from "../design/chatTheme";
import { withAlpha } from "../design/color";
import { useFontsReady } from "../design/fontsReady";
import type { HapticToken } from "../design/haptics";
import { cssEase, duration, ease, ms } from "../design/motion";
import type { Style, ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { angleToPoints, layout, material, syloLight } from "../design/tokens";
import { face, typeScale, typeStyle } from "../design/typography";
import { useReducedMotion } from "../design/useReducedMotion";
import { PressableScale } from "./PressableScale";
import { SwapWords } from "./SwapWords";
import { Text } from "./Text";
import { longestWord } from "./typeset";
import { useFontScale } from "./useFontScale";

/**
 * `accent` and `soft` are the App Store's two capsules, for a page of a store (the Hub): one `accent` (the verb the page leads with: Add, Open, Try, Use) and every
 * other button `soft`, so no page has three kinds of outline, fill and tint. Both take `size="compact"` where they sit inside a card or a row.
 */
export type ButtonVariant = "ink" | "deep" | "secondary" | "ghost" | "danger" | "accent" | "soft";
/**
 * `card`: inside a chat card or sheet, where the answer is quieter than the page's: a 44 pt act, and a decline a step smaller under it.
 * `compact`: a 32 pt capsule with the label at 14 pt, for a row or a card of a store page (pressed at 44, like `card`'s decline).
 */
export type ButtonSize = "default" | "hero" | "card" | "compact";

export type ButtonProps = {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /**
   * Busy: label dims and stays (width never changes), spinner at the trailing edge, both only once the wait has lasted `duration.quick` (an act
   * that answers sooner never flashes a spinner). A busy button takes no press and doesn't squeeze under one.
   */
  loading?: boolean;
  /**
   * Busy with words of its own (a wait the person should read, "Approving…"): while `loading`, the spinner and these words sit centred in the
   * label's place at full ink, and are what a screen reader says. The face stays the act's; a press still does nothing.
   */
  busyLabel?: string;
  disabled?: boolean;
  /** Looks unavailable but still calls onPress (validate on submit). */
  dimmed?: boolean;
  /** deep only: one light pass across the face after mount. */
  shimmer?: boolean;
  /** Delay before the shimmer pass (ms), e.g. to land after the CTA's own entrance. */
  shimmerDelay?: number;
  leading?: ReactNode;
  /**
   * Every word the label may change between ("Copy", "Copied", "Tap to copy": core/platform/copy-feedback `copyRoom`): a change crossfades in
   * place (ui/SwapWords) and the face keeps the widest one's width, so it never twitches. Without it a new label is simply set.
   */
  swap?: readonly string[];
  /** The press's haptic (default `commit`; ghost: none). `null`: none at all ("Not now"). */
  haptic?: HapticToken | null;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Stretch to the container width (default) or hug the label. */
  block?: boolean;
  /**
   * A taller face than the control height: a caller keeping a pair equal at large text sizes passes
   * the taller one's measured height to both ("Not now" never smaller). Explicit,
   * not a flex grow: a growing face filled whole lines of a wrapping row.
   */
  minHeight?: number;
  /**
   * `card` only: a second step that stands beside the act as its equal ("Copy prompt" | "Open ChatGPT"), not an answer quieter than it. It takes
   * the act's 44 pt face, label and round ends in its own variant, so the two read as one row of steps. Set on both of the pair, it also gives each a
   * little less side room, since they share the row half and half.
   */
  even?: boolean;
  style?: ViewStyleProp;
  testID?: string;
};

const WEB = Platform.OS === "web";
const DEEP_POINTS = angleToPoints(syloLight.deepCta.angle);
/** The face's vertical padding around its label (the min height does the rest at 1×). */
const PAD_Y = 6;
/** A leading glyph's room beside the label (24 pt glyph + the row's 8 pt gap). */
const LEADING_ROOM = 32;

/**
 * A pill's corner radius: half the height of a ONE-line button at this text size. A one-line label
 * is a perfect pill at every size; a label that wraps at accessibility sizes keeps those same round
 * ends on a taller face (a rounded rectangle), where radius.full turned a four-line label into a
 * circle with the words pressed against its curve. Computed, never measured.
 */
export function pillRadius(fontScale: number, minHeight: number = layout.control, lineHeight: number = typeScale.headline.lineHeight): number {
  return Math.max(minHeight, lineHeight * fontScale + PAD_Y * 2) / 2;
}
// unavailable -> ink is a state change: the fill crossfades (tens/day); shadows never animate
// (Reanimated CSS transition props: PressableScale's face is an Animated.View)
const FILL_FADE = {
  transitionProperty: ["backgroundColor", "borderColor"],
  transitionDuration: duration.quick,
  transitionTimingFunction: cssEase.out,
} as unknown as Style;
const BUSY_FADE = { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as unknown as Style;
// the spinner's arrival and going (built once: a builder made in render is a new layout animation every render)
const SPIN_IN = FadeIn.duration(duration.quick);
const SPIN_OUT = FadeOut.duration(duration.micro);
const HEADLINE = typeStyle("headline").style;
/** What a button's label says, by how loud the answer is: the act is `button`, the answer beside it that is not the act is `button.quiet` (design/typography.ts). */
const LABEL = {
  act: typeScale.button,
  other: typeScale["button.quiet"],
  // a capsule's label is semibold at its size, whichever capsule it is: the semibold face and the semibold weight together (asking Medium's face for a 600
  // drew a Medium label on the web, and a synthetic bold over it before that)
  compact: { ...typeScale["button.quiet"], ...face("600") },
};
/** The soft capsule's fill on a light page: a step greyer than `bg.muted`, so it reads as a button on the grouped ground and on a white card (the App Store's grey). */
const SOFT_LIGHT = "#E7EAF2";
/** A compact capsule is this tall (the press still reaches 44 with the same padding taken back by a margin). */
const COMPACT_HEIGHT = 32;
/** A decline in a card is this tall (the press still reaches 44 with PressableScale's slop). */
const CARD_OTHER_HEIGHT = 36;
const CARD_ACT_HEIGHT = 44;

export function Button({
  label: named,
  onPress,
  variant = "ink",
  size = "default",
  loading = false,
  busyLabel,
  disabled = false,
  dimmed = false,
  shimmer = false,
  shimmerDelay = 0,
  leading,
  swap,
  haptic = variant === "ghost" ? undefined : "commit",
  accessibilityLabel,
  accessibilityHint,
  block = true,
  minHeight,
  even = false,
  style,
  testID,
}: ButtonProps) {
  const theme = useTheme();
  const { colors: c } = theme;
  // at accessibility sizes a long label wraps instead of truncating: as many lines as it
  // needs, since the consequence it names ("Apply to fix/paginate") is what you agree to
  const { width: windowW } = useWindowDimensions();
  const fontScale = useFontScale();
  // the label is measured again once Inter is in (design/fontsReady.ts): a button that hugs its label, drawn on the first frame of a launch, was cut to "Inst…"
  const fontsReady = useFontsReady();
  const filled = variant === "ink" || variant === "deep";
  const capsule = variant === "accent" || variant === "soft";
  // an act as loud as a filled one: a danger button is one (it is what the sheet is for), so it keeps the act's label and a full 44 pt face
  const act = filled || variant === "danger";
  const compact = size === "compact";
  // a card's step beside the act (`even`) is as tall and as loud as it; only its fill says which is the act
  const tall = act || (even && size === "card");
  const height = compact ? COMPACT_HEIGHT : size === "hero" ? layout.hero : size === "card" ? (tall ? CARD_ACT_HEIGHT : CARD_OTHER_HEIGHT) : layout.control;
  const label_ = compact ? LABEL.compact : tall || capsule ? LABEL.act : LABEL.other;
  const corner = pillRadius(fontScale, height, label_.lineHeight);
  const inactive = disabled || loading;
  // what a wait shows (the dim and the spinner) comes only once it has lasted `duration.quick`; the button is busy (no press, said busy) at once
  const slow = useLate(loading, duration.quick);
  // busy with its own words: they take the label's place, the spinner leads them, and nothing dims
  const busyWords = loading && busyLabel !== undefined && busyLabel !== "" ? busyLabel : undefined;
  // what the face says: the act's own label, or its busy words while they show
  const label = busyWords ?? named;
  const off = disabled || dimmed;
  // a card's decline is drawn 36 high but pressed 44 high on every platform (the web ignores hitSlop, so the reach is padding taken back by a margin)
  const quiet = (size === "card" && !tall) || compact;
  const [hovered, setHovered] = useState(false);
  const hover = hovered && !off && !loading;
  // the hover fill fades in from its own colour at alpha 0 (a fade from `transparent` dips through grey)
  const clear = withAlpha(c.bg.sunken, 0);

  const fg = off
    ? c.text.disabled
    : variant === "accent"
      ? c.bubble.meText
      : variant === "soft"
        ? c.accent.text
        : variant === "ink"
          ? c.text.inverse
          : variant === "deep"
            ? material.text.onGradient
            : variant === "ghost"
              ? c.text.secondary
              : variant === "danger"
                ? c.status.dangerText
                : c.text.primary;

  // A wrapping label never breaks inside a word: at accessibility sizes a word wider than the face was
  // split mid-word ("Turn on / Transcend / ence", the consequence you agree to). Its longest word is
  // measured once at 1× (an unseen copy, only at these sizes) and the label's scale is capped where
  // that word fits the face; every other word then fits too, so lines break only between words.
  // The face is measured on the row, which hugs its label: capping the label narrows the row, so a
  // narrower reading while our cap holds is our own doing, never less room, and stays out of the
  // measure (else it fed back, down to 1x: "Share" at AX5 beside a neighbour that grew, found by L);
  // a reading from another window width is dropped; and a word within 1 pt of its room fits (rounding)
  // a card's step beside the act shares the row half and half, so both take a little less side room: "Open ChatGPT" stays one line beside "Copy prompt"
  const padX = compact ? 16 : size === "hero" ? 28 : size === "card" ? (even ? 12 : 18) : capsule ? 22 : 24;
  const wraps = fontScale >= 1.3;
  const longest = wraps ? longestWord(label) : "";
  const [faceRead, setFaceRead] = useState({ w: 0, windowW: 0 });
  const faceW = faceRead.windowW === windowW ? faceRead.w : 0;
  const [wordW, setWordW] = useState(0);
  const room = faceW - padX * 2 - (leading || busyWords ? LEADING_ROOM : 0);
  const wordCap = wraps && room > 0 && wordW > 0 && wordW * fontScale > room + 1 ? Math.max(1, (room / wordW) * 0.98) : undefined;

  const face: Style =
    off && (act || capsule)
      ? { backgroundColor: c.bg.muted, boxShadow: "none" }
      : variant === "accent"
        ? { backgroundColor: hover ? accentHover(c, theme.scheme) : c.bubble.meBg, boxShadow: "none" }
        : variant === "soft"
          ? { backgroundColor: hover ? c.bg.sunken : theme.isDark ? c.bg.muted : SOFT_LIGHT, boxShadow: hover ? `inset 0 0 0 1px ${c.accent.border}` : "none" }
          : variant === "danger"
            ? { backgroundColor: c.status.dangerSubtle, boxShadow: hover ? `inset 0 0 0 1px ${c.status.dangerText}` : "none" }
            : variant === "ink"
              ? { backgroundColor: hover ? c.bg.inversePressed : c.bg.inverse, boxShadow: theme.elevation.pill }
              : variant === "deep"
                ? { backgroundColor: "transparent", boxShadow: theme.elevation.cta }
                : variant === "secondary"
                  ? {
                      borderWidth: 1,
                      borderColor: off ? c.border.subtle : hover ? c.border.strong : c.border.default,
                      backgroundColor: hover ? c.bg.sunken : clear,
                    }
                  : { backgroundColor: hover ? c.bg.sunken : clear };

  return (
    <PressableScale
      onPress={inactive ? undefined : onPress}
      disabled={disabled}
      haptic={inactive || dimmed || !haptic ? undefined : haptic}
      accessibilityLabel={busyWords ?? accessibilityLabel ?? named}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy: loading, disabled: disabled || dimmed }}
      // busy, a press does nothing: so nothing squeezes under it either
      pressScale={loading ? 1 : undefined}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      // busy, the web's pointer is the arrow (react-native-web gives the button a hand while it isn't disabled, which a busy one stays, to keep its Tab stop)
      containerStyle={[
        block ? styles.block : styles.hug,
        quiet ? (compact ? styles.reachCompact : styles.reach) : null,
        style,
        loading && WEB ? styles.busy : null,
      ]}
      testID={testID}
      // why: a min height (not a fixed one) so the label never clips at accessibility text sizes
      style={[styles.face, { minHeight: Math.max(height, minHeight ?? 0), paddingVertical: PAD_Y, borderRadius: corner }, FILL_FADE, face]}
    >
      {variant === "deep" && !off ? (
        <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner }]} pointerEvents="none">
          <LinearGradient
            colors={syloLight.deepCta.label.colors as unknown as [string, string, ...string[]]}
            locations={syloLight.deepCta.label.locations as unknown as [number, number, ...number[]]}
            start={DEEP_POINTS.start}
            end={DEEP_POINTS.end}
            style={StyleSheet.absoluteFill}
          />
          {/* why: a 1 pt top lip gives the gradient a lit edge so it reads as an object, not a fill */}
          <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner, boxShadow: material.overlay.lip }]} />
          {hover ? <View style={[StyleSheet.absoluteFill, styles.lift]} /> : null}
          {shimmer ? <Shimmer delay={shimmerDelay} /> : null}
        </View>
      ) : null}
      <Animated.View
        onLayout={
          wraps
            ? (e) => {
                const w = e.nativeEvent.layout.width;
                setFaceRead((prev) => (wordCap !== undefined && prev.windowW === windowW && w < prev.w ? prev : { w, windowW }));
              }
            : undefined
        }
        // busy is a state change too: the label dims on the fill's beat, not in one frame
        style={[styles.row, { paddingHorizontal: padX, opacity: slow && busyWords === undefined ? 0.45 : 1 }, BUSY_FADE]}
      >
        {busyWords ? (
          <Animated.View entering={SPIN_IN}>
            <ActivityIndicator color={fg} size="small" />
          </Animated.View>
        ) : (
          leading
        )}
        {swap && busyWords === undefined ? (
          <SwapWords
            key={fontsReady ? "inter" : "system"}
            words={label}
            room={swap}
            style={styles.swap}
            render={(words) => (
              <Animated.Text
                style={[
                  HEADLINE,
                  label_,
                  styles.label,
                  { color: fg, transitionProperty: "color", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
                ]}
                maxFontSizeMultiplier={wordCap}
              >
                {words}
              </Animated.Text>
            )}
          />
        ) : (
          <Animated.Text
            key={fontsReady ? "inter" : "system"}
            // the ink moves with the fill, so no frame shows the label on the wrong ground (white on near-white as it turns ink)
            style={[
              HEADLINE,
              label_,
              styles.label,
              { color: fg, transitionProperty: "color", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
            ]}
            // never an ellipsis: a button's label is the consequence it names, so it wraps between its words (and, in a face too narrow even for one, is capped above)
            maxFontSizeMultiplier={wordCap}
          >
            {label}
          </Animated.Text>
        )}
        {wraps ? (
          <Text
            variant="headline"
            maxFontSizeMultiplier={1}
            numberOfLines={1}
            onLayout={(e) => setWordW(e.nativeEvent.layout.width)}
            style={styles.measure}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {longest}
          </Text>
        ) : null}
      </Animated.View>
      {slow && busyWords === undefined ? (
        <Animated.View pointerEvents="none" style={styles.spinner} entering={SPIN_IN} exiting={SPIN_OUT}>
          <ActivityIndicator color={fg} size="small" />
        </Animated.View>
      ) : null}
    </PressableScale>
  );
}

/**
 * Whether `on` has held for `after` ms: false at once when it goes off. A wait shorter than a beat shows nothing (a spinner that flashes for a frame
 * reads as a glitch, not as work).
 */
function useLate(on: boolean, after: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), ms(after));
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [on, after]);
  return on && late;
}

/** One soft light pass across the deep CTA. Skipped under Reduce Motion. */
function Shimmer({ delay }: { delay: number }) {
  const reduced = useReducedMotion();
  const x = useSharedValue(-1);
  const w = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    // why: 900 ms on `sylo` reads as one deliberate sweep, not a loop; travel is the face width
    x.set(withDelay(ms(delay), withTiming(1.4, { duration: ms(900), easing: ease.sylo })));
  }, [delay, reduced, x]);
  const band = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() * w.get() }, { skewX: "-18deg" }] }));
  if (reduced) return null;
  return (
    <View style={StyleSheet.absoluteFill} onLayout={(e) => w.set(e.nativeEvent.layout.width)}>
      <Animated.View style={[styles.band, band]}>
        <LinearGradient
          colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.32)", "rgba(255,255,255,0)"]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: "stretch" },
  busy: { cursor: "auto" },
  hug: { alignSelf: "center" },
  reach: { paddingVertical: (CARD_ACT_HEIGHT - CARD_OTHER_HEIGHT) / 2, marginVertical: -(CARD_ACT_HEIGHT - CARD_OTHER_HEIGHT) / 2 },
  iconReach: {
    paddingVertical: (CARD_ACT_HEIGHT - COMPACT_HEIGHT) / 2,
    paddingHorizontal: (CARD_ACT_HEIGHT - COMPACT_HEIGHT) / 2,
    margin: -(CARD_ACT_HEIGHT - COMPACT_HEIGHT) / 2,
  },
  iconFace: { width: COMPACT_HEIGHT, height: COMPACT_HEIGHT, borderRadius: COMPACT_HEIGHT / 2, alignItems: "center", justifyContent: "center" },
  reachCompact: { paddingVertical: (CARD_ACT_HEIGHT - COMPACT_HEIGHT) / 2, marginVertical: -(CARD_ACT_HEIGHT - COMPACT_HEIGHT) / 2 },
  face: { justifyContent: "center", alignItems: "center", borderCurve: "continuous" },
  clip: { overflow: "hidden", borderCurve: "continuous" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  label: { textAlign: "center", flexShrink: 1 },
  // a swapping label shrinks and wraps as a plain one does
  swap: { flexShrink: 1 },
  // the longest word at 1×, unseen and out of the flow, measured for the wrap cap above
  measure: { position: "absolute", opacity: 0, start: 0, top: 0 },
  spinner: { position: "absolute", end: 18 },
  band: { position: "absolute", top: -8, bottom: -8, width: "45%" },
  // the deep CTA under a pointer: a breath of white light over the gradient (labels stay ≥ 4.5:1)
  lift: { backgroundColor: "rgba(255,255,255,0.08)" },
});

/**
 * The answer that is not the act, in a sheet, a dialog or a card: "Not now", "Cancel", "Keep it". Always smaller and lighter than the act beside it
 * (a 36 pt ghost, 15 pt medium, hugging its label and centred; pressed at 44), so no pair reads as two equals. The act keeps its own size.
 */
export function DeclineButton(props: Omit<ButtonProps, "variant" | "size" | "block" | "haptic">) {
  return <Button {...props} variant="ghost" size="card" block={false} haptic={null} />;
}

/**
 * The soft capsule's round sibling: a mark alone in a 32 pt circle, pressed at 44 (the App Store's Share). The same fill, hover and press as `<Button variant="soft">`,
 * so a page's icon button and its words buttons are one family. A label is required: it is what a screen reader says.
 */
export function IconButton({ icon, label, onPress, testID }: { icon: ReactNode; label: string; onPress?: () => void; testID?: string }) {
  const { colors: c, isDark } = useTheme();
  const [hovered, setHovered] = useState(false);
  return (
    <PressableScale
      onPress={onPress}
      disabled={onPress === undefined}
      accessibilityRole="button"
      accessibilityLabel={label}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      containerStyle={styles.iconReach}
      style={[
        styles.iconFace,
        FILL_FADE,
        { backgroundColor: hovered ? c.bg.sunken : isDark ? c.bg.muted : SOFT_LIGHT, boxShadow: hovered ? `inset 0 0 0 1px ${c.accent.border}` : "none" },
      ]}
      testID={testID}
    >
      {icon}
    </PressableScale>
  );
}
