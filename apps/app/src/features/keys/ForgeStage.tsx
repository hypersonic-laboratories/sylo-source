/**
 * ForgeStage: the key forge's stage. The shield (the logo: literally the pod), a Sylo Light ring
 * that fills while you hold, a violet glow, and three clay keys that orbit, tighten, and fuse.
 *
 * One number per event: every reading here is derived from a few shared values the
 * screen drives —
 *   fly[i]   0 -> 1  key i lifts off its explainer row and joins the orbit (glide, staggered)
 *   tight    0 -> 1  the hold (or tap): orbit radius rest -> kissing the ring, glow 0 -> .6, ring fills
 *   fuse     0 -> 1  keys spiral into the shield (radius -> 0, scale -> .5, fade at the end)
 *   shieldIn 0 -> 1  explainer hedgehog hands over to the shield (crossfade + 8 pt)
 *   flare    0 -> 1  the fuse flash: a ring of light expands from the shield and fades
 * Orbit angle advances on the UI thread; angular speed rises as the orbit tightens (ω ∝ 1/r², like a
 * skater pulling in their arms), so tightening *feels* like gathering, not just shrinking.
 *
 * Positions are computed, not measured, except the explainer row slots (measured once, in window
 * coordinates, so the keys can take off from exactly where you read about them).
 * Reduce Motion: no orbit, no travel; keys and shield crossfade, the ring and glow still fill.
 *
 * Composition: View(stage) > glow · ring(Svg) · flare · LogoMark · hedgehog clay · keys×3 (absolute)
 */
import { Image } from "expo-image";
import { type ComponentRef, type ReactNode, type Ref, useEffect, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedProps, useAnimatedStyle, useFrameCallback, useSharedValue } from "react-native-reanimated";
import Svg, { Circle, Defs, LinearGradient, Stop } from "react-native-svg";

import { material, useAmbientMotion, useTheme, type ViewStyleProp } from "@/design";
import { LogoMark } from "@/fx/LogoMark";

import { KEY_ART, KEY_ASPECT, KEY_ORDER } from "./keyArt";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const TAU = Math.PI * 2;

/** Geometry (pt). */
export const STAGE = {
  shield: 84, // LogoMark width; height 84 × 205/182 ≈ 95
  ring: 66, // progress ring radius
  ringStroke: 3,
  keyH: 50,
  /** The designed 120 pt orbit; compact stages shrink it so the keys never leave the stage. */
  orbitMax: 120,
  /** Tight orbit: the keys' inner edge kisses the ring. */
  orbitTight: 84,
  /** Slow at rest: one turn per 14 s (calm, far from the 0.2 Hz vestibular band at any radius). */
  period: 14,
} as const;

export type ForgeValues = {
  fly: [SharedValue<number>, SharedValue<number>, SharedValue<number>];
  tight: SharedValue<number>;
  fuse: SharedValue<number>;
  shieldIn: SharedValue<number>;
  flare: SharedValue<number>;
  /** LogoMark seams: 0 closed … 1 open (light spills as the keys enter). */
  open: SharedValue<number>;
  /** Shield pop on fuse: 0 rest, 1 = +8% (driven on `pop`). */
  bump: SharedValue<number>;
  /** Explainer row-slot centres relative to the stage centre, [x0,y0,x1,y1,x2,y2]; slot key height. */
  slots: SharedValue<number[]>;
  slotH: SharedValue<number>;
};

export function useForgeValues(init: { fly: number; tight: number; fuse: number; shieldIn: number }): ForgeValues {
  const f0 = useSharedValue(init.fly);
  const f1 = useSharedValue(init.fly);
  const f2 = useSharedValue(init.fly);
  return {
    fly: [f0, f1, f2],
    tight: useSharedValue(init.tight),
    fuse: useSharedValue(init.fuse),
    shieldIn: useSharedValue(init.shieldIn),
    flare: useSharedValue(0),
    open: useSharedValue(0),
    bump: useSharedValue(0),
    slots: useSharedValue([0, 0, 0, 0, 0, 0]),
    slotH: useSharedValue(36),
  };
}

export type ForgeStageProps = {
  v: ForgeValues;
  /** Orbit is allowed to turn (forge phase, before done). The ambient gate still applies. */
  orbiting: boolean;
  reduced: boolean;
  /** The explainer art (hedgehog holding the shield), shown until shieldIn. */
  hero: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
  style?: ViewStyleProp;
  stageRef?: Ref<ComponentRef<typeof View>>;
};

