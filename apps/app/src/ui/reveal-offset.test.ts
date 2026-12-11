import { describe, expect, it } from "vitest";

import { offsetToReveal } from "./reveal-offset";

describe("offsetToReveal", () => {
  const scroll = { top: 0, viewport: 400 };

  it("leaves a field that is in view where it is", () => {
    expect(offsetToReveal({ y: 100, height: 48 }, scroll)).toBeUndefined();
  });

  it("scrolls a field under the keyboard (below the room the sheet has left) into view, with air under it", () => {
    expect(offsetToReveal({ y: 700, height: 48 }, scroll)).toBe(700 + 48 + 16 - 400);
  });

  it("scrolls a field that the keyboard's room cut off at the bottom edge", () => {
    expect(offsetToReveal({ y: 380, height: 48 }, scroll)).toBe(380 + 48 + 16 - 400);
  });

  it("scrolls up to a field above the top of what shows", () => {
    expect(offsetToReveal({ y: 300, height: 48 }, { top: 500, viewport: 400 })).toBe(284);
    expect(offsetToReveal({ y: 4, height: 48 }, { top: 500, viewport: 400 })).toBe(0);
  });

  it("leaves a long text box alone while any of it shows, and shows its top when none does", () => {
    expect(offsetToReveal({ y: 200, height: 900 }, { top: 500, viewport: 400 })).toBeUndefined();
    expect(offsetToReveal({ y: 800, height: 900 }, { top: 0, viewport: 400 })).toBe(784);
  });

  it("does nothing before the sheet has measured its room", () => {
    expect(offsetToReveal({ y: 700, height: 48 }, { top: 0, viewport: 0 })).toBeUndefined();
  });
});
