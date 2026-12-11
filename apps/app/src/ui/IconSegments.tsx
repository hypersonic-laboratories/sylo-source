/**
 * IconSegments: one row of glyphs that switch a screen's sections, in a pill. A tab list: each glyph
 * has its name for VoiceOver and the web, the chosen one sits in a soft pill that slides on `snap` (a segmented control); a tap changes the
 * section at once and the pill follows (Reduce Motion: it's placed, no travel). `select` haptic on a change.
 *
 *   ( ▤ ) ( 🏆 ) ( ▭ ) ( ⟳ ) ( 🧬 )     Journal · Achievements · Computer · Routines · Customize
 *
 * All outline glyphs at regular weight: the pill shows which is chosen, so the glyph itself doesn't change.
 *
 * On iOS and in the desktop app on a Mac (./segments-slide.ts) the pill also slides: picked up, it follows the finger (or the pointer) and grows a
 * little, the glyph under it lights and a `select` tick marks each one it crosses, and let go it settles on the nearest, which is chosen then (the
 * section changes once). There the track is the controls' glass: on iOS 26 Liquid Glass, with the pill a clear glass lens moved by its frame (Liquid
 * Glass ignores a transform); in the Mac app the web's frost. Android taps, on its quiet track. A tap still chooses at once everywhere.
 *
 * `labeled` (opt-in) gives the chosen pill its word beside its glyph, and the others stay glyphs: the pill is as wide as that word needs,
 * so each cell is measured and the pill travels to the chosen one's place and width.
 *
 *   ( ✦ New )( ▤ )( ≡ )( ❝ )( ◍ )
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { haptic, radius, spring, useReducedMotion, useTheme } from "@/design";

import { Glass, useLiquidGlass } from "./Glass";
import { PressableScale } from "./PressableScale";
import { pillLeft } from "./pill-place";
import { SEGMENTS_SLIDE } from "./segments-slide";
import { Text } from "./Text";

export type IconSegment<T extends string> = {
  id: T;
  /** The name VoiceOver and the web say. */
  label: string;
  /** The glyph; absent where `draw` draws the segment (a word: ./GraphViewToggle's Pages | Facts). */
  icon?: SymbolViewProps["name"];
  /** A glyph the system symbols lack, drawn instead of `icon` in the colour given. */
  draw?: (color: string) => ReactNode;
};

const HEIGHT = 48;
const INSET = 4;

type Props<T extends string> = {
  segments: readonly IconSegment<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Dev: tap each section in turn, through the same press a finger makes. */
  walk?: boolean;
  /** The chosen pill shows its word beside its glyph (the others stay glyphs). */
  labeled?: boolean;
  /** The row's height, where it is not the sections' 48 (a control inside a card). The even row only. */
  height?: number;
};

export function IconSegments<T extends string>({ labeled = false, ...rest }: Props<T>) {
  return labeled ? <LabeledSegments {...rest} /> : <EvenSegments {...rest} />;
}

