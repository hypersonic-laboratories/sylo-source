// Lab's skill set against the Hub's content in this repository. It reads the source tree, so only Node runs it, not the edge's workerd run.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LAB_SKILLS } from "./mode-skills.ts";

describe("lab's skill set", () => {
  it("opens each guide with its title, and covers or keeps every skill the Hub has, each once", () => {
    for (const guide of LAB_SKILLS.guides) {
      expect(guide.body.startsWith(`# ${guide.title}\n`), guide.id).toBe(true);
    }
    const hub = readdirSync(new URL("../../../apps/hub/content/skills/", import.meta.url)).sort();
    const offered = [...LAB_SKILLS.hubSkills, ...LAB_SKILLS.guides.flatMap((guide) => guide.covers)];
    expect([...offered].sort()).toEqual(hub);
    expect(new Set(offered).size).toBe(offered.length);
  });
});