export function ForgeStage({ v, orbiting, reduced, hero, onLayout, style, stageRef }: ForgeStageProps) {
  const theme = useTheme();
  const [box, setBox] = useState({ w: 0, h: 0 });
  const rest = useSharedValue<number>(STAGE.orbitMax);
  useEffect(() => {
    if (!box.h) return;
    // why: keep the whole key inside the stage (half its height + a little air)
    rest.set(Math.max(STAGE.orbitTight + 12, Math.min(STAGE.orbitMax, box.h / 2 - STAGE.keyH / 2 - 4, box.w / 2 - 30)));
  }, [box, rest]);

  // ── orbit clock (UI thread)
  const angle = useSharedValue(-Math.PI / 2);
  const turn = useAmbientMotion(orbiting) && !reduced;
  const clock = useFrameCallback((info) => {
    "worklet";
    const dt = Math.min(info.timeSincePreviousFrame ?? 16, 50) / 1000;
    const t = v.tight.get();
    const eased = 1 - (1 - t) * (1 - t);
    const r0 = rest.get();
    const r = (r0 + (STAGE.orbitTight - r0) * eased) * (1 - v.fuse.get());
    // why: ω ∝ 1/r² (angular momentum), capped at 4× so the fuse spirals instead of blurring
    const w = (TAU / STAGE.period) * Math.min((r0 / Math.max(r, 30)) ** 2, 4);
    angle.set(angle.get() + w * dt);
  }, false);
  useEffect(() => {
    clock.setActive(turn);
  }, [clock, turn]);

  const cx = box.w / 2;
  const cy = box.h / 2;

  // ── glow (a pre-shadowed layer; only its opacity animates: never animate boxShadow)
  const glowStyle = useAnimatedStyle(() => {
    const t = v.tight.get();
    const eased = 1 - (1 - t) * (1 - t);
    const f = v.fuse.get();
    // rest .6 at full hold, settles to .35 once fused, +flash during the flare
    const flash = v.flare.get() > 0 && v.flare.get() < 1 ? 0.4 * (1 - v.flare.get()) : 0;
    return { opacity: Math.min(1, 0.6 * eased * (1 - 0.42 * f) + flash) * v.shieldIn.get() };
  });

  // ── progress ring
  const C = TAU * STAGE.ring;
  const ringProps = useAnimatedProps(() => ({ strokeDashoffset: C * (1 - v.tight.get()) }));
  // the ring stays closed after the fuse: the pod is now ringed by your keys (static light)
  const ringStyle = useAnimatedStyle(() => ({ opacity: v.shieldIn.get() }));

  // ── flare
  const flareStyle = useAnimatedStyle(() => {
    const k = v.flare.get();
    return { opacity: k > 0 && k < 1 ? 0.75 * (1 - k) : 0, transform: [{ scale: reduced ? 1 : 1 + 0.55 * k }] };
  });

  // ── shield and hero
  const shieldStyle = useAnimatedStyle(() => {
    const s = v.shieldIn.get();
    return { opacity: s, transform: [{ scale: reduced ? 1 : (0.92 + 0.08 * s) * (1 + 0.08 * v.bump.get()) }] };
  });
  const heroStyle = useAnimatedStyle(() => {
    const s = v.shieldIn.get();
    // the hedgehog steps back as it hands over the shield (8 pt down, a touch smaller), never a cut
    return { opacity: 1 - Math.min(1, s * 1.6), transform: [{ translateY: reduced ? 0 : 8 * s }, { scale: reduced ? 1 : 1 - 0.06 * s }] };
  });

  const ringSize = (STAGE.ring + STAGE.ringStroke) * 2 + 4;
  const ring = theme.light.ring;

  return (
    <View
      ref={stageRef}
      style={[styles.stage, style]}
      onLayout={(e) => {
        setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
        onLayout?.(e);
      }}
      pointerEvents="none"
      // decorative: the rows, the status line and the receipt carry the meaning
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {box.w > 0 ? (
        <>
          <Animated.View
            style={[
              styles.abs,
              styles.round,
              {
                width: 150,
                height: 150,
                left: cx - 75,
                top: cy - 75,
                boxShadow: `0 0 64px 18px ${theme.light.glow.picked}`,
                backgroundColor: material.violetWash[theme.isDark ? 1 : 0],
              },
              glowStyle,
            ]}
          />
          <Animated.View style={[styles.abs, { left: cx - ringSize / 2, top: cy - ringSize / 2 }, ringStyle]}>
            <Svg width={ringSize} height={ringSize} style={{ transform: [{ rotate: "-90deg" }] }}>
              <Defs>
                <LinearGradient id="forgeRing" x1="0" y1="0" x2="1" y2="1">
                  {ring.colors.map((c, i) => (
                    <Stop key={i} offset={ring.locations[i]} stopColor={c} />
                  ))}
                </LinearGradient>
              </Defs>
              <Circle cx={ringSize / 2} cy={ringSize / 2} r={STAGE.ring} stroke={theme.colors.border.subtle} strokeWidth={STAGE.ringStroke} fill="none" />
              <AnimatedCircle
                cx={ringSize / 2}
                cy={ringSize / 2}
                r={STAGE.ring}
                stroke="url(#forgeRing)"
                strokeWidth={STAGE.ringStroke}
                strokeLinecap="round"
                strokeDasharray={`${C} ${C}`}
                fill="none"
                animatedProps={ringProps}
              />
            </Svg>
          </Animated.View>
          <Animated.View
            style={[
              styles.abs,
              styles.round,
              {
                width: STAGE.ring * 2 + 8,
                height: STAGE.ring * 2 + 8,
                left: cx - STAGE.ring - 4,
                top: cy - STAGE.ring - 4,
                borderWidth: 2,
                borderColor: material.violetRim[theme.isDark ? 1 : 0],
                boxShadow: `0 0 24px 4px ${theme.light.glow.picked}`,
              },
              flareStyle,
            ]}
          />
          <Animated.View style={[styles.abs, { left: cx - STAGE.shield / 2, top: cy - (STAGE.shield * 205) / 182 / 2 }, shieldStyle]}>
            <LogoMark size={STAGE.shield} open={v.open} accessibilityLabel="" />
          </Animated.View>
          <Animated.View style={[styles.abs, styles.heroWrap, { width: box.w, height: box.h }, heroStyle]}>{hero}</Animated.View>
          {KEY_ORDER.map((id, i) => (
            <OrbitKey key={id} i={i as 0 | 1 | 2} source={KEY_ART[id].source} v={v} angle={angle} rest={rest} cx={cx} cy={cy} reduced={reduced} />
          ))}
        </>
      ) : null}
    </View>
  );
}

