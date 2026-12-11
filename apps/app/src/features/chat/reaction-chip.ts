// Where a reaction's chip sits on a bubble, as numbers (./reactions.tsx draws it): a round thought bubble on the bubble's top corner, on the
// side away from whoever sent it, standing mostly above the bubble, with two dots trailing down and outward. Pure, so both corners and both
// reading directions are checked without a screen.
//
//   chipPlace("end")           // on Sylo's bubble, left to right: its top right corner
//   chipPlace("start", true)   // on yours, right to left: its top right corner too
//
// The chip is drawn over the row above while it clears what stands there, and its bubble moves down to make room only when it wouldn't:
//
//   chipNeedsRoom(foot, own, "end")   // foot: what ends the row above, across; own: this bubble, across

import { knockout } from "@/design/tokens";

/** The bubble's corner the chip stands on: `end` on Sylo's bubbles (they sit at the start), `start` on yours. */
export type ChipCorner = "start" | "end";

/** The circle the emoji sits in, across. */
const CIRCLE = 34;
/** The chat's background drawn around the circle, so it reads as cut out of the bubble it overlaps (a knockout ring, design/tokens.ts). */
const RING = knockout.pill;
/** The circle's centre from the bubble's corner: this far in from its side edge, and this far above its top edge. */
const INSET = 3.5;
const RISE = 10.5;
/** The two dots: across, and their centres from the circle's, outward and down. */
const DOT = { size: 9, out: 12, down: 15 };
const SPECK = { size: 5, out: 18, down: 23 };

/** The emoji's size in the circle. */
export const CHIP_EMOJI = 19;
export const CHIP_RING = RING;

/**
 * The room a bubble with a reaction keeps above it: all of the chip that stands over the bubble's top edge, its ring too, so the chip lies
 * inside its own row whatever is above (a list row clips what leaves it).
 */
export const CHIP_ROOM = RISE + CIRCLE / 2 + RING;

/** One round part of the chip inside the chip's box: from the box's top, and from its outer edge (the one away from the bubble). */
export type ChipPart = { top: number; outer: number; size: number };

export type ChipPlace = {
  /** The side of the bubble the chip stands on, as the screen has it. */
  side: "left" | "right";
  /** The chip's box: its top from the bubble's top edge (negative is above), and how far it reaches past the bubble's side edge. */
  box: { top: number; past: number; width: number; height: number };
  /** The circle with its ring, then the two dots without one: they touch only the chat's background. */
  circle: ChipPart;
  dot: ChipPart;
  speck: ChipPart;
  /** The corner of its box the chip grows from as it lands: the one on the bubble. */
  origin: "bottom left" | "bottom right";
  /** How far the ringed circle, the part that stands above the bubble, reaches across: over the bubble from its side edge, and past it. */
  reach: { over: number; past: number };
};

export function chipPlace(corner: ChipCorner, isRTL = false): ChipPlace {
  const ringed = CIRCLE + RING * 2;
  // each part's outer edge and top, from the bubble's side edge (outward) and top edge (downward)
  const circle = { past: CIRCLE / 2 - INSET + RING, top: -CHIP_ROOM, size: ringed };
  const trail = (part: typeof DOT) => ({ past: part.out - INSET + part.size / 2, top: part.down - RISE - part.size / 2, size: part.size });
  const dot = trail(DOT);
  const speck = trail(SPECK);
  const past = Math.max(circle.past, dot.past, speck.past);
  const bottom = Math.max(circle.top + circle.size, dot.top + dot.size, speck.top + speck.size);
  const inBox = (part: { past: number; top: number; size: number }): ChipPart => ({ top: part.top - circle.top, outer: past - part.past, size: part.size });
  const side = (corner === "end") === isRTL ? "left" : "right";
  return {
    side,
    box: { top: circle.top, past, width: past + circle.size - circle.past, height: bottom - circle.top },
    circle: inBox(circle),
    dot: inBox(dot),
    speck: inBox(speck),
    origin: side === "right" ? "bottom left" : "bottom right",
    reach: { over: circle.size - circle.past, past: circle.past },
  };
}

/** A bubble across its row, from the row's left edge, with the row's width when it was measured. */
export type Extent = { left: number; right: number; width: number };
/** What ends a row, across: its last bubble, or `wide` for anything that may reach under a chip (a card, a line of words, a bubble still growing). */
export type Foot = Extent | "wide";

/** What a chip keeps between itself and the bubble that ends the row above, across. */
const CLEAR = 4;

/**
 * Whether the bubble `own` moves down to make room for its chip: when the chip, drawn over the row above, would touch or cover what ends that
 * row (`above`). Unknown counts as in the way: a row not measured yet, or measured at another width, gets room rather than a chip on its words.
 */
export function chipNeedsRoom(above: Foot | undefined, own: Extent, corner: ChipCorner, isRTL = false): boolean {
  if (above === undefined || above === "wide" || Math.abs(above.width - own.width) > 1) return true;
  const { side, reach } = chipPlace(corner, isRTL);
  const chip =
    side === "right" ? { left: own.right - reach.over, right: own.right + reach.past } : { left: own.left - reach.past, right: own.left + reach.over };
  return above.right + CLEAR > chip.left && above.left - CLEAR < chip.right;
}
