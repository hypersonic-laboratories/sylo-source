/**
 * PageArt: the drawing at a page's head (./art.ts) in its tone's colours, filling the width it is given at 2:1 and cut to fit, never stretched.
 * It is decoration: hidden from a screen reader. When the page has a picture of its subject (the lead picture of the Wikipedia article it cites, kept
 * beside the document by the server) takes the drawing's place: in the reader, whole (it is a square, so it is drawn as one, at most PICTURE_MAX wide);
 * in a card's strip, its top, cut to fit (the top of a cover or a portrait is the part that says what it is). The drawing is what a page without one wears.
 */
import type { PageTemplate } from "@sylo/protocol/client/doc-page";
import { Image } from "expo-image";
import { useMemo } from "react";
import { View } from "react-native";
import Svg, { Circle, Polygon, Rect } from "react-native-svg";

import { ART_H, ART_W, artOf } from "./art";
import type { Tone } from "./tones";

/** The widest a page's picture is drawn in the reader, in points: it is 256 pixels, and a square the width of a wide window would be a wall. */
const PICTURE_MAX = 420;

export function PageArt({
  template,
  seed,
  tone,
  height,
  picture,
}: {
  template: PageTemplate;
  seed: number;
  tone: Tone;
  height?: number;
  picture?: string | undefined;
}) {
  const whole = picture !== undefined && height === undefined;
  const shapes = useMemo(() => artOf(template, seed), [template, seed]);
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{
        width: "100%",
        ...(whole ? { aspectRatio: 1, maxWidth: PICTURE_MAX } : height === undefined ? { aspectRatio: ART_W / ART_H } : { height }),
        overflow: "hidden",
      }}
    >
      {picture !== undefined ? (
        <Image source={{ uri: picture }} style={{ width: "100%", height: "100%" }} contentFit="cover" contentPosition="top" transition={0} />
      ) : (
        <Svg width="100%" height="100%" viewBox={`0 0 ${ART_W} ${ART_H}`} preserveAspectRatio="xMidYMid slice">
          {shapes.map((shape, i) => {
            const fill = tone[shape.fill];
            if (shape.kind === "rect") return <Rect key={i} x={shape.x} y={shape.y} width={shape.w} height={shape.h} fill={fill} opacity={shape.opacity} />;
            if (shape.kind === "circle") return <Circle key={i} cx={shape.x} cy={shape.y} r={shape.r} fill={fill} opacity={shape.opacity} />;
            return <Polygon key={i} points={shape.points} fill={fill} opacity={shape.opacity} />;
          })}
        </Svg>
      )}
    </View>
  );
}
