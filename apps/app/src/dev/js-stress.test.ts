import { describe, expect, it } from "vitest";

import { startJsStress } from "./js-stress";

describe("the rig's busy JS thread", () => {
  it("does nothing unless asked, and for a spec that cannot block", () => {
    expect(startJsStress(undefined)).toBeNull();
    expect(startJsStress("")).toBeNull();
    expect(startJsStress("400")).toBeNull();
    expect(startJsStress("500:400")).toBeNull();
  });

  it("starts for a block shorter than its period, and stops", () => {
    const stop = startJsStress("10:50");
    expect(stop).toBeTypeOf("function");
    stop?.();
  });
});
