import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// CocoaPods refuses a podspec with no `source` ("Missing required attribute `source`"), so `pod install` fails for the whole app and every iOS build
// of the repository stops, though nothing in the JavaScript or the Android build notices. A local module has no repository to fetch from: the
// empty git source is what Expo's own module template uses.
const modules = join(import.meta.dirname, "..", "modules");

describe("the iOS pod of each local module", () => {
  const podspecs = readdirSync(modules).flatMap((name) => {
    const folder = join(modules, name, "ios");
    if (!existsSync(folder)) {
      return [];
    }
    return readdirSync(folder)
      .filter((file) => file.endsWith(".podspec"))
      .map((file) => join(folder, file));
  });

  it("finds the pods", () => {
    expect(podspecs.length).toBeGreaterThan(0);
  });

  for (const podspec of podspecs) {
    it(`names a source: ${podspec.slice(modules.length + 1)}`, () => {
      expect(readFileSync(podspec, "utf8")).toMatch(/^\s*s\.source\s*=/m);
    });
  }
});
