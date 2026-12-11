import { describe, expect, it } from "vitest";

import { inMepedia, visitAfter } from "./visit";

describe("a visit to the Mepedia tab", () => {
  it("is the tab's front and anything opened from it", () => {
    expect(["/mepedia", "/mepedia/tiago", "/mepedia/sources/abc"].map(inMepedia)).toEqual([true, true, true]);
    expect(["/chat", "/mepedia-x", "/things/mepedia", "/memory"].map(inMepedia)).toEqual([false, false, false, false]);
  });

  it("counts once on entering, not on moving about inside", () => {
    let v = { count: 4, inside: false };
    v = visitAfter(v, "/mepedia");
    expect(v).toEqual({ count: 5, inside: true });
    v = visitAfter(visitAfter(v, "/mepedia/tiago"), "/mepedia");
    expect(v.count).toBe(5);
  });

  it("counts again after another tab was in front", () => {
    let v = visitAfter({ count: 0, inside: false }, "/mepedia");
    v = visitAfter(v, "/chat");
    expect(v).toEqual({ count: 1, inside: false });
    expect(visitAfter(v, "/mepedia").count).toBe(2);
  });
});
