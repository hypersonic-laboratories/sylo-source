/**
 * NameStage: the page both halves of Make it yours stand on (screens/(onboarding)/name.tsx): yours, then your Sylo's name and look. One
 * composition, so the two read as one conversation: the held wash, your Sylo in its pod window, the heading under it, the entry (a
 * NamePlate and what goes below it), and the one button, pinned over the keyboard (or under the entry on a wide web window).
 *
 * One stage for both halves (`half`): the wash, the pod and the keyboard's lift stay as one half gives way to the other, and only the words
 * (the top bar, the heading, the entry, the button) change, rising in under the creature (./halves.ts).
 *
 *   <NameStage
 *     half="page" eyebrow="Make it yours" title="What would you like to call me?" lede="You can change it anytime."
 *     pod={<SyloPresence size={POD} gesture="wave" />}
 *     button={<SwapButton … />}
 *     onBack={back}
 *   >
 *     <NamePlate … />
 *     …                                  // the chips, or a nudge, and the look row
 *   </NameStage>
 *
 * Keyboard: the column rises frame-exactly with it (keyboard-controller, UI thread) so the plate and what is under it stay in view, never
 * past the plate's top; the heading recedes (it already said its piece) and the pod tucks toward the plate. Risen, the column's top passes
 * under the clock as a scrolled page does, and the status veil covers it. Scrolls only when Dynamic Type makes the page taller than the
 * window. Reduce Motion is the pod's own (its wave becomes a still).
 */
