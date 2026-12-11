// Your Sylo's look as one id for the profile, and back: a creature, a bot over the creature kept under it, or a look this app can't draw.
import { describe, expect, it } from "vitest";

import { BOT_SET, botFrame, characterOf, isChosen, lookOf, OFFERED, plushStateFor, shownSet } from "./looks.ts";
import { SHAPE_IDS } from "./plush/shapes.ts";
import { STATES } from "./rig/pose.ts";
import { SPECIES } from "./rig/species.ts";

describe("a look", () => {
  it("is named by the bot when one is chosen, otherwise by the creature", () => {
    expect(characterOf({ species: "fox", bot: null })).toBe("fox");
    expect(characterOf({ species: "fox", bot: "star" })).toBe("star");
    expect(isChosen({ species: "fox", bot: "star" }, "fox")).toBe(false);
    expect(isChosen({ species: "fox", bot: "star" }, "star")).toBe(true);
  });

  it("is named by a newer app's look this one keeps, over the creature or bot drawn in its place", () => {
    expect(characterOf({ species: "fox", bot: null, newerLook: "dragon" })).toBe("dragon");
    expect(characterOf({ species: "fox", bot: "star", newerLook: "dragon" })).toBe("dragon");
    expect(characterOf({ species: "fox", bot: "star", newerLook: null })).toBe("star");
  });

  it("read back from a profile: a creature clears the bot, a bot keeps the creature, anything else changes nothing", () => {
    for (const sp of SPECIES) expect(lookOf(sp.id)).toEqual({ species: sp.id, bot: null, newerLook: null });
    for (const id of SHAPE_IDS) expect(lookOf(id)).toEqual({ bot: id, newerLook: null });
    expect(lookOf("dragon")).toBeUndefined();
    expect(lookOf("toString")).toBeUndefined();
    expect(lookOf("")).toBeUndefined();
  });

  it("offers six bots, every one a shape the app draws, none named like a creature", () => {
    expect(BOT_SET).toHaveLength(6);
    expect(new Set(BOT_SET).size).toBe(6);
    for (const id of BOT_SET) {
      expect(SHAPE_IDS).toContain(id);
      expect(SPECIES.map((s) => s.id)).not.toContain(id);
    }
  });
});

describe("a bot in your Sylo's place", () => {
  it("takes the rig's state's nearest pose: it works, thinks, is happy, needs you, sleeps and talks where the creature does", () => {
    expect(plushStateFor("working")).toBe("working");
    expect(plushStateFor("thinking")).toBe("thinking");
    expect(plushStateFor("wave")).toBe("happy");
    expect(plushStateFor("happy")).toBe("happy");
    expect(plushStateFor("needsYou")).toBe("needsYou");
    expect(plushStateFor("guard")).toBe("needsYou");
    expect(plushStateFor("sleeping")).toBe("sleeping");
    expect(plushStateFor("offline")).toBe("sleeping");
    expect(plushStateFor("phoneTalk")).toBe("talking");
    expect(plushStateFor("phone")).toBe("idle");
    expect(plushStateFor("idle")).toBe("idle");
    for (const st of STATES) expect(plushStateFor(st), st).toMatch(/^(idle|working|sleeping|thinking|happy|talking|needsYou)$/);
  });

  it("fills a round window as a creature does: drawn larger, centred across, a little up, its base inside the rim", () => {
    const f = botFrame(100);
    expect(f.size).toBeCloseTo(130);
    expect(f.left).toBeCloseTo(-15);
    expect(f.top).toBeLessThan(f.left);
    // its base (90 units of a 150-unit canvas from −40) above the window's bottom
    expect(f.top + ((90 + 40) / 150) * f.size).toBeLessThan(100);
  });
});

describe("the sets offered", () => {
  it("offers the creatures alone for now", () => {
    expect(OFFERED).toEqual(["creatures"]);
  });

  it("shows the creatures even to a person whose look is a bot, or a caller asking for the bots", () => {
    expect(shownSet("bots")).toBe("creatures");
    expect(shownSet(undefined)).toBe("creatures");
  });

  it("shows the bots again once they're offered", () => {
    expect(shownSet("bots", ["creatures", "bots"])).toBe("bots");
    expect(shownSet(undefined, ["creatures", "bots"])).toBe("creatures");
  });

  it("keeps a bot already chosen readable as the profile's look", () => {
    expect(lookOf("star")).toEqual({ bot: "star", newerLook: null });
  });
});
