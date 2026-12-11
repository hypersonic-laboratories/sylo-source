/**
 * How a sticker sits on the page, in numbers (StickerArt, ./StickerImage, ./StickerImage.web read these; pure, so they are tested).
 *
 * - Earned: raised like a real sticker. Two shadows under it: a tight contact shadow where its edge meets the page and a soft ambient one
 *   a little lower; lighter in dark mode (a black shadow on a dark page reads as a smudge, not depth). Pressed in the book, it lifts: the
 *   ambient shadow drops further and spreads. Over it, a thin light along its top edge and a faint shade along its bottom one, so the
 *   white die-cut reads as a raised edge rather than a flat outline.
 * - Locked: the filmed sticker as one flat ink shape, the creature's silhouette (ink at 12% on light, the pale ink at 18% on dark), no
 *   border, no shine.
 *
 * `blur` is the CSS blur radius (pt); Skia's shadow takes a sigma, half of it (`skiaBlur`).
 */
import { withAlpha } from "../../../design/color";
import type { Scheme } from "../../../design/tokens";

export type ShadowLayer = { readonly dy: number; readonly blur: number; readonly opacity: number };
export type StickerShadows = { readonly contact: ShadowLayer; readonly ambient: ShadowLayer };

const SHADOWS: Record<Scheme, StickerShadows> = {
  light: { contact: { dy: 1, blur: 1.5, opacity: 0.22 }, ambient: { dy: 4.5, blur: 9, opacity: 0.14 } },
  dark: { contact: { dy: 1, blur: 1.5, opacity: 0.16 }, ambient: { dy: 4.5, blur: 9, opacity: 0.1 } },
};

/** Pressed in the book: the ambient shadow this much lower, wider and darker. */
const LIFT = { dy: 3.5, blur: 5, opacity: 0.04 };

/** The two shadows under an earned sticker, for the scheme; `lifted` while it's pressed. */
export function stickerShadows(scheme: Scheme, lifted = false): StickerShadows {
  const base = SHADOWS[scheme];
  if (!lifted) return base;
  const { ambient } = base;
  return { contact: base.contact, ambient: { dy: ambient.dy + LIFT.dy, blur: ambient.blur + LIFT.blur, opacity: ambient.opacity + LIFT.opacity } };
}

/** The same shadows as a CSS filter (the web), contact first. */
export function cssStickerShadow({ contact, ambient }: StickerShadows): string {
  const one = ({ dy, blur, opacity }: ShadowLayer) => `drop-shadow(0 ${dy}px ${blur}px rgba(0,0,0,${opacity}))`;
  return `${one(contact)} ${one(ambient)}`;
}

/** A layer's blur as Skia's sigma. */
export function skiaBlur(layer: ShadowLayer): number {
  return layer.blur / 2;
}

/**
 * The light along the top edge and the shade along the bottom, as vertical gradient stops over the sticker's box (0 top, 1 bottom), laid
 * on the image's own alpha. Very subtle: the white border catches the light, it doesn't glow.
 */
export const EDGE_LIGHT = {
  colors: ["rgba(255,255,255,0.55)", "rgba(255,255,255,0)", "rgba(0,0,0,0)", "rgba(0,0,0,0.06)"],
  positions: [0, 0.14, 0.86, 1],
} as const;

/** The locked silhouette's ink strength: 12% on light, 18% on dark. */
export function lockedOpacity(scheme: Scheme): number {
  return scheme === "dark" ? 0.18 : 0.12;
}

/** The locked silhouette's colour: the scheme's ink (`ink`, a hex token) at the locked strength. */
export function silhouetteColor(ink: string, scheme: Scheme): string {
  return withAlpha(ink, lockedOpacity(scheme));
}
