import { useEffect } from "react";
import Animated, { useAnimatedProps, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { ClipPath, Defs, G, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { ease, ms, useReducedMotion } from "../../../design";
import { SWEEP } from "./model";

const WHITE = "#FFFFFF";
const AnimatedRect = Animated.createAnimatedComponent(Rect);

/**
 * The light that sweeps once across a foil or holo sticker as it appears: a soft white band, on the diagonal, clipped to the shape and
 * over the creature too (the light is on the sticker's surface). Reduce Motion: none. Without `shape` it isn't clipped: the filmed image
 * clips it to its own die-cut (./StickerImage).
 */
export function Sweep({ id, shape }: { id: string; shape?: string }) {
  const reduced = useReducedMotion();
  const x = useSharedValue<number>(SWEEP.from);
  useEffect(() => {
    if (reduced) return;
    x.set(withDelay(ms(SWEEP.delay), withTiming(SWEEP.to, { duration: ms(SWEEP.ms), easing: ease.out })));
  }, [reduced, x]);
  const props = useAnimatedProps(() => ({ x: x.get() }));
  if (reduced) return null;
  return (
    <>
      <Defs>
        {shape ? (
          <ClipPath id={`${id}clip`}>
            <Path d={shape} />
          </ClipPath>
        ) : null}
        <LinearGradient id={`${id}band`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={WHITE} stopOpacity={0} />
          <Stop offset="0.5" stopColor={WHITE} stopOpacity={0.6} />
          <Stop offset="1" stopColor={WHITE} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <G clipPath={shape ? `url(#${id}clip)` : undefined}>
        <G transform="rotate(24 60 60)">
          <AnimatedRect animatedProps={props} y={-40} width={SWEEP.width} height={200} fill={`url(#${id}band)`} />
        </G>
      </G>
    </>
  );
}
