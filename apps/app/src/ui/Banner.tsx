/**
 * Banner: a short note that drops down from the top, under the status bar, for news that comes while the app is open (a task your Sylo
 * finished). It slides down in 260 ms, stays 4 s (8 s under a screen reader), and slides up in 200 ms. A tap opens what it is about; a swipe
 * up (a velocity, or 30 % of its height) dismisses it, leaving at the flick's speed; a swipe sideways does nothing. Held while a finger is on it (on the web, while focused). Announced politely and
 * never takes focus. Reduce Motion: a crossfade, 200 ms in and 150 out, with no travel; a swipe still follows the finger, and settles home in 150 ms.
 * The material is the sheets' (Glass).
 *
 * The gesture catches it wherever it is (sliding in included) and never jumps: the card's place is taken when the finger lands, and a touch that
 * never becomes a swipe lets it settle home. Released, it springs home or away with the hand's velocity, never past its rest.
 *
 *   <Banner label="Done" title="Compare phone plans" mark={<ThingMark state="done" />} onPress={open} onDone={() => setBanner(null)} />
 *
 * Assistive tech: the card is one button (label and title, "Dismiss" as an action); iOS hears it announced (the polite queue), Android and
 * the web through the live region; the web also closes it with Escape. The host (features/notify/BannerHost) owns when it shows.
 *
 * Composition: Animated.View(absolute, live region) > GestureDetector(pan) > Animated.View(card) > Glass > Pressable > mark · Text(label, title)
 */

import { t } from "@lingui/core/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useLanguageUpdates } from "@/i18n/updates";
import { calmRelease, ease, ms, snapPx, surfaceSpring } from "../design/motion";
import { useTheme } from "../design/theme";
import { radius, z } from "../design/tokens";
import { announce, useReducedMotion } from "../design/useReducedMotion";
import { bannerOffset, dismissesBanner } from "./banner-swipe";
import { Glass } from "./Glass";
import { Text } from "./Text";

export type BannerProps = {
  /** The small caps word over the title ("Done"). */
  label: string;
  /** One line. */
  title: string;
  /** The mark at the start (decorative: the words say it). */
  mark?: ReactNode;
  /** A tap: open what it is about. The banner goes after. */
  onPress: () => void;
  /** It has gone, however it left (timed out, tapped, swiped away, closed). */
  onDone: () => void;
  /** Dev only: how long it stays (ms), so a gallery can hold it for a look. Ignored in release. */
  life?: number;
};

/** The timings the design names (ms): slide in, stay, slide out, and under a screen reader the stay. */
export const BANNER_TIMING = { in: 260, life: 4000, lifeScreenReader: 8000, out: 200, calmIn: 200, calmOut: 150 } as const;

/** A press that moved further than this (pt) is a swipe, not a tap. */
const TAP_SLOP = 10;
/** The gap under the status bar (pt). */
const TOP_GAP = 6;

const WEB = Platform.OS === "web";

