// The avatar set is frozen (2026-10-20): six filmed creatures, offered as they are, with no seasonal or event variants. Every avatar added is an
// obligation to film an idle, a greeting, every state clip and their transitions in both themes (tools/creature-media/motion.py), so a seventh
// is a decision for the owner, made by changing this list on purpose, and nothing wears an outfit: the clips are the plain creature's.
import { describe, expect, it } from "vitest";

import { OFFERED } from "./looks";
import { FILES } from "./media/manifest";
import { SPECIES } from "./rig/species";

const FROZEN = ["bear", "bunny", "fox", "hedgehog", "owl", "penguin"];

describe("the frozen avatar set", () => {
  it("is the six creatures", () => {
    expect(SPECIES.map((s) => s.id).sort()).toEqual(FROZEN);
    expect(Object.keys(FILES).sort()).toEqual(FROZEN);
  });

  it("offers the creatures alone", () => {
    expect([...OFFERED]).toEqual(["creatures"]);
  });

  it("has no outfit clips, in any creature's set", () => {
    const outfits = Object.values(FILES).flatMap((files) => (files ?? []).filter((f) => f.startsWith("outfit-")));
    expect(outfits).toEqual([]);
  });

  it("gives each creature an idle and a greeting in both themes", () => {
    for (const files of Object.values(FILES)) {
      for (const theme of ["light", "dark"]) {
        expect(files).toContain(`idle.${theme}.mp4`);
        expect(files).toContain(`greeting.${theme}.mp4`);
      }
    }
  });
});
