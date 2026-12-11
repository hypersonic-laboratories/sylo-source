/**
 * Which page a touch is on. A disc is drawn small (a phone's outer pages are under 30 pt across, less toward the rim) and a finger
 * is not: every page answers within a 44 pt target (TOUCH_REACH on each side of its centre) whatever its drawing's size, so the hit
 * zone and the drawing are separate things. Where two zones overlap, the page whose centre is nearest the touch wins.
 *
 * Pure worklets over a frame (./scene): the native canvas calls them on the UI thread, the web on its own.
 */
import type { Frame, NodeOut } from "./scene";

/** A touch's reach (pt) round a page's centre: a 44 pt target. */
export const TOUCH_REACH = 22;
/** A pointer's reach (pt) past a disc's own edge, where the eye is precise (the mouse). */
export const POINTER_SLOP = 4;
/** A touch's reach (pt) round a page on the far side, drawn as a dot seen through the globe: the same 44 pt target as any page, and a tap brings it round. */
export const BACK_REACH = TOUCH_REACH;
/** A touch's reach (pt) right on a far-side dot, where it wins over a front page's target that lies over it: a thumb's width on the dot you see. */
export const BACK_BODY = 10;
/** The least a far-side page's dot is drawn at (pt radius, 7 pt across): faint, but big enough for an eye to find and a thumb to aim at. */
export const BACK_DOT_MIN = 3.5;
/** A name makes its page this much nearer (its distance counts this fraction): it keeps its page over one a touch is merely near. */
const NAME_PULL = 0.5;
/** A touch's reach (pt) right on a front page, where it is as good as being on the page's name: a thumb's width. */
const BODY = 16;
/** The least opacity a page can have and still be touched: a page the first moment hasn't brought in yet is not there. */
const MIN_HIT_ALPHA = 0.05;

/**
 * The page under a point of the stage, or −1. A point is on a page in these ways, best first: on a disc (plus `slop`); on a name or
 * card the globe shows, right by a page's centre (BODY), or right on a far-side page's dot (BACK_BODY: a dot you can see is a dot you
 * can pick, even where a front page's target lies over it); within `reach` of a front page's centre; then within `reach` of a
 * far-side dot. The best kind any page has wins, and among alike the nearer does, so a touch on the empty globe (past every target)
 * is still a touch on the empty globe.
 */
export function hitAt(f: Frame, x: number, y: number, reach: number, slop = 0): number {
  "worklet";
  let best = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const n of f.front) {
    if (n.a < MIN_HIT_ALPHA || n.z < 0.02) continue;
    const dx = x - n.x;
    const dy = y - n.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const onName = Math.max(n.name, n.card) > 0.4 && x >= n.bx && x <= n.bx + n.bw && y >= n.by && y <= n.by + n.bh;
    // a name keeps its page over one that is merely near (it counts for half its distance); a page the touch is plainly by (BODY: a
    // thumb's width off its centre) is as good as a name, and among those the nearer has it
    const tier = d <= n.r + slop ? 0 : onName || (reach > 0 && d <= Math.min(reach, BODY)) ? 1 : d <= reach ? 2 : -1;
    if (tier < 0) continue;
    const score = tier * 1e6 + (tier === 1 && onName ? d * NAME_PULL : d);
    if (score < bestScore) {
      best = n.i;
      bestScore = score;
    }
  }
  for (const n of f.back) {
    if (n.a < MIN_HIT_ALPHA) continue;
    const d = Math.hypot(x - n.x, y - n.y);
    // right on a far-side dot is as good as being by a front page; within reach it comes last
    const tier = d <= Math.max(n.r + slop, Math.min(reach, BACK_BODY)) ? 1 : d <= Math.min(reach, BACK_REACH) ? 3 : -1;
    if (tier < 0) continue;
    const score = tier * 1e6 + d;
    if (score < bestScore) {
      best = n.i;
      bestScore = score;
    }
  }
  return best;
}

/** A far-side page's dot as both renderers draw it: its radius (pt) and opacity. A page that matters little or recedes is drawn fainter, but never so faint it cannot be found (a quarter as bright still reads). */
export function farDot(n: Pick<NodeOut, "r" | "a" | "z">): { r: number; a: number } {
  "worklet";
  return { r: Math.max(BACK_DOT_MIN, n.r * 0.32), a: Math.min(1, n.a * 2.4) * 0.5 * Math.min(1, -n.z / 0.15) };
}
