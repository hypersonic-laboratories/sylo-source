import { describe, expect, it } from "vitest";

import { GREETING, loops, ONE_SHOTS, REACTIONS, reactionShot, shotFor, TRANSITIONS } from "./names";

describe("reactionShot", () => {
  it("plays the reaction's own one-shot", () => {
    expect(reactionShot("❤️")).toBe("react-love");
    expect(reactionShot("❤")).toBe("react-love");
    expect(reactionShot("😂")).toBe("react-laugh");
    expect(reactionShot("👍")).toBe("react-yes");
    expect(reactionShot("😮")).toBe("react-wow");
    expect(reactionShot("🎉")).toBe("react-cheer");
  });

  it("reads past skin tones, and plays yes for any other emoji", () => {
    expect(reactionShot("👍🏽")).toBe("react-yes");
    expect(reactionShot("🙏")).toBe("react-yes");
    expect(reactionShot("🔥")).toBe("react-yes");
  });
});

describe("shotFor", () => {
  it("holds guard and offline still, and waves once onto idle", () => {
    expect(shotFor("guard")).toEqual({ still: "guard", loop: null });
    expect(shotFor("offline")).toEqual({ still: "idle", loop: null, grey: true });
    expect(shotFor("wave")).toEqual({ still: "idle", loop: "idle", once: "wave" });
    expect(shotFor("phoneTalk")).toEqual({ still: "phoneTalk", loop: "phoneTalk" });
    expect(shotFor("covering")).toEqual({ still: "covering", loop: "covering" });
  });
});

describe("the clips", () => {
  it("go through idle both ways for every loop but idle", () => {
    expect(TRANSITIONS).toContain("idle-to-working");
    expect(TRANSITIONS).toContain("needsYou-to-idle");
    expect(TRANSITIONS).not.toContain("idle-to-idle");
    expect(TRANSITIONS).toContain("idle-to-covering");
    expect(TRANSITIONS).toContain("covering-to-idle");
    expect(TRANSITIONS).toHaveLength(16);
  });

  it("know which loop", () => {
    expect(loops("sleeping")).toBe(true);
    expect(loops("greeting")).toBe(false);
    expect(loops("react-love")).toBe(false);
    expect(loops("idle-to-working")).toBe(false);
  });
});

describe("the greeting", () => {
  it("is a one-shot of its own, not a loop and not a reaction", () => {
    expect(GREETING).toBe("greeting");
    expect(ONE_SHOTS).toContain(GREETING);
    expect(ONE_SHOTS).toContain("wave");
    expect(new Set(ONE_SHOTS).size).toBe(ONE_SHOTS.length);
    expect(REACTIONS as readonly string[]).not.toContain(GREETING);
    expect(loops(GREETING)).toBe(false);
  });

  it("is not a rig state: the state still shows the creature's own loop", () => {
    expect(shotFor("idle")).toEqual({ still: "idle", loop: "idle" });
    expect(shotFor("wave")).toEqual({ still: "idle", loop: "idle", once: "wave" });
  });
});
