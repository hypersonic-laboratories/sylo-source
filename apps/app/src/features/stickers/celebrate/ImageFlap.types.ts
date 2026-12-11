/** The backing's flap over a filmed sticker, cut to the image's own outline (./ImageFlap, ./ImageFlap.web). */
export type ImageFlapProps = {
  /** The sticker's bundled image (../art/image.ts): its opaque pixels are where the flap shows. */
  source: number;
  /** The side of the square it's drawn in (pt). */
  size: number;
  /** How far the fold line reaches from the box's top-right corner along each edge (units of the 120-unit box). */
  leg: number;
};

/** The art's box (units). */
export const BOX = 120;

/** The backing's paper: lit at the corner, shaded toward the fold (the drawn flap's stops, ./Peel.tsx). */
export const PAPER = [
  { offset: 0, color: "#FFFFFF" },
  { offset: 0.7, color: "#ECE8E1" },
  { offset: 1, color: "#CFC9BF" },
] as const;
