// Which earned stickers (and which locked silhouettes) are drawn as their filmed image: only while the creatures are filmed, and only for an id the species' set has (the
// celebration's peel follows the same answer, so its flap is cut to the image's outline exactly when the image is what shows).
import { describe, expect, it } from "vitest";

import { earnedStickerImage, lockedStickerImage } from "./image";

describe("earnedStickerImage", () => {
  it("is drawn in code when the creatures are drawn, whatever the set has", () => {
    expect(earnedStickerImage("drawn", "fox", "hello-imported")).toBeNull();
  });

  it("is drawn in code for an id no set has (a newer catalog's)", () => {
    expect(earnedStickerImage("filmed", "fox", "hello-from-the-future")).toBeNull();
  });
});

describe("lockedStickerImage", () => {
  it("is drawn (no image) when the creatures are drawn, or for an id no set has", () => {
    expect(lockedStickerImage("drawn", "fox", "hello-imported")).toBeNull();
    expect(lockedStickerImage("filmed", "fox", "hello-from-the-future")).toBeNull();
  });
});
