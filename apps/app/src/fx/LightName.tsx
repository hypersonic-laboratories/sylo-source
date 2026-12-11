/**
 * LightName: a name revealed in Sylo Light bands (2.4's one gradient-text exception:
 * "the name you give your Sylo on the naming step"). One implementation for iOS, Android and web.
 *
 *   const p = useSharedValue(0);  p.set(withTiming(1, { duration: 500, easing: ease.sylo }));
 *   <LightName text="Sylo" variant="display" progress={p} onReady={…} />
 *
 * How: there is no MaskedView in this binary, and a snapshot (makeImageFromView) stalls the main
 * thread for ~0.5 s in the middle of the moment (measured: the reveal was eaten by the stall). So
 * the gradient is built the ShimmerText way: the line is cut into 4 pt vertical slices, each a
 * clipped copy of the real Text in one colour. Per slice, on the UI thread, one number decides:
 *   · the front: slices behind it are lit, ahead of it still ink (a 30 pt feather between);
 *   · the bands: colour comes from a mirrored Sylo Light gradient that starts compressed and
 *     flows rightward, widening until it rests as one span across the name;
 *   · the glint: slices just behind the front are mixed toward white (one highlight riding it).
 * 4 pt at @3x is 12 px; between neighbouring oklab-sampled slices the step is below a JND, so the
 * rest state reads as a smooth gradient. At rest nothing moves.
 *
 * Reduce Motion: no front, no flow, no glint; the light crossfades over the ink with `progress`.
 * The container carries the label; slices are hidden from assistive tech.
 *
 * Composition: View(a11y) > View(padded box, measured) > Text(ink) + Slice×n(clip) > Animated.Text(lit)
 */
import { useEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { Easing, interpolateColor, type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import { curves } from "../design/motion";

import { useTheme } from "../design/theme";
import { syloLight } from "../design/tokens";
import { typeScale } from "../design/typography";
import { resolveTextColor } from "../ui/Text";
import type { LightNameProps } from "./LightName.types";

/** Room for overhangs (J, f, emoji) outside the Text's own box. */
const PAD = 10;
/** Slice width (pt). */
const SLICE = 4;
/** The front's feather (pt): wide enough to read as light arriving, not a hard wipe. */
const FEATHER = 30;
/** Share of the timeline the front takes to cross; the bands settle over the whole of it. */
const FRONT_SHARE = 0.7;
const frontEase = Easing.bezierFn(...curves.swap);
const bandEase = Easing.bezierFn(...curves.sylo);

export function LightName({
  text,
  variant = "display",
  fontSize,
  color = "primary",
  progress,
  reduced = false,
  onReady,
  accessibilityLabel,
  style,
}: LightNameProps) {
  const theme = useTheme();
  const { maxFontSizeMultiplier, ...token } = typeScale[variant];
  const size = fontSize ?? token.fontSize;
  const k = size / token.fontSize;
  const textStyle = {
    ...token,
    fontSize: size,
    lineHeight: Math.round(token.lineHeight * k),
    letterSpacing: token.letterSpacing != null ? token.letterSpacing * k : undefined,
  };
  const ink = resolveTextColor(theme, color);
  // why: in dark the signature stops glow (lilac on black is luminous); on white the pale lilac
  // midpoint would vanish, so light uses the deep display stops (blue → violet → coral)
  const stops = theme.isDark ? theme.light.signature : syloLight.deepCta.display;
  const colors = stops.colors as string[];
  const locations = stops.locations as number[];

  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const onBox = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox((b) => (b && Math.abs(b.w - width) < 0.5 && Math.abs(b.h - height) < 0.5 ? b : { w: width, h: height }));
  };

  // ready once the slices for this text are mounted (the effect runs after they commit)
  const readyRef = useRef(onReady);
  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);
  useEffect(() => {
    if (box && box.w > 0) readyRef.current?.();
  }, [box, text, size]);

  const inkStyle = useAnimatedStyle(() => {
    const p = progress.get();
    // the ink is fully covered once lit; dropping it at rest removes the faint double edge
    return { opacity: reduced ? 1 - Math.min(1, Math.max(0, p)) : p >= 1 ? 0 : 1 };
  });

  const n = box ? Math.ceil(box.w / SLICE) : 0;
  return (
    <View accessible accessibilityRole="text" accessibilityLabel={accessibilityLabel ?? text} style={style}>
      <View onLayout={onBox} style={styles.box} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Animated.Text maxFontSizeMultiplier={maxFontSizeMultiplier} numberOfLines={1} style={[textStyle, { color: ink }, inkStyle]}>
          {text}
        </Animated.Text>
        {box
          ? Array.from({ length: n }, (_, i) => (
              <Slice
                key={i}
                index={i}
                width={box.w}
                height={box.h}
                text={text}
                textStyle={textStyle}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
                progress={progress}
                reduced={reduced}
                colors={colors}
                locations={locations}
              />
            ))
          : null}
      </View>
    </View>
  );
}

