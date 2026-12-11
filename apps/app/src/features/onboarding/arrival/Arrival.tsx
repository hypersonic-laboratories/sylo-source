/**
 * Arrival: "the pod opens". It plays as the intro (Meet your Sylo), right after sign-in and only for a new person: the walk opens on signing
 * in on every device, and a returning person, a second device or a reinstall goes on past it (features/onboarding/path.ts). Next is its
 * one way on, to where your Sylo lives and the egg.
 *
 * Design intent
 *  1. The first four seconds are the product's thesis: something private opens just for you. The
 *     launch mark is a sealed pod; it opens, and what lives inside says hello.
 *  2. One light source. Sylo Light leaks from the logo's seams, becomes the sky, then becomes the
 *     pod's own glow; nothing else lights up until the CTA's single shimmer pass.
 *  3. Continuity over cuts: logo -> light -> poster -> live clip -> presence are hand-offs at moments
 *     of least visibility (peak light, identical frames, rest poses). Nothing pops.
 *  4. The pod is born where the mark was (the splash's centre), then glides to its place: the camera
 *     makes room for the words instead of the words pushing in.
 *  5. Words arrive after the character: "Hi, I'm your Sylo" over "I'm your personal AI." (not a custom name: nobody has
 *     named it yet; and naming it later is its own moment), then one line under it (what it is for, and that what you share stays
 *     between you and me).
 *  6. The hero still (dark): a lit window in a dim aurora, white display type, one deep gradient.
 *  7. ≤ 3.2 s to a tappable Next; a tap anywhere lands on that end state in 250 ms (a greeting, not a
 *     gate). Returning people never see it: sign-in says welcome back to them, and the walk goes past the intro.
 *  8. One clock drives every reading; `skip` pulls each reading to its end value.
 *  9. Calm twin: Reduce Motion or VoiceOver -> the composed end state with one 200 ms fade.
 * 10. Haptics: exactly one, `wake`, on the frame the hedgehog first moves. No network anywhere.
 * 11. One motion at a time: the stack fades the page in over signing in with the closed mark already there, and the script starts once that
 *     fade has landed (./landing.ts), never under it.
 *
 * Composition: View(canvas) > Sky · Column(spacer, heroSlot, copy, spacer, footer) · Hero(absolute,
 *   glides from the frame centre to heroSlot) · SkipLayer(until the end) · Footer(CTA). On a wide web
 *   window the CTA is in the column, under the words (one centred composition: features/onboarding/wide).
 *
 * Dev (__DEV__): ?state=end|reduced · ?autoplay=1 (plays, presses Next) ·
 *   ?delay=<ms> (start later, for recordings) · ?slow=2|5|10 (MOTION_SCALE) · ?skip=<ms> (simulated
 *   tap at that time) · ?freeze=<ms> (hold the clock at that time) · ?perf=1 (log UI-thread hitches).
 */
