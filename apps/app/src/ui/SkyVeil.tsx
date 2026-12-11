/**
 * A fade on the "Sylo" sky (EdgeFade's fill there): the sky itself, cut to where the fade sits and faded through its curve, so the words under a
 * header dissolve into the sky as it is, the sun and the stars still showing, where one flat colour would cover them with a band.
 *
 *   <SkyVeil edge="top" stops={drawnStops(...)} at={{ x, y, width, height }} />   // `at`: the fade's box in the window, measured
 *
 * EdgeFade reaches it through ./skyVeilSlot (SkyBackdrop puts it there), so a fade elsewhere never imports SVG.
 *
 * A fade that moves without changing size (the composer's, as the keyboard opens) is measured again on the keyboard's moves; the city stays out of a
 * fade at the foot all the same, so a moment's stale place never shows a tower floating mid-screen.
 */
import { memo, useId, useMemo } from "react";
import { PixelRatio, Platform, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, G, LinearGradient, Mask, Rect, Stop } from "react-native-svg";

import { parseColor } from "../design/color";
import { useDrawnPhoto } from "../design/drawn-photo";
import { useSky } from "../design/sky-store";
import { useTheme } from "../design/theme";
import { useMoreContrast } from "../design/useReducedMotion";
import { useBackdropSize } from "./backdrop-size";
import { fadeGradient } from "./edgeFadeCurve";
import { PhotoScene } from "./PhotoScene";
import { SkyScene, skyFrame } from "./SkyScene";
import type { SkyVeilProps } from "./skyVeilSlot";

export const SkyVeil = memo(function SkyVeil({ edge, stops, at }: SkyVeilProps) {
  const sky = useSky((s) => s.sky);
  // a picture as the background: the fade is the picture itself, where the fade sits
  const { background, scheme } = useTheme();
  // (on the web the one already decoded, as the backdrop draws it, so a fade does not go blank while a new picture is read)
  const photo = useDrawnPhoto((p) => (background === "photo" ? p : null));
  const strict = useMoreContrast();
  // the size the backdrop is drawn for, so this copy of it lines up (./backdrop-size.ts)
  const { width, height } = useBackdropSize();
  const { top } = useSafeAreaInsets();
  const f = useMemo(() => skyFrame(width, height, top), [width, height, top]);
  // an SVG id is the whole document's on the web: one per veil
  const id = `veil${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const fade = useMemo(() => fadeGradient("#FFFFFF", edge, stops).map((g) => ({ at: g.at, a: parseColor(g.color).a })), [edge, stops]);
  if ((sky === null && photo === null) || at.width <= 0 || at.height <= 0) return null;
  return (
    <Svg width={at.width} height={at.height} style={StyleSheet.absoluteFill}>
      <Defs>
        <LinearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
          {fade.map((s, k) => (
            <Stop key={k} offset={s.at} stopColor="#FFFFFF" stopOpacity={s.a} />
          ))}
        </LinearGradient>
        <Mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x={0} y={0} width={at.width} height={at.height}>
          <Rect x={0} y={0} width={at.width} height={at.height} fill={`url(#${id}-fade)`} />
        </Mask>
      </Defs>
      <G mask={`url(#${id}-mask)`}>
        <G transform={`translate(${-at.x} ${-at.y})`}>
          {photo !== null ? (
            <PhotoScene photo={photo} look={scheme} width={width} height={height} shaped={Platform.OS === "web"} density={PixelRatio.get()} strict={strict} />
          ) : sky !== null ? (
            <SkyScene sky={sky} f={f} id={id} city={edge === "top"} />
          ) : null}
        </G>
      </G>
    </Svg>
  );
});
