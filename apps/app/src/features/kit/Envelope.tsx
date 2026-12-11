/**
 * Envelope: the sealed Kit, opened by peeling. A flat sticker peel, computed (craft
 * law 7), not faked with a 3D flip:
 *
 *   d = how far the tab has been pulled left (pt, 1:1 with the finger from the first move)
 *   fold = W − d/2          the crease, always halfway between the tab and the edge it left
 *   front  = the envelope clipped to x < fold
 *   back   = the reflected flap, x ∈ [W − d, fold], the tab now under your finger at W − d
 *
 * Both clips are transform-only (a translated window with the content counter-translated), so the
 * peel runs on the compositor; nothing re-lays-out per frame. Release decides by projection, with
 * the direction from the velocity's sign: a flick left faster than 800 pt/s
 * opens; a flick right that fast closes, wherever it is; otherwise it opens if the projected landing
 * (d + project(v)) passes 60% and the hand isn't moving back. The finger's velocity goes to
 * `release` (overshoot clamped). The Kit opens the moment the flap is off the card (d crosses 2W),
 * not when the spring's tail comes to rest. Pulling right rubber-bands. Crossing 60% arms it while
 * your finger is down (one `commit` haptic). Recognition: activeOffsetX ±10, failOffsetY ±10.
 * One way open: a tap, a click, Enter or Space on the focused button (the web), and VoiceOver's activate all run `open()`, the same slow peel the
 * release runs; the pan is the one way that is not a press, and a drag never also taps (the tap waits for the pan to fail).
 * VoiceOver: one button, "Peel to open". Reduce Motion: the gesture still tracks 1:1 (it's yours);
 * the release becomes a 150 ms settle and the teaching nudge is skipped.
 *
 * Composition: GestureDetector > View(W×H) > crease shadow · front(clip > face · flap shadow) ·
 *   back(clip > inside face · tab) · fold highlight
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { calmRelease, duration, ease, haptic, material, ms, project, radius as radii, rubberband, spring, springs, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import { WaxSeal } from "@/ui/WaxSeal";
import { opensEnvelope } from "./envelope-open";

/** Clay coral (the measured clay palette); the same family as the Kit's coral key. */
const CLAY_CORAL = material.clay.coral;
const TAB_W = 36;
const TAB_H = 104;
const COMMIT = 0.6;
const FLICK = 800;

export type EnvelopeProps = {
  width: number;
  height: number;
  family: string;
  reduced: boolean;
  onOpened: () => void;
  /** Dev: pull the tab like a person would. */
  autoplay?: boolean;
};

