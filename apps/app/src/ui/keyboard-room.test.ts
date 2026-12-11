import { describe, expect, it } from "vitest";

import { keyboardRoom } from "./keyboard-room";

describe("keyboardRoom", () => {
  it("is how far the keyboard reaches into the frame, and nothing once it is below", () => {
    expect(keyboardRoom(2400, 1500)).toBe(900);
    expect(keyboardRoom(1500, 1500)).toBe(0);
    expect(keyboardRoom(1500, 2400)).toBe(0);
  });
});
