// The strip's buttons are 48 dp in the layout itself (a hit slop does not show in an Android bounds read, and an ancestor clips an overhang) and the strip looks as it did.
import { describe, expect, it } from "vitest";

import { hit, progress, strip, TARGET } from "./upload-targets";

describe("the upload strip's touch targets", () => {
  it("are at least 48 dp tall and wide, in the layout", () => {
    expect(TARGET).toBeGreaterThanOrEqual(48);
    expect(hit.tryAgain.minHeight).toBeGreaterThanOrEqual(48);
    expect(hit.tryAgain.minWidth).toBeGreaterThanOrEqual(48);
    expect(hit.cancel.height).toBeGreaterThanOrEqual(48);
    expect(hit.cancel.minWidth).toBeGreaterThanOrEqual(48);
    expect(hit.dismiss.width).toBeGreaterThanOrEqual(48);
    expect(hit.dismiss.height).toBeGreaterThanOrEqual(48);
  });

  it("overhang nothing: no negative margin, which an Android ancestor clips to the strip's own bounds", () => {
    for (const one of Object.values(hit))
      for (const [key, value] of Object.entries(one)) if (key.startsWith("margin")) expect(value as number).toBeGreaterThanOrEqual(0);
  });

  it("sit in a job that is itself 48 dp: the bar is inside the line's box and nothing pulls the next job up, so no ancestor clips the button's bounds", () => {
    // the bar spans the line's free bottom: below the 20 dp text centred in the line, the old 6 dp gap, 4 dp tall
    expect(progress.trackBottom + 4 + strip.belowLine + 20 + strip.lineExtra / 2).toBe(TARGET);
    expect(progress.trackBottom).toBeGreaterThanOrEqual(0);
    expect(progress.nextJob.marginTop).toBeGreaterThanOrEqual(0);
  });

  it("keep the strip's look: the room the line adds is taken back from the gaps below and between", () => {
    expect(strip.lineExtra).toBe(28);
    expect(strip.pad - strip.lineExtra / 2).toBe(0);
    expect(strip.belowLine - strip.lineExtra / 2).toBe(-8);
  });
});