export function Envelope({ width: W, height: H, family, reduced, onOpened, autoplay }: EnvelopeProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const r = radii.panel;
  const d = useSharedValue(0);
  const grab = useSharedValue(0);
  const dragging = useSharedValue(false);
  const touched = useSharedValue(false);
  const openedSV = useSharedValue(false);
  const end = 2 * W + 24;

  const finish = () => {
    "worklet";
    if (openedSV.get()) return;
    openedSV.set(true);
    scheduleOnRN(onOpened);
  };
  // the Kit is open the moment the flap has left the card, not when the spring's tail rests
  useAnimatedReaction(
    () => d.get() >= 2 * W,
    (off, was) => {
      if (off && !was) finish();
    },
  );
  const release = (vx: number) => {
    "worklet";
    dragging.set(false);
    // velocity: the tab moves left as d grows, so d's velocity is −vx
    const proj = d.get() + project(-vx);
    const commit = vx < -FLICK ? true : vx > FLICK ? false : proj > COMMIT * W && vx <= 40;
    if (reduced) {
      d.set(withTiming(commit ? end : 0, calmRelease));
      return;
    }
    d.set(withSpring(commit ? end : 0, spring("release", { velocity: -vx, overshootClamping: true })));
  };

  // one open: the whole peel, from where the tab is now (a pan caught mid-flight is cancelled first, as the pan itself does)
  const open = () => {
    if (openedSV.get()) return;
    touched.set(true);
    cancelAnimation(d);
    d.set(withTiming(end, { duration: ms(duration.slow), easing: ease.out }));
  };

  const pan = usePanGesture({
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    maxPointers: 1,
    onActivate: () => {
      "worklet";
      // catch it mid-flight: the finger takes the presentation value
      cancelAnimation(d);
      grab.set(d.get());
      dragging.set(true);
      touched.set(true);
    },
    onUpdate: (e) => {
      "worklet";
      const raw = grab.get() - e.translationX;
      // resistance saturates past both ends (never a hard stop)
      d.set(raw < 0 ? -rubberband(-raw, W) : raw > 2 * W ? 2 * W + rubberband(raw - 2 * W, W) : raw);
    },
    onDeactivate: (e) => {
      "worklet";
      release(e.velocityX);
    },
  });

  // a press, not a drag: a tap or a click opens it (the pan comes first, so a drag never also taps)
  const tap = useTapGesture({
    maxDistance: 10,
    onActivate: () => {
      "worklet";
      scheduleOnRN(open);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);

  // arm at a distance, while the finger is still down: one haptic on crossing
  useAnimatedReaction(
    () => dragging.get() && d.get() / W > COMMIT,
    (armed, was) => {
      if (armed && was === false) scheduleOnRN(haptic, "commit");
    },
  );

  // teach once: the tab lifts a little, then settles back (skipped under Reduce Motion or once touched)
  useEffect(() => {
    if (reduced || autoplay) return;
    const t = setTimeout(() => {
      if (touched.get()) return;
      d.set(withSequence(withTiming(26, { duration: ms(duration.slow), easing: ease.out }), withDelay(ms(120), withSpring(0, springs.settle))));
    }, ms(1100));
    return () => clearTimeout(t);
  }, [reduced, autoplay, d, touched]);

  // dev: a person's peel: a slow first pull, a pause, then a flick
  useEffect(() => {
    if (!__DEV__ || !autoplay) return;
    const t1 = setTimeout(() => {
      dragging.set(true);
      d.set(withTiming(W * 0.42, { duration: ms(900), easing: ease.inOut }));
    }, ms(900));
    const t2 = setTimeout(() => release(-1100), ms(2000));
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplay]);

  // ── layers
  const frontWin = useAnimatedStyle(() => ({ transform: [{ translateX: -Math.max(0, d.get()) / 2 + Math.max(0, -d.get()) }] }));
  const frontFace = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(0, d.get()) / 2 }] }));
  const backWin = useAnimatedStyle(() => ({
    opacity: d.get() > 0.5 ? 1 : 0,
    transform: [{ translateX: -Math.max(0, d.get()) / 2 }],
  }));
  const backFace = useAnimatedStyle(() => ({ transform: [{ translateX: W - Math.max(0, d.get()) / 2 }] }));
  const backLight = useAnimatedStyle(() => ({ transform: [{ scaleX: Math.max(0.001, Math.max(0, d.get()) / (2 * W)) }] }));
  const flapShadow = useAnimatedStyle(() => {
    const k = Math.max(0, d.get());
    return { opacity: Math.min(1, k / 40), transform: [{ translateX: W - k - 22 }] };
  });
  const crease = useAnimatedStyle(() => {
    const k = Math.max(0, d.get());
    return { opacity: k > 1 && k < 2 * W ? Math.min(1, k / 30) : 0, transform: [{ translateX: W - k / 2 }] };
  });

  const paper = c.bg.surfaceRaised;
  const inside = theme.isDark ? c.bg.surfaceRaised : c.bg.sunken;
  const flapY = H * 0.42;

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ width: W, height: H }}
        accessible
        accessibilityRole="button"
        accessibilityLabel={t`Emergency Kit, sealed. Peel to open.`}
        accessibilityHint={t`Opens the envelope and shows your 24 words under fog.`}
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "activate") open();
        }}
        // the web ignores accessibilityActions: Enter and Space on the focused button open it, as on any button
        {...(Platform.OS === "web"
          ? ({
              tabIndex: 0,
              onKeyDown: (e: { key: string; preventDefault: () => void }) => {
                if (!opensEnvelope(e.key)) return;
                e.preventDefault();
                open();
              },
            } as object)
          : null)}
      >
        {/* shadow the lifted paper casts on the Kit, right of the crease */}
        <Animated.View pointerEvents="none" style={[styles.abs, { width: 22, height: H, left: 0, top: 0 }, crease]}>
          <LinearGradient colors={[material.overlay.shade, "rgba(0,0,0,0)"]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
        </Animated.View>

        {/* front: the envelope, clipped at the crease */}
        <Animated.View style={[styles.abs, styles.clipWin, { width: W, height: H }, frontWin]}>
          <Animated.View
            style={[
              styles.abs,
              {
                width: W,
                height: H,
                borderRadius: r,
                borderCurve: "continuous",
                backgroundColor: paper,
                boxShadow: `inset 0 0 0 1px ${c.border.subtle}`,
                overflow: "hidden",
              },
              frontFace,
            ]}
          >
            <Svg width={W} height={H} style={StyleSheet.absoluteFill}>
              {/* the flap: a soft V, a touch lighter, its edge drawn in the rim colour. Its diagonals
                  start on the straight top edge (x = r), so the continuous corners never show a notch */}
              <Path d={`M${r} 0 L${W / 2} ${flapY} L${W - r} 0 Z`} fill={c.border.subtle} />
              <Path d={`M${r} 0.5 L${W / 2} ${flapY} L${W - r} 0.5`} stroke={c.border.default} strokeWidth={1} fill="none" />
            </Svg>
            <View style={[styles.abs, { left: W / 2 - 34, top: flapY - 34 }]}>
              <WaxSeal size={68} />
            </View>
            <View style={[styles.abs, styles.label, { top: flapY + 52, width: W }]}>
              <Text variant="title.3" align="center">
                <Trans>Emergency Kit</Trans>
              </Text>
              <Text variant="subheadline" color="secondary" align="center">
                <Trans>24 words · made on this {family}</Trans>
              </Text>
            </View>
            <View style={[styles.abs, styles.peelHint, { width: W, bottom: 22 }]}>
              {/* ink acts: coral is the tab's clay, never this screen's action colour */}
              <SymbolView name={{ ios: "arrow.left", android: "arrow_back", web: "arrow_back" }} size={14} tintColor={c.text.secondary} weight="semibold" />
              <Text variant="subheadline.strong" color="secondary">
                <Trans>Peel to open</Trans>
              </Text>
            </View>
            <Tab side="front" x={W - TAB_W} y={(H - TAB_H) / 2} />
            {/* the flap’s own shadow on the envelope, left of the tab you’re holding */}
            <Animated.View pointerEvents="none" style={[styles.abs, { left: 0, top: 0, width: 22, height: H }, flapShadow]}>
              <LinearGradient colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.28)"]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
            </Animated.View>
          </Animated.View>
        </Animated.View>

        {/* back: the reflected flap, from the tab to the crease */}
        <Animated.View pointerEvents="none" style={[styles.abs, styles.clipWin, { width: W, height: H }, backWin]}>
          <Animated.View
            style={[
              styles.abs,
              {
                width: W,
                height: H,
                backgroundColor: inside,
                borderTopLeftRadius: r,
                borderBottomLeftRadius: r,
                borderCurve: "continuous",
                overflow: "hidden",
                boxShadow: "-6px 0 18px -6px rgba(0,0,0,0.35)",
              },
              backFace,
            ]}
          >
            {/* the paper’s inside: shade at the tip, light where it bends (scaled to the visible strip) */}
            <Animated.View style={[StyleSheet.absoluteFill, styles.backLight, backLight]}>
              <LinearGradient
                colors={
                  theme.isDark
                    ? ["rgba(0,0,0,0.18)", "rgba(255,255,255,0.06)", "rgba(255,255,255,0.20)"]
                    : ["rgba(0,0,0,0.08)", "rgba(255,255,255,0.2)", "rgba(255,255,255,0.95)"]
                }
                locations={[0, 0.6, 1]}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={StyleSheet.absoluteFill}
              />
            </Animated.View>
            <Tab side="back" x={0} y={(H - TAB_H) / 2} />
          </Animated.View>
          {/* the crease catches the light */}
          <View style={[styles.abs, { right: 0, top: 0, width: 10, height: H }]}>
            <LinearGradient
              colors={["rgba(255,255,255,0)", theme.isDark ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.9)"]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={StyleSheet.absoluteFill}
            />
          </View>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/** The coral pull tab: a clay strip flush with the edge, grip ridges, a chevron. */
function Tab({ side, x, y }: { side: "front" | "back"; x: number; y: number }) {
  const front = side === "front";
  return (
    <View
      style={[
        styles.abs,
        styles.tab,
        {
          left: x,
          top: y,
          width: TAB_W,
          height: TAB_H,
          borderTopLeftRadius: front ? TAB_W / 2 : 0,
          borderBottomLeftRadius: front ? TAB_W / 2 : 0,
          borderTopRightRadius: front ? 0 : TAB_W / 2,
          borderBottomRightRadius: front ? 0 : TAB_W / 2,
          // clay: lit top-left, a darker lower lip
          boxShadow: material.clay.coralLift,
        },
      ]}
    >
      <LinearGradient
        colors={CLAY_CORAL as unknown as [string, string, string]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.8, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.grip}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={styles.ridge} />
        ))}
      </View>
      {front ? (
        <SymbolView
          name={{ ios: "chevron.left", android: "chevron_left", web: "chevron_left" }}
          size={13}
          tintColor="rgba(255,255,255,0.95)"
          weight="bold"
          style={styles.chev}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  abs: { position: "absolute" },
  clipWin: { left: 0, top: 0, overflow: "hidden" },
  label: { left: 0, gap: 4, paddingHorizontal: 24 },
  peelHint: { left: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  tab: { overflow: "hidden", alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  grip: { gap: 4, flexDirection: "row", alignItems: "center" },
  ridge: { width: 2, height: 16, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.55)" },
  backLight: { transformOrigin: "left center" },
  chev: { position: "absolute", top: 12 },
});
