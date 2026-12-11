/**
 * The colours of a skeleton's bones, apart from the rest of Skeleton.types.ts so they are tested without the animation library (skeleton-contrast.test.ts).
 */
import { t } from "@lingui/core/macro";

import { withAlpha } from "../design/color";
import type { Theme } from "../design/theme";

/** The one label of every preview still on its way (a task tile, the live view frame): screen readers hear it the same everywhere. */
export const previewLoadingLabel = (): string => t`Loading preview`;

/**
 * The surface the bones sit on: the page's canvas, a card's surface (a step up), or `page`: a picture's own box (a task's thumbnail, a live
 * preview's frame), which is already `bg.sunken`, so its bones are a clear step further than a bone on the canvas.
 */
export type SkeletonTone = "canvas" | "card" | "page";

/**
 * The bones' colours, per theme and surface. Ramp steps, never ink at alpha: on the
 * canvas a bone is `bg.sunken`, on a card a step further (`bg.muted` in dark, where a card's surface
 * is itself a step up). The light is a lift of the same hue: in dark a cool white at 9% (the
 * reference's 6% and a little more, so it reads on #1C1C20 without turning the bone grey on grey), in
 * light near-white over the pale bone.
 */
export function boneColors(theme: Theme, tone: SkeletonTone): { bone: string; band: string[] } {
  const { colors, isDark } = theme;
  const bone = tone === "page" ? pageBone(theme) : tone === "card" && isDark ? colors.bg.muted : colors.bg.sunken;
  const [hue, peak] = isDark ? LIGHT.dark : LIGHT.light;
  return { bone, band: BAND_ALPHA.map((a) => withAlpha(hue, a * peak)) };
}

/**
 * The bone of a page's picture (a thumbnail or a preview frame, whose box is `bg.sunken` or the canvas). Light: a cool grey well under `bg.sunken`
 * (#F1F2F6), where `bg.sunken` itself read as a blank box and #DFE2EB still read only just on a white card (1.37:1 on white now, from 1.30).
 * Dark: `bg.muted`, a step over the sunken box.
 */
export function pageBone({ colors, isDark }: Pick<Theme, "colors" | "isDark">): string {
  return isDark ? colors.bg.muted : PAGE_BONE_LIGHT;
}

const PAGE_BONE_LIGHT = "#D8DCE6";

/** The light's hue and its peak alpha, per theme. */
const LIGHT = { dark: ["#D6E4FF", 0.11], light: ["#FFFFFF", 0.92] } as const;

/** The band's profile across its width: exp(−3d²), as ShimmerText's, so the light has no edge. */
export const BAND_STOPS = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];
const BAND_ALPHA = BAND_STOPS.map((s) => (s === 0 || s === 1 ? 0 : Math.exp(-3 * ((s - 0.5) * 2) ** 2)));
