import { describe, expect, it } from "vitest";

import { ONE_LINE } from "./oneLine";
import { IMPORTANCE_STEPS } from "./weight";

describe("a step's word", () => {
  it("is laid out on one line that clips, so the last word of 'A lot' can never wrap out of sight", () => {
    expect(ONE_LINE).toEqual({ numberOfLines: 1, ellipsizeMode: "clip" });
    // the words the matters card shows are all short enough for one line
    for (const step of IMPORTANCE_STEPS) expect(step.label.length).toBeLessThanOrEqual(10);
  });
});
