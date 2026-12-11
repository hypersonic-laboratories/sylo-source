import { describe, expect, test } from "vitest";

import { COLORS } from "../core/theme/tokens";
import { colors } from "./tokens";

describe("src/core's screens (sign-in, the phone check, the recovery words)", () => {
  test("paint the same canvas as every other step, so a push never slides a lighter page beside it", () => {
    expect(COLORS.light.background).toBe(colors.light.bg.canvas);
    expect(COLORS.dark.background).toBe(colors.dark.bg.canvas);
  });
});
