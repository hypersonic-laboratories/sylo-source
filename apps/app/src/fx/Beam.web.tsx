/**
 * Beam (web twin): a rotating conic gradient shown only on the border (mask-composite), same props.
 * The angular speed varies along a long rectangle on web; native uses path trimming.
 */
import { useEffect } from "react";
import { View } from "react-native";

import { useTheme } from "../design/theme";
import { useLivingMotion } from "../design/useReducedMotion";
import type { BeamProps } from "./Beam.types";
import { injectCSS } from "./injectCSS.web";

const CSS = `
@keyframes sylo-beam-spin { to { transform: translate(-50%, -50%) rotate(360deg); } }
.sylo-beam { position: absolute; inset: 0; pointer-events: none; overflow: hidden;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
.sylo-beam > div { position: absolute; left: 50%; top: 50%; width: 300%; aspect-ratio: 1; transform: translate(-50%, -50%);
  animation: sylo-beam-spin linear infinite; }
.sylo-beam.paused > div { animation-play-state: paused; }
`;

export function Beam({ variant = "comet", active = true, moving = true, radius = 24, stroke = 2, period = 3600, children, style }: BeamProps) {
  const theme = useTheme();
  const run = useLivingMotion(moving);
  useEffect(() => injectCSS("beam", CSS), []);
  const ring = theme.light.ring;
  const sig = theme.light.signature;
  const bg =
    variant === "ring"
      ? `conic-gradient(${ring.colors.map((c, i) => `${c} ${(ring.locations[i] * 360).toFixed(0)}deg`).join(", ")})`
      : `conic-gradient(from 0deg, transparent 0deg, transparent 270deg, ${sig.colors[0]} 320deg, ${sig.colors[5]} 345deg, ${sig.colors[9]} 360deg)`;
  return (
    <View style={style}>
      {children}
      {active ? (
        <div className={`sylo-beam${run ? "" : " paused"}`} style={{ borderRadius: radius, padding: stroke }}>
          <div style={{ background: bg, animationDuration: `${period}ms` }} />
        </div>
      ) : null}
    </View>
  );
}
