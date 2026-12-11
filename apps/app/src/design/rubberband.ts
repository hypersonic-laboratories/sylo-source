// Rubber-band: past an edge a drag moves what it holds less the further it goes, as iOS's scroll views do. Apart from motion.ts (which
// needs Reanimated) so the arithmetic is tested in Node; motion.ts exports both.

/** What shows for a drag `overshoot` past an edge, on a view `dimension` long: never as far as `dimension` itself. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  "worklet";
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** The overshoot that shows as `stretched`: where a drag picks up a view held, or springing back, past its edge. */
export function unrubberband(stretched: number, dimension: number, constant = 0.55): number {
  "worklet";
  // the band nears `dimension` and never reaches it; past half of it (where only a spring's overshoot goes) a grab picks up from half
  const s = Math.min(Math.abs(stretched), dimension / 2);
  return (Math.sign(stretched) * s * dimension) / (constant * (dimension - s));
}
