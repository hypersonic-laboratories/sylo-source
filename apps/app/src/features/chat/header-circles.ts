/**
 * The header's trailing glass circles, in order. The main chat shows the helpers icon alone (plus Chats and New chat where a build has them);
 * Search is not a circle: it is in the sidebar, and in a side chat's ⋯ menu (features/sidechats/menu-items.ts). A side chat shows the helpers
 * icon and the ⋯, and nothing else: it has no Chats or New chat. Three circles there (148 pt) don't fit beside the bust in 135 pt.
 */
export type TrailingCircle = "helpers" | "helpers2" | "chats" | "new" | "uncensored" | "ghost" | "more";

/** `moreHelpers` is a second helpers-slot circle beside the first (Remote's thread: the session's Background tasks), counted with the ⋯ too so the bar's fit leaves the bust clear of all three; a side chat's ⋯ header never has it. */
export function trailingCircles(has: {
  helpers?: boolean;
  moreHelpers?: boolean;
  chats?: boolean;
  newChat?: boolean;
  more?: boolean;
  ghost?: boolean;
  /** Uncensored mode's toggle: left of the ghost or the ⋯, so the bar holds two circles in a side chat (the helpers icon has moved to the leading edge there). */
  uncensored?: boolean;
}): TrailingCircle[] {
  // A new side chat that may still be a ghost shows the ghost where the ⋯ would stand: an empty chat has nothing to search, rename or pin yet, and the bar keeps two circles.
  if (has.ghost) return [has.helpers && "helpers", has.moreHelpers && "helpers2", has.uncensored && "uncensored", "ghost"].filter(Boolean) as TrailingCircle[];
  if (has.more) return [has.helpers && "helpers", has.moreHelpers && "helpers2", has.uncensored && "uncensored", "more"].filter(Boolean) as TrailingCircle[];
  return [has.helpers && "helpers", has.moreHelpers && "helpers2", has.chats && "chats", has.newChat && "new"].filter(Boolean) as TrailingCircle[];
}

/**
 * Where the header's pieces stand at the width the bar has. The circles are never dropped: the menu leads, the tasks button and the compose
 * glyph trail (header-circles above), at every width. What gives way is the middle, in this order: the edge air (24 to 12 pt below
 * `COMPACT_BAR`), the bust's centring (it stands in the gap between the two clusters, off the centre by their difference), and last the bust
 * itself (the name pill alone, its words cut, in that gap). A phone at 150% zoom is 260 pt wide, and 195 pt at 200%.
 */
export const COMPACT_BAR = 340;
export const COMPACT_EDGE = 12;
/** The circles' size, the air between two of them, and the air kept between a cluster and the bust. */
const HIT = 44;
const CIRCLE_GAP = 8;
const BUST_AIR = 6;

export type BarFit = {
  /** The air at each end of the bar, before the safe area. */
  readonly edge: number;
  /** `centred`: the bust on the bar's middle; `between`: in the gap between the clusters; `none`: no bust, the pill alone. */
  readonly bust: "centred" | "between" | "none";
  /** With `between`: the room each cluster takes from the middle (the middle's padding). */
  readonly start: number;
  readonly end: number;
  /** The widest the pill may be with the bust, in the room it has. */
  readonly pillMax: number;
};

/**
 * `bar`: the bar's width (0 before it is measured: the usual fit). `bust`: its size, or null when hidden in Settings. `lead` and `trail`: how many
 * circles each cluster holds. `edge`: the air at each end at a wide bar. `inset`: the safe area at each side.
 */
export function barFit(a: {
  bar: number;
  bust: number | null;
  lead: number;
  trail: number;
  edge: number;
  inset: { left: number; right: number };
  pillCap: number;
}): BarFit {
  const edge = a.bar > 0 && a.bar < COMPACT_BAR ? Math.min(a.edge, COMPACT_EDGE) : a.edge;
  const start = a.lead > 0 ? Math.max(edge, a.inset.left) + a.lead * HIT + BUST_AIR : BUST_AIR;
  const end = a.trail > 0 ? Math.max(edge, a.inset.right) + a.trail * HIT + (a.trail - 1) * CIRCLE_GAP + BUST_AIR : BUST_AIR;
  const whole = { edge, start: 0, end: 0, pillMax: a.pillCap };
  if (a.bar <= 0 || a.bust === null) return { ...whole, bust: a.bust === null ? "none" : "centred" };
  if (a.bar - 2 * Math.max(start, end) >= a.bust) return { ...whole, bust: "centred" };
  const gap = a.bar - start - end;
  if (gap >= a.bust) return { edge, bust: "between", start, end, pillMax: Math.max(0, Math.min(a.pillCap, Math.floor(gap))) };
  return { ...whole, bust: "none" };
}
