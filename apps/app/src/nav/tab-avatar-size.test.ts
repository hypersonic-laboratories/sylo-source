import { describe, expect, it } from "vitest";

import { desk } from "./sylonav/desk";
import { TAB_AVATAR, tabAvatarPt } from "./tab-avatar-size";

describe("the tab face's size", () => {
  it("is the Appearance size, and 56 at the default and where nothing was chosen", () => {
    expect(TAB_AVATAR).toBe(56);
    expect(tabAvatarPt("small")).toBe(36);
    expect(tabAvatarPt("medium")).toBe(44);
    expect(tabAvatarPt("large")).toBe(52);
    expect(tabAvatarPt("xlarge")).toBe(56);
    expect(tabAvatarPt(null)).toBe(56);
    expect(tabAvatarPt(undefined)).toBe(56);
  });

  it("is nothing where the person hid it, whatever the cap", () => {
    expect(tabAvatarPt("hidden")).toBe(0);
    expect(tabAvatarPt("hidden", desk.face)).toBe(0);
  });

  it("caps the face at the rail's: Extra large draws at the cap, a smaller size keeps its own", () => {
    expect(tabAvatarPt("xlarge", 48)).toBe(48);
    expect(tabAvatarPt("large", 48)).toBe(48);
    expect(tabAvatarPt("medium", 48)).toBe(44);
    expect(tabAvatarPt("small", 48)).toBe(36);
  });

  it("leaves a title row's face at 56 whatever the default cap (the phones do not pass one)", () => {
    for (const size of ["small", "medium", "large", "xlarge"] as const) expect(tabAvatarPt(size)).toBe(tabAvatarPt(size, TAB_AVATAR));
    expect(tabAvatarPt("xlarge", 1000)).toBe(56);
  });

  it("draws the rail's Extra large face at desk.face, with the same air each side of it in its slot", () => {
    expect(tabAvatarPt("xlarge", desk.face)).toBe(desk.face);
    expect((desk.rail - tabAvatarPt("xlarge", desk.face)) / 2).toBe(14);
  });
});
