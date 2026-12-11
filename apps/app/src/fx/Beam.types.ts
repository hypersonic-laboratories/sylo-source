import type { ReactNode } from "react";
import type { ViewStyleProp } from "../design/styles";

export type BeamProps = {
  /** 'comet' = a lapping light segment (the pick, needs-you) · 'ring' = the closed loop rotating. */
  variant?: "comet" | "ring";
  /** Show the light at all. */
  active?: boolean;
  /** Animate the lap (only the light arbiter's top owner should move; others render static). */
  moving?: boolean;
  /** Corner radius of the shape it wraps (use the same token as the content). */
  radius?: number;
  /** Stroke width (pt). Default 2. */
  stroke?: number;
  /** Lap period (ms). Default 3600 (away from the 5 s rhythm). */
  period?: number;
  /** The content the beam goes around. */
  children?: ReactNode;
  style?: ViewStyleProp;
};
