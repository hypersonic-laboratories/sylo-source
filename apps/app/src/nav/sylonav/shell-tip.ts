/** Where the shell's tooltip goes and when (./ShellTip.web.tsx): pure, so it can be tested. */

/** The first wait, and the window after a hide in which the next one shows at once. */
export const TIP_DELAY = 400;
export const TIP_WARM = 300;
/** Between the button and the bubble. */
const GAP = 8;

export type Side = "right" | "left" | "bottom" | "top";

/** Where the bubble's anchor point goes for a button's box: the middle of the edge it stands off, a gap away. Pure, for tests. */
export function tipAnchor(
  box: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  side: Side,
): { x: number; y: number } {
  if (side === "bottom") return { x: box.left + box.width / 2, y: box.bottom + GAP };
  if (side === "top") return { x: box.left + box.width / 2, y: box.top - GAP };
  if (side === "left") return { x: box.left - GAP, y: box.top + box.height / 2 };
  return { x: box.right + GAP, y: box.top + box.height / 2 };
}

/** The side a button asks for (`data-tip-side`, the side by default), mirrored in a right-to-left page: the rail stands at the right there, and its names go left. */
export function tipSide(asked: string | undefined, rtl: boolean): Side {
  if (asked === "bottom" || asked === "top") return asked;
  return rtl ? "left" : "right";
}
