/**
 * A sheet or a drawer opens in one motion and comes to rest without overshoot: past its resting place a bottom sheet lifts off the screen's edge and shows the page
 * behind it, and a drawer opens past its width. The rule is in design/motion.ts (`surfaceSpring`); this holds the surfaces to it.
 */
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, PixelRatio: { get: () => 3 } }));
vi.mock("react-native-reanimated", () => ({ ReduceMotion: { Never: "never" }, Easing: { bezier: () => () => 0 }, cubicBezier: () => ({}) }));

const { springs, surfaceSpring } = await import("./motion");

const read = (rel: string) => ts.sys.readFile(filePathOf(new URL(`../${rel}`, import.meta.url))) ?? "";
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("surfaceSpring", () => {
  it("is the named spring held to its target", () => {
    for (const name of ["settle", "glide", "release"] as const) {
      const s = surfaceSpring(name, { velocity: 1200 });
      expect(s.overshootClamping).toBe(true);
      expect(s.velocity).toBe(1200);
      expect(s.stiffness).toBe(springs[name].stiffness);
      expect(s.damping).toBe(springs[name].damping);
    }
  });
});

describe("the surfaces that slide on and off an edge", () => {
  const surfaces = ["ui/DetailSheet.tsx", "features/sidechats/SideDrawer.tsx"];
  it("spring only through surfaceSpring, never a bouncy token", () => {
    for (const rel of surfaces) {
      const src = code(read(rel));
      expect(src, rel).toContain("surfaceSpring(");
      expect(src, rel).not.toMatch(/\bspring\(\s*"(release|pop|plush)"/);
      expect(src, rel).not.toMatch(/overshootClamping:\s*!/);
    }
  });
  it("the phone sheet rises from its own height, not a screen constant", () => {
    const src = code(read("ui/DetailSheet.tsx"));
    expect(src).toMatch(/enterY\s*=\s*useSharedValue\(1\)/);
    expect(src).toMatch(/translateY:\s*snapPx\(enterY\.get\(\) \* high\.get\(\)\)/);
    expect(src).toMatch(/enterY\.set\(withTiming\(0/);
  });
});
