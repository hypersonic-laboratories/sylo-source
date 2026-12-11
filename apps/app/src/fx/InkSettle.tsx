/**
 * InkSettle: a finished line settles from muted to ink, left to right, once (400 ms;
 * KyKu's unused InkSettle, finally used). It is the moment an indicator becomes a record.
 *
 *   <InkSettle text="Searching flights on tap.pt" play />
 *
 * The muted words stay underneath; an ink copy is uncovered by a clip whose front travels from the
 * start edge to the end while its contents counter-move (the words never move: a wipe, not a slide).
 * The front is soft: four 4 pt slices ahead of it show the ink at 80/60/40/20%, so the edge feathers
 * over 16 pt (no MaskedView in this binary; same slicing idea as ShimmerText). Pure transforms on the
 * UI thread. Reduce Motion: a 200 ms crossfade. `play={false}` renders settled ink.
 *
 * Composition: View > Text(muted, measured) · Clip(front) > Text(ink) · Slice×4 > Text(ink)
 */
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { ease, ms } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import type { TextColorRole } from "../design/tokens";
import type { TypeToken } from "../design/typography";
import { useReducedMotion } from "../design/useReducedMotion";
import { Text } from "../ui/Text";

export type InkSettleProps = {
  text: string;
  play: boolean;
  variant?: TypeToken;
  from?: TextColorRole;
  to?: TextColorRole;
  style?: ViewStyleProp;
};

const SLICE = 4;
const SLICES = 4;
const FEATHER = SLICE * SLICES;

export function InkSettle({ text, play, variant = "subheadline", from = "tertiary", to = "primary", style }: InkSettleProps) {
  const reduced = useReducedMotion();
  const [w, setW] = useState(0);
  const p = useSharedValue(0);
  useEffect(() => {
    if (!play || w === 0) return;
    // why: 400 ms on `out` — the ink lands quickly and its tail is soft, like it soaking into paper
    p.set(withTiming(1, { duration: ms(reduced ? 200 : 400), easing: ease.out }));
  }, [play, w, reduced, p]);

  if (!play) {
    return (
      <View style={style}>
        <Text variant={variant} color={to} numberOfLines={1}>
          {text}
        </Text>
      </View>
    );
  }

  return (
    <View style={style} accessible accessibilityLabel={text}>
      <Text variant={variant} color={from} numberOfLines={1} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
        {text}
      </Text>
      {w > 0 && reduced ? <Fade p={p} text={text} variant={variant} to={to} w={w} /> : null}
      {w > 0 && !reduced ? (
        <>
          <Slice p={p} w={w} offset={0} width={w} opacity={1} anchorEnd text={text} variant={variant} to={to} />
          {Array.from({ length: SLICES }, (_, k) => (
            <Slice key={k} p={p} w={w} offset={k * SLICE} width={SLICE + 0.5} opacity={(SLICES - k) / (SLICES + 1)} text={text} variant={variant} to={to} />
          ))}
        </>
      ) : null}
    </View>
  );
}

type SliceProps = {
  p: SharedValue<number>;
  w: number;
  offset: number;
  width: number;
  opacity: number;
  /** The main clip ends AT the front (its right edge rides the front); slices start at it. */
  anchorEnd?: boolean;
  text: string;
  variant: TypeToken;
  to: TextColorRole;
};

function Slice({ p, w, offset, width, opacity, anchorEnd, text, variant, to }: SliceProps) {
  const clip = useAnimatedStyle(() => {
    const front = (w + FEATHER) * p.get() - FEATHER; // −16 … w
    const x = anchorEnd ? front - width : front + offset;
    return { transform: [{ translateX: x }] };
  });
  const counter = useAnimatedStyle(() => {
    const front = (w + FEATHER) * p.get() - FEATHER;
    const x = anchorEnd ? front - width : front + offset;
    return { transform: [{ translateX: -x }] };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.clip, { width, opacity }, clip]}>
      <Animated.View style={[styles.fill, counter]}>
        <Text variant={variant} color={to} numberOfLines={1} style={{ width: w }}>
          {text}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

function Fade({ p, text, variant, to, w }: { p: SharedValue<number>; text: string; variant: TypeToken; to: TextColorRole; w: number }) {
  const s = useAnimatedStyle(() => ({ opacity: p.get() }));
  return (
    <Animated.View pointerEvents="none" style={[styles.fill, s]}>
      <Text variant={variant} color={to} numberOfLines={1} style={{ width: w }}>
        {text}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  clip: { position: "absolute", top: 0, bottom: 0, left: 0, overflow: "hidden" },
  fill: { position: "absolute", top: 0, bottom: 0, left: 0 },
});
