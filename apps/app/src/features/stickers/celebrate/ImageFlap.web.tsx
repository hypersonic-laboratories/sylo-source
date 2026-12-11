/**
 * The backing's flap over a filmed sticker on the web: the drawn flap's triangle and fold line, cut to the image's outline by a CSS mask of
 * the image itself (as ../art/StickerImage.web.tsx cuts its sheen). iOS and Android cut it with Skia (./ImageFlap.tsx).
 */
import { Asset } from "expo-asset";
import { useId } from "react";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { BOX, type ImageFlapProps, PAPER } from "./ImageFlap.types";

const FILL = { position: "absolute", inset: 0 } as const;

export function ImageFlap({ source, size, leg }: ImageFlapProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const mask = `url("${Asset.fromModule(source).uri}") center / contain no-repeat`;
  return (
    <div style={{ ...FILL, mask, WebkitMask: mask }}>
      <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
        <Defs>
          <LinearGradient id={`fold${id}`} x1="1" y1="0" x2="0.5" y2="0.5">
            {PAPER.map((stop) => (
              <Stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </LinearGradient>
        </Defs>
        <Path d={`M${BOX - leg},0 H${BOX} V${leg} Z`} fill={`url(#fold${id})`} />
        <Path d={`M${BOX - leg},0 L${BOX},${leg}`} stroke="#000000" strokeOpacity={0.12} strokeWidth={1} />
      </Svg>
    </div>
  );
}
