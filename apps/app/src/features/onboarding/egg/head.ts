/**
 * Where the creature's head (ears, spines, tufts) tops out, so its speech bubble sits the same small gap above every
 * creature: a tall-eared fox's and a round-headed penguin's alike. Measured from the rig's art (presence/rig,
 * AvatarSvg's ear shapes and the hedgehog's coat) in its 200-unit box, fur included.
 */
import { BODY_TOP } from "../../../presence/plush/geometry";
import type { ShapeId } from "../../../presence/plush/shapes";
import type { SpeciesArt } from "../../../presence/rig/species";

/** The topmost point of the head in the rig's 200-unit box, by its ears (the hedgehog's spines rise above its small ears). */
const TOP: Record<SpeciesArt["ears"], number> = { pointed: 21, long: 25, round: 34, tufts: 34, small: 57, none: 43 };
const SPINES_TOP = 33;

export function headTopUnits(art: Pick<SpeciesArt, "ears" | "spines">): number {
  return art.spines ? Math.min(SPINES_TOP, TOP[art.ears]) : TOP[art.ears];
}

/** The bubble's tail tip stands this far above the head (pt), and reaches this far below the bubble (its 14 pt square turned 45°). */
export const BUBBLE_GAP = 6;
const TAIL = 6 + (14 * Math.SQRT2 - 14) / 2;

/**
 * The bubble's bottom edge, as a distance up from the bottom of a screen `height` tall, for a creature in a box of
 * `box` pt standing with its feet (at `feet` of the box) on the ground at `gy`.
 */
export function bubbleBottom(art: Pick<SpeciesArt, "ears" | "spines">, height: number, gy: number, box: number, feet: number): number {
  const top = gy - box * feet + headTopUnits(art) * (box / 200);
  return height - top + BUBBLE_GAP + TAIL;
}

/** A plush bot's canvas (presence/plush) is 150 units from −40: its base, at 90 units, stands at this much of the box, on the ground. */
export const BOT_FEET = 130 / 150;

/** The same bubble's bottom edge above a plush bot whose body tops out at `bodyTop` units (presence/plush/geometry.ts BODY_TOP). */
export function botBubbleBottom(bodyTop: number, height: number, gy: number, box: number): number {
  const top = gy - box * BOT_FEET + ((bodyTop + 40) / 150) * box;
  return height - top + BUBBLE_GAP + TAIL;
}

/**
 * A filmed creature (presence/media) in its square frame, measured off every species' stills (540 px): the head tops out at 141 px and
 * the paws rest at about 472 px (the contact shadow ends at 480), the same for all six, so one frame fits them all.
 */
export const FILMED_FEET = 472 / 540;
const FILMED_TOP = 141 / 540;

/** The bubble's bottom edge above a filmed creature standing with its paws on the ground at `gy`. */
export function filmedBubbleBottom(height: number, gy: number, box: number): number {
  const top = gy - box * FILMED_FEET + FILMED_TOP * box;
  return height - top + BUBBLE_GAP + TAIL;
}

/**
 * Where what hatches stands (its feet, as a share of its box) and its bubble's bottom edge: a bot's body, a filmed creature's frame, or
 * the drawn creature's head.
 */
export function hatchlingFrame(
  bot: ShapeId | null,
  art: Pick<SpeciesArt, "ears" | "spines">,
  height: number,
  gy: number,
  box: number,
  creatureFeet: number,
  filmed = false,
): { feet: number; bubbleBottom: number } {
  if (bot) return { feet: BOT_FEET, bubbleBottom: botBubbleBottom(BODY_TOP[bot], height, gy, box) };
  if (filmed) return { feet: FILMED_FEET, bubbleBottom: filmedBubbleBottom(height, gy, box) };
  return { feet: creatureFeet, bubbleBottom: bubbleBottom(art, height, gy, box, creatureFeet) };
}
