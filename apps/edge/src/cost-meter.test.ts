import { describe, expect, it } from "vitest";
import { CostMeter, costKind } from "./cost-meter.ts";

describe("the cost meter", () => {
  it("says nothing of an event under the threshold, and names the kinds an event opened most, by count since its mark", () => {
    const meter = new CostMeter();
    meter.opened("message", 100);
    const mark = meter.mark();
    meter.opened("message", 2048);
    meter.sealed("note", 1024);
    expect(meter.since(mark)).toBeUndefined();
    for (let n = 0; n < 30; n += 1) {
      meter.opened(n % 3 === 0 ? "note" : "message", 1024);
    }
    expect(meter.since(mark)).toEqual({ opens: 31, seals: 1, open_kb: 32, seal_kb: 1, kinds: "message:21,note:10", seal_kinds: "note:1" });
  });

  it("names a context by its record kind, else by what it is for", () => {
    expect(costKind({ use: "record", kind: "note" })).toBe("note");
    expect(costKind({ use: "blob" })).toBe("blob");
  });
});
