/**
 * Make a view a place kept stickers fly to (./targets): registered while `active`, measured when a card is kept, and squashed once on `pop`
 * as the sticker lands. Returns the squash's style for the view (or a wrapper of it) to wear.
 *
 *   const squash = useStickerTarget("bust", bustRef, focused && identity);
 *   <Animated.View ref={bustRef} style={squash}>…</Animated.View>
 *
 * Register only while the view is on screen and in front (a tab kept mounted behind another must not catch the sticker). Reduce Motion: no
 * flight lands, so no squash. `onLand`: what the target does as well as it lands (the guide's creature is happy for a moment).
 */
import { type RefObject, useEffect, useRef } from "react";
import type { View } from "react-native";
import { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { spring, tween, useReducedMotion } from "@/design";

import { registerStickerTarget, type TargetName } from "./targets";

/** How far the target squashes (a share of its size): wide and short for a beat, then home on `pop`. */
const SQUASH = 0.12;

export function useStickerTarget(name: TargetName, ref: RefObject<View | null>, active: boolean, onLand?: () => void) {
  const squash = useSharedValue(0);
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const onLandRef = useRef(onLand);
  onLandRef.current = onLand;
  useEffect(() => {
    if (!active) return;
    return registerStickerTarget(name, {
      measure: () =>
        new Promise((resolve) => {
          const node = ref.current;
          if (!node) {
            resolve(null);
            return;
          }
          node.measureInWindow((x, y, w, h) => resolve(w > 0 && h > 0 ? { x, y, w, h } : null));
        }),
      land: () => {
        onLandRef.current?.();
        if (reducedRef.current) return;
        squash.set(withSequence(withTiming(1, tween(90, "out")), withSpring(0, spring("pop"))));
      },
    });
  }, [name, ref, active, squash]);
  return useAnimatedStyle(() => ({ transform: [{ scaleX: 1 + SQUASH * squash.get() }, { scaleY: 1 - SQUASH * squash.get() }] }));
}
