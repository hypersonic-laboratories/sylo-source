/**
 * How much a page's disc recedes by how much it matters: a page of low importance (0 to 100 on the wire, the bar a person sets) is drawn
 * fainter, so the pages that matter stand out. From the middle up (what an unweighed page counts as) a disc is whole; below it, it fades
 * to `DIM_FLOOR` at 0, never to nothing, so a page you demoted is still there to tap.
 *
 *   dimOf(page.importance)   // 1 whole … DIM_FLOOR faintest; 1 where the page has no importance yet
 *
 * A worklet-safe number the model carries per page (./model); the scene multiplies the disc's opacity by it (./scene).
 */
export const DIM_FLOOR = 0.6;
/** From this importance up, a disc is not dimmed. */
export const DIM_FROM = 50;

export function dimOf(importance: number | undefined): number {
  if (importance === undefined || !Number.isFinite(importance)) return 1;
  if (importance >= DIM_FROM) return 1;
  return DIM_FLOOR + (1 - DIM_FLOOR) * (Math.max(0, importance) / DIM_FROM);
}
