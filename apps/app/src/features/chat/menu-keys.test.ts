import { describe, expect, it } from "vitest";
import { menuStep } from "./menu-keys";

describe("menuStep", () => {
  it("moves down and right to the next item, and wraps from the last to the first", () => {
    expect(menuStep("ArrowDown", 0, 5)).toBe(1);
    expect(menuStep("ArrowRight", 2, 5)).toBe(3);
    expect(menuStep("ArrowDown", 4, 5)).toBe(0);
  });

  it("moves up and left to the previous item, and wraps from the first to the last", () => {
    expect(menuStep("ArrowUp", 3, 5)).toBe(2);
    expect(menuStep("ArrowLeft", 1, 5)).toBe(0);
    expect(menuStep("ArrowUp", 0, 5)).toBe(4);
  });

  it("starts at the first item going down and the last going up when nothing is focused", () => {
    expect(menuStep("ArrowDown", -1, 5)).toBe(0);
    expect(menuStep("ArrowRight", -1, 5)).toBe(0);
    expect(menuStep("ArrowUp", -1, 5)).toBe(4);
    expect(menuStep("ArrowLeft", -1, 5)).toBe(4);
  });

  it("goes to the ends with Home and End", () => {
    expect(menuStep("Home", 3, 5)).toBe(0);
    expect(menuStep("End", 1, 5)).toBe(4);
  });

  it("leaves every other key, and an empty menu, alone", () => {
    expect(menuStep("Tab", 1, 5)).toBeNull();
    expect(menuStep("Enter", 1, 5)).toBeNull();
    expect(menuStep("a", 1, 5)).toBeNull();
    expect(menuStep("ArrowDown", -1, 0)).toBeNull();
  });
});
