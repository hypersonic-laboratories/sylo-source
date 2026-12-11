import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { useReducedMotion } from "@/design";
import { Text } from "@/ui";

import { framesAt, STATUS_TX_MS } from "./status-tx";

type TextProps = Omit<ComponentProps<typeof Text>, "children">;

/**
 * The word under a message, drawn so a change of it is eased: the new word comes in over the old one, which leaves in place (laid at the line's end, so the line's width
 * is the new word's and nothing jumps). Reduced motion, and the first draw, swap at once.
 */
export function StatusText({ words, ...text }: TextProps & { words: string }) {
  const reduced = useReducedMotion();
  const t = useSharedValue(1);
  const prev = useRef(words);
  const [leaving, setLeaving] = useState<string | undefined>();
  // before paint, so the new word never shows once at full strength ahead of its fade
  useLayoutEffect(() => {
    if (prev.current === words) return;
    const old = prev.current;
    prev.current = words;
    if (reduced) {
      setLeaving(undefined);
      return;
    }
    setLeaving(old);
    t.value = 0;
    t.value = withTiming(1, { duration: STATUS_TX_MS, easing: Easing.linear });
    const id = setTimeout(() => setLeaving(undefined), STATUS_TX_MS + 30);
    return () => clearTimeout(id);
  }, [words, reduced, t]);
  const intoStyle = useAnimatedStyle(() => ({ opacity: framesAt(t.value).into.opacity }));
  const outStyle = useAnimatedStyle(() => ({ opacity: framesAt(t.value).out.opacity }));
  return (
    <View>
      <Animated.View style={leaving === undefined ? undefined : intoStyle}>
        <Text {...text}>{words}</Text>
      </Animated.View>
      {leaving === undefined ? null : (
        <Animated.View pointerEvents="none" aria-hidden style={[styles.leaving, outStyle]}>
          <Text {...text} numberOfLines={1} testID={undefined} accessibilityLiveRegion="none">
            {leaving}
          </Text>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ leaving: { position: "absolute", top: 0, right: 0 } });
