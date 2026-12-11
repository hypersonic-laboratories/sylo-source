/**
 * What the globe shows besides the camera, as shared values the frame reads (scene.ts StateIn): the
 * picked page and its swell, the rest stepping back, a chip's pages lit and the rest receding, the
 * page under the pointer, the first moment, and the light's one pass. React sets them when its state
 * changes; nothing here re-renders while they animate. Both renderers use it.
 *
 *   const live = useGlobeLive({ model, selected, focus, hovered, reveal, reduced })
 */
import { useEffect, useMemo, useRef } from "react";
import { type SharedValue, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { duration, spring, tween } from "@/design";

import type { Group } from "../palette";
import type { GlobeCamera } from "./camera";
import type { GModel } from "./model";
import type { StateIn } from "./scene";

/** How far the rest of the globe steps back while a page is picked (its opacity). */
export const STEP_BACK = 0.5;
/** The light's one pass from you (ms): a faint track, a head that runs once, both gone after. */
const LIGHT = 900;
/** The first moment: the globe arriving (ms), within the rare tier's 900 ms choreography. */
export const REVEAL = 900;

export type GlobeLive = {
  sel: SharedValue<number>;
  selT: SharedValue<number>;
  back: SharedValue<number>;
  focus: SharedValue<number[]>;
  focusT: SharedValue<number>;
  hover: SharedValue<number>;
  reveal: SharedValue<number>;
  light: SharedValue<number>;
};

export function useGlobeLive({
  model,
  selected,
  focus,
  hovered,
  reveal,
  reduced,
  ready,
  focused,
  camera,
}: {
  model: GModel;
  selected: string | null;
  focus: Group | null;
  hovered: string | null;
  reveal: boolean;
  reduced: boolean;
  ready: boolean;
  focused: boolean;
  camera: GlobeCamera;
}): GlobeLive {
  const index = useMemo(() => new Map(model.pages.map((p, i) => [p.id, i])), [model]);
  const selIdx = selected ? (index.get(selected) ?? -1) : -1;
  const hoverIdx = hovered ? (index.get(hovered) ?? -1) : -1;
  const mask = useMemo(() => (focus ? model.pages.map((p) => (p.group === focus || p.you ? 1 : 0)) : []), [model, focus]);

  const sel = useSharedValue(selIdx);
  const selT = useSharedValue(selIdx >= 0 ? 1 : 0);
  const back = useSharedValue(selIdx >= 0 ? STEP_BACK : 1);
  const focusV = useSharedValue<number[]>(mask);
  const focusT = useSharedValue(focus ? 1 : 0);
  const hover = useSharedValue(hoverIdx);
  const revealV = useSharedValue(reveal ? 0 : 1);
  const light = useSharedValue(-1);

  // the first moment: once, on the globe's first real frame in a tab that's in front (a tab mounted
  // unseen at idle, a stage still laying out or a hidden tab at 0 × 0 never starts it unseen)
  const played = useRef(false);
  useEffect(() => {
    if (!reveal || !ready || !focused || played.current) return;
    played.current = true;
    revealV.set(0);
    revealV.set(withTiming(1, tween(reduced ? duration.crossfade : REVEAL, "linear")));
    camera.arrive();
  }, [reveal, ready, focused, reduced, revealV, camera]);

  useEffect(() => {
    sel.set(selIdx);
    back.set(withTiming(selIdx >= 0 ? STEP_BACK : 1, tween(reduced ? duration.quick : duration.fast)));
    if (selIdx < 0) {
      selT.set(withTiming(0, tween(duration.quick)));
      light.set(-1);
      return;
    }
    // the picked disc swells a little and settles (`snap`, then `settle`); never under Reduce Motion
    selT.set(0);
    selT.set(reduced ? withTiming(1, tween(duration.quick)) : withSequence(withSpring(1.3, spring("snap")), withSpring(1, spring("settle"))));
    // one Sylo Light pass from you to it (a node beam), never for your own page, never under Reduce Motion
    if (reduced || selIdx === model.you) light.set(-1);
    else {
      light.set(0);
      light.set(withTiming(1, tween(LIGHT, "inOut")));
    }
  }, [selIdx, reduced, model.you, sel, selT, back, light]);

  useEffect(() => {
    if (mask.length) focusV.set(mask);
    focusT.set(withTiming(mask.length ? 1 : 0, tween(reduced ? duration.quick : duration.fast)));
    // the mask stays while the chip's pages fade back in, then clears
    if (!mask.length) {
      const t = setTimeout(() => focusV.set([]), duration.fast + 50);
      return () => clearTimeout(t);
    }
  }, [mask, reduced, focusV, focusT]);

  useEffect(() => {
    hover.set(hoverIdx);
  }, [hoverIdx, hover]);

  return { sel, selT, back, focus: focusV, focusT, hover, reveal: revealV, light };
}

/**
 * The live state as the frame reads it, at the ambient clock `t` (s; 0 holds the lines and your glow still), with the globe being born
 * where it is (a worklet).
 */
export function stateOf(l: GlobeLive, t = 0, birth: StateIn["birth"] = null): StateIn {
  "worklet";
  return {
    t,
    birth,
    sel: l.sel.get(),
    selT: l.selT.get(),
    back: l.back.get(),
    focus: l.focus.get(),
    focusT: l.focusT.get(),
    hover: l.hover.get(),
    reveal: l.reveal.get(),
    light: l.light.get(),
  };
}
