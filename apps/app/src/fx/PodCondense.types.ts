import type { SharedValue } from "react-native-reanimated";

export type PodGeometry = {
  /** Outer diameter (pt), ring included: the same `size` the SyloPresence beneath uses. */
  size: number;
  /** Ring stroke (pt). */
  stroke: number;
  /** Window (interior) diameter (pt). */
  win: number;
  /** Character square (pt), centred in the window. */
  character: number;
};

export type PodCondenseProps = PodGeometry & {
  /** Side of the square canvas (pt), centred on the pod (room for the glow and the light core). */
  canvas: number;
  /** The still to condense (an opaque frame of the clip that takes over). */
  poster: number;
  /** 0..1 linear progress of the condense: blur 24 -> 0, opacity, scale .96 -> 1. */
  condense: SharedValue<number>;
  /** 0..1 multiplier on the pod (0 once the live renderer has taken over). */
  pod: SharedValue<number>;
  /** 0..1 strength of the light core the pod condenses out of. */
  core: SharedValue<number>;
  /** Light core radius (pt). */
  coreRadius: SharedValue<number>;
  /** The window's colour (default the warm interior): a filmed poster's own backdrop, so it fills the window with no seam. */
  interior?: string;
};
