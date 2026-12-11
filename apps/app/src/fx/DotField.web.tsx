/**
 * DotField (web twin): no CanvasKit on this route, so the field is CSS: the dots are one repeating radial gradient, and the band of light is a diagonal
 * gradient, three times the field's size, that a transform keyframe carries across corner to corner under a still mask of the same dots, stronger: the
 * compositor moves it alone, with no style or paint work per frame. Same props and timing as ./DotField.native.tsx. Paused (the living-motion gate,
 * `moving`), the band holds where it is, a third of the way across at the start.
 *
 * Composition: View(fill, hidden from a11y) > div(rest dots) + div(masked by the band's dots) > div(the band, moving)
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { withAlpha } from "../design/color";
import { useLivingMotion } from "../design/useReducedMotion";
import { CREST, DOT_PITCH, DOT_RADIUS, type DotFieldProps, REST_FROM, REST_TO, SWEEP_S } from "./DotField.types";
import { injectCSS } from "./injectCSS.web";

const CSS = `
@keyframes sylo-dotfield-sweep { from { transform: translate(-66.6667%, -66.6667%) } to { transform: translate(0, 0) } }
.sylo-dotfield-band { position: absolute; inset: 0; -webkit-mask-repeat: repeat; mask-repeat: repeat; }
.sylo-dotfield-light { position: absolute; left: 0; top: 0; width: 300%; height: 300%;
  animation: sylo-dotfield-sweep ${SWEEP_S}s linear infinite; animation-delay: -${SWEEP_S * 0.45}s; }
.sylo-dotfield-paused .sylo-dotfield-light { animation-play-state: paused; }
`;

/** The band of light: the stronger dots' ink rising to the crest across a diagonal and back to nothing. */
const band = (color: string) =>
  `linear-gradient(135deg, ${withAlpha(color, 0)} 0%, ${withAlpha(color, 0)} 38%, ${withAlpha(color, CREST)} 50%, ${withAlpha(color, 0)} 62%, ${withAlpha(color, 0)} 100%)`;

const dots = (color: string, alpha: number, radius: number) =>
  `radial-gradient(circle at center, ${withAlpha(color, alpha)} ${radius}px, transparent ${radius + 0.75}px)`;

/** A still mask of the grid's dots at `radius`: the band shows through only where a dot is. */
const mask = (radius: number) => {
  const image = dots("#000000", 1, radius);
  const size = `${DOT_PITCH}px ${DOT_PITCH}px`;
  return { WebkitMaskImage: image, maskImage: image, WebkitMaskSize: size, maskSize: size, WebkitMaskPosition: "0 0", maskPosition: "0 0" };
};

export function DotField({ color, moving = true, progress = 0 }: DotFieldProps) {
  const live = useLivingMotion(moving);
  useEffect(() => injectCSS("dotfield", CSS), []);
  const rest = REST_FROM + (REST_TO - REST_FROM) * Math.min(1, Math.max(0, progress));
  const grid = { backgroundSize: `${DOT_PITCH}px ${DOT_PITCH}px`, backgroundPosition: "0 0" };
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <div className={live ? undefined : "sylo-dotfield-paused"} style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
        <div style={{ position: "absolute", inset: 0, backgroundImage: dots(color, rest, DOT_RADIUS), ...grid }} />
        <div className="sylo-dotfield-band" style={mask(DOT_RADIUS * 1.3)}>
          <div className="sylo-dotfield-light" style={{ backgroundImage: band(color) }} />
        </div>
      </div>
    </View>
  );
}
