import { describe, expect, it } from "vitest";
import { buildScene, CITY_FADE, CITY_SOFT, STAR_GLOW, STAR_KEEP, starPaths } from "./sky-scene";

// The night sky behind the app has fewer stars, less bright, for better contrast and less distraction, and the city
// a little faded and blurred. The site's own sky has 270 stars at 0.55, 0.75 and 0.95.
describe("the app's sky is calmer than the site's", () => {
  const scene = buildScene();

  it("draws three of the site's stars in five", () => {
    expect(STAR_KEEP).toEqual({ of: 5, keep: 3 });
    expect(scene.stars).toHaveLength(162);
  });

  it("draws no star brighter than 0.6, in three steps", () => {
    const paths = starPaths(scene.stars, 400, 800);
    expect(Math.max(...paths.map((p) => p.a))).toBeLessThanOrEqual(0.6);
    expect(new Set(paths.map((p) => p.a))).toEqual(new Set(STAR_GLOW));
    expect([...STAR_GLOW]).toEqual([...STAR_GLOW].sort((a, b) => a - b));
  });

  it("fades the city and softens it a little, and leaves its drawing the site's own", () => {
    expect(CITY_FADE).toBeGreaterThanOrEqual(0.5);
    expect(CITY_FADE).toBeLessThan(0.8);
    expect(CITY_SOFT).toBeGreaterThan(0);
    expect(CITY_SOFT).toBeLessThanOrEqual(1.5);
    // the tower by the lake is still the last of the near row: thinning the stars took nothing from the city's sequence
    expect(scene.city.towers).toContain("M1098 200L1101.5 62L1104.5 62L1108 200Z");
    expect(scene.city.windows.length).toBeGreaterThan(scene.city.windowsLate.length);
  });
});
