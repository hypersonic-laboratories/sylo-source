import { describe, expect, test } from "vitest";

import { barOf } from "./bar";

describe("which tasks get a progress bar", () => {
  test("a running task always has one: its number when it says one, the line that has none otherwise", () => {
    expect(barOf("running", 40)).toEqual({ kind: "percent", percent: 40 });
    expect(barOf("running", 0)).toEqual({ kind: "percent", percent: 0 });
    expect(barOf("running", undefined)).toEqual({ kind: "working" });
  });

  test("a task waiting on you shows a number it has, and is not drawn as working without one", () => {
    expect(barOf("waiting", 60)).toEqual({ kind: "percent", percent: 60 });
    expect(barOf("waiting", undefined)).toEqual({ kind: "none" });
  });

  test("a task that is over has none, whatever number it ended on", () => {
    expect(barOf("over", 100)).toEqual({ kind: "none" });
    expect(barOf("over", undefined)).toEqual({ kind: "none" });
  });
});