import { t } from "@lingui/core/macro";
import type { ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Image } from "expo-image";
import { type Href, router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { duration, ease, haptic, layout, ms, setA11yOverride, setMotionScale, springs, useReducedMotion, useTheme } from "@/design";
import { arrivalOwnsSplash, releaseSplash } from "@/design/splash";
import { useWideStep } from "@/features/onboarding/wide";
import { FocusText, Sky } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { leftIntro, STEP_ROUTE } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { ArrivalHero, HELLO } from "./ArrivalHero";
import { LAND_CAP_MS, startsAtOnce } from "./landing";
import { slotCentre } from "./slot";
import { FIRST_RUN, outFn, SKY, seg, syloFn, toEnd } from "./timeline";
import { useFrameProbe } from "./useFrameProbe";

/** Hero pod diameter: the waving hedgehog fills it (the clip is 720 px, sharp at 4x). */
const POD = 208;

// getters, so each line is read in the language on screen when the screen draws it
const COPY = {
  get eyebrow() {
    return t`Hi, I'm your Sylo`;
  },
  get headline() {
    return t`I'm your personal AI.`;
  },
  get tagline() {
    return t`I take care of everyday tasks for you, and what you share stays between you and me.`;
  },
  get cta() {
    return t`Next`;
  },
};

type Mode = "play" | "calm" | "end";

export function Arrival() {
  // reads the language: the screen draws again when it changes
  useLanguageUpdates();
  const theme = useTheme();
  // why not the safe-area frame: on the web it is measured once at load and goes stale when the window changes
  const frame = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; delay?: string; slow?: string; skip?: string; freeze?: string; perf?: string }>();
  const dev = __DEV__ ? params : {};
  const devState = dev.state;
  const autoplay = __DEV__ && dev.autoplay === "1";
  const script = FIRST_RUN;
  const copy = COPY;
  const reducedLive = useReducedMotion() || (__DEV__ && devState === "reduced");

  // Dev overrides (declared before the start effect, so they apply first): MOTION_SCALE, and Reduce
  // Motion for every primitive on the screen (the Button's shimmer, presence clips).
  useEffect(() => {
    if (!__DEV__) return;
    if (devState === "reduced") setA11yOverride({ reduceMotion: true });
    const slow = Number(dev.slow);
    if (slow === 2 || slow === 5 || slow === 10) setMotionScale(slow);
    return () => {
      if (devState === "reduced") setA11yOverride({ reduceMotion: null });
      if (dev.slow) setMotionScale(1);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── mode: decided once at mount (a spell never restarts under you)
  const [mode, setMode] = useState<Mode | null>(() => (devState === "end" ? "end" : null));
  useEffect(() => {
    if (mode) return;
    let alive = true;
    // why: VoiceOver gets the calm twin: the words, then the button, no timing. Not on the web, where React Native Web always
    // answers "a screen reader is on": there only the browser's own Reduce Motion (reducedLive) picks the calm twin.
    (Platform.OS === "web" ? Promise.resolve(false) : AccessibilityInfo.isScreenReaderEnabled())
      .catch(() => false)
      .then((sr) => {
        if (alive) setMode(reducedLive || sr ? "calm" : "play");
      });
    return () => {
      alive = false;
    };
  }, [mode, reducedLive]);

  const calm = mode === "calm" || mode === "end";

  // ── the clock and its companions
  const clock = useSharedValue(0);
  const skip = useSharedValue(calm ? 1 : 0);
  const rise = useSharedValue(calm ? 1 : 0);
  const handoff = useSharedValue(0);
  // Visible from frame 0 when the script plays (the closed mark, where the launch screen had it);
  // the calm twin and the end state wait for the layout so the pod never appears off its slot.
  // A phone doesn't know yet whether VoiceOver or TalkBack is on (the answer comes a beat later), and the calm twin it may pick never shows
  // the closed mark: the page waits for the answer, so the mark never flashes before the still (the start shows it at once for the script,
  // on the frame the launch screen goes). The web always plays.
  const fadeIn = useSharedValue(devState !== "end" && !reducedLive && Platform.OS === "web" ? 1 : 0);

  const [phase, setPhase] = useState({ overlay: false, overlayOn: true, stage: true, ctaLive: false, slowed: false, done: false });
  const patch = (p: Partial<typeof phase>) => setPhase((s) => ({ ...s, ...p }));
  const videoReady = useRef(false);
  const playDue = useRef(false);
  const skipped = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, at: number) => timers.current.push(setTimeout(fn, ms(at)));
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // ── layout: the hero is born at the frame's centre (where the launch mark sits) and glides to
  //    its slot in the composition. Compute, don't guess: the slot is measured once.
  const [slotY, setSlotY] = useState<number | null>(null);
  // heard from the spacer above the slot, whose height is what a window's height changes (slot.ts)
  const onSpacer = (e: LayoutChangeEvent) => setSlotY(slotCentre(e.nativeEvent.layout, POD));

  // The calm twin fades in with the presence's still already decoded, so the window is never an
  // empty circle (the website's bug); the play script covers this with its own poster.
  const [stillReady, setStillReady] = useState(false);
  useEffect(() => {
    let alive = true;
    const ready = () => alive && requestAnimationFrame(() => alive && setStillReady(true));
    Image.loadAsync(HELLO.rest).then(ready, ready);
    // why: never hold the screen hostage to a decode; 600 ms is past any local asset load
    const t = setTimeout(ready, 600);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);

  // The stack's fade has landed (./landing.ts): the script plays on a page that is there, never under the one still leaving. Heard from
  // the stack, with a cap in case it never says so (wall-clock, as the dev waits are: not part of the choreography)
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const [landed, setLanded] = useState(() => startsAtOnce(Platform.OS, arrivalOwnsSplash()));
  useEffect(() => {
    if (landed) return;
    const done = () => setLanded(true);
    const cap = setTimeout(done, LAND_CAP_MS);
    const off = navigation.addListener("transitionEnd", done);
    return () => {
      clearTimeout(cap);
      off();
    };
  }, [landed, navigation]);

  // Start: play the script, or compose the end state (once).
  const started = useRef(false);
  const shown = useRef(false);
  useEffect(() => {
    if (!mode || started.current) return;
    if (mode !== "play" && (slotY == null || !stillReady)) return;
    if (mode === "play" && !shown.current) {
      // the closed mark comes in with the stack's fade, exactly where the launch screen has it: hand over, no blank frame
      shown.current = true;
      releaseSplash();
      fadeIn.set(1);
    }
    if (mode === "play" && !landed) return;
    started.current = true;
    // (the calm twin and the end state hand over from the launch screen here, composed)
    releaseSplash();
    if (mode !== "play") {
      skip.set(1);
      rise.set(1);
      // why: the calm twin is one 200 ms fade to the composed end state
      if (mode === "end") fadeIn.set(1);
      else {
        fadeIn.set(0);
        fadeIn.set(withTiming(1, { duration: ms(200), easing: ease.out }));
      }
      return;
    }
    // skipped while the page was still coming in: the end state stands, and no clock runs under it
    if (skipped.current) return;
    const freeze = Number(dev.freeze);
    if (__DEV__ && dev.freeze && Number.isFinite(freeze)) {
      clock.set(freeze);
      return;
    }
    const total = script.idle + 200;
    const start = () => clock.set(withTiming(total, { duration: ms(total), easing: Easing.linear }));
    const delay = Number(dev.delay);
    // (dev waits are wall-clock: they are not part of the choreography, so MOTION_SCALE skips them)
    if (__DEV__ && delay > 0) timers.current.push(setTimeout(start, delay));
    else start();
    const skipAt = Number(dev.skip);
    if (__DEV__ && skipAt > 0) timers.current.push(setTimeout(finish, (delay > 0 ? delay : 0) + ms(skipAt)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, slotY, stillReady, landed]);

  useFrameProbe(__DEV__ && dev.perf === "1" && mode === "play", clock, script.end);

  // ── beats fired from the clock (UI thread -> JS once each)
  const fired = useSharedValue(0); // bitmask of fired beats
  useAnimatedReaction(
    () => clock.get(),
    (t) => {
      if (skip.get() > 0) return;
      const f = fired.get();
      const fire = (bit: number, cb: () => void) => {
        if (!(f & bit)) {
          fired.set(fired.get() | bit);
          cb();
        }
      };
      if (t >= script.rise) fire(1, () => rise.set(withSpring(1, springs.glide)));
      if (t >= script.play) fire(2, () => scheduleOnRN(onPlayBeat));
      if (t >= script.wake) fire(4, () => scheduleOnRN(onWakeBeat));
      if (t >= script.cta.at) fire(8, () => scheduleOnRN(onCtaBeat));
      if (t >= script.idle) fire(16, () => scheduleOnRN(onIdleBeat));
    },
  );

  function handOver() {
    handoff.set(1);
    // why: the Skia stage's last reading (the core) has faded by now; free the surface
    later(() => patch({ stage: false }), 250);
  }
  function onPlayBeat() {
    if (skipped.current) return;
    playDue.current = true;
    // The clip is made now and plays from its first frame; the poster (that frame) stays until its first frame is really on screen
    // (never an empty window, and no paused video held behind it: a parked one drew black on Android).
    patch({ overlay: true });
  }
  function onVideoReady() {
    videoReady.current = true;
    if (playDue.current && !skipped.current) handOver();
  }
  function onWakeBeat() {
    if (!skipped.current && videoReady.current) haptic("wake");
  }
  function onCtaBeat() {
    patch({ ctaLive: true, slowed: true });
    if (autoplay) later(go, 1400);
  }
  function onIdleBeat() {
    // the wave is over and the clip sits at rest on its first frame: it stays, the hedgehog is never swapped for another
    patch({ done: true });
  }

  /** Tap anywhere: land on the end state in 250 ms. */
  function finish() {
    if (skipped.current || phase.done) return;
    skipped.current = true;
    cancelAnimation(clock);
    skip.set(withTiming(1, { duration: ms(duration.fast), easing: ease.out }));
    rise.set(withSpring(1, springs.settle));
    patch({ ctaLive: true, slowed: true, done: true });
    later(() => patch({ stage: false }), 300);
  }

  /**
   * A tap on the skip layer. The button is drawn by the clock on the UI thread but only takes touches once
   * the JS beat has marked it live, so when JS is busy (just after Delete account clears the stores) the
   * button is on screen while this layer still owns the touch: the first tap on "Get started" only skipped
   * the animation and the second one worked. A tap that lands on the button once it is showing is its press.
   */
  function onSkipLayerPress(e: GestureResponderEvent) {
    const showing = clock.get() >= script.cta.at;
    const onButton = e.nativeEvent.pageY >= frame.height - footerH - bottom - 12;
    if (!wide && showing && onButton) go();
    else finish();
  }

  // why: one press, one move (a double tap must not open the next step twice). The intro is kept as seen before the move, and replaced
  // rather than pushed: signed in, there is no going back to it, and a killed app opens on the step after it
  const leaving = useRef(false);
  const go = () => {
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    const step = leftIntro();
    router.replace(`${STEP_ROUTE[step]}${autoplay ? "?autoplay=1" : ""}` as Href);
  };

  const [footerH, setFooterH] = useState<number>(layout.hero + 12);
  const startY = frame.height / 2;
  const dy = slotY == null ? 0 : slotY - startY;
  const heroStyle = useAnimatedStyle(() => ({ transform: [{ translateY: dy * rise.get() }] }));

  // ── readings for the sky, the copy and the CTA
  const bloomGain = theme.isDark ? SKY.bloomGain.dark : SKY.bloomGain.light;
  const skyReveal = useDerivedValue(() => toEnd(outFn(seg(clock.get(), script.skyBloom)), 1, skip.get()));
  const skyGain = useDerivedValue(() => {
    const t = clock.get();
    const b = script.skyBloom;
    // bright as it pours out, settling to 1 before the words, then dimming to 40% for the CTA
    const settle = syloFn(seg(t, { at: b.at + b.dur * 0.5, dur: script.headline.at - (b.at + b.dur * 0.5) }));
    const dim = syloFn(seg(t, script.dim));
    const g = bloomGain + (SKY.restGain - bloomGain) * settle;
    return toEnd(g + (SKY.dimGain - g) * dim, SKY.dimGain, skip.get());
  });
  const headline = useDerivedValue(() => toEnd(seg(clock.get(), script.headline), 1, skip.get()));
  const reduced = mode !== "play";
  // the eyebrow comes in with the headline it sits over, as one line of the same moment
  const eyebrowStyle = useAnimatedStyle(() => ({ opacity: headline.get() }));
  const taglineStyle = useAnimatedStyle(() => {
    const e = outFn(toEnd(seg(clock.get(), script.tagline), 1, skip.get()));
    return { opacity: e, transform: [{ translateY: reduced ? 0 : (1 - e) * 8 }] };
  });
  const ctaStyle = useAnimatedStyle(() => {
    const e = outFn(toEnd(seg(clock.get(), script.cta), 1, skip.get()));
    // why: 6 pt, less than the 8 pt base: the CTA settles into place, it doesn't arrive
    return { opacity: e, transform: [{ translateY: reduced ? 0 : (1 - e) * 6 }] };
  });
  const rootStyle = useAnimatedStyle(() => ({ opacity: fadeIn.get() }));

  // The calm twin and the end state are composed, not played: derived, never patched in an effect.
  const composed = calm && slotY != null && stillReady;
  const ctaLive = phase.ctaLive || composed;
  const done = phase.done || composed;
  const slowed = phase.slowed || calm;

  const bottom = Math.max(insets.bottom, 16);
  // a wide web window: the button joins the composition under the words (features/onboarding/wide);
  // phones keep it at the bottom, where the thumb is
  const wide = useWideStep();
  const cta = (
    <Button
      variant="deep"
      size="hero"
      label={copy.cta}
      shimmer={ctaLive && !reduced}
      // why: the pass starts as the rise lands (260 ms), so the light crosses a settled button
      shimmerDelay={skipped.current ? 120 : 260}
      onPress={go}
      testID="arrival-cta"
    />
  );
  return (
    <Animated.View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }, rootStyle]}>
      <Sky
        intensity="hero"
        reveal={skyReveal}
        gain={skyGain}
        origin={{ x: 0.5, y: 0.5 }}
        speed={slowed ? SKY.dimSpeed : 1}
        // one ambient loop per screen: once the composition is done the sky holds its
        // phase (a composed still) and the hedgehog's idle life is the loop
        moving={!done}
      />

      {/* the composition */}
      <View style={[styles.column, { paddingTop: insets.top, paddingBottom: bottom }]}>
        <View style={styles.spacerTop} onLayout={onSpacer} />
        <View style={styles.heroSlot} />
        <View style={styles.copy}>
          <Animated.View style={eyebrowStyle}>
            <Text variant="eyebrow" align="center">
              {copy.eyebrow}
            </Text>
          </Animated.View>
          <FocusText text={copy.headline} variant="display" align="center" progress={headline} reduced={reduced} />
          {copy.tagline ? (
            <Animated.View style={taglineStyle}>
              {/* why: capped at 1.6× so the line never outgrows the headline (capped 1.3×) at AX sizes */}
              <Text variant="body" color="secondary" align="center" maxFontSizeMultiplier={1.6}>
                {copy.tagline}
              </Text>
            </Animated.View>
          ) : null}
        </View>
        {wide ? (
          // one composition: the button under the words, as wide as a hero CTA reads (not the column)
          <Animated.View
            pointerEvents={ctaLive ? "box-none" : "none"}
            accessibilityElementsHidden={!ctaLive}
            importantForAccessibility={ctaLive ? "auto" : "no-hide-descendants"}
            style={[styles.ctaUnder, ctaStyle]}
          >
            {cta}
          </Animated.View>
        ) : null}
        <View style={wide ? styles.spacerTop : styles.spacerBottom} />
        {/* reserves exactly the pinned footer’s height (it grows with Dynamic Type) */}
        {wide ? null : <View style={{ height: footerH }} />}
      </View>

      {/* the hero, absolutely placed so it can be born at the centre and glide to its slot */}
      <Animated.View pointerEvents="none" style={[styles.hero, { top: startY - POD / 2, left: frame.width / 2 - POD / 2 }, heroStyle]}>
        <ArrivalHero
          size={POD}
          script={script}
          clock={clock}
          skip={skip}
          handoff={handoff}
          stage={phase.stage && !calm}
          overlay={phase.overlay && !calm}
          overlayOn={phase.overlayOn}
          onVideoReady={onVideoReady}
          calm={calm}
        />
      </Animated.View>

      {/* a greeting, not a gate: any tap jumps to the end (on a wide window, until the button under the
          words is live: the layer would otherwise sit over it, since it’s in the composition). Not a stop for Tab either: on the web it
          would be the page's first, nameless and the size of the window */}
      {!done && !(wide && ctaLive) ? (
        // the arrow, not a hand: the whole window isn't a link (the web gives every Pressable a pointer)
        <Pressable style={[StyleSheet.absoluteFill, styles.skipLayer]} onPress={onSkipLayerPress} accessible={false} focusable={false} testID="arrival-skip" />
      ) : null}

      {wide ? null : (
        <Animated.View
          pointerEvents={ctaLive ? "box-none" : "none"}
          accessibilityElementsHidden={!ctaLive}
          importantForAccessibility={ctaLive ? "auto" : "no-hide-descendants"}
          onLayout={(e) => setFooterH(e.nativeEvent.layout.height - bottom)}
          style={[
            styles.footer,
            { paddingBottom: bottom, paddingStart: Math.max(layout.gutter.compact, insets.left), paddingEnd: Math.max(layout.gutter.compact, insets.right) },
            ctaStyle,
          ]}
        >
          <View style={styles.footerColumn}>{cta}</View>
        </Animated.View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  skipLayer: { cursor: "auto" },
  // why overflow hidden: the bloom and the sky's blobs reach past the screen's edge, and on the web that widens the page (465 px at 390)
  fill: { flex: 1, overflow: "hidden" },
  column: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", paddingHorizontal: layout.gutter.compact },
  // why: 1 : 0.8 balances the block against the CTA's weight at the bottom (equal-looking gaps)
  spacerTop: { flex: 1 },
  spacerBottom: { flex: 0.8 },
  heroSlot: { width: POD, height: POD },
  // why alignSelf center + width 100% (not stretch): a stretched child capped by maxWidth sits at the
  // start edge in both Yoga and CSS, so wider windows (web, Duo inner) pushed the words off-centre
  copy: { marginTop: 36, gap: 10, alignItems: "center", alignSelf: "center", width: "100%", maxWidth: layout.onboardingColumn },
  hero: { position: "absolute", width: POD, height: POD },
  // why a full-width strip that centres an inner column: an absolute box with left/right 0 and a
  // maxWidth resolves to the start edge (CSS and Yoga alike), so the CTA sat left on wide windows
  footer: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 12, alignItems: "center" },
  footerColumn: { width: "100%", maxWidth: layout.onboardingColumn },
  // a wide web window: under the tagline, the width a hero CTA reads at
  ctaUnder: { marginTop: 40, width: "100%", maxWidth: 360, alignSelf: "center" },
});
