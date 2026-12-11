/**
 * A filmed sticker on iOS and Android, in one Skia canvas. Earned: the image (its white die-cut border is in it) raised by two shadows
 * under it (./raise.ts), then its finish and edge light laid on the image with src-atop so they stay inside its own outline: the holo
 * sheen (a quarter strength, following the tilt), a thin light along the top edge and a faint shade along the bottom, and the foil and
 * holo light sweep. Locked (`silhouette`): the image as one flat colour (a src-in colour filter), nothing else. The web masks with CSS
 * instead (./StickerImage.web.tsx).
 */
import { BlendColor, Canvas, Group, Image, LinearGradient, Path, Rect, Shadow, useImage, vec } from "@shopify/react-native-skia";
import { useEffect, useMemo } from "react";
import { View } from "react-native";
import { useDerivedValue, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { ease, ms, useReducedMotion } from "../../../design";
import { holoWedges, SWEEP } from "./model";
import { EDGE_LIGHT, skiaBlur, stickerShadows } from "./raise";
import type { StickerImageProps } from "./StickerImage.types";

const BOX = 120;
/** Room round the sticker for its shadows (pt): the lifted ambient one reaches about this far below it. */
const PAD = 16;
/** The sweep's band: clear, white at 60% in its middle, clear (the drawn sticker's). */
const BAND = ["rgba(255,255,255,0)", "rgba(255,255,255,0.6)", "rgba(255,255,255,0)"];

export function StickerImage({ source, size, finish, tilt, shine, scheme, lifted = false, silhouette }: StickerImageProps) {
  const image = useImage(source);
  const reduced = useReducedMotion();
  const sweeping = silhouette === undefined && finish !== "paper" && shine && !reduced;
  const x = useSharedValue<number>(SWEEP.from);
  useEffect(() => {
    if (!sweeping) return;
    x.set(withDelay(ms(SWEEP.delay), withTiming(SWEEP.to, { duration: ms(SWEEP.ms), easing: ease.out })));
  }, [sweeping, x]);
  const start = useDerivedValue(() => vec(x.get(), 0));
  const end = useDerivedValue(() => vec(x.get() + SWEEP.width, 0));
  const wedges = useMemo(() => (finish === "holo" ? holoWedges(tilt) : []), [finish, tilt]);
  const { contact, ambient } = stickerShadows(scheme, lifted);
  const u = size / BOX;

  if (!image) return <View style={{ width: size, height: size }} />;
  if (silhouette !== undefined) {
    return (
      <Canvas style={{ width: size, height: size }}>
        <Image image={image} x={0} y={0} width={size} height={size} fit="contain">
          <BlendColor color={silhouette} mode="srcIn" />
        </Image>
      </Canvas>
    );
  }
  // the canvas runs PAD past the sticker on every side, so the ambient shadow isn't cut off at its box
  return (
    <View style={{ width: size, height: size }}>
      <Canvas style={{ position: "absolute", left: -PAD, top: -PAD, width: size + PAD * 2, height: size + PAD * 2 }}>
        <Group transform={[{ translateX: PAD }, { translateY: PAD }]}>
          {/* one image per shadow: two image filters on one image would chain (a shadow of the shadow) */}
          {[ambient, contact].map((layer, i) => (
            <Image key={i} image={image} x={0} y={0} width={size} height={size} fit="contain">
              <Shadow dx={0} dy={layer.dy} blur={skiaBlur(layer)} color={`rgba(0,0,0,${layer.opacity})`} shadowOnly />
            </Image>
          ))}
          <Group layer>
            <Image image={image} x={0} y={0} width={size} height={size} fit="contain" />
            <Group blendMode="srcATop">
              <Rect x={0} y={0} width={size} height={size}>
                <LinearGradient start={vec(0, 0)} end={vec(0, size)} colors={[...EDGE_LIGHT.colors]} positions={[...EDGE_LIGHT.positions]} />
              </Rect>
            </Group>
            <Group blendMode="srcATop" transform={[{ scale: u }]}>
              {wedges.map((wedge) => (
                <Path key={wedge.color} path={wedge.d} color={wedge.color} opacity={0.25} />
              ))}
              {sweeping ? (
                <Group transform={[{ rotate: (24 * Math.PI) / 180 }]} origin={vec(BOX / 2, BOX / 2)}>
                  <Rect x={x} y={-40} width={SWEEP.width} height={200}>
                    <LinearGradient start={start} end={end} colors={BAND} />
                  </Rect>
                </Group>
              ) : null}
            </Group>
          </Group>
        </Group>
      </Canvas>
    </View>
  );
}
