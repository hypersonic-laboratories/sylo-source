import { describe, expect, it } from "vitest";
import { isLookShaped, LOOK_SCOPES } from "./look.ts";

describe("what reads as a routine that only looks", () => {
  it("is any of the four scopes with no allowance and no skill", () => {
    expect(isLookShaped({ scopes: ["core"] })).toBe(true);
    expect(isLookShaped({ scopes: [...LOOK_SCOPES] })).toBe(true);
    expect(isLookShaped({ scopes: ["connectors", "profile"], skills: [] })).toBe(true);
  });

  it("is not one with an allowance, a skill, or a scope past the four", () => {
    expect(isLookShaped({ scopes: ["core"], allow: "abc" })).toBe(false);
    expect(isLookShaped({ scopes: ["core"], skills: [{ name: "plan", hash: "a".repeat(64) }] })).toBe(false);
    for (const scope of ["files", "vault", "routine", "browser", ""]) {
      expect(isLookShaped({ scopes: ["core", scope] }), scope).toBe(false);
    }
  });
});