function OrbitKey({
  i,
  source,
  v,
  angle,
  rest,
  cx,
  cy,
  reduced,
}: {
  i: 0 | 1 | 2;
  source: number;
  v: ForgeValues;
  angle: SharedValue<number>;
  rest: SharedValue<number>;
  cx: number;
  cy: number;
  reduced: boolean;
}) {
  const h = STAGE.keyH;
  const w = h * KEY_ASPECT;
  const fly = v.fly[i];
  const style = useAnimatedStyle(() => {
    const a = angle.get() + (i * TAU) / 3;
    const t = v.tight.get();
    const eased = 1 - (1 - t) * (1 - t);
    const f = v.fuse.get();
    const r0 = rest.get();
    const travel = reduced ? 0 : 1;
    // under Reduce Motion the keys hold their rest orbit and only fade into the shield
    const r = (r0 + (STAGE.orbitTight - r0) * eased * travel) * (1 - f * travel);
    const ox = Math.cos(a) * r;
    const oy = Math.sin(a) * r;
    const s = v.slots.get();
    const sx = s[i * 2];
    const sy = s[i * 2 + 1];
    const k = fly.get();
    // why: Reduce Motion takes the travel and keeps the meaning: jump at the midpoint,
    // fading out of the row and into the orbit
    const kk = reduced ? (k < 0.5 ? 0 : 1) : k;
    const x = sx + (ox - sx) * kk;
    const y = sy + (oy - sy) * kk;
    const slotScale = v.slotH.get() / h;
    const scale = (slotScale + (1 - slotScale) * kk) * (1 - 0.5 * f * travel);
    // a lazy sway as they orbit; upright-ish in the row
    const rot = -24 + (24 - 14 + 7 * Math.sin(a * 1.5)) * kk;
    // why: the keys stay solid until they are inside the ring, so you see them enter the shield
    const fade = f > 0.78 ? 1 - (f - 0.78) / 0.22 : 1;
    const rmFade = reduced ? (k < 0.5 ? 1 - k * 2 : (k - 0.5) * 2) : 1;
    // in its row, a key waits for the rows to be measured (a frame or two after the first): until then its slot reads as the stage's centre,
    // and it sat over the hedgehog before jumping down to its row
    const placed = kk > 0 || s[0] !== 0 || s[1] !== 0 || s[2] !== 0 || s[3] !== 0 || s[4] !== 0 || s[5] !== 0;
    return {
      opacity: placed ? fade * rmFade : 0,
      transform: [{ translateX: x }, { translateY: y }, { rotate: `${rot}deg` }, { scale }],
    };
  });
  return (
    <Animated.View style={[styles.abs, { width: w, height: h, left: cx - w / 2, top: cy - h / 2 }, style]}>
      <Image source={source} style={{ width: w, height: h }} contentFit="contain" transition={0} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  stage: { overflow: "visible" },
  abs: { position: "absolute" },
  round: { borderRadius: 999 },
  heroWrap: { left: 0, top: 0, alignItems: "center", justifyContent: "center" },
});
