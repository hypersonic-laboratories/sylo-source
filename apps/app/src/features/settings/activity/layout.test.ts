// The loading placeholder takes the column's width: percent-width bones in a block that hugs its content draw 0 px wide.
import { describe, expect, it } from "vitest";

import { LOADING_BLOCK } from "./layout";

describe("the loading placeholder", () => {
  it("stretches across the column, so its percent-width bones have a width", () => {
    expect(LOADING_BLOCK.alignItems).toBe("stretch");
  });
});
