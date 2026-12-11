// The testing-only fixtures stay off a build that has no pod apps (store and production).
import { describe, expect, it, vi } from "vitest";

describe("the Hub's unlisted fixture", () => {
  it("adds one unlisted pod entry in a testing build and nothing in any other", async () => {
    const catalogue = { souls: [], skills: [], apps: [{ id: "x", title: "X" }], withdrawn: [] } as never;
    vi.resetModules();
    vi.doMock("@/release", () => ({ RELEASE: { podBundles: true } }));
    const on = await import("./dev-fixture");
    const added = on.withUnlistedFixture(catalogue, "unlisted");
    expect(added.apps.find((each) => each.id === on.UNLISTED_FIXTURE_ID)).toMatchObject({ listed: false, pod: true });
    expect(on.withUnlistedFixture(catalogue, undefined)).toBe(catalogue);
    const made = on.withUnlistedFixture(catalogue, "community").apps.find((each) => each.id === on.COMMUNITY_FIXTURE_ID);
    expect(made).toMatchObject({ author: "octocat", review: "checked", listed: true });
    expect(on.withUnlistedFixture(catalogue, "withdrawn").withdrawn).toEqual([
      { id: on.WITHDRAWN_FIXTURE_ID, kind: "app", title: "Old reading list", author: "octocat" },
    ]);
    vi.resetModules();
    vi.doMock("@/release", () => ({ RELEASE: { podBundles: false } }));
    const off = await import("./dev-fixture");
    for (const fixture of ["unlisted", "community", "withdrawn"]) expect(off.withUnlistedFixture(catalogue, fixture)).toBe(catalogue);
  });
});
