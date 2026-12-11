import type { ViewStyleProp } from "../design/styles";

export type FogProps = {
  width: number;
  height: number;
  /** Corner radius of the fogged area (matches the card inset). */
  radius?: number;
  /** Fog colour (the surface it sits on) as hex. */
  base: string;
  /** The lighter mist drifting in it, hex. */
  mist: string;
  /** Ink for the blurred word shapes under the frost (hex). Shapes only, never the real words. */
  ink?: string;
  /** Rows and columns of words under the frost (default 12 × 2), and the well's top/bottom inset. */
  rows?: number;
  cols?: number;
  inset?: number;
  /** Lift the fog completely (Reduce Motion "Show words" toggle, VoiceOver action). */
  revealed?: boolean;
  /** Animate the slow drift (ambient gate applies). */
  moving?: boolean;
  /** Change this number to refog everything at once (blur/background hygiene). */
  resetKey?: number;
  /** Fires when any words become visible / all are fogged again (on change only). */
  onVisibleChange?: (visible: boolean) => void;
  /** Dev: run a scripted wipe (`?autoplay=wipe`). */
  script?: "wipe" | null;
  style?: ViewStyleProp;
};

/** Timing (ms) shared by both renderers. */
export const FOG = {
  /** A wiped patch stays clear this long… */
  hold: 3000,
  /** …then refogs from its edges inward over this long. */
  refog: 900,
  /** Finger brush radius (pt). */
  brush: 30,
  /** The frost's opacity over the shapes [light, dark] (frost, not an opaque slab). */
  frost: [0.8, 0.72],
  /** The one "breath" of light across the frost on first view: the wipe's affordance. */
  breath: 1200,
} as const;
