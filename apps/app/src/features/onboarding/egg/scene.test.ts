import { describe, expect, it } from "vitest";

import { colors } from "@/design/tokens";
import { eggLook } from "./palette";
import { eggScene } from "./scene";

describe("the egg screen's colours", () => {
  for (const scheme of ["dark", "light"] as const) {
    it(`${scheme}: a filmed creature's scene is the theme's canvas, and its window is a different colour, so the circle shows`, () => {
      const room = colors[scheme].creature.pill;
      const s = eggScene(colors[scheme].bg.canvas, true, room);
      expect(s.canvas).toBe(colors[scheme].bg.canvas);
      expect(s.frame).toBe(room);
      expect(s.frame).not.toBe(s.canvas);
    });
    it(`${scheme}: a drawn creature has no window: its frame is the canvas`, () => {
      const s = eggScene(colors[scheme].bg.canvas, false, colors[scheme].creature.pill);
      expect(s.frame).toBe(s.canvas);
    });
  }

  it("dark is the app's near-black, and the egg is measured against it", () => {
    const s = eggScene(colors.dark.bg.canvas, true, colors.dark.creature.pill);
    expect(s.canvas).toBe("#0B0B0C");
    const look = eggLook({ body: "#C9A27A", light: "#F2D9B8" }, true, s.canvas);
    expect(look.edgeAlpha).toBeLessThanOrEqual(0.1);
  });
});
