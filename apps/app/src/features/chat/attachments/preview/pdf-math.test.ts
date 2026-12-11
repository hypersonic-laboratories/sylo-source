import { describe, expect, it } from "vitest";

import { renderWidth } from "./pdf-math";

describe("the width a PDF page is drawn at", () => {
  it("is twice the screen's pixels across, so a pinch stays sharp", () => {
    expect(renderWidth(360, 3)).toBe(2000);
    expect(renderWidth(300, 1)).toBe(600);
  });

  it("is never below 200 nor above the renderer's cap", () => {
    expect(renderWidth(40, 1)).toBe(200);
    expect(renderWidth(900, 4)).toBe(2000);
  });
});
