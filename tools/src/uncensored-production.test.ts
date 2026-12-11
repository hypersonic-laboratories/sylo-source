// OpenUncensored states no zero-retention commitment, so it is approved for dev and staging only: production's edge configuration names nothing of Uncensored.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Uncensored on production", () => {
  it("has no UNCENSORED_* in the production environment of the edge's wrangler.jsonc", () => {
    const text = readFileSync(new URL("../../apps/edge/wrangler.jsonc", import.meta.url), "utf8");
    const start = text.indexOf('"production": {');
    expect(start).toBeGreaterThan(0);
    expect(text.slice(start)).not.toContain("UNCENSORED");
  });
});
