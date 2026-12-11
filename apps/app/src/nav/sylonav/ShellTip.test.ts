import { describe, expect, it } from "vitest";

import { TIP_DELAY, TIP_WARM, tipAnchor, tipSide } from "./shell-tip";

const box = { left: 10, top: 100, right: 54, bottom: 144, width: 44, height: 44 };

describe("the shell's tooltip", () => {
  it("stands off the middle of the side it is asked for, a gap away", () => {
    expect(tipAnchor(box, "right")).toEqual({ x: 62, y: 122 });
    expect(tipAnchor(box, "left")).toEqual({ x: 2, y: 122 });
    expect(tipAnchor(box, "bottom")).toEqual({ x: 32, y: 152 });
    expect(tipAnchor(box, "top")).toEqual({ x: 32, y: 92 });
  });

  it("goes beside by default, mirrored in a right-to-left page, and keeps an asked-for top or bottom", () => {
    expect(tipSide(undefined, false)).toBe("right");
    expect(tipSide(undefined, true)).toBe("left");
    expect(tipSide("bottom", true)).toBe("bottom");
    expect(tipSide("top", false)).toBe("top");
  });

  it("waits before the first one and keeps a short warm window after", () => {
    expect(TIP_DELAY).toBe(400);
    expect(TIP_WARM).toBe(300);
  });
});
