/**
 * LogoMark: the logo (assets/brand/sylo-logo.svg; its paths are generated below by tools/make-logo.py) rebuilt in react-native-svg as three facets
 * plus the Y seam, so it can open ("pod opens", Arrival's 0-700 ms beat).
 *
 *   <LogoMark size={88} />                       // static
 *   <LogoMark size={88} open={1} />              // animates open over 700 ms on `sylo`
 *   <LogoMark size={88} open={progressSV} />     // driven by your own shared value (0..1)
 *
 * Opening: the top facet lifts ~4 pt, the lower facets part ~2 pt along the Y seam, and Sylo Light
 * spills from the seams (the seam stays a white-hot core; a signature-gradient glow grows behind
 * the gaps and softly over the facets). Reduce Motion: no travel, the light crossfades in.
 *
 * Composition: View(size) > layers (each a full-size Svg in an Animated.View):
 *   glow (behind) · left facet · right facet · top facet · seam (white -> light) · seam glow
 */
import { t } from "@lingui/core/macro";
import { useEffect, useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { ClipPath, Defs, G, LinearGradient, Path, RadialGradient, Stop } from "react-native-svg";
import { duration, ease, ms } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { syloLight } from "../design/tokens";
import { useReducedMotion } from "../design/useReducedMotion";
import { useLanguageUpdates } from "../i18n/updates";

export type LogoMarkProps = {
  /** Width in pt (height follows the 182:205 shield). */
  size?: number;
  /** 0 closed … 1 open. A number animates to it (700 ms `sylo`); a shared value drives it directly. */
  open?: number | SharedValue<number>;
  accessibilityLabel?: string;
  style?: ViewStyleProp;
};

// BEGIN GENERATED logo:logomark (tools/make-logo.py from assets/brand/sylo-logo.svg; do not edit)
const VB = "213 121 182 205";
const VB_W = 182;
const ASPECT = 205 / 182;
const SHIELD =
  "M318.4 127.38L375.8 144.35C385.998 147.363 392.997 156.727 393 167.36L393 234.812C393 264.72 375.383 291.821 348.051 303.963L317.8 317.4C309.014 321.302 298.986 321.302 290.2 317.4L259.949 303.963C232.617 291.821 215 264.72 215 234.812L215 167.32C214.999 156.707 221.97 147.354 232.14 144.32L288.79 127.42C298.448 124.537 308.735 124.524 318.4 127.38Z";
const SEAM =
  "M233.67 158.57C232.499 158.008 231.922 156.667 232.32 155.43L232.42 155.12C232.629 154.473 233.092 153.938 233.703 153.638C234.314 153.338 235.02 153.299 235.66 153.53L301.96 177.49C303.278 177.967 304.722 177.967 306.04 177.49L372.34 153.53C372.98 153.299 373.686 153.338 374.297 153.638C374.908 153.938 375.371 154.473 375.58 155.12L375.68 155.44C376.079 156.674 375.508 158.014 374.34 158.58L314.64 187.45C313.01 188.241 311.935 189.851 311.83 191.66L306.47 284.13C306.396 285.367 305.37 286.332 304.13 286.33L303.88 286.33C302.633 286.332 301.604 285.355 301.54 284.11L296.66 191.69C296.562 189.866 295.477 188.24 293.83 187.45Z";
// The seam as a stroke skeleton (for the glow), run out past the shield on every side (the glow is clipped to the shield), so a gap anywhere along an
// opening seam, including below the stem and beyond the arms' tips, has light in it.
const SEAM_LINE = "M193.233 140.107L304 181.672L414.768 140.107M304 181.672L304 346";
// The three facets are the shield clipped to the regions the seam's arms and stem divide the plane into.
const TOP = "M193.233 101L414.768 101L414.768 140.107L304 181.672L193.233 140.107Z";
const LEFT = "M193.233 140.107L304 181.672L304 346L193.233 346Z";
const RIGHT = "M304 181.672L414.768 140.107L414.768 346L304 346Z";
// Below the seam's foot the shield never parts (a real crease ends), so that part is drawn whole, under the facets, at every point of the opening.
const BELOW = "M-1000 278.33H1000V1000H-1000Z";
// END GENERATED logo:logomark

const EVERYWHERE = "M-1000 -1000H1000V1000H-1000Z";

export function LogoMark({ size = 88, open, accessibilityLabel, style }: LogoMarkProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const uid = useId().replace(/:/g, "");
  const driver = typeof open === "object" ? open : null;
  const target = typeof open === "object" ? null : (open ?? 0);
  const internal = useSharedValue(target ?? 0);

  useEffect(() => {
    if (target === null) return;
    internal.set(withTiming(target, { duration: ms(duration.podOpen), easing: ease.sylo }));
  }, [target, internal]);

  const w = size;
  const h = size * ASPECT;
  const travel = reduced ? 0 : 1;
  const unit = VB_W / w; // viewBox units per pt (glow widths are authored in pt)

  // why: the worklets must capture the shared value itself (not via a helper) so Reanimated
  // subscribes to it; a value hidden in a nested closure only updates on re-render.
  const src = driver ?? internal;
  const topStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -4 * travel * src.get() }] }));
  const leftStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -2 * travel * src.get() }, { translateY: 0.6 * travel * src.get() }] }));
  const rightStyle = useAnimatedStyle(() => ({ transform: [{ translateX: 2 * travel * src.get() }, { translateY: 0.6 * travel * src.get() }] }));
  const lightStyle = useAnimatedStyle(() => ({ opacity: src.get() }));
  // why: the facets meet along clip edges, and where the seam's arms stop short of the rim two antialiased edges would show a hairline; a whole
  // shield underneath hides it while closed and is gone within the first sixth of the opening.
  const wholeStyle = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - 6 * src.get()) }));

  const logo = syloLight.logo;
  const sig = theme.light.signature;
  const facetFill = `url(#f${uid})`;

  // why: the logo's body is one rounded shield, so a facet is the shield clipped to the region one side of the seam.
  const facet = (region: string, key: string) => (
    <Svg width={w} height={h} viewBox={VB}>
      <Defs>
        <ClipPath id={`k${key}${uid}`}>
          <Path d={region} />
        </ClipPath>
        <RadialGradient
          id={`f${uid}`}
          cx="304"
          cy="118"
          r="215"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(304 118) scale(.62 1) translate(-304 -118)"
        >
          {logo.colors.map((c, i) => (
            <Stop key={i} offset={logo.locations[i]} stopColor={c} />
          ))}
        </RadialGradient>
      </Defs>
      <G clipPath={`url(#k${key}${uid})`}>
        <Path d={SHIELD} fill={facetFill} />
      </G>
    </Svg>
  );

  const lightGradient = (id: string) => (
    <LinearGradient id={id} x1="221" y1="140" x2="387" y2="320" gradientUnits="userSpaceOnUse">
      {sig.colors.map((c, i) => (
        <Stop key={i} offset={sig.locations[i]} stopColor={c} />
      ))}
    </LinearGradient>
  );

  return (
    <View style={[{ width: w, height: h }, style]} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel ?? t`Sylo`}>
      {/* light behind the gaps */}
      <Animated.View style={[StyleSheet.absoluteFill, lightStyle]} pointerEvents="none">
        <Svg width={w} height={h} viewBox={VB}>
          <Defs>
            {lightGradient(`g${uid}`)}
            <ClipPath id={`c${uid}`}>
              <Path d={SHIELD} />
            </ClipPath>
          </Defs>
          {/* why: clipped to the shield so the light reads as coming from inside the pod */}
          <G clipPath={`url(#c${uid})`}>
            {[16, 9, 5].map((pt, i) => (
              <Path key={pt} d={SEAM_LINE} stroke={`url(#g${uid})`} strokeWidth={pt * unit} strokeLinejoin="round" fill="none" opacity={[0.35, 0.6, 1][i]} />
            ))}
          </G>
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, wholeStyle]}>{facet(EVERYWHERE, "a")}</Animated.View>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {facet(BELOW, "b")}
      </View>
      <Animated.View style={[StyleSheet.absoluteFill, leftStyle]}>{facet(LEFT, "l")}</Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, rightStyle]}>{facet(RIGHT, "r")}</Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, topStyle]}>{facet(TOP, "t")}</Animated.View>
      {/* the seam: white at rest */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Svg width={w} height={h} viewBox={VB}>
          <Path d={SEAM} fill="#FFFFFF" />
        </Svg>
      </View>
      {/* … turning to Sylo Light as it opens, with a soft spill over the facets */}
      <Animated.View style={[StyleSheet.absoluteFill, lightStyle]} pointerEvents="none">
        <Svg width={w} height={h} viewBox={VB}>
          <Defs>{lightGradient(`s${uid}`)}</Defs>
          {/* why: the seam stays a white-hot core; the colour lives in the light behind the gaps */}
          <Path d={SEAM} fill={`url(#s${uid})`} opacity={0.35} />
        </Svg>
      </Animated.View>
    </View>
  );
}
