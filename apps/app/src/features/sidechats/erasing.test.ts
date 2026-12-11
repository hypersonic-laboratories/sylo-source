import { describe, expect, it } from "vitest";
import { settleErasing } from "./erasing";

describe("settleErasing", () => {
  it("hides a chat while its erasure is asked for, and lets the ask go once it's erased", () => {
    expect(settleErasing(["side-1"], { erasing: ["side-1"], erased: [] })).toEqual({ left: ["side-1"], reask: [], hidden: new Set(["side-1"]) });
    expect(settleErasing(["side-1"], { erasing: [], erased: ["side-1"] })).toEqual({ left: [], reask: [], hidden: new Set(["side-1"]) });
  });

  it("asks again for a chat a restart left unerased", () => {
    expect(settleErasing(["side-1", "side-2"], { erasing: ["side-2"], erased: [] }).reask).toEqual(["side-1"]);
  });

  it("hides a chat another device erased", () => {
    expect(settleErasing([], { erasing: [], erased: ["side-3"] }).hidden).toEqual(new Set(["side-3"]));
  });
});
