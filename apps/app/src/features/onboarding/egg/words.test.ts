// The greeting is the app's line in the creature's voice, for each case of what is known; the screen reader hears each stage once.
import { describe, expect, it } from "vitest";

import { stagesOf } from "./machine";
import { eggLabel, hatchedLine, hello, stageLine } from "./words";

describe("the hello", () => {
  it("greets, then says who it is and to ask, in two short lines", () => {
    const h = hello();
    expect(h.title).toBe("Nice to meet you.");
    expect(h.lines).toHaveLength(2);
    for (const line of h.lines) expect(line.length, line).toBeLessThanOrEqual(110);
  });

  it("does not repeat the welcome screen's words", () => {
    const said = ["everyday tasks", "personal AI"];
    const all = [hello().title, ...hello().lines].join(" ").toLowerCase();
    for (const words of said) expect(all).not.toContain(words);
  });

  it("is never an assistant, agent or bot, and uses a name once it has one, tidying its spaces", () => {
    expect([hello().title, ...hello().lines].join(" ")).not.toMatch(/assistant|agent|\bbot\b/i);
    expect(hello("Maple").lines[0]).toContain("I’m Maple.");
    expect(hello("  Professor  Wigglesworth ").lines[0]).toContain("I’m Professor Wigglesworth.");
    expect(hello("   ").lines[0]).toContain("I’m your Sylo.");
  });
});

describe("what a screen reader hears", () => {
  it("a different line for each stage on the way, and one for the last", () => {
    for (const twin of ["full", "calm"] as const) {
      const n = stagesOf(twin);
      const lines = Array.from({ length: n }, (_, i) => stageLine(i + 1, n));
      expect(lines[0]).toBe("It cracked.");
      expect(lines[n - 1]).toBe("It’s about to hatch.");
      expect(new Set(lines.slice(0, n - 1)).size).toBeGreaterThanOrEqual(2);
    }
  });

  it("the egg is labelled as the Sylo's, and the hatch says who hatched and its greeting", () => {
    expect(eggLabel("Maple")).toBe("Maple’s egg");
    expect(eggLabel("")).toBe("your Sylo’s egg");
    expect(hatchedLine("Maple", "Nice to meet you.")).toBe("Maple hatched. Nice to meet you.");
    expect(hatchedLine("", "Nice to meet you.")).toBe("Your Sylo hatched. Nice to meet you.");
  });
});
