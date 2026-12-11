import { describe, expect, it } from "vitest";

import { chooseDeskWidth, DESK_MAX, DESK_MIN, desk, deskStart, deskWidth } from "./desk";

describe("the sidebar's width, as the person drags it", () => {
  it("keeps within its bounds", () => {
    expect(deskWidth(1600, 100)).toBe(DESK_MIN);
    expect(deskWidth(1600, 900)).toBe(DESK_MAX);
    expect(deskWidth(1600, 333.4)).toBe(333);
  });

  it("always leaves the page a phone's column, and never goes under its least", () => {
    // 900 wide: the rail and a 400 page leave 424
    expect(deskWidth(900, DESK_MAX)).toBe(900 - desk.rail - 400);
    // at the breakpoint the usual width is all there is
    expect(deskWidth(desk.breakpoint, DESK_MAX)).toBe(desk.width);
    expect(deskWidth(desk.breakpoint, DESK_MIN)).toBe(DESK_MIN);
  });

  it("is where the page starts while the sidebar is open", () => {
    chooseDeskWidth(360);
    try {
      expect(deskStart(1600, true)).toBe(desk.rail + 360);
      expect(deskStart(1600, false)).toBe(desk.rail);
      expect(deskStart(desk.breakpoint - 1, true)).toBeNull();
    } finally {
      chooseDeskWidth(desk.width);
    }
  });
});
