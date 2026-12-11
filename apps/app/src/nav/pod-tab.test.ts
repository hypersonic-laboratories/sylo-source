import { describe, expect, it } from "vitest";

import { podTabOf } from "./tab-table";

describe("the tab a pod app's address says", () => {
  it("is the app named by the address's id, and only under the apps route", () => {
    expect(podTabOf(["(app)", "apps", "[id]"], { id: "a-usage" })).toBe("a-usage");
    expect(podTabOf(["(app)", "today"], { id: "a-usage" })).toBeNull();
    expect(podTabOf(["(app)", "apps", "[id]"], { id: "usage" })).toBeNull();
    expect(podTabOf(["(app)", "apps", "[id]"], {})).toBeNull();
    expect(podTabOf(["apps", "[id]"], { id: "a-usage" })).toBeNull();
  });
});
