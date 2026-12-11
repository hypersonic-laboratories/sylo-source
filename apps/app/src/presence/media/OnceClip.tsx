/**
 * OnceClip: one clear clip, played once from its first frame, framed as FilmedCreature frames a round window, for a moment a screen
 * choreographs itself (the egg's hatch).
 *
 *   <OnceClip species="hedgehog" clip="hatch" size={176} play={out} onEnd={landed} grow={grow} originY={0.935} />
 *
 * Before `play` it is already loaded and shows its first frame (its still): nothing has to load in the frame it starts. Its still goes once
 * the clip draws (a clear clip would show the still through it). `onEnd` is called once, when it has played to its last frame, or after
 * `giveUpMs` if the end never comes, so whoever waits on it always moves on.
 *
 * `grow` sizes and moves it as it plays, about (50%, originY) of its square. The still and the web's clip take it as a transform; the phones'
 * clip draws it inside itself (./ClearClip.native.tsx says why), in the round window's zoomed frame, so all of them grow about one point.
 */
import { Image } from "expo-image";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useDerivedValue } from "react-native-reanimated";

import type { Species } from "../store";
import { ClearClip } from "./ClearClip";
import { ROUND, ROUND_AT, ROUND_ZOOM } from "./FilmedCreature";
import type { Grow } from "./grow";
import { stillOf, videoOf } from "./media";
import { WebClip } from "./WebClip";

export type OnceClipProps = {
  species: Species;
  clip: string;
  /** The square it is drawn in (pt). */
  size: number;
  /** Start it (it waits on its first frame until then). */
  play: boolean;
  onEnd: () => void;
  /** It moves on after this long playing, if its end never came (ms). */
  giveUpMs?: number;
  /** Its size and drop as it plays (./grow.ts), about (50%, originY) of its square. */
  grow?: SharedValue<Grow>;
  originY?: number;
};

export function OnceClip({ species, clip, size, play, onEnd, giveUpMs = 6000, grow, originY = 0.5 }: OnceClipProps) {
  const still = stillOf(species, clip, "clear");
  const source = videoOf(species, clip, "clear");
  const [drawn, setDrawn] = useState(false);
  const ended = useRef(false);
  const endRef = useRef(onEnd);
  useEffect(() => {
    endRef.current = onEnd;
  }, [onEnd]);
  const end = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    endRef.current();
  }, []);
  const ready = useCallback(() => setDrawn(true), []);
  // no clip: it ends as soon as it is asked to play
  useEffect(() => {
    if (!play) return;
    if (source === null) {
      end();
      return;
    }
    const t = setTimeout(end, giveUpMs);
    return () => clearTimeout(t);
  }, [play, source, end, giveUpMs]);

  const growStyle = useAnimatedStyle(() => {
    const g = grow?.get();
    return { transform: [{ translateY: g?.y ?? 0 }, { scale: g?.scale ?? 1 }] };
  });
  // the same grow in the round window's zoomed frame: about the point the zoom puts where originY was, and a drop the zoom will enlarge
  const innerY = ROUND_AT + (originY - ROUND_AT) / ROUND_ZOOM;
  const innerGrow = useDerivedValue<Grow>(() => {
    const g = grow?.get();
    return { scale: g?.scale ?? 1, y: (g?.y ?? 0) / ROUND_ZOOM };
  });
  const native = Platform.OS !== "web";

  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden" }} pointerEvents="none" aria-hidden>
      <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: `50% ${originY * 100}%` }, growStyle]}>
        <View style={[StyleSheet.absoluteFill, ROUND]}>
          {still !== null ? <Image source={still} style={[StyleSheet.absoluteFill, drawn ? styles.gone : null]} contentFit="cover" transition={0} /> : null}
          {source !== null && !native ? <WebClip source={source} stacked loop={false} paused={!play} onReady={ready} onEnd={end} /> : null}
        </View>
      </Animated.View>
      {source !== null && native ? (
        <View style={[StyleSheet.absoluteFill, ROUND]}>
          <ClearClip source={source} size={size} loop={false} paused={!play} grow={innerGrow} originY={innerY} onReady={ready} onEnd={end} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ gone: { opacity: 0 } });
