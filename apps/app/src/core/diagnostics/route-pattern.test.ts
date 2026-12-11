// The place the person is at, as the log says it: the route's pattern, with no id, no parameter and no group.
import { describe, expect, it } from "vitest";
import { routePattern } from "./route-pattern.ts";

describe("routePattern", () => {
  it("joins the route's names and leaves out groups", () => {
    expect(routePattern(["(app)", "settings", "devices"])).toBe("settings.devices");
    expect(routePattern(["(app)"])).toBe("root");
    expect(routePattern([])).toBe("root");
    expect(routePattern(["(onboarding)", "welcome"])).toBe("welcome");
  });

  it("keeps a dynamic route as its pattern, never a value", () => {
    expect(routePattern(["(app)", "sylo", "[id]"])).toBe("sylo._id_");
    expect(routePattern(["p", "[...rest]"])).toBe("p._...rest_");
  });

  it("turns anything that could be an id, a name or a number into a placeholder", () => {
    expect(routePattern(["notes", "3f9a1c7e-22b0-4c1d-9a55-0d6f3c1e8a10"])).toBe("notes._");
    expect(routePattern(["notes", "123456"])).toBe("notes._");
    expect(routePattern(["thread", "jane doe"])).toBe("thread._");
    expect(routePattern(["thread", "Jane@example.com"])).toBe("thread._");
  });

  it("is always a code the protocol's field rule takes, at most 64 characters", () => {
    const route = routePattern(Array.from({ length: 30 }, () => "settings"));
    expect(route.length).toBeLessThanOrEqual(64);
    expect(route).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/);
  });
});
