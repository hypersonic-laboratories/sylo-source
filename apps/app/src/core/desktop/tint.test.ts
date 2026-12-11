import { describe, expect, it } from "vitest";

import { isLight } from "./tint.ts";

describe("the title bar's tint", () => {
  it("tells a light backdrop from a dark one", () => {
    expect(isLight("#FFFFFF")).toBe(true);
    expect(isLight("#EAE5E0")).toBe(true);
    expect(isLight("#0B0B0C")).toBe(false);
    expect(isLight("#23211e")).toBe(false);
  });
});
