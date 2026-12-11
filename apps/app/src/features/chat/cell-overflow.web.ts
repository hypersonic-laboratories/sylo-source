// The web: the list keeps each row's painting inside the row's box (`contain: paint` on its cell). A reaction's chip stands above its
// bubble, over the row above, so while a row shows one its cell lets it out and stands over its neighbours: the chip shows whole and takes
// clicks. Put back as the chip goes, and when the list hands the cell to another row.
import { type RefObject, useLayoutEffect } from "react";

/** While `isOver`, what the row holding `inside` draws above its own box shows over the row above. */
export function useDrawsOverRowAbove(inside: RefObject<unknown>, isOver: boolean): void {
  useLayoutEffect(() => {
    if (!isOver) return;
    let cell = inside.current as HTMLElement | null;
    // the list's cell is the nearest ancestor that sets its own containment
    while (cell && !cell.style?.contain) cell = cell.parentElement;
    if (!cell) return;
    const held = cell;
    const was = { contain: held.style.contain, zIndex: held.style.zIndex };
    held.style.contain = "layout style";
    held.style.zIndex = "1";
    return () => {
      held.style.contain = was.contain;
      held.style.zIndex = was.zIndex;
    };
  }, [inside, isOver]);
}
