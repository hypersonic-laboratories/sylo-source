/**
 * Which face a tile has, from three facts: it has a thumbnail to draw, it could have one at all (its kind is drawn from its contents), and one is on its
 * way. Pure; ./Face.tsx draws what it says.
 *
 *   thumb      the thumbnail, stored or made
 *   loading    none yet, but one is on its way (fetched, or made by the back-fill): a quiet neutral tile, never the title-only sheet, for as long as it is
 *   designed   an item that keeps its designed face: its kind has no thumbnail, or the back-fill gave up on it
 */
export type FaceChoice = "thumb" | "loading" | "designed";

export function faceChoice(facts: { hasThumb: boolean; drawable: boolean; pending: boolean }): FaceChoice {
  if (facts.hasThumb) {
    return "thumb";
  }
  return facts.drawable && facts.pending ? "loading" : "designed";
}
