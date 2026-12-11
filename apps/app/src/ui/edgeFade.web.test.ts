import { describe, expect, it } from "vitest";

// The desktop apps (Mac, Windows, Linux) and the web draw EdgeFade on a web view. The owner could not prove the tab fade in the real desktop app: it stayed at
// opacity 0 in a window that ran no animation frames, because Reanimated applies a style on the next frame. On the web the fade's opacity is written to its
// element in the scroll event itself. This reads the source so the frame loop cannot come back into that path.

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const code = fs
  .readFileSync(new URL("EdgeFade.tsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("the web fade does not wait for an animation frame", () => {
  it("writes the opacity to its element when the scroll value changes, and once when it mounts", () => {
    expect(code).toMatch(/progress\.addListener\(/);
    expect(code).toMatch(/progress\.removeListener\(/);
    expect(code).toMatch(/node\.style\.opacity\s*=/);
    expect(code).toMatch(/draw\(progress\.value\)/);
  });

  it("draws the web's following fade as a plain element, not an animated style", () => {
    const web = code.slice(code.indexOf('Platform.OS === "web" && progress'));
    expect(web.slice(0, web.indexOf("<Animated.View"))).toContain("<View ref={layer");
  });

  // A fade on a background draws its own copy of what is behind it, at the place it measured. On the web that place was often read while the
  // shell was still moving (a rail opening, a window dragged across the layout's width), and the copy stayed 38 to 140 points off: a doubled edge
  // on a person's picture.
  it("on the web, reads its place again for a moment after it could have moved, and stops when it unmounts", () => {
    expect(code).toMatch(/const SETTLE_FRAMES = \d+;/);
    const measure = code.slice(code.indexOf("const measure = useCallback"), code.indexOf("const skyEdge"));
    expect(measure).toMatch(/Platform\.OS !== "web"[^\n]*return;/);
    expect(measure).toMatch(/cancelAnimationFrame\(settling\.current\);\s*let left = SETTLE_FRAMES;/);
    expect(measure).toMatch(/settling\.current = requestAnimationFrame\(next\)/);
    expect(measure).toMatch(/return \(\) => \{[^}]*cancelAnimationFrame\(settling\.current\)/);
  });

  it("is still one component with one gradient for every platform", () => {
    expect(code).toMatch(/fadeGradient\(/);
    expect(code).not.toContain("backdrop");
  });
});
