import type { SharedValue } from "react-native-reanimated";

import type { WashIntensity } from "../design/tokens";

export type SkyProps = {
  /** Wash strength: 'hero' (Arrival, unlock), 'section' (Today top 40%), 'panel'. */
  intensity?: WashIntensity;
  /** Animate the drift (subject to the ambient gate: Reduce Motion, background). Default true. */
  moving?: boolean;
  /** Render at all. Default true. */
  active?: boolean;
  /** How far down the wash reaches, 0..1 of the height (1 = full bleed, 0.4 = top 40%). */
  fade?: number;
  /** Overall light multiplier 0..1 (e.g. Arrival dims the sky to 0.4 once the CTA lands). */
  gain?: number | SharedValue<number>;
  /** Radial bloom 0..1 from `origin` (Arrival: the sky blooms from the logo). Default 1 (fully open). */
  reveal?: number | SharedValue<number>;
  /** Bloom origin in 0..1 of the canvas. Default centre-top third. */
  origin?: { x: number; y: number };
  /** Drift speed multiplier (Arrival slows the sky after the CTA). Default 1. */
  speed?: number;
};
