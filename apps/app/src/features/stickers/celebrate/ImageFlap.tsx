/**
 * The backing's flap over a filmed sticker on iOS and Android: the drawn flap's triangle and fold line in one Skia layer, kept only where
 * the image is opaque (the image drawn over it with dst-in), so it lies on the sticker's own die-cut and never on the air beside it. The
 * web masks with CSS instead (./ImageFlap.web.tsx).
 */
import { Canvas, Group, Image, LinearGradient, Path, useImage, vec } from "@shopify/react-native-skia";
import { View } from "react-native";

import { BOX, type ImageFlapProps, PAPER } from "./ImageFlap.types";

const COLORS = PAPER.map((stop) => stop.color);
const POSITIONS = PAPER.map((stop) => stop.offset);

export function ImageFlap({ source, size, leg }: ImageFlapProps) {
  const image = useImage(source);
  if (!image) return <View style={{ width: size, height: size }} />;
  const u = size / BOX;
  return (
    <Canvas style={{ width: size, height: size }}>
      <Group layer>
        <Group transform={[{ scale: u }]}>
          <Path path={`M${BOX - leg},0 H${BOX} V${leg} Z`}>
            {/* across the flap from its corner to the middle of the fold, as the drawn flap's gradient runs */}
            <LinearGradient start={vec(BOX, 0)} end={vec(BOX - leg / 2, leg / 2)} colors={COLORS} positions={POSITIONS} />
          </Path>
          <Path path={`M${BOX - leg},0 L${BOX},${leg}`} style="stroke" strokeWidth={1} color="rgba(0,0,0,0.12)" />
        </Group>
        <Image image={image} x={0} y={0} width={size} height={size} fit="contain" blendMode="dstIn" />
      </Group>
    </Canvas>
  );
}
