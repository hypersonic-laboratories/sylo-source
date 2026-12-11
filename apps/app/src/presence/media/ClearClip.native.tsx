/**
 * ClearClip (iOS, Android): one clear clip, the creature cut out with nothing behind it, drawn with Skia.
 *
 * A clear clip is "stacked alpha": one ordinary H.264 video twice as tall as it is wide, the creature's colour (premultiplied, on black) in
 * the top half and its transparency in the bottom half as grey. Every phone decodes that with its ordinary hardware decoder, where a video
 * with an alpha channel of its own (HEVC with alpha) plays only on Apple's and Android's players show none. Skia plays the video
 * (`useVideo`) and a small shader puts each frame's halves together: the colour at a point, its alpha from the same point half a frame down.
 *
 * The props and the callbacks are FilmedCreature's ClipLayer's: a loop plays on, a one-shot plays once and reports its end, the first
 * drawn frame reports ready. A resting header face (./surface.ts) plays its idle once and is unmounted while it rests: `useVideo` asks for a frame
 * every display frame for as long as it is mounted, paused or not.
 *
 * `grow` sizes and moves the creature inside its own drawing (the egg's hatch grows it from half size as it plays). It is never a transform
 * on the view: on iOS a Skia view whose parent's scale animates while its video starts drawing stays blank until the scale is back near 1.
 */
import { Canvas, FilterMode, Group, ImageShader, MipmapMode, Rect, Shader, Skia, useVideo, vec } from "@shopify/react-native-skia";
import { Asset } from "expo-asset";
import { useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { runOnJS, type SharedValue, useAnimatedReaction, useDerivedValue, useSharedValue } from "react-native-reanimated";

import type { Grow } from "./grow";

/** Colour from the top half, alpha from the bottom half at the same point; a whisper of codec grain in the alpha is nothing. */
const STACKED = Skia.RuntimeEffect.Make(`
uniform shader video;
uniform float side;
half4 main(float2 p) {
  half4 c = video.eval(p);
  half a = saturate((video.eval(float2(p.x, p.y + side)).r - 0.03) / 0.94);
  return half4(min(c.rgb, half3(a)), a);
}`);

const SAMPLING = { filter: FilterMode.Linear, mipmap: MipmapMode.None } as const;
/** A one-shot's end, reported this close to its last frame (a 24 fps clip's frame and a half). */
const END_SLACK_MS = 60;

export type ClearClipProps = {
  /** The bundled stacked mp4 (`<clip>.clear.mp4`). */
  readonly source: number;
  /** The side it is drawn at (pt): the clip fills a square of it. */
  readonly size: number;
  readonly loop: boolean;
  /** Loaded and held on its first frame until this turns false (the egg's hatch waits for the shell to break). */
  readonly paused?: boolean;
  /** Its size and drop as it plays, about (50%, originY) of its square (./grow.ts). */
  readonly grow?: SharedValue<Grow>;
  readonly originY?: number;
  readonly onReady: () => void;
  readonly onEnd: () => void;
};

export function ClearClip({ source, size, loop, paused: held = false, grow, originY = 0.5, onReady, onEnd }: ClearClipProps) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const asset = Asset.fromModule(source);
    asset
      .downloadAsync()
      .then((a) => {
        if (live) setUri(a.localUri ?? a.uri);
      })
      .catch(() => {
        if (live) onEnd();
      });
    return () => {
      live = false;
    };
  }, [source, onEnd]);

  const paused = useSharedValue(held);
  useEffect(() => {
    paused.value = held;
  }, [held, paused]);
  const { currentFrame, currentTime, duration } = useVideo(uri, { looping: loop, paused, volume: 0 });

  // the first frame drawn: ready (once)
  const readied = useRef(false);
  const ready = () => {
    if (readied.current) return;
    readied.current = true;
    onReady();
  };
  useAnimatedReaction(
    () => currentFrame.value !== null,
    (has, had) => {
      if (has && !had) runOnJS(ready)();
    },
  );

  // a one-shot's end: its last frame reached
  const ended = useRef(false);
  const end = () => {
    if (ended.current) return;
    ended.current = true;
    onEnd();
  };
  useAnimatedReaction(
    () => !loop && duration > 0 && currentTime.value >= duration - END_SLACK_MS,
    (done, was) => {
      if (done && !was) runOnJS(end)();
    },
    [loop, duration],
  );

  const transform = useDerivedValue(() => {
    const g = grow?.get();
    return [{ translateY: g?.y ?? 0 }, { scale: g?.scale ?? 1 }];
  });

  if (uri === null || STACKED === null) return null;
  return (
    <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
      <Group transform={transform} origin={vec(size / 2, size * originY)}>
        <Rect x={0} y={0} width={size} height={size}>
          <Shader source={STACKED} uniforms={{ side: size }}>
            <ImageShader image={currentFrame} fit="fill" rect={{ x: 0, y: 0, width: size, height: size * 2 }} sampling={SAMPLING} />
          </Shader>
        </Rect>
      </Group>
    </Canvas>
  );
}
