import { isRetired, STICKERS, stickerFor } from "@sylo/protocol/client/stickers";
import { describe, expect, it } from "vitest";

import { devStickers } from "./dev";

describe("the celebration's dev triggers", () => {
  it("plays one sticker by id", () => {
    expect(devStickers("link-mac", undefined, 5)).toEqual([{ id: "link-mac", at: 5 }]);
  });

  it("plays a sample run of n, every one a catalog sticker, in order", () => {
    const run = devStickers(undefined, "6", 100);
    expect(run.map((each) => each.at)).toEqual([100, 101, 102, 103, 104, 105]);
    expect(run[0]?.id).toBe("hello-connected");
    for (const each of run) {
      expect(stickerFor(each.id)).toBeDefined();
      expect(isRetired(each.id)).toBe(false);
    }
    expect(new Set(run.map((each) => each.id)).size).toBe(6);
  });

  it("plays quiet ones for the summary", () => {
    expect(devStickers(undefined, "quiet", 0)).toHaveLength(7);
    expect(devStickers(undefined, "quiet-2", 0)).toEqual([
      { id: "hello-connected", at: 0, quiet: true },
      { id: "hello-imported", at: 1, quiet: true },
    ]);
  });

  it("asks nothing of nonsense, and never more than the catalog", () => {
    expect(devStickers(undefined, undefined, 0)).toEqual([]);
    expect(devStickers(undefined, "lots", 0)).toEqual([]);
    expect(devStickers(undefined, "0", 0)).toEqual([]);
    // the sample is the whole catalog still awarded, and never a retired one
    expect(
      devStickers(undefined, "999", 0)
        .map((each) => each.id)
        .sort(),
    ).toEqual(STICKERS.map((each) => each.id).sort());
  });
});
