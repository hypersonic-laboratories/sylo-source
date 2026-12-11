import { describe, expect, it } from "vitest";

import { slotCentre } from "./slot";

describe("the hero's slot", () => {
  it("sits half the hero below the spacer's bottom edge", () => {
    expect(slotCentre({ y: 20, height: 100 }, 208)).toBe(224);
  });

  it("moves up with the spacer when the window gets shorter, so the hero never stays over the words", () => {
    const tall = slotCentre({ y: 20, height: 230 }, 208);
    const short = slotCentre({ y: 20, height: 0 }, 208);
    expect(short).toBeLessThan(tall);
    expect(tall - short).toBe(230);
  });
});
