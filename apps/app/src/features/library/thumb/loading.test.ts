// The face a tile has while its thumbnail is on its way: a thumbnail when there is one, a quiet loading face while one is expected, the designed face otherwise.
import { describe, expect, it } from "vitest";

import { faceChoice } from "./loading";

describe("faceChoice", () => {
  it("is the thumbnail whenever there is one", () => {
    expect(faceChoice({ hasThumb: true, drawable: true, pending: true })).toBe("thumb");
    expect(faceChoice({ hasThumb: true, drawable: false, pending: false })).toBe("thumb");
  });
  it("is loading for a drawable item whose thumbnail is on its way, never the title-only sheet", () => {
    expect(faceChoice({ hasThumb: false, drawable: true, pending: true })).toBe("loading");
  });
  it("is the designed face once the back-fill gave up, and for a kind that has no thumbnail", () => {
    expect(faceChoice({ hasThumb: false, drawable: true, pending: false })).toBe("designed");
    expect(faceChoice({ hasThumb: false, drawable: false, pending: true })).toBe("designed");
  });
});
