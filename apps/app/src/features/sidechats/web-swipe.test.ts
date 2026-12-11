import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { swipeIntent } from "./web-swipe";

describe("swipeIntent", () => {
  it("opens after a clearly sideways move to the right", () => {
    expect(swipeIntent(24, 3)).toBe("go");
    expect(swipeIntent(60, -11)).toBe("go");
  });
  it("waits while the move is small", () => {
    expect(swipeIntent(10, 4)).toBe("pending");
    expect(swipeIntent(-5, 0)).toBe("pending");
  });
  it("gives the move to the list once it goes up or down, and never opens on a leftward move", () => {
    expect(swipeIntent(10, 13)).toBe("abandon");
    expect(swipeIntent(30, -20)).toBe("abandon");
    expect(swipeIntent(-13, 0)).toBe("abandon");
  });
  it("closes after a clearly sideways move to the left, and not to the right", () => {
    expect(swipeIntent(-24, 3, -1)).toBe("go");
    expect(swipeIntent(-10, 4, -1)).toBe("pending");
    expect(swipeIntent(13, 0, -1)).toBe("abandon");
    expect(swipeIntent(-10, 13, -1)).toBe("abandon");
  });
});