export function Banner({ label, title, mark, onPress, onDone, life }: BannerProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const height = useSharedValue(72);
  // slid up out of sight: its own height, the status bar and a margin; unmeasured it is further than any card is tall
  const hidden = useSharedValue(-(insets.top + 120));
  const y = useSharedValue(reduced ? 0 : -(insets.top + 120));
  const fade = useSharedValue(reduced ? 0 : 1);
  // where the card was when the finger landed (pt from its rest), and whether this touch became a swipe
  const start = useSharedValue(0);
  const swiped = useSharedValue(0);
  // 1 once it is on its way out: the gesture lets a card that is leaving go (a touch on it never stops it short of the edge)
  const going = useSharedValue(0);
  const [held, setHeld] = useState(false);
  const left = useRef(false);
  // where the finger (or pointer) went down: a press that travelled is a swipe, never a tap (a mouse released over the card is a click)
  const down = useRef<{ x: number; y: number } | null>(null);
  const doneRef = useRef(onDone);
  const pressRef = useRef(onPress);
  useEffect(() => {
    doneRef.current = onDone;
    pressRef.current = onPress;
  });

  const finish = () => {
    if (!left.current) {
      left.current = true;
      doneRef.current();
    }
  };
  /** Slide it away (or fade it, under Reduce Motion), then tell the host. */
  const leave = () => {
    if (left.current) return;
    going.set(1);
    cancelAnimation(y);
    if (reduced) fade.set(withTiming(0, { duration: ms(BANNER_TIMING.calmOut), easing: ease.out }, (done) => done && scheduleOnRN(finish)));
    else y.set(withTiming(hidden.get(), { duration: ms(BANNER_TIMING.out), easing: ease.out }, (done) => done && scheduleOnRN(finish)));
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // in
  useEffect(() => {
    if (reduced) fade.set(withTiming(1, { duration: ms(BANNER_TIMING.calmIn), easing: ease.out }));
    else y.set(withTiming(0, { duration: ms(BANNER_TIMING.in), easing: ease.out }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // stay: 4 s (8 s with a screen reader, which hears it announced politely), held while a finger is on it
  const spoken = useRef(false);
  const [reader, setReader] = useState<boolean | null>(null);
  useEffect(() => {
    // the web always answers yes (it cannot tell), which would keep every banner 8 s: there it is held while focused instead
    if (WEB) {
      setReader(false);
      return;
    }
    let cancelled = false;
    AccessibilityInfo.isScreenReaderEnabled()
      .catch(() => false)
      .then((on) => !cancelled && setReader(on));
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (reader && !spoken.current) {
      spoken.current = true;
      announce(`${label}. ${title}`, { shownIn: "live-region" });
    }
  }, [reader, label, title]);
  useEffect(() => {
    if (held || reader === null) return;
    const stay = __DEV__ && life ? life : reader ? BANNER_TIMING.lifeScreenReader : BANNER_TIMING.life;
    const timer = setTimeout(() => leaveRef.current(), stay);
    return () => clearTimeout(timer);
  }, [held, reader, life]);

  // Escape closes it on the web
  useEffect(() => {
    if (!WEB || typeof document === "undefined") return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && leaveRef.current();
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, []);

  /** Back to its rest after a swipe: on the hand's velocity, never past the rest (a calm 150 ms settle under Reduce Motion). */
  const home = (velocity: number) => {
    "worklet";
    y.set(reduced ? withTiming(0, calmRelease) : withSpring(0, surfaceSpring("release", { velocity })));
  };

  const pan = usePanGesture({
    // vertical only: a swipe sideways fails the pan and does nothing
    activeOffsetY: [-6, 6],
    failOffsetX: [-24, 24],
    maxPointers: 1,
    onBegin: () => {
      "worklet";
      if (going.get() === 1) return;
      // caught wherever it is (still sliding in, or springing home): its place now is where the finger takes it from, so nothing jumps
      cancelAnimation(y);
      start.set(y.get());
      swiped.set(0);
      scheduleOnRN(setHeld, true);
    },
    onActivate: () => {
      "worklet";
      if (going.get() === 0) swiped.set(1);
    },
    onUpdate: (e) => {
      "worklet";
      if (swiped.get() === 1) y.set(bannerOffset(start.get() + e.translationY));
    },
    onDeactivate: (e) => {
      "worklet";
      if (swiped.get() === 0) return;
      if (!dismissesBanner(start.get() + e.translationY, e.velocityY, height.get())) {
        home(e.velocityY);
        return;
      }
      going.set(1);
      // away at the flick's speed (under Reduce Motion it fades where it is)
      if (reduced) scheduleOnRN(leave);
      else y.set(withSpring(hidden.get(), surfaceSpring("release", { velocity: e.velocityY }), (done) => done && scheduleOnRN(finish)));
    },
    onFinalize: () => {
      "worklet";
      // a touch that never became a swipe (a tap, a press held still) stopped it where it was: it settles home (nothing thrown it, so `settle`),
      // never sitting part-hidden
      if (swiped.get() === 0 && going.get() === 0) y.set(reduced ? withTiming(0, calmRelease) : withSpring(0, surfaceSpring("settle")));
      swiped.set(0);
      scheduleOnRN(setHeld, false);
    },
  });

  // the card inside carries the shadow: snap the slide so its blur mask is minted once, not once per subpixel frame
  const wrap = useAnimatedStyle(() => ({ opacity: reduced ? fade.get() : 1, transform: [{ translateY: snapPx(y.get()) }] }));

  return (
    <Animated.View
      style={[styles.wrap, { top: insets.top + TOP_GAP }, wrap]}
      pointerEvents="box-none"
      accessibilityLiveRegion="polite"
      {...(WEB ? ({ role: "status", "aria-live": "polite" } as object) : null)}
    >
      <GestureDetector gesture={pan}>
        <View
          style={[styles.card, { boxShadow: theme.elevation.lift }]}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            height.set(h);
            hidden.set(-(h + insets.top + TOP_GAP + 16));
          }}
        >
          <Glass style={styles.glass}>
            <Pressable
              onPress={(e) => {
                const { pageX, pageY } = e.nativeEvent;
                if (down.current && Math.hypot(pageX - down.current.x, pageY - down.current.y) > TAP_SLOP) return;
                pressRef.current();
                leaveRef.current();
              }}
              onPressIn={(e) => {
                down.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
                setHeld(true);
              }}
              onPressOut={() => setHeld(false)}
              onFocus={() => setHeld(true)}
              onBlur={() => setHeld(false)}
              accessibilityRole="button"
              accessibilityLabel={t`${label}. ${title}`}
              accessibilityHint={t`Opens it`}
              accessibilityActions={[{ name: "dismiss", label: t`Dismiss` }]}
              onAccessibilityAction={(e) => e.nativeEvent.actionName === "dismiss" && leaveRef.current()}
              style={styles.press}
            >
              {mark ? (
                <View style={styles.mark} accessible={false} importantForAccessibility="no-hide-descendants">
                  {mark}
                </View>
              ) : null}
              <View style={styles.words}>
                <Text variant="eyebrow" color="secondary" numberOfLines={1}>
                  {label}
                </Text>
                <Text variant="subheadline.strong" numberOfLines={1}>
                  {title}
                </Text>
              </View>
            </Pressable>
          </Glass>
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", start: 12, end: 12, alignItems: "center", zIndex: z.toast },
  card: { width: "100%", maxWidth: 480, borderRadius: radius.card, borderCurve: "continuous" },
  glass: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  press: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 16, minHeight: 56 },
  mark: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, gap: 1 },
});
