/**
 * Where the globe sits in its stage and how big it is at rest, as shared values the frame reads: the
 * first real values are set at once (nothing animates as Mepedia appears); later changes (full window,
 * a resized window, the panel docking) glide there on `settle`, so the globe never jumps to a new size.
 * Reduce Motion: at once.
 *
 *   const stage = useStageMotion(cx, cy, r0, reduced)   // stage.cx / stage.cy / stage.r0
 */
import { useEffect } from "react";
import { type SharedValue, useSharedValue, withSpring } from "react-native-reanimated";

import { spring } from "@/design";

export type StageMotion = { cx: SharedValue<number>; cy: SharedValue<number>; r0: SharedValue<number> };

export function useStageMotion(cx: number, cy: number, r0: number, reduced: boolean): StageMotion {
  const x = useSharedValue(cx);
  const y = useSharedValue(cy);
  const r = useSharedValue(r0);
  const seen = useSharedValue(r0 > 0);
  useEffect(() => {
    // never from (or to) a stage that isn't real: a hidden tab lays out at 0 × 0
    if (r0 <= 0) return;
    if (!seen.get() || reduced) {
      seen.set(true);
      x.set(cx);
      y.set(cy);
      r.set(r0);
      return;
    }
    x.set(withSpring(cx, spring("settle")));
    y.set(withSpring(cy, spring("settle")));
    r.set(withSpring(r0, spring("settle")));
  }, [cx, cy, r0, reduced, x, y, r, seen]);
  return { cx: x, cy: y, r0: r };
}
