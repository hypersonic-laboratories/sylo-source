/** The rail highlight's timing and its edges' springs, as numbers (./RailHighlight.web.tsx drives it). Pure, so it is checked without a screen. */

/** How long the pointer may be off every app before the highlight goes (ms). */
export const HIGHLIGHT_GRACE = 200;
/** How long hover is ignored after the sidebar opens or closes beside the rail (ms): the drawer's spring settling. */
export const HIGHLIGHT_QUIET = 300;
export type Edge = { x: number; v: number; to: number };
export type Spring = { stiffness: number; damping: number };

/**
 * One spring edge `dt` seconds on (mass 1), in small steps so a long frame never overshoots: semi-implicit Euler, the same physics Reanimated's
 * spring runs.
 */
export function stepEdge(edge: Edge, spring: Spring, dt: number): Edge {
  let { x, v } = edge;
  let left = Math.min(dt, 1 / 20);
  while (left > 0) {
    const h = Math.min(left, 1 / 240);
    const a = -spring.stiffness * (x - edge.to) - spring.damping * v;
    v += a * h;
    x += v * h;
    left -= h;
  }
  return { x, v, to: edge.to };
}

/** At rest: within a tenth of a pixel of its place and nearly still. */
export function edgeAtRest(edge: Edge): boolean {
  return Math.abs(edge.x - edge.to) < 0.1 && Math.abs(edge.v) < 2;
}

/**
 * Which spring each edge rides for a move from `from` (top, bottom) to `to`: going down, the bottom leads on `snap` and the top follows on `settle`;
 * going up, the other way round (`lead` is `springs.snap`, `trail` `springs.settle`).
 */
export function edgeSprings(
  from: { top: number; bottom: number },
  to: { top: number; bottom: number },
  lead: Spring,
  trail: Spring,
): { top: Spring; bottom: Spring } {
  const down = to.top + to.bottom > from.top + from.bottom;
  return down ? { top: trail, bottom: lead } : { top: lead, bottom: trail };
}
