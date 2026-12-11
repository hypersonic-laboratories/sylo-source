/**
 * The plush bots' outlines as Skia paths, from their plain geometry (geometry.ts, which the web's flat twin draws too): a
 * path as it is, lobed shapes as one piece cut from their circles.
 *
 *   OUTLINES.star()        // an SkPath (JS thread; baked once by field.native.ts)
 */
import { PathOp, Skia, type SkPath } from "@shopify/react-native-skia";

import { OUTLINE, type Outline } from "./geometry";
import type { ShapeId } from "./shapes";

const svg = (d: string) => Skia.Path.MakeFromSVGString(d) ?? Skia.Path.Make();

/** The union of the outline's circles and its path, if it has one. */
function build({ d, circles }: Outline): SkPath {
  if (!circles) return d ? svg(d) : Skia.Path.Make();
  let acc: SkPath | null = d ? svg(d) : null;
  for (const [x, y, r] of circles) {
    const c = Skia.Path.Make();
    c.addCircle(x, y, r);
    acc = acc ? (Skia.Path.MakeFromOp(acc, c, PathOp.Union) ?? acc) : c;
  }
  return acc ?? Skia.Path.Make();
}

export const OUTLINES: Record<ShapeId, () => SkPath> = Object.fromEntries(
  (Object.keys(OUTLINE) as ShapeId[]).map((id) => [id, () => build(OUTLINE[id])]),
) as Record<ShapeId, () => SkPath>;
