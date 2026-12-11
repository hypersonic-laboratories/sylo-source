/**
 * WaxSeal: a coral clay seal with the logo pressed into it (the clay palette: coral clay
 * #EC997F, peach #EBAF9B). Drawn in react-native-svg so it is crisp at any size and identical on web.
 * The rim wobbles like poured wax; the wobble is seeded, so every seal is the same seal.
 *
 *   <WaxSeal size={56} />
 *
 * Decorative (hidden from VoiceOver): the card it sits on says what it means.
 * Composition: Svg > drop shade · wax body (radial) · rim highlight · pressed ring · debossed shield.
 */
import { useId } from "react";
import { View } from "react-native";
import Svg, { Circle, Defs, Ellipse, G, Path, RadialGradient, Stop } from "react-native-svg";

import type { ViewStyleProp } from "../design/styles";

export type WaxSealProps = { size?: number; style?: ViewStyleProp };

// Clay coral, lit from the top-left (top-left key light, internal AO).
const WAX = { hi: "#F7C2AD", mid: "#EC997F", low: "#D9765C", deep: "#B85A42" };

/** Poured-wax rim: a circle with three low incommensurate wobbles. */
function rimPath(cx: number, cy: number, r: number) {
  const n = 96;
  let d = "";
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    const k = 1 + 0.03 * Math.sin(7 * t + 0.4) + 0.022 * Math.sin(11 * t + 1.7) + 0.018 * Math.sin(3 * t + 2.1);
    const x = cx + Math.cos(t) * r * k;
    const y = cy + Math.sin(t) * r * k;
    d += `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
}

const RIM = rimPath(50, 50, 44);
// BEGIN GENERATED logo:waxseal (tools/make-logo.py from assets/brand/sylo-logo.svg; do not edit)
const SHIELD =
  "M318.4 127.38L375.8 144.35C385.998 147.363 392.997 156.727 393 167.36L393 234.812C393 264.72 375.383 291.821 348.051 303.963L317.8 317.4C309.014 321.302 298.986 321.302 290.2 317.4L259.949 303.963C232.617 291.821 215 264.72 215 234.812L215 167.32C214.999 156.707 221.97 147.354 232.14 144.32L288.79 127.42C298.448 124.537 308.735 124.524 318.4 127.38Z";
const SEAM =
  "M233.67 158.57C232.499 158.008 231.922 156.667 232.32 155.43L232.42 155.12C232.629 154.473 233.092 153.938 233.703 153.638C234.314 153.338 235.02 153.299 235.66 153.53L301.96 177.49C303.278 177.967 304.722 177.967 306.04 177.49L372.34 153.53C372.98 153.299 373.686 153.338 374.297 153.638C374.908 153.938 375.371 154.473 375.58 155.12L375.68 155.44C376.079 156.674 375.508 158.014 374.34 158.58L314.64 187.45C313.01 188.241 311.935 189.851 311.83 191.66L306.47 284.13C306.396 285.367 305.37 286.332 304.13 286.33L303.88 286.33C302.633 286.332 301.604 285.355 301.54 284.11L296.66 191.69C296.562 189.866 295.477 188.24 293.83 187.45Z";
// viewBox 213 121 182 205 -> scale so the shield is 34 tall, centred on (50, 51)
const S = 34 / 205;
const SHIELD_T = `translate(${50 - (182 * S) / 2} ${51 - 34 / 2}) scale(${S}) translate(-213 -121)`;
// END GENERATED logo:waxseal

export function WaxSeal({ size = 56, style }: WaxSealProps) {
  const uid = useId().replace(/:/g, "");
  return (
    <View style={[{ width: size, height: size }, style]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <RadialGradient id={`w${uid}`} cx="38" cy="32" r="62" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={WAX.hi} />
            <Stop offset="0.45" stopColor={WAX.mid} />
            <Stop offset="1" stopColor={WAX.low} />
          </RadialGradient>
          <RadialGradient id={`s${uid}`} cx="50" cy="56" r="48" gradientUnits="userSpaceOnUse">
            <Stop offset="0.7" stopColor="#5A2414" stopOpacity="0.28" />
            <Stop offset="1" stopColor="#5A2414" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`h${uid}`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.55" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        {/* contact shade (soft AO under the wax, no cast shadow) */}
        <Circle cx="50" cy="54" r="48" fill={`url(#s${uid})`} />
        <Path d={RIM} fill={`url(#w${uid})`} />
        {/* the pressed ring: a dark groove with a lit lower lip */}
        <Circle cx="50" cy="50" r="33" fill="none" stroke={WAX.deep} strokeOpacity={0.35} strokeWidth={2.2} />
        <Circle cx="50.6" cy="50.9" r="33" fill="none" stroke="#FFFFFF" strokeOpacity={0.28} strokeWidth={1} />
        {/* debossed shield: light catches the lower-right lip, the face sits in shade */}
        <G transform={`translate(0.7 0.9)`}>
          <Path d={SHIELD} transform={SHIELD_T} fill="#FFFFFF" fillOpacity={0.32} />
        </G>
        <Path d={SHIELD} transform={SHIELD_T} fill={WAX.low} />
        <Path d={SEAM} transform={SHIELD_T} fill={WAX.hi} fillOpacity={0.85} />
        {/* specular */}
        <Ellipse cx="34" cy="26" rx="20" ry="11" fill={`url(#h${uid})`} />
      </Svg>
    </View>
  );
}
