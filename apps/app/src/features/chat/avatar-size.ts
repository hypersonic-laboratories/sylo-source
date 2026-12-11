/**
 * The avatar's size at the top of Chat (Settings → Appearance → Avatar size): Small, Medium, Large, Extra large (the
 * default), or Hidden. Pure, no React.
 *
 *   Small 44 · Medium 56 · Large 68 · Extra large 80 · Hidden (the name pill alone), at an 800 pt tall screen
 *
 * Each is drawn at that size times a scale that follows the screen's height, 1 up to 800 pt
 * and then in proportion to 1.25 (`avatarScale`): a 924 pt phone draws Extra large at 92.
 *
 * The header follows the size (ChatHeader.tsx): the bust is drawn at `bust`, the name pill tucks
 * `tuck` under its lower edge, and the glass buttons at the edges sit `buttonTop` below the bar's top
 * padding, so their centre is level with the bust's (or, hidden, with the resting pill's). The
 * transcript's top inset follows by itself: Chat learns the header's height from its layout.
 */

export type AvatarSize = "small" | "medium" | "large" | "xlarge" | "hidden";

export const DEFAULT_AVATAR_SIZE: AvatarSize = "xlarge";

/** In the order the list shows them. */
export const AVATAR_SIZES: readonly { id: AvatarSize; name: string }[] = [
  { id: "small", name: "Small" },
  { id: "medium", name: "Medium" },
  { id: "large", name: "Large" },
  { id: "xlarge", name: "Extra large" },
  { id: "hidden", name: "Hidden" },
];

/** The bust's size in points at the base screen height (800 pt). */
export const BUST_PT: Record<Exclude<AvatarSize, "hidden">, number> = { small: 44, medium: 56, large: 68, xlarge: 80 };

/** The screen height (pt) at which the sizes above are drawn as they stand, and the largest a taller screen scales them. */
export const BASE_SCREEN_H = 800;
const MAX_SCALE = 1.25;

/** How much a screen of this height (pt) draws the sizes larger: none up to 800, then in proportion, to a quarter more. */
export function avatarScale(screenHeight: number): number {
  return Math.min(Math.max(screenHeight / BASE_SCREEN_H, 1), MAX_SCALE);
}

/** How far the name pill's top tucks under the bust's lower edge. */
export const PILL_TUCK = 6;

/** The name's line height at the default text size (footnote's 18 pt): the pill's tuck is drawn for words this tall. */
export const PILL_NAME_H = 18;

/**
 * How far the pill's top tucks under the bust for a name `nameH` points tall (0 until measured): the whole tuck while the name is the default size, none once
 * the text is larger (the pill is then taller, its words and the status line under them are bigger, and they never ride up over the bust).
 */
export function pillTuck(tuck: number, nameH: number): number {
  return nameH > PILL_NAME_H + 0.5 ? 0 : tuck;
}

/**
 * The resting pill's height at the default text size (footnote's 18 pt line + 7 pt above and below) with a bust above it. Hidden, the pill is
 * stretched to the buttons' height (`pillMinH`), so it and the circles are one row.
 */
export const PILL_REST_H = 32;

export type HeaderGeometry = {
  /** The bust's size, or null when hidden. */
  bust: number | null;
  /** How far the pill's top tucks under the bust (0 with no bust). */
  tuck: number;
  /** Room above the pill (0 always: with a bust it tucks under it, hidden it shares the buttons' row from the same top). */
  pillTop: number;
  /** The resting pill's least height: the buttons' size when hidden (one row with the circles), 0 with a bust (the name's own padding). */
  pillMinH: number;
  /** The glass buttons' top, from the bar's top padding: their centre level with the bust's; hidden, their top is the pill's. */
  buttonTop: number;
};

/**
 * Where the header's pieces go for a size; `hit` is the buttons' size (layout.hit, 44), `screenHeight` the screen's (pt; the base height when not
 * given). Unknown sizes read as the default.
 */
export function headerGeometry(size: string | undefined | null, hit: number, screenHeight: number = BASE_SCREEN_H): HeaderGeometry {
  const id = avatarSize(size);
  if (id === "hidden") {
    // one row: the pill and the circles start at the same top, and the resting pill is as tall as a circle
    return { bust: null, tuck: 0, pillTop: 0, pillMinH: hit, buttonTop: 0 };
  }
  const bust = Math.round(BUST_PT[id] * avatarScale(screenHeight));
  return { bust, tuck: PILL_TUCK, pillTop: 0, pillMinH: 0, buttonTop: (bust - hit) / 2 };
}

/** A stored size, or the default for one this build doesn't know. */
export function avatarSize(size: string | undefined | null): AvatarSize {
  return AVATAR_SIZES.some((s) => s.id === size) ? (size as AvatarSize) : DEFAULT_AVATAR_SIZE;
}

/** The gap the pill keeps from the buttons beside it, when it shares their row. */
export const PILL_SIDE_GAP = 8;
/** The narrowest the pill gets beside the buttons (its words then truncate). */
export const PILL_MIN_W = 96;

/** Where the name pill stands with the bust hidden: on the bar's middle (`centred`), or, only where no pill of a readable width fits there, centred in the free gap. */
export type PillPlace =
  | { readonly mode: "centred"; readonly maxW: number }
  | { readonly mode: "gap"; readonly maxW: number; readonly start: number; readonly end: number };

/**
 * The name pill, bust hidden: it shares the circles' row, so it must never stand under one. It is on the bar's middle, to the pixel, whenever the room
 * that leaves is a readable pill: the room is symmetric about the middle, twice the distance from the middle to the nearer edge of the nearer-reaching
 * cluster, less the gap on both sides (the name is cut to it, up to `cap`). Only where that room is under PILL_MIN_W (a phone's crowded end reaches the middle)
 * does it move: into the free gap between the clusters, centred there, the gap less the air on both sides its widest, the room kept at each end as
 * `start` and `end` (the pill's margins). Never over a circle, and always PILL_SIDE_GAP from each.
 * `bar` is the bar's width, `leadRight` where the leading cluster ends, `trailLeft` where the trailing one starts (0 for either when it isn't there or
 * hasn't been measured: that side asks for nothing). Nothing measured: the centred pill at `cap`.
 */
export function pillPlace(bar: number, leadRight: number, trailLeft: number, cap: number): PillPlace {
  const fromStart = leadRight > 0 ? leadRight : 0;
  const fromEnd = trailLeft > 0 && bar > 0 ? Math.max(0, bar - trailLeft) : 0;
  if (bar <= 0 || (fromStart === 0 && fromEnd === 0)) return { mode: "centred", maxW: cap };
  const room = Math.floor(bar - 2 * (Math.max(fromStart, fromEnd) + PILL_SIDE_GAP));
  if (room >= PILL_MIN_W) return { mode: "centred", maxW: Math.min(cap, room) };
  const start = fromStart + PILL_SIDE_GAP;
  const end = fromEnd + PILL_SIDE_GAP;
  return { mode: "gap", maxW: Math.max(0, Math.min(cap, Math.floor(bar - start - end))), start, end };
}
