import { describe, expect, it } from "vitest";

import { playerKey } from "./playerKey";

describe("playerKey", () => {
  it("is one key per species, clip and theme when nothing owns it (iOS, web)", () => {
    expect(playerKey("hedgehog", "idle", "light", null)).toBe("hedgehog|idle|light");
    expect(playerKey("hedgehog", "idle", "light", null)).toBe(playerKey("hedgehog", "idle", "light", null));
    expect(playerKey("hedgehog", "idle", "dark", null)).not.toBe(playerKey("hedgehog", "idle", "light", null));
  });

  it("gives each owner its own on Android, where a player draws on one view and the other would be black", () => {
    const a = playerKey("hedgehog", "working", "light", ":r1:");
    const b = playerKey("hedgehog", "working", "light", ":r2:");
    expect(a).not.toBe(b);
    expect(a).not.toBe(playerKey("hedgehog", "working", "light", null));
    expect(a).toBe(playerKey("hedgehog", "working", "light", ":r1:"));
  });
});
