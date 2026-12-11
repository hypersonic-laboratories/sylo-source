/**
 * The backing peeling away: as the sticker rises, its top-right corner is still under the backing paper's folded flap; at 250 ms the flap
 * curls off toward the corner (300 ms) and the face is all there. A triangle at the corner, clipped to the die-cut outline, shaded across
 * the fold by a gradient; it shrinks into the corner, turns a little and fades. Driven by one value, `p` (0 covered → 1 gone), on the UI
 * thread. Not drawn under Reduce Motion (the card crossfades in, already peeled).
 *
 * A filmed sticker (`image`) is the creature's own die-cut, not the drawn shape: its flap is cut to the image's outline instead
 * (./ImageFlap), from a fold the same for every image (FILMED), so it never shows as a scrap of paper on the air beside the ears. An image
 * whose top-right lies inside the fold simply has no flap to peel.
 */
import type { StickerShape } from "@sylo/protocol/client/stickers";
import { useId } from "react";
import { StyleSheet } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import Svg, { ClipPath, Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { shapePath } from "../art/shapes";
import { ImageFlap } from "./ImageFlap";

/** The art's box (units): every shape sits inside it, about 6 in from the edge (../art/shapes). */
const BOX = 120;

/**
 * The flap on each of the art's shapes (../art/shapes, in the 120-unit box): `corner` is the shape's own top-right extreme (its farthest
 * point toward the box's corner, where the flap curls into), `leg` how far the fold line reaches from the box's corner along each edge. The
 * fold line is x − y = 120 − leg, so the flap shows `corner.x − corner.y − (120 − leg)` units deep: about a fifth of the sticker, less on
 * the page, whose own folded corner already lies there.
 */
const FLAP: Record<StickerShape, { readonly corner: readonly [number, number]; readonly leg: number }> = {
  circle: { corner: [96.8, 23.2], leg: 73 },
  "rounded-square": { corner: [103.6, 16.4], leg: 54 },
  "speech-bubble": { corner: [103.6, 16.4], leg: 54 },
  "dog-eared-page": { corner: [94, 20], leg: 51 },
  "ticket-stub": { corner: [109.7, 20.3], leg: 49 },
  "scalloped-badge": { corner: [96, 24], leg: 68 },
  star: { corner: [111.4, 47.3], leg: 78 },
};

/**
 * A filmed sticker's flap: the creatures' silhouettes reach toward the top-right corner by different amounts (an ear tip, a prop), so one
 * fold for all. Measured over the 210 images: their top-right extremes sit at x − y ≈ 76 (median; 50 to 102), around (86, 9). A leg of 66
 * puts the fold at x − y = 54, about a fifth of a typical sticker deep; it curls into that median extreme.
 */
const FILMED = { corner: [86, 9] as const, leg: 66 };

export function Peel({ shape, size, p, image = null }: { shape: StickerShape; size: number; p: SharedValue<number>; image?: number | null }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const { corner: at, leg } = image === null ? FLAP[shape] : FILMED;
  const style = useAnimatedStyle(() => {
    const t = p.get();
    // curls into the corner: shrinking, turning back, and gone in the last third
    return {
      opacity: t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4),
      transform: [{ scale: 1 - 0.85 * t }, { rotate: `${-18 * t}deg` }],
    };
  });
  // the shape's top-right extreme, as a share of the view: the flap curls into it
  const corner = `${(at[0] / BOX) * 100}% ${(at[1] / BOX) * 100}%`;
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { transformOrigin: corner }, style]}>
      {image !== null ? <ImageFlap source={image} size={size} leg={leg} /> : <ShapeFlap id={id} shape={shape} size={size} leg={leg} />}
    </Animated.View>
  );
}

/** The drawn sticker's flap: the triangle and its fold line, clipped to the die-cut shape. */
function ShapeFlap({ id, shape, size, leg }: { id: string; shape: StickerShape; size: number; leg: number }) {
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
      <Defs>
        <ClipPath id={`peel${id}`}>
          <Path d={shapePath(shape).d} />
        </ClipPath>
        {/* the backing's paper: lit at the corner, shaded toward the fold */}
        <LinearGradient id={`fold${id}`} x1="1" y1="0" x2="0.5" y2="0.5">
          <Stop offset={0} stopColor="#FFFFFF" />
          <Stop offset={0.7} stopColor="#ECE8E1" />
          <Stop offset={1} stopColor="#CFC9BF" />
        </LinearGradient>
      </Defs>
      <Path d={`M${BOX - leg},0 H${BOX} V${leg} Z`} fill={`url(#fold${id})`} clipPath={`url(#peel${id})`} />
      {/* the fold's own line, a hairline of shadow */}
      <Path d={`M${BOX - leg},0 L${BOX},${leg}`} stroke="#000000" strokeOpacity={0.12} strokeWidth={1} clipPath={`url(#peel${id})`} />
    </Svg>
  );
}
