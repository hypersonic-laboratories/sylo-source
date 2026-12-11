/**
 * A filmed sticker on the web. Earned: the image (its white die-cut border is in it) raised by two CSS drop shadows (./raise.ts), and over
 * it, cut to the image's own outline by a CSS mask of the image itself: a thin light along the top edge and a faint shade along the bottom,
 * the holo sheen (a quarter strength, following the tilt) and the foil and holo light sweep. Locked (`silhouette`): a block of that colour
 * masked by the image, so it is the image's shape in one flat colour (Safari, Chrome and Firefox all take `mask`, Safari with -webkit-).
 * iOS and Android draw it with Skia (./StickerImage.tsx).
 */
import { Asset } from "expo-asset";
import { Image } from "expo-image";
import { useId } from "react";
import { View } from "react-native";
import Svg, { G, Path } from "react-native-svg";

import { useReducedMotion } from "../../../design";
import { holoWedges } from "./model";
import { cssStickerShadow, EDGE_LIGHT, stickerShadows } from "./raise";
import type { StickerImageProps } from "./StickerImage.types";
import { Sweep } from "./sweep";

const BOX = 120;
const FILL = { position: "absolute", inset: 0 } as const;
const EDGE = `linear-gradient(to bottom, ${EDGE_LIGHT.colors.map((color, i) => `${color} ${EDGE_LIGHT.positions[i] * 100}%`).join(", ")})`;

export function StickerImage({ source, size, finish, tilt, shine, scheme, lifted = false, silhouette }: StickerImageProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const reduced = useReducedMotion();
  const shiny = finish !== "paper";
  const mask = `url("${Asset.fromModule(source).uri}") center / contain no-repeat`;
  const cut = { mask, WebkitMask: mask };
  if (silhouette !== undefined) {
    return (
      <View style={{ width: size, height: size }}>
        <div style={{ ...FILL, ...cut, backgroundColor: silhouette }} />
      </View>
    );
  }
  return (
    <View style={{ width: size, height: size }}>
      <div style={{ ...FILL, filter: cssStickerShadow(stickerShadows(scheme, lifted)), transition: reduced ? undefined : "filter 160ms ease-out" }}>
        <Image source={source} style={{ width: size, height: size }} contentFit="contain" transition={0} accessible={false} />
      </div>
      <div style={{ ...FILL, ...cut, backgroundImage: EDGE }} />
      {shiny ? (
        <div style={{ ...FILL, ...cut }}>
          <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
            {finish === "holo" ? (
              <G opacity={0.25}>
                {holoWedges(tilt).map((wedge) => (
                  <Path key={wedge.color} d={wedge.d} fill={wedge.color} />
                ))}
              </G>
            ) : null}
            {shine ? <Sweep id={`${uid}sweep`} /> : null}
          </Svg>
        </div>
      ) : null}
    </View>
  );
}
