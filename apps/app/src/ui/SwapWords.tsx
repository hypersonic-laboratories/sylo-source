/**
 * SwapWords: words that change in place with a soft crossfade, never a cut (Copy → Copied → Copy, Hold to forget → Keep holding).
 *
 *   <SwapWords words={copyLabel(phase, t`Copy`)} room={copyRoom(t`Copy`)} align="end" render={(w) => <Text variant="footnote">{w}</Text>} />
 *
 * - The text morph of the design's motion rules: the new words fade in over 180 ms on `out`, the old ones fade out over 110 ms (about 60%,
 *   so the two never sit at full strength together), in place, no travel. The way back is the same swap.
 * - The slot keeps one width: the widest of `room` (every word it may show), so a label that grows ("Copy" → "Tap to copy") moves nothing beside
 *   it and the face never twitches. That is why the recipe's 240 ms width ease has nothing to do here. Without `room`, the width is the words'.
 * - Two layers stay mounted and trade places, so each swap is a CSS transition on opacity alone (Reanimated runs it on the UI thread, on every
 *   platform). The first draw doesn't fade.
 * - Reduce Motion keeps the crossfade: it is a fade, with no travel.
 * - A screen reader reads the words now showing, once: the layer that is leaving and the unseen copies that hold the size are hidden from it.
 *   A control whose name is its own (`accessibilityLabel`) says that instead, and announces a change itself (core/platform/use-copy.ts).
 *
 * `render` draws one word in the caller's own type and ink (a Text, or a glyph and a Text in a row); it is called for each layer.
 */
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";

/** The crossfade (ms): words arriving, and the old ones leaving (about 60% of it). */
export const SWAP_IN_MS = 180;
export const SWAP_OUT_MS = 110;

type Align = "start" | "center" | "end";

export type SwapWordsProps = {
  /** The words to show now. */
  words: string;
  /** Every word the slot may show: the widest holds its width. */
  room?: readonly string[];
  /** Where narrower words sit in the slot (default center). */
  align?: Align;
  render: (words: string) => ReactNode;
  style?: ViewStyleProp;
};

const ALIGN = { start: "flex-start", center: "center", end: "flex-end" } as const;
const HIDDEN = { "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const;

export function SwapWords({ words, room, align = "center", render, style }: SwapWordsProps) {
  // two layers trade places: `front` holds the words showing; the other keeps the last words while they fade out
  const [layers, setLayers] = useState<{ words: [string, string]; front: 0 | 1 }>({ words: [words, words], front: 0 });
  if (layers.words[layers.front] !== words) {
    const front = layers.front === 0 ? 1 : 0;
    const next: [string, string] = [...layers.words];
    next[front] = words;
    setLayers({ words: next, front });
  }
  const layer = (i: 0 | 1) => {
    const on = layers.front === i;
    // a CSS transition on opacity (a first draw has nothing to fade from). Reanimated 4.5's style types predate easing objects in CSS
    // transitions, which it runs; 4.7's types take them.
    const fade = { transitionProperty: "opacity", transitionDuration: on ? SWAP_IN_MS : SWAP_OUT_MS, transitionTimingFunction: cssEase.out } as object;
    return (
      <Animated.View
        key={i}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.layer, { alignItems: ALIGN[align], opacity: on ? 1 : 0 }, fade]}
        {...(on ? null : HIDDEN)}
      >
        {render(layers.words[i])}
      </Animated.View>
    );
  };
  return (
    <View style={style}>
      {/* in the flow and unseen: the words showing give the height; `room`, zero tall, gives the width */}
      <View style={[styles.unseen, { alignItems: ALIGN[align] }]} {...HIDDEN}>
        {render(words)}
      </View>
      {room ? (
        <View style={styles.room} {...HIDDEN}>
          {room.map((w) => (
            <View key={w} style={styles.unseen}>
              {render(w)}
            </View>
          ))}
        </View>
      ) : null}
      {layer(0)}
      {layer(1)}
    </View>
  );
}

const styles = StyleSheet.create({
  unseen: { opacity: 0 },
  room: { height: 0, overflow: "hidden" },
  layer: { justifyContent: "center" },
});