type SliceProps = {
  index: number;
  width: number;
  height: number;
  text: string;
  textStyle: object;
  maxFontSizeMultiplier?: number;
  progress: SharedValue<number>;
  reduced: boolean;
  colors: string[];
  locations: number[];
};

function Slice({ index, width: W, height, text, textStyle, maxFontSizeMultiplier, progress, reduced, colors, locations }: SliceProps) {
  const x = index * SLICE + SLICE / 2; // the slice’s centre
  const lit = useAnimatedStyle(() => {
    const p = Math.min(1, Math.max(0, progress.get()));
    if (reduced) {
      return { opacity: p, color: interpolateColor(x / W, locations, colors) };
    }
    // one number drives the event: front, bands and glint are readings of p.
    // The front crosses in the first 70% on `swap` (a gentle in-out: `inOut` crossed a 4-letter
    // name in ~150 ms and read as a cut); the bands keep flowing to the end on `sylo` (the brand's
    // long tail) and settle last.
    const pf = frontEase(Math.min(1, p / FRONT_SHARE));
    const pb = bandEase(p);
    const front = -FEATHER + (W + FEATHER * 2) * pf;
    const a = Math.min(1, Math.max(0, (front - x) / FEATHER));
    // bands: start 1.2 names to the left with a period of 40% of the name, flow right and widen
    // into one span at rest, so colour visibly travels through the letters before it settles
    const start = -(1 - pb) * W * 1.2;
    const period = W * (0.4 + 0.6 * pb);
    const u = (x - start) / period;
    const cycle = u - 2 * Math.floor(u / 2); // mirror tiling: 0..2
    const t = cycle <= 1 ? cycle : 2 - cycle;
    const band = interpolateColor(t, locations, colors);
    // glint: a soft white highlight just behind the front (peak at 0.6 feather behind it)
    const d = (x - (front - FEATHER * 0.6)) / (FEATHER * 0.55);
    const g = 0.7 * Math.exp(-d * d) * (1 - pf * pf);
    return { opacity: a, color: g > 0.01 ? interpolateColor(g, [0, 1], [band, "#FFFFFF"]) : band };
  });
  return (
    <View pointerEvents="none" style={[styles.slice, { left: index * SLICE, width: SLICE, height }]}>
      {/* why a wrapper: on the web a Text is `max-width: 100%` of its parent, and the parent is this 4 pt
          slice, so a Text laid straight into it was cut to 4 pt wide, every slice showing the same sliver
          of the first letter (one stray arc, no name). The wrapper is the name's full width. */}
      <View style={[styles.sliceText, { left: PAD - index * SLICE, width: W - PAD * 2 + 1 /* why: a rounding pt short would ellipsize */ }]}>
        <Animated.Text maxFontSizeMultiplier={maxFontSizeMultiplier} numberOfLines={1} style={[textStyle, lit]}>
          {text}
        </Animated.Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { paddingHorizontal: PAD },
  slice: { position: "absolute", top: 0, overflow: "hidden" },
  sliceText: { position: "absolute", top: 0 },
});
