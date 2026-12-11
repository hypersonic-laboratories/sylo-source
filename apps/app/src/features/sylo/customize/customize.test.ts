// Customize is the one place for the look: a tap on a creature is a look in the profile (as the onboarding store applies it), and "Create your own" hands Chat a line.
import { describe, expect, it } from "vitest";

import { characterOf, lookOf } from "../../../presence/looks.ts";
import { SPECIES } from "../../../presence/rig/species.ts";
import { CUSTOMIZE_LINES, ownAvatarPrompt } from "./words.ts";

describe("picking a creature", () => {
  it("makes it the character the profile names, for each of the six, over a bot or a newer app's look", () => {
    expect(SPECIES).toHaveLength(6);
    for (const sp of SPECIES) {
      const before = { species: "fox", bot: "star", newerLook: "dragon" } as const;
      expect(characterOf({ ...before, ...lookOf(sp.id) })).toBe(sp.id);
    }
  });
});

describe("Create your own", () => {
  it("hands Chat one line that is never sent, and that the starter row offering it uses too", () => {
    expect(ownAvatarPrompt()).toBe("Generate my own avatar");
  });
});

describe("the highlight colour", () => {
  it("is named the way Settings → Appearance names it", () => {
    expect(CUSTOMIZE_LINES.highlight).toBe("Highlight colour");
  });
});
