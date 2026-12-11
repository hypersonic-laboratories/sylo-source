/**
 * How wide the bar grows, as arithmetic (pure: no platform in it, so it is tested as it is). layout.ts re-exports it.
 */
import { nav } from "@/design/tokens";

/**
 * The room the divider between the docked apps and the slot's app takes beyond the apps' own places: none. It is a hairline standing in the gap that
 * already lies between two icons, so the space across it is the space between any two (with air of its own it cramped the bar).
 */
export const DIVIDER_W = 0;

/**
 * The widest a capsule of `apps` apps grows (and a divider, with the slot's app). It keeps to its apps and sits centred, as the system's bar does: a
 * few apps stretched across a wide row read as wide buttons, not a bar. On a phone the row is narrower than this and the capsule fills it.
 */
export function capsuleMax(apps: number, divider = false): number {
  return nav.pad * 2 + apps * nav.slot + (divider ? DIVIDER_W : 0);
}

/** The strip a panel leaves beside it holds the ☰ and its margins; in a window narrower than that there is no strip to stand in, and the button is not drawn. */
export function fitsAside(windowW: number, panelW: number): boolean {
  return windowW - panelW >= nav.circle + 2 * nav.side;
}
