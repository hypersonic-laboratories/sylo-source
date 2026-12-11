/**
 * Where EdgeFade finds the sky's veil (./SkyVeil) without importing it: the veil draws SVG and reads the safe area, and EdgeFade is in nearly every
 * screen, so a static import would pull both into every place that draws a fade, the render tests' stand-in screens among them. ./SkyBackdrop, which
 * the app's root loads once at start, puts the veil here; until then (and wherever the root never loads) a fade on the sky is its flat colour.
 */
import type { ComponentType } from "react";

import type { FadeStop } from "./edgeFadeCurve";

export type VeilBox = { x: number; y: number; width: number; height: number };
export type SkyVeilProps = { edge: "top" | "bottom"; stops: readonly FadeStop[]; at: VeilBox };

let veil: ComponentType<SkyVeilProps> | null = null;

export function provideSkyVeil(component: ComponentType<SkyVeilProps>): void {
  veil = component;
}

export function skyVeil(): ComponentType<SkyVeilProps> | null {
  return veil;
}
