import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({ t: (s: TemplateStringsArray) => s[0] }));

import { CATALOGUE_GROUPS, CATALOGUE_TITLES, catalogue, groupCounts, searchCatalogue } from "./catalogue";

describe("the app catalogue", () => {
  it("lists every Composio app, once each, with a site to ask its icon of", () => {
    const apps = catalogue();
    expect(apps.length).toBeGreaterThan(1500);
    expect(new Set(apps.map((a) => a.id)).size).toBe(apps.length);
    for (const app of apps) {
      expect(app.host, app.id).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
      expect(CATALOGUE_GROUPS).toContain(app.group);
    }
  });

  it("leaves out the connectors this build connects itself", () => {
    const ids = new Set(catalogue().map((a) => a.id));
    for (const own of ["gmail", "googlecalendar", "slack", "notion", "github", "dropbox"]) expect(ids.has(own)).toBe(false);
  });

  it("holds Ramp once, through its MCP server, and says how a person signs in to it", () => {
    const ramp = catalogue().filter((a) => a.name === "Ramp");
    expect(ramp.map((a) => [a.id, a.access, a.group])).toEqual([["ramp_mcp", "open", "money"]]);
  });

  it("counts the groups that have an app, in their order, and every app is in one", () => {
    const counts = groupCounts();
    expect(counts.reduce((n, c) => n + c.count, 0)).toBe(catalogue().length);
    expect(counts.map((c) => c.group)).toEqual(CATALOGUE_GROUPS.filter((g) => counts.some((c) => c.group === g)));
    for (const c of counts) expect(CATALOGUE_TITLES[c.group]).not.toBe("");
  });

  it("searches by every word of a name, names that start with it first, accents and case ignored", () => {
    const apps = catalogue();
    expect(searchCatalogue(apps, "RAMP")[0]?.id).toBe("ramp_mcp");
    expect(searchCatalogue(apps, "  ").length).toBe(apps.length);
    expect(searchCatalogue(apps, "zzzzqq")).toEqual([]);
    const two = searchCatalogue(apps, "google analytics");
    expect(two.every((a) => a.haystack.includes("google") && a.haystack.includes("analytics"))).toBe(true);
  });
});