import type { ComponentProps, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { KeyboardStickyView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useScrollOffset,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { distance, duration, layout, ms, springs, tween, useReducedMotion, useTheme } from "@/design";
import { flightAt, HANDOFF_MS, inOutCubic, podStartScale } from "@/features/onboarding/handoff";
import { STEP_TOP_HEIGHT, StepBack, StepTop } from "@/features/onboarding/StepTop";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { Sky } from "@/fx";
import { BrandHeading, StatusVeil, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";

import { KEYBOARD_DOWN, keepsLift, LIFT_HOLD_MS, restAt, risenAt } from "./halves";

/** The gap between the plate and what goes under it. */
export const ENTRY_GAP = 14;

/**
 * The creature arriving from the egg (handoff.ts): the pod opens where the creature stood on the egg's last frame, in the scene's colour,
 * and carries it up into its place while the page comes in around it. The pod's window is that colour too, so on the scene it reads as the
 * creature alone; the ring and the glow fade in once it has landed, and the heading, the entry and the button rise in under it.
 */
export type Arrival = {
  /** The creature's frame centre (window coordinates) and side, as the egg left them. */
  cx: number;
  cy: number;
  size: number;
  /** It stood in a round window of its own, zoomed as the pod's is (a filmed creature): the pod opens at that window (handoff.ts `podStartScale`). */
  round?: boolean;
  /** The scene's colour. */
  canvas: string;
  /** When Continue was pressed: the egg's creature has been on its way since, and the pod picks it up wherever it has got to. */
  at: number;
  /** The pod's outer size (the ring included), as the caller draws it. */
  podSize: number;
  /** The creature as the egg scene drew it, when the pod's window is not that scene's colour (dark, or a drawn rig): drawn at the pod window's zoomed size, and swapped for the pod over the first of the flight. */
  ghost?: ReactNode;
  /** Once it has landed and the page is whole. */
  onArrived?: () => void;
};

/** When the page and the ring come in, from the page's mount (ms); the pod's flight is the egg's way (handoff.ts). */
const PAGE_AT = 60;
const PAGE_MS = 480;
const RING_AT = 360;
const RING_MS = 320;
/** The other half of Make it yours coming in (your name -> its name, and Back): the words rise in under the creature, which stays (ms). */
const SWAP_IN_MS = duration.slow;
/** The pod and its ghost swap places this fast (ms). */
const SWAP_MS = 160;
/** The ghost waits for the pod's picture to be drawn (a fresh still decodes over a few frames, longer from the dev server) before it goes; never longer than this (ms). */
const SWAP_WAIT_MS = 400;

/** 0 until `from`, then up to 1 at the end: the stagger of what rises in. */
function after(r: number, from: number): number {
  "worklet";
  return Math.min(1, Math.max(0, (r - from) / (1 - from)));
}

/** What rises in under the creature, at `reveal` (0 to 1) from its place in the stagger: faded and `travel` pt low until its turn. */
function rise(reveal: number, from: number, travel: number) {
  "worklet";
  const r = after(reveal, from);
  return { opacity: r, transform: [{ translateY: (1 - r) * travel }] };
}

/**
 * One of the parts that rise in under the creature: the top bar, the heading, the entry, the button. Each half's are its own (the stage keys
 * them by the half's turn), so a part mounts already at the start of its rise: the words that come in for the other half never draw a frame
 * at rest before they rise. It reads `reveal` in its own style: Reanimated finds what a style depends on in that style's own closure, never
 * inside a helper it calls (read through one, the words sat at 0 for the whole reveal and popped in whole when something else redrew the page).
 */
function Rising({
  reveal,
  turn,
  from,
  travel,
  rises,
  style,
  onLayout,
  children,
}: {
  /** The stage's one reveal (./halves.ts). */
  reveal: SharedValue<number>;
  /** How many times the half has changed: this part's rise is the stage's reveal less that. */
  turn: number;
  /** Its place in the stagger (0 first, up to 1). */
  from: number;
  travel: number;
  /** False where nothing rises in (a step opened at rest): the part is simply there. */
  rises: boolean;
  style?: ViewStyle;
  onLayout?: (e: LayoutChangeEvent) => void;
  children: ReactNode;
}) {
  const rising = useAnimatedStyle(() => (rises ? rise(risenAt(reveal.get(), turn), from, travel) : {}));
  return (
    <Animated.View onLayout={onLayout} style={[style, rising]}>
      {children}
    </Animated.View>
  );
}

export type NameStageProps = {
  /** Opens carrying the creature in from the egg (a phone-sized window only: a wide one just fades). */
  arrival?: Arrival;
  eyebrow?: string;
  title: string;
  lede?: string;
  /** Your Sylo in its pod window, right above the plate, so the field reads as a nameplate rather than a form. A function is given the style that fades the pod's ring and glow in on an arrival (SyloPresence's `haloStyle`), and what to call once its picture is drawn (SyloPresence's `onDrawn`: an arrival's ghost stays until then). */
  pod: ReactNode | ((haloStyle: ComponentProps<typeof Animated.View>["style"], onDrawn: () => void) => ReactNode);
  /** The plate and what goes below it. */
  children: ReactNode;
  /** The one button: the consequence of what is typed. */
  button: ReactNode;
  /** Back (none on the first half once signed in: there's nothing true to go back to). */
  onBack?: () => void;
  /**
   * Which half of Make it yours the words are. When it changes, the new half's words rise in under the creature in place of the old one's;
   * the stage itself (the wash, the pod, where the keyboard has the page) stays as it is.
   */
  half?: string;
};

export function NameStage({ eyebrow, title, lede, pod, children, button, onBack, arrival, half = "" }: NameStageProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const { height: winH, width: winW } = useWindowDimensions();
  // a wide web window: one centred composition, the button under the entry (features/onboarding/wide)
  const wide = useWideStep();

  // ── arriving from the egg: decided once, at mount (a later render never replays it)
  // (the worklets read `arrive`'s numbers; the one callback stays out of them)
  const [arrive] = useState(() =>
    wide || !arrival
      ? undefined
      : {
          cx: arrival.cx,
          cy: arrival.cy,
          size: arrival.size,
          // the pod's scale on the first frame: exactly the creature the egg left (window to window when it stood in one)
          k0: podStartScale(arrival.size, arrival.podSize, arrival.round === true),
          canvas: arrival.canvas,
          at: arrival.at,
          podSize: arrival.podSize,
          ghost: arrival.ghost !== undefined,
        },
  );
  // ── the other half coming in: counted here, so its words mount at the start of their rise (./halves.ts). The first half shown is turn 0
  const reduced = useReducedMotion();
  const [shown, setShown] = useState({ half, turn: 0 });
  let turn = shown.turn;
  if (half !== shown.half) {
    turn += 1;
    setShown({ half, turn });
  }
  const [ghost] = useState(() => (wide ? undefined : arrival?.ghost));
  const [onArrived] = useState(() => arrival?.onArrived);
  // the egg's creature has been on its way since Continue: the pod picks that up wherever it has got to (linear progress; the curve is applied where it is read)
  const [from] = useState(() => (arrive ? flightAt(arrive.at, Date.now()) : 1));
  const flight = useSharedValue(from);
  const podSwap = useSharedValue(arrive?.ghost ? 0 : 1);
  const reveal = useSharedValue(arrive ? 0 : restAt(0));
  const ring = useSharedValue(arrive ? 0 : 1);
  // the ghost goes once the pod's picture is there to show (else the pod's window shows empty for its first frames), or after a short wait
  const swapped = useRef(!arrive?.ghost);
  const startSwap = useCallback(() => {
    if (swapped.current) return;
    swapped.current = true;
    podSwap.set(withTiming(1, tween(SWAP_MS, "out")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // why a layout effect, and the progress read again here: the page's first render can take a while on a slow build, and the egg's creature
  // flies on meanwhile; read at render, the pod's first painted frame would sit back down the way and snap. Read here, before the first paint
  useLayoutEffect(() => {
    // an arrival not carried (a wide window just fades the page in) has landed already: the caller's creature comes alive and waves now, not never
    if (!arrive) {
      onArrived?.();
      return;
    }
    const p = flightAt(arrive.at, Date.now());
    flight.set(p);
    flight.set(withTiming(1, { duration: ms((1 - p) * HANDOFF_MS), easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
    const wait = arrive.ghost ? setTimeout(startSwap, SWAP_WAIT_MS) : undefined;
    reveal.set(withDelay(ms(PAGE_AT), withTiming(restAt(0), tween(PAGE_MS, "out"))));
    ring.set(
      withDelay(
        ms(RING_AT),
        withTiming(1, tween(RING_MS, "out"), (done) => {
          if (done && onArrived) scheduleOnRN(onArrived);
        }),
      ),
    );
    return () => clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the other half came in: its words rise from where `reveal` rests (they mounted there: Rising), and the page keeps the lift it had until
  // the keyboard is down (below). A layout effect, so both are on their way before the half's first frame is measured
  const hold = useSharedValue(0);
  useLayoutEffect(() => {
    if (turn === 0) return;
    hold.set(1);
    reveal.set(withTiming(restAt(turn), tween(SWAP_IN_MS, "out")));
    // the field taken again before the keyboard had gone down: the hold is let go, and the page eases to the new entry
    const letGo = setTimeout(() => hold.set(0), ms(LIFT_HOLD_MS));
    return () => clearTimeout(letGo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn]);

  // the keyboard's two readings, captured directly by the worklets below (the hook's object also
  // carries a handler that can't be copied into a worklet)
  const { height: kbHeight, progress: kbProgress } = useReanimatedKeyboardAnimation();
  // why eased on the way down: when a confirm dismisses the keyboard, its readings can drop to 0 at the
  // start of its exit (seen in the simulator: the page fell ~200 pt and the heading popped back in one
  // frame, the keyboard still up). The page rises with the keyboard as it reports; it comes down on
  // `settle` (critically damped, 0.28 s: about the keyboard's own exit), never faster
  const kbDown = useSharedValue(0);
  const kbDownP = useSharedValue(0);
  useAnimatedReaction(
    () => [Math.abs(kbHeight.get()), kbProgress.get()],
    ([h, p]) => {
      if (h >= kbDown.get()) kbDown.set(h);
      else kbDown.set(withSpring(h, springs.settle));
      if (p >= kbDownP.get()) kbDownP.set(p);
      else kbDownP.set(withSpring(p, springs.settle));
    },
  );

  // the page scrolls at large text sizes (and iOS scrolls it to a focused field), so the entry's
  // place on screen is its place in the page less the scroll
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollY = useScrollOffset(scrollRef);
  const entryTop = useSharedValue(0);
  const entryBottom = useSharedValue(0);
  const onEntryLayout = (e: LayoutChangeEvent) => {
    const { y, height } = e.nativeEvent.layout;
    // the column starts at the top safe area, so these are the entry's edges in window coordinates
    entryTop.set(insets.top + y);
    entryBottom.set(insets.top + y + height);
  };
  // how much of the footer stands above the keyboard: its height (the button grows with Dynamic Type)
  // less what its bottom padding sinks under the keyboard (the sticky offset); 12 + 50 + 12 at 1x
  const footerOpen = useSharedValue(12 + layout.control + 12);
  const onFooterLayout = (e: LayoutChangeEvent) => footerOpen.set(e.nativeEvent.layout.height - Math.max(0, insets.bottom - 12));
  // the entry's edges as the lift reads them: the ones measured, but for a half that comes in while the keyboard is up or leaving, whose
  // taller entry would lift the whole page in a frame (./halves.ts `keepsLift`). Let go with the keyboard up again, they ease over
  const liftTop = useSharedValue(0);
  const liftBottom = useSharedValue(0);
  useAnimatedReaction(
    () => ({ top: entryTop.get(), bottom: entryBottom.get(), up: kbDown.get() > KEYBOARD_DOWN, held: hold.get() > 0 }),
    (now, before) => {
      if (keepsLift(now.held, kbDown.get())) return;
      if (now.held) hold.set(0);
      const eased = before?.held === true && now.up;
      liftTop.set(eased ? withSpring(now.top, springs.settle) : now.top);
      liftBottom.set(eased ? withSpring(now.bottom, springs.settle) : now.bottom);
    },
  );
  const shift = useDerivedValue(() => {
    const k = kbDown.get();
    const visibleBottom = winH - k - footerOpen.get();
    // the plate and what's under it rise into view, but never past the plate's top: at large text sizes
    // the chips wrap tall, and lifting them all in pushed the name being typed off the screen
    const y = scrollY.get();
    return k > 0 ? Math.max(0, Math.min(liftBottom.get() - y + 8 - visibleBottom, liftTop.get() - y - insets.top - 8)) : 0;
  });
  const shiftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -shift.get() }] }));
  // the companion's place in the column: with the heading gone (and the plate lifted a long way, as with the chips under it) the
  // companion would ride up off the top of the screen, so it stays just under the clock, in the room the heading left
  // (an arrival places the pod from the first frame, before layout has said where it is: the pod is the first thing under the top bar)
  const heroY = useSharedValue(arrive ? STEP_TOP_HEIGHT : 0);
  const heroH = useSharedValue(arrive ? arrive.podSize : 0);
  const onHeroLayout = (e: LayoutChangeEvent) => {
    heroY.set(e.nativeEvent.layout.y);
    heroH.set(e.nativeEvent.layout.height);
  };
  const keepInView = useAnimatedStyle(() => {
    const room = liftTop.get() - insets.top - heroY.get() - heroH.get() - 6;
    const off = shift.get() - (heroY.get() - scrollY.get() - 6);
    return { transform: [{ translateY: Math.max(0, Math.min(off, room)) }] };
  });
  // the pod's flight: from where the creature stood, at the size the egg drew it (handoff.ts `podStartScale`), to its place; from the first frame, on the place layout will confirm
  const rootArrive = useAnimatedStyle(() => {
    if (!arrive) return {};
    // (the first half's reveal: later halves take `reveal` on past 1, with the page long in its own colour)
    return { backgroundColor: interpolateColor(risenAt(reveal.get(), 0), [0, 1], [arrive.canvas, theme.colors.bg.canvas]) };
  });
  const washArrive = useAnimatedStyle(() => (arrive ? { opacity: risenAt(reveal.get(), 0) } : {}));
  // the pod and its ghost swap places as the page arrives
  const podShow = useAnimatedStyle(() => (arrive?.ghost ? { opacity: podSwap.get() } : {}));
  const ghostOut = useAnimatedStyle(() => (arrive?.ghost ? { opacity: 1 - podSwap.get() } : { opacity: 0 }));
  const podArrive = useAnimatedStyle(() => {
    if (!arrive) return {};
    const k0 = arrive.k0;
    const m = inOutCubic(flight.get());
    const centerY = insets.top + heroY.get() + heroH.get() / 2;
    return {
      transform: [{ translateX: (arrive.cx - winW / 2) * (1 - m) }, { translateY: (arrive.cy - centerY) * (1 - m) }, { scale: k0 + (1 - k0) * m }],
    };
  });
  // the ring and its glow come in once the creature has landed (the window, in the scene's colour, is just the creature until then)
  const haloArrive = useAnimatedStyle(() => (arrive ? { opacity: ring.get() } : {}));
  // what rises in under the creature (Rising): everything on an arrival, the other half's words on a change of half (a fade alone under
  // Reduce Motion), nothing on a step opened at rest
  const rises = turn > 0 || arrive !== undefined;
  const travel = turn === 0 ? 12 : reduced ? 0 : distance.base;
  const part = { reveal, turn, travel, rises };
  // risen, the top of the column passes under the clock as a scrolled page does: the veil covers it too
  const [lifted, setLifted] = useState(false);
  useAnimatedReaction(
    () => shift.get() > 1,
    (now, before) => {
      if (now !== before) scheduleOnRN(setLifted, now);
    },
  );
  const recede = useAnimatedStyle(() => {
    // the heading has said its piece once you're typing; it fades as the keyboard rises
    const p = kbDownP.get();
    return { opacity: 1 - Math.min(1, p * 1.6) };
  });
  const tuck = useAnimatedStyle(() => {
    const p = kbDownP.get();
    // why: 0.8 keeps the face readable while the keyboard owns the bottom half; scale from its
    // bottom edge so it tucks toward the plate instead of drifting up
    return { transform: [{ scale: 1 - 0.2 * p }], opacity: 1 - 0.15 * p };
  });

  return (
    <Animated.View style={[styles.fill, { backgroundColor: arrive ? arrive.canvas : theme.colors.bg.canvas }, rootArrive]}>
      {/* Make it yours earns a wash, held still: your Sylo's clip is this screen's loop */}
      <Animated.View style={[styles.wash, washArrive]} pointerEvents="none">
        <Sky intensity="section" moving={false} fade={0.62} origin={{ x: 0.5, y: 0.5 }} />
      </Animated.View>

      {/* why: scrolls only when Dynamic Type makes the page taller than the window (AX sizes) */}
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        ref={scrollRef}
        style={styles.fill}
        contentContainerStyle={[styles.scroll, wide && WIDE.top]}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
      >
        <Animated.View style={[wide ? styles.contentWide : styles.content, { paddingTop: insets.top }, shiftStyle]}>
          <View style={styles.column}>
            <Rising key={`top:${turn}`} {...part} from={0}>
              <StepTop onBack={onBack} />
            </Rising>
            {/* the companion first, then what it says (a wide web window: centred like everything under it) */}
            <Animated.View onLayout={onHeroLayout} style={[styles.hero, wide && styles.heroWide, keepInView]}>
              <Animated.View style={[{ transformOrigin: "50% 100%" }, tuck]}>
                <Animated.View style={podArrive}>
                  <Animated.View style={podShow}>{typeof pod === "function" ? pod(haloArrive, startSwap) : pod}</Animated.View>
                  {arrive?.ghost && ghost ? (
                    <Animated.View pointerEvents="none" style={[styles.ghost, ghostOut]}>
                      {ghost}
                    </Animated.View>
                  ) : null}
                </Animated.View>
              </Animated.View>
            </Animated.View>
            {/* two views, so the two fades multiply: on one view each wrote the heading's opacity over the other's as the keyboard left */}
            <Animated.View style={recede}>
              <Rising key={`head:${turn}`} {...part} from={0}>
                <BrandHeading eyebrow={eyebrow} title={title} lede={lede} size="compact" align="center" />
              </Rising>
            </Animated.View>

            <Rising key={`entry:${turn}`} {...part} from={0.2} onLayout={onEntryLayout} style={styles.entry}>
              {children}
            </Rising>
            {wide ? <View style={WIDE.under}>{button}</View> : null}
          </View>
        </Animated.View>
      </Animated.ScrollView>
      <StatusVeil shown={scrolled || lifted} />
      {onBack ? <StepBack onBack={onBack} /> : null}

      {wide ? null : (
        <KeyboardStickyView
          offset={{ closed: 0, opened: Math.max(0, insets.bottom - 12) }}
          onLayout={onFooterLayout}
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
        >
          <Rising key={`foot:${turn}`} {...part} from={0.4} style={styles.column}>
            {button}
          </Rising>
        </KeyboardStickyView>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // the ghost sits over the pod's middle, whatever its size
  ghost: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  wash: { ...StyleSheet.absoluteFill, bottom: "35%" },
  scroll: { flexGrow: 1, paddingBottom: 24 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  hero: { alignItems: "center", marginBottom: 20 },
  heroWide: { marginBottom: 16 },
  entry: { gap: ENTRY_GAP, marginTop: 20 },
  // in the flow under the page (not over it): at large text sizes the page ends above the button
  // instead of running behind it; with the keyboard up it rides above it (KeyboardStickyView)
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
});
