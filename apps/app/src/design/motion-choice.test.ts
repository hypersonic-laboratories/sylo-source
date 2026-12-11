import { describe, expect, it } from "vitest";

import { livingLevel, MOTION_CHOICES, motionChoiceOf, motionLevel, typingMotion } from "./motion-choice";

describe("motionLevel", () => {
  it("follows the system when the person has not chosen", () => {
    expect(motionLevel(false, "system")).toBe("full");
    expect(motionLevel(true, "system")).toBe("calm");
  });

  it("lets the person's own word win either way", () => {
    // a Mac with Reduce Motion on, and Full chosen in the app: Sylo moves
    expect(motionLevel(true, "full")).toBe("full");
    expect(motionLevel(false, "full")).toBe("full");
    // a device that asks for nothing, and Reduced chosen in the app: Sylo holds still
    expect(motionLevel(false, "reduce")).toBe("calm");
    expect(motionLevel(true, "reduce")).toBe("calm");
  });

  it("never moves the scenery for a person whose system asks for reduced motion unless they chose Full", () => {
    for (const choice of MOTION_CHOICES) {
      expect(motionLevel(true, choice) === "full").toBe(choice === "full");
    }
  });
});

describe("motionChoiceOf", () => {
  it("keeps the three choices and reads anything else as the system's", () => {
    expect(MOTION_CHOICES.map(motionChoiceOf)).toEqual(["system", "reduce", "full"]);
    for (const junk of [undefined, null, "", "none", "FULL", 1, true, {}]) {
      expect(motionChoiceOf(junk)).toBe("system");
    }
  });
});

describe("typingMotion", () => {
  it("waves at full, pulses when calm, and rests when its screen is out of sight", () => {
    expect(typingMotion("full", true)).toBe("wave");
    expect(typingMotion("calm", true)).toBe("pulse");
    expect(typingMotion("full", false)).toBe("still");
    expect(typingMotion("calm", false)).toBe("still");
  });
});

describe("livingLevel", () => {
  it("is full unless the person chose Reduced, whatever the device asks", () => {
    expect(livingLevel("system")).toBe("full");
    expect(livingLevel("full")).toBe("full");
    expect(livingLevel("reduce")).toBe("calm");
  });

  it("does not hold Sylo's signs of life still for a Mac with Reduce Motion on, while the scenery does follow it", () => {
    // the system's flag is not even an input: a device with Reduce Motion on gets the scenery calm (motionLevel) and a Sylo that moves
    expect(motionLevel(true, "system")).toBe("calm");
    expect(livingLevel("system")).toBe("full");
    expect(typingMotion(livingLevel("system"), true)).toBe("wave");
    expect(typingMotion(livingLevel("reduce"), true)).toBe("pulse");
  });
});
