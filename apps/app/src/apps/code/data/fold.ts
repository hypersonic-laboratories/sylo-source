import { upsertBlocks } from "./history";
import type { BlocksFrame } from "./wire";

/** Frames heard while the tab is hidden, kept as few as they can be: a reset replaces what came before it, the rest merge into the frame before them, a refusal stands alone. */
export function foldFrame(held: readonly BlocksFrame[], f: BlocksFrame): BlocksFrame[] {
  const last = held.at(-1);
  if (f.reset) return [f];
  if (last === undefined || f.refused || last.refused) return [...held, f];
  const hasMoreBefore = f.hasMoreBefore ?? last.hasMoreBefore;
  return [
    ...held.slice(0, -1),
    {
      ...last,
      epoch: f.epoch,
      seq: f.seq,
      blocks: upsertBlocks(last.blocks, f.blocks) as BlocksFrame["blocks"],
      ...(f.state ? { state: f.state } : null),
      ...(hasMoreBefore === undefined ? null : { hasMoreBefore }),
    },
  ];
}
