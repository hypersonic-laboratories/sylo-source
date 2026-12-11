import { describe, expect, it } from "vitest";

// UIKit's own More tab and its black page of rows must never show, even by accident or mistake.
// UIKit builds that tab when its bar is given a sixth item. The shell hands the navigator five at most (./systemBar.ts), and the
// navigator draws a hidden route that is in front; so a route the shell did not expect in front was a sixth. The navigator now caps what it draws at five
// itself (patches/expo-router: build/native-tabs/NativeBottomTabsNavigator.js), whatever the shell says.
// the app's tests have no Node types: the one call this makes, typed here (as layout-source.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const patch = fs.readFileSync(new URL("../../../../patches/expo-router@57.0.24.patch", import.meta.url), "utf8");
const CAP =
  ".filter((route, index, shown) => shown.length <= 5 || route.key === focusedKey || index < (shown.findIndex((r) => r.key === focusedKey) < 5 ? 5 : 4))";

/** The patch's own filter, run as written. */
function drawn(keys: readonly string[], focusedKey: string): string[] {
  const run = new Function("routes", "focusedKey", `return routes${CAP}.map((r) => r.key);`) as (routes: { key: string }[], focusedKey: string) => string[];
  return run(
    keys.map((key) => ({ key })),
    focusedKey,
  );
}

describe("the iPhone's tab navigator never draws a sixth tab", () => {
  it("has the cap in the router's patch, after the rule that draws a hidden route in front", () => {
    expect(patch).toContain(`+        ${CAP}`);
    const rule = patch.indexOf("descriptors[route.key].options?.hidden !== true || route.key === focusedKey)");
    expect(rule).toBeGreaterThan(0);
    expect(patch.indexOf(CAP)).toBeGreaterThan(rule);
  });

  it("leaves five or fewer as they are", () => {
    expect(drawn(["a", "b", "c", "d", "e"], "c")).toEqual(["a", "b", "c", "d", "e"]);
    expect(drawn(["a", "b"], "b")).toEqual(["a", "b"]);
  });

  it("of more than five, draws the route in front and the first four (the first five when it is one of them)", () => {
    expect(drawn(["a", "b", "c", "d", "e", "f"], "f")).toEqual(["a", "b", "c", "d", "f"]);
    expect(drawn(["a", "b", "c", "d", "e", "f"], "b")).toEqual(["a", "b", "c", "d", "e"]);
    expect(drawn(["a", "b", "c", "d", "e", "f", "g"], "f")).toEqual(["a", "b", "c", "d", "f"]);
  });

  it("always has the route in front among them, and never more than five, whatever it is given", () => {
    const keys = ["a", "b", "c", "d", "e", "f", "g", "h"];
    for (let n = 1; n <= keys.length; n++) {
      for (const front of keys.slice(0, n)) {
        const out = drawn(keys.slice(0, n), front);
        expect(out.length, `${n} ${front}`).toBeLessThanOrEqual(5);
        expect(out, `${n} ${front}`).toContain(front);
      }
    }
  });
});
