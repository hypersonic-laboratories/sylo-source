import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { blockN } from "./fixture";
import { foldFrame } from "./useThread";
import type { BlocksFrame } from "./wire";

const frame = (seq: number, ids: number[], more: Partial<BlocksFrame> = {}): BlocksFrame => ({ epoch: 1, seq, blocks: ids.map((n) => blockN(n)), ...more });

describe("frames heard while the tab is hidden", () => {
  it("fold into one frame that holds every block once and the newest cursor", () => {
    let held: BlocksFrame[] = [];
    for (const f of [frame(1, [1, 2]), frame(2, [2, 3]), frame(3, [4])]) held = foldFrame(held, f);
    expect(held).toHaveLength(1);
    expect(held[0]?.blocks.map((b) => b.id)).toEqual([1, 2, 3, 4].map((n) => blockN(n).id));
    expect(held[0]?.seq).toBe(3);
  });

  it("a reset replaces what came before it", () => {
    let held = foldFrame(foldFrame([], frame(1, [1])), frame(2, [2]));
    held = foldFrame(held, frame(3, [9], { reset: true }));
    expect(held).toHaveLength(1);
    expect(held[0]?.blocks.map((b) => b.id)).toEqual([blockN(9).id]);
  });

  it("a refusal stands alone", () => {
    const held = foldFrame(foldFrame([], frame(1, [1])), { epoch: 1, seq: 1, blocks: [], refused: { code: "offline" } });
    expect(held).toHaveLength(2);
  });
});
