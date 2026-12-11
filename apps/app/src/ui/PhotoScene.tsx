/**
 * A person's picture as the app's background, as one SVG scene: the picture, placed by design/backdrop/fit.ts, under its look's veil. An SVG scene,
 * as the sky is (./SkyScene.tsx), so that a fade over a page (./SkyVeil.tsx) dissolves the words into the picture itself, drawn by the very code that
 * draws it behind the app on the web (./SkyBackdrop.tsx), and the two line up to the pixel.
 *
 *   <Svg width={w} height={h}><PhotoScene photo={photo} look="dark" width={w} height={h} shaped /></Svg>
 *
 * `shaped`: the window can be any shape (a computer's: the web and the desktop apps). The picture then keeps to fit.ts's limits: it covers around the
 * point the person cares about while that is pleasant, and past the limits it stops growing, its edges feathered into its own blurred copy, which
 * fills the rest of the window (a desktop or web window dragged by its corners must still look good).
 * Without it (a phone, whose shape the picture was framed for) the picture simply covers.
 */
import { memo, useId } from "react";
import { Defs, G, Image, LinearGradient, Mask, Pattern, Rect, Stop } from "react-native-svg";

import type { Look } from "../design/backdrop/derive";
import { GRAIN_TILE, grainTile } from "../design/backdrop/grain";
import { type BackdropPhoto, veilFor } from "../design/backdrop-store";
import { featherOf, photoPlace, surroundPlace } from "./photo-place";

export const PhotoScene = memo(function PhotoScene({
  photo,
  look,
  width,
  height,
  shaped = false,
  density = 1,
  strict = false,
}: {
  photo: BackdropPhoto;
  look: Look;
  width: number;
  height: number;
  shaped?: boolean;
  density?: number;
  /** The device asks for more contrast: the veil is at least what that takes. */
  strict?: boolean;
}) {
  // an SVG id is the whole document's on the web: one set per scene
  const id = `photo${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const at = photoPlace(photo, width, height, shaped, density);
  // the look's dim and a person's tint, as one veil; their grain between the picture and it
  const veil = veilFor(photo, look, strict);
  const grain = photo.grain ?? 0;
  const feather = featherOf(at, width, height);
  const around = at.surround ? surroundPlace(at, width, height) : null;
  const picture = <Image href={photo.uri} x={at.x} y={at.y} width={at.width} height={at.height} preserveAspectRatio="none" />;
  // the edges fade over `feather` at each end of a side the picture does not cover: one mask for across, one for down
  const stops = (depth: number, size: number) => [
    { at: 0, a: 0 },
    { at: depth / size, a: 1 },
    { at: 1 - depth / size, a: 1 },
    { at: 1, a: 0 },
  ];
  const across = feather.x > 0 ? stops(feather.x, at.width) : null;
  const down = feather.y > 0 ? stops(feather.y, at.height) : null;
  const masked = (
    <G mask={across ? `url(#${id}-x)` : undefined}>
      <G mask={down ? `url(#${id}-y)` : undefined}>{picture}</G>
    </G>
  );
  return (
    <>
      {across || down || grain > 0 ? (
        <Defs>
          {grain > 0 ? (
            <Pattern id={`${id}-grain`} patternUnits="userSpaceOnUse" x={0} y={0} width={GRAIN_TILE} height={GRAIN_TILE}>
              <Image href={grainTile()} x={0} y={0} width={GRAIN_TILE} height={GRAIN_TILE} />
            </Pattern>
          ) : null}
          {across ? (
            <>
              <LinearGradient id={`${id}-xg`} gradientUnits="userSpaceOnUse" x1={at.x} y1={0} x2={at.x + at.width} y2={0}>
                {across.map((s, k) => (
                  <Stop key={k} offset={s.at} stopColor="#FFFFFF" stopOpacity={s.a} />
                ))}
              </LinearGradient>
              <Mask id={`${id}-x`} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
                <Rect x={at.x} y={0} width={at.width} height={height} fill={`url(#${id}-xg)`} />
              </Mask>
            </>
          ) : null}
          {down ? (
            <>
              <LinearGradient id={`${id}-yg`} gradientUnits="userSpaceOnUse" x1={0} y1={at.y} x2={0} y2={at.y + at.height}>
                {down.map((s, k) => (
                  <Stop key={k} offset={s.at} stopColor="#FFFFFF" stopOpacity={s.a} />
                ))}
              </LinearGradient>
              <Mask id={`${id}-y`} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
                <Rect x={0} y={at.y} width={width} height={at.height} fill={`url(#${id}-yg)`} />
              </Mask>
            </>
          ) : null}
        </Defs>
      ) : null}
      {around !== null ? (
        <Image href={photo.surround} x={around.x} y={around.y} width={around.width} height={around.height} preserveAspectRatio="none" />
      ) : null}
      {across || down ? masked : picture}
      {grain > 0 ? <Rect x={0} y={0} width={width} height={height} fill={`url(#${id}-grain)`} opacity={grain} /> : null}
      {veil.alpha > 0 ? <Rect x={0} y={0} width={width} height={height} fill={veil.color} opacity={veil.alpha} /> : null}
    </>
  );
});
