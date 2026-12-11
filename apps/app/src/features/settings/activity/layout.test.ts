// The loading placeholder takes the column's width: percent-width bones in a block that hugs its content draw 0 px wide.
import { describe, expect, it } from "vitest";

import { LOADING_BLOCK, NOTE_BLOCK } from "./layout";

describe("the loading placeholder", () => {
  it("stretches across the column, so its percent-width bones have a width", () => {
    expect(LOADING_BLOCK.alignItems).toBe("stretch");
  });

  it("is not the left-hugging block that notes use", () => {
    expect(NOTE_BLOCK.alignItems).toBe("flex-start");
    expect(LOADING_BLOCK.alignItems).not.toBe(NOTE_BLOCK.alignItems);
  });
});