function EvenSegments<T extends string>({ segments, value, onChange, walk = false, height = HEIGHT }: Props<T>) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const liquid = useLiquidGlass();
  const [w, setW] = useState(0);
  const index = segments.findIndex((s) => s.id === value);
  const n = segments.length;
  const seg = w ? (w - INSET * 2) / n : 0;
  const x = useSharedValue(0);
  const placed = useRef(false);
  /** Where the pill was last sent (a press sends it before the new section renders). */
  const aimed = useRef<number | null>(null);
  const target = index * seg;
  // a slide let go: counted, so the pill is checked against the chosen one even when the choice did not change (one the screen did not take, as
  // a view that cannot be kept, goes back to the one still chosen rather than resting on the other)
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    if (!seg) return;
    // already on its way from the press, or a slide's landing the screen took: don't restart it
    if (placed.current && aimed.current === target) return;
    // the first layout places the pill; after that it travels (never on mount)
    x.set(!placed.current || reduced ? target : withSpring(target, spring("snap")));
    aimed.current = target;
    placed.current = true;
  }, [target, seg, reduced, x, landed]);
  /**
   * The control leads the content: the pill leaves on the press, on the UI thread,
   * before the new section renders. Filmed: sent from an effect after that render, it set off
   * ~80 ms after the section had already changed.
   */
  const send = (i: number) => {
    if (!seg || !placed.current) return;
    const to = i * seg;
    aimed.current = to;
    x.set(reduced ? to : withSpring(to, spring("snap")));
  };
  // a slide's release is not also a tap on the glyph it began on (the web's pointer-up still reaches that glyph's press; iOS cancels it)
  const sliding = useRef(false);
  const slidAt = useRef(0);
  const press = (id: T) => {
    if (id === value || sliding.current || Date.now() - slidAt.current < SLID_MS) return;
    send(segments.findIndex((s) => s.id === id));
    haptic("select");
    onChange(id);
  };
  // dev walk: each section after the first, then the first again (the long way back)
  const pressRef = useRef(press);
  useEffect(() => {
    pressRef.current = press;
  });
  useEffect(() => {
    if (!__DEV__ || !walk) return;
    const order = [...segments.slice(1), segments[0]];
    const timers = order.map((x, i) => setTimeout(() => pressRef.current(x.id), 1500 + i * 1200));
    return () => timers.forEach(clearTimeout);
  }, [walk, segments]);

  // ── the slide (SEGMENTS_SLIDE: iOS, and the desktop app on a Mac): the pill is picked up and follows the finger, the glyph under it lights and a
  // `select` tick marks each one it crosses, and where it is let go it settles on the nearest, which is then chosen (the section changes once, there)
  const [held, setHeld] = useState<number | null>(null);
  const lift = useSharedValue(0);
  /** A finger holds the pill (1) or not (0). */
  const holding = useSharedValue(0);
  /** How far the lens stretches along its way (pt), from the finger's speed: it leans into the slide as liquid does. */
  const stretch = useSharedValue(0);
  const under = useSharedValue(-1);
  const grab = useSharedValue(0);
  const pickUp = (i: number) => {
    sliding.current = true;
    setHeld(i);
  };
  const cross = (i: number) => {
    setHeld(i);
    haptic("select");
  };
  const letGo = () => {
    if (!sliding.current) return;
    sliding.current = false;
    slidAt.current = Date.now();
    setHeld(null);
  };
  const land = (i: number) => {
    letGo();
    const s = segments[i];
    if (!s) return;
    aimed.current = i * seg;
    if (s.id !== value) onChange(s.id);
    setLanded((n) => n + 1);
  };
  const pan = usePanGesture({
    enabled: SEGMENTS_SLIDE && seg > 0 && n > 1,
    activeOffsetX: [-6, 6],
    failOffsetY: [-12, 12],
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      cancelAnimation(x);
      // picked up where the finger holds it; a slide that starts on another glyph takes the pill by its middle
      const at = e.x - INSET - e.translationX;
      const onPill = at >= x.get() && at <= x.get() + seg;
      grab.set(onPill ? at - x.get() : seg / 2);
      under.set(Math.round(x.get() / seg));
      // picked up, the pill swells into a lens bigger than the bar (iOS 26's tab bar), on a spring with a little give
      holding.set(1);
      lift.set(reduced ? 1 : withSpring(1, spring("pop")));
      scheduleOnRN(pickUp, under.get());
    },
    onUpdate: (e) => {
      "worklet";
      const to = Math.min(Math.max(e.x - INSET - grab.get(), 0), (n - 1) * seg);
      x.set(to);
      if (!reduced) stretch.set(withSpring(Math.min(Math.abs(e.velocityX) * STRETCH_PER_SPEED, STRETCH_MAX), spring("snap")));
      const i = Math.round(to / seg);
      if (i !== under.get()) {
        under.set(i);
        scheduleOnRN(cross, i);
      }
    },
    onDeactivate: () => {
      "worklet";
      const i = under.get();
      x.set(reduced ? i * seg : withSpring(i * seg, spring("snap")));
      scheduleOnRN(land, i);
    },
    onFinalize: () => {
      "worklet";
      // let go, the lens settles back into the pill with the same give
      holding.set(0);
      lift.set(reduced ? 0 : withSpring(0, spring("pop")));
      stretch.set(reduced ? 0 : withSpring(0, spring("pop")));
      under.set(-1);
      // however it ended (a cancelled slide never lands), it lets go
      scheduleOnRN(letGo);
    },
  });
  // the lens's growth each side (pt): across, plus its stretch; up and down, past the bar's edge
  const pill = useAnimatedStyle(() => {
    const wide = seg ? 1 + ((GROW_X + stretch.get() / 2) * 2 * lift.get()) / seg : 1;
    const tall = 1 + ((GROW_Y * 2) / (height - INSET * 2)) * lift.get();
    return { transform: [{ translateX: x.get() }, { scaleX: wide }, { scaleY: tall }] };
  });
  // Liquid Glass: the lens is up while the pill is held, and until it has shrunk back to almost the pill's size; the quiet pill the rest of the time.
  // One test decides both, on the UI thread, so the swap is one frame and never a frame of neither (a glass added at the pick-up took a frame
  // to draw) or of a lens resting on the chosen glyph (it bends it)
  const restPill = useAnimatedStyle(() => ({
    opacity: holding.get() === 1 || lift.get() > LENS_FROM ? 0 : 1,
    transform: [{ translateX: x.get() }],
  }));
  // Liquid Glass ignores a transform (iOS draws it itself), so the glass lens is moved and grown by its frame
  const glassPill = useAnimatedStyle(() => {
    // kept, at no size, while it isn't up: a glass already there draws in the frame it is needed
    if (holding.get() === 0 && lift.get() <= LENS_FROM) return { left: INSET + x.get(), top: INSET, width: 0, height: 0 };
    const gx = (GROW_X + stretch.get() / 2) * lift.get();
    const gy = GROW_Y * lift.get();
    return { left: INSET + x.get() - gx, top: INSET - gy, width: seg + gx * 2, height: height - INSET * 2 + gy * 2 };
  });

  // one section needs no row to choose from: its title heads it
  if (n < 2) return null;
  // where it slides the track is glass, the controls' glass (Liquid Glass on iOS 26, the frost in the Mac app); Android keeps its quiet track
  const glassy = SEGMENTS_SLIDE;
  return (
    <GestureDetector gesture={pan}>
      <View
        accessibilityRole="tablist"
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        style={[styles.track, { height }, glassy ? styles.trackGlass : { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
      >
        {glassy ? <Glass style={styles.glassFill} /> : null}
        {seg ? <Animated.View pointerEvents="none" style={[styles.pill, { width: seg, backgroundColor: colors.bg.sunken }, liquid ? restPill : pill]} /> : null}
        {segments.map((s, i) => {
          const on = (held ?? index) === i;
          const color = on ? colors.text.primary : colors.text.secondary;
          return (
            <PressableScale
              key={s.id}
              onPress={() => press(s.id)}
              pressScale="pressSmall"
              accessibilityRole="tab"
              accessibilityLabel={s.label}
              accessibilityState={{ selected: s.id === value }}
              containerStyle={styles.cell}
              style={styles.hit}
            >
              {s.draw ? s.draw(color) : s.icon ? <SymbolView name={s.icon} size={21} weight="regular" tintColor={color} /> : null}
            </PressableScale>
          );
        })}
        {/* Liquid Glass, while it is held: a clear lens over the glyphs, as the tab bar's, so the ones under it are seen through it, bent by the
          glass. At rest the chosen glyph stays sharp on its quiet pill (a lens over it would bend it too). Not the pressed glass: that turns frosted
          white under a finger, the opposite of sheer */}
        {seg && liquid ? (
          <Animated.View pointerEvents="none" style={[styles.glassPill, glassPill]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Glass variant="clear" style={styles.glassFill} />
          </Animated.View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

/** A picked-up pill swells into a lens this many points bigger each side: across, and up and down (past the bar's edge, as iOS 26's tab bar's). */
const GROW_X = 7;
const GROW_Y = 9;
/** Its stretch along the slide: points per point-per-second of the finger's speed, and the most (pt). */
const STRETCH_PER_SPEED = 0.012;
const STRETCH_MAX = 14;
/** The lens gives way to the quiet pill once it has shrunk back to within this share of its growth (it is then all but the pill's size). */
const LENS_FROM = 0.25;
/** A tap this soon after a slide let go is that slide's own release (ms). */
const SLID_MS = 300;

/** The glyph and the word of the chosen one: the gap, and the room either side of the pair. */
const GAP = 6;
const SIDE = 14;

function LabeledSegments<T extends string>({ segments, value, onChange }: Omit<Props<T>, "labeled">) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const index = segments.findIndex((s) => s.id === value);
  const chosen = segments[index];
  const wide = chosen ? widths[chosen.id] : undefined;
  const left = pillLeft(
    segments.map((s) => s.id),
    widths,
    index,
    INSET,
  );
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  const placed = useRef(false);
  useEffect(() => {
    if (left === undefined || wide === undefined) return;
    // the first layout places the pill; after that it travels (never on mount)
    const still = !placed.current || reduced;
    x.set(still ? left : withSpring(left, spring("snap")));
    width.set(still ? wide : withSpring(wide, spring("snap")));
    placed.current = true;
  }, [left, wide, reduced, x, width]);
  const pill = useAnimatedStyle(() => ({ width: width.get(), transform: [{ translateX: x.get() }] }));
  const measured = (id: string) => (e: LayoutChangeEvent) => {
    const span = e.nativeEvent.layout.width;
    setWidths((was) => (was[id] === span ? was : { ...was, [id]: span }));
  };

  if (segments.length < 2) return null;
  return (
    <View accessibilityRole="tablist" style={[styles.track, styles.trackLabeled, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      {left !== undefined ? <Animated.View pointerEvents="none" style={[styles.pill, styles.pillFrom, { backgroundColor: colors.bg.sunken }, pill]} /> : null}
      {segments.map((s) => {
        const on = s.id === value;
        const color = on ? colors.text.primary : colors.text.secondary;
        return (
          <PressableScale
            key={s.id}
            onPress={() => {
              if (on) return;
              haptic("select");
              onChange(s.id);
            }}
            onLayout={measured(s.id)}
            pressScale="pressSmall"
            accessibilityRole="tab"
            accessibilityLabel={s.label}
            accessibilityState={{ selected: on }}
            containerStyle={on ? styles.chosen : styles.cell}
            style={[styles.hit, on && styles.pair]}
          >
            {s.draw ? s.draw(color) : s.icon ? <SymbolView name={s.icon} size={21} weight="regular" tintColor={color} /> : null}
            {on ? (
              <Text variant="subheadline.strong" color="primary" numberOfLines={1}>
                {s.label}
              </Text>
            ) : null}
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  // a white track with a hairline, the chosen glyph on a soft grey pill (the founder's reference)
  track: { flexDirection: "row", height: HEIGHT, borderRadius: radius.full, padding: INSET, borderWidth: StyleSheet.hairlineWidth },
  // why: the pill sits INSET from the track's edge (its look), but a cell runs the track's full height inside the hairline, so a finger has the
  // whole bar (47 dp, past the 44 dp minimum) and not the pill's 40. Only the labeled row (Mepedia's front) is drawn this way.
  trackLabeled: { paddingVertical: 0 },
  pill: { position: "absolute", top: INSET, bottom: INSET, left: INSET, borderRadius: radius.full },
  // where it slides: the track's glass behind everything (it has no hairline of its own; the glass draws its edge)
  trackGlass: { borderWidth: 0 },
  glassFill: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderRadius: radius.full },
  // the glass pill, moved and grown by its frame (`left`, `top`, `width`, `height` set as it slides)
  glassPill: { position: "absolute", borderRadius: radius.full },
  // placed from the track's padding edge: `INSET` and the widths of the cells before it
  pillFrom: { left: 0 },
  // why: no `flex: 1` and no `flexBasis` here. A cell swaps between these two styles as the person chooses, and Yoga (iOS, Android) keeps a
  // defined flex-basis it has computed once: a cell that was the chosen one (basis its glyph and word) and goes back to `flex: 1` (basis 0)
  // kept its old width, so the others shrank to a sliver (Android, 2026-10-20). Both cells keep the auto basis, which Yoga measures every
  // time; the others hold the same glyph, so they come out equal and share what the chosen one leaves.
  cell: { flexGrow: 1, flexShrink: 1 },
  // the chosen one is as wide as its glyph and word
  chosen: { flexGrow: 0, flexShrink: 0 },
  pair: { flexDirection: "row", gap: GAP, paddingHorizontal: SIDE },
  // the face is pill-shaped, so the web's focus ring takes the pill's shape, not a box
  hit: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: radius.full, borderCurve: "continuous" },
});
