import type { ReactNode } from "react";
import type { SharedValue } from "react-native-reanimated";

import type { ViewStyleProp } from "../design/styles";

export type ShieldTraceProps = {
  width: number;
  height: number;
  /** 0..1: how much of the outline is drawn. Both halves start at the top centre and meet at the tip. */
  progress: SharedValue<number>;
  /** Stroke width (pt). Default 2. */
  stroke?: number;
  /** The amount, inside the shield. */
  children?: ReactNode;
  style?: ViewStyleProp;
};

/**
 * A wide crest (a shield you can set a price in): flat top with soft corners, straight sides to
 * ~half height, then curving to a tip. Returned as two halves that both START at the top centre,
 * so trimming `end = progress` draws the outline down both sides at once and closes it at the tip.
 */
export function shieldHalves(w: number, h: number, inset: number): [string, string] {
  const s = inset;
  const r = Math.min(22, w * 0.12);
  const cx = w / 2;
  const right = [
    `M${cx} ${s}`,
    `L${w - s - r} ${s}`,
    `Q${w - s} ${s} ${w - s} ${s + r}`,
    `L${w - s} ${h * 0.46}`,
    `C${w - s} ${h * 0.74} ${cx + w * 0.22} ${h * 0.9} ${cx} ${h - s}`,
  ].join(" ");
  const mirror = (x: number) => w - x;
  const left = [
    `M${cx} ${s}`,
    `L${mirror(w - s - r)} ${s}`,
    `Q${mirror(w - s)} ${s} ${mirror(w - s)} ${s + r}`,
    `L${mirror(w - s)} ${h * 0.46}`,
    `C${mirror(w - s)} ${h * 0.74} ${mirror(cx + w * 0.22)} ${h * 0.9} ${cx} ${h - s}`,
  ].join(" ");
  return [left, right];
}
