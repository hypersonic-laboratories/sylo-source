import { describe, expect, it } from "vitest";

import { afterRender, type SwitchGreeting } from "./switch-greeting";

const opened: SwitchGreeting = { seen: "bear", switched: false };

describe("choosing another look in Customize", () => {
  it("does not greet the look the page opened with (the avatar tap greets that one)", () => {
    expect(afterRender(opened, "bear", false)).toBe(opened);
    expect(opened.switched).toBe(false);
  });

  it("greets the look that was chosen", () => {
    expect(afterRender(opened, "penguin", false)).toEqual({ seen: "penguin", switched: true });
  });

  it("greets each look chosen after it, and stays asked while the same one is on", () => {
    const first = afterRender(opened, "penguin", false);
    expect(afterRender(first, "penguin", false)).toBe(first);
    expect(afterRender(first, "fox", false)).toEqual({ seen: "fox", switched: true });
  });

  it("asks for no greeting under Reduce Motion, but still takes note of the look", () => {
    expect(afterRender(opened, "penguin", true)).toEqual({ seen: "penguin", switched: false });
  });
});
