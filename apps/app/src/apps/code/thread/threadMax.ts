import { layout } from "@/design/tokens";
import { dockMax } from "@/features/chat/column";

/** The one side gutter a Remote row and the composer stand in from their box: Row.tsx and the composer pad both read it, so a bubble's edge is the capsule's. */
export const THREAD_GUTTER = layout.gutter.compact;

/**
 * The widest one Remote row's box and the composer's pad go, for a transcript column of `colMax`. Each carries its own 16 dp gutter (Row.tsx for the rows, the pad for the
 * composer), so both are capped at the column plus its two gutters and their content edges are the same at every width. Main chat keeps its gutter on the list instead and caps
 * rows at `colMax` inside it: the same content width.
 */
export function threadMax(colMax: number): number {
  return dockMax(colMax);
}

/**
 * How far a row's content (and the composer's capsule) stands in from a `pageW` wide page's edge: the side room of the capped box, then the gutter. A row box capped
 * at `colMax` (the column less its gutters) instead of `threadMax` lost a second gutter here, which put bubbles at 32 dp on a phone while the capsule stood at 16.
 */
export function threadEdge(pageW: number, colMax: number): number {
  return Math.max(0, (pageW - Math.min(pageW, threadMax(colMax))) / 2) + THREAD_GUTTER;
}
