export type PodRingProps = {
  /** Outer diameter (pt). */
  size: number;
  /** Stroke width (pt). */
  stroke: number;
  /** Closed-loop gradient stops (first == last). */
  colors: readonly string[];
  positions: readonly number[];
  /** Draw a flat colour instead of the gradient (offline grey). */
  solid?: string;
};
