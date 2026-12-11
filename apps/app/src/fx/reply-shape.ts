/**
 * What a reply's blocks are drawn as: its links lifted out of the words into one run of sources (features/chat/ui/source-chips `liftSources`), and, for
 * words that mounted whole, its walls split into paragraphs (./paragraphs). Pure, and every block that did not change comes back as the same object, so a
 * streamed reply's finished blocks do not draw again with each delta. `from` is each shown block's index in the parsed `blocks` (their stamps).
 */
import { liftSources, type SourceRun } from "@/features/chat/ui/source-chips";

import type { Block } from "./markdown";
import { splitWalls } from "./paragraphs";

export type Shape = { shown: Block[]; from: number[]; run: SourceRun | null };

export function shapeReply(blocks: Block[], streaming: boolean, split: boolean): Shape {
  const lifted = liftSources(blocks, streaming);
  if (!split) return { shown: lifted.blocks, from: lifted.from, run: lifted.run };
  const walls = splitWalls(lifted.blocks);
  return { shown: walls.blocks, from: walls.from.map((j) => lifted.from[j] as number), run: lifted.run };
}
