/**
 * Where a message's pill of reactions, its full picker and its menu open on a computer (./HoverActions.tsx), in the window's points. Pure, so a
 * test walks them to every edge: each opens by its button, on the side there is room, and never past the window's edges.
 *
 * - The pill opens over the React button, its start a little before the button's; under it where there is no room over it.
 * - The picker hangs under the pill (over it, where there is no room under), starting where the pill starts.
 * - The menu hangs under its button, its end at the button's end (or, opened by a right-click, from the pointer); over it where there is no room.
 */

export type Rect = { left: number; top: number; right: number; bottom: number };
export type Size = { width: number; height: number };
export type Spot = { left: number; top: number };

/** Kept off the window's edges. */
export const EDGE = 8;
/** Between a button and what it opens. */
export const GAP = 8;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Inside the window: never past its far edge, and never before its near one (a window smaller than the box shows the box's start). */
function inside(left: number, top: number, box: Size, view: Size): Spot {
  return { left: clamp(left, EDGE, Math.max(EDGE, view.width - box.width - EDGE)), top: clamp(top, EDGE, Math.max(EDGE, view.height - box.height - EDGE)) };
}

/** The pill: over the button where it fits, else under it. `above`: which it is, for the picker under (or over) it. */
export function pillPlace(button: Rect, pill: Size, view: Size): Spot & { above: boolean } {
  const over = button.top - GAP - pill.height;
  const above = over >= EDGE;
  const spot = inside(button.left - 6, above ? over : button.bottom + GAP, pill, view);
  return { ...spot, above };
}

/** The picker: on the side of the pill away from the button, else on the other side; its start at the pill's. */
export function pickerPlace(pill: Spot & { above: boolean }, pillSize: Size, picker: Size, view: Size): Spot {
  const under = pill.top + pillSize.height + GAP;
  const over = pill.top - GAP - picker.height;
  const fitsUnder = under + picker.height <= view.height - EDGE;
  const fitsOver = over >= EDGE;
  // a pill over its button wants the picker over it too (the button stays in sight); one under its button, under it
  const top = pill.above ? (fitsOver ? over : fitsUnder ? under : EDGE) : fitsUnder ? under : fitsOver ? over : EDGE;
  return inside(pill.left, top, picker, view);
}

/** The menu: under its button, ending at its end; over it where there is no room under. A point (a right-click): from the point. */
export function menuPlace(from: Rect | { x: number; y: number }, menu: Size, view: Size): Spot {
  if ("x" in from) {
    const left = from.x + menu.width + EDGE <= view.width ? from.x : from.x - menu.width;
    const top = from.y + menu.height + EDGE <= view.height ? from.y : from.y - menu.height;
    return inside(left, top, menu, view);
  }
  const under = from.bottom + 6;
  const top = under + menu.height <= view.height - EDGE ? under : from.top - 6 - menu.height;
  return inside(from.right - menu.width, top, menu, view);
}
