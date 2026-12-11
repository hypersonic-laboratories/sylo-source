import { describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, StyleSheet: { create: <T>(s: T) => s } }));
vi.mock("react-native-reanimated", () => ({ default: { View: "View" } }));
vi.mock("@/design", () => ({ cssEase: { out: "ease-out" }, duration: { quick: 150, fast: 250 }, ms: (n: number) => n, useReducedMotion: () => false }));

const { fadesIn } = await import("./StepFade");

describe("a step coming into view on the web", () => {
  test("fades in there, as its phone twin pushes or fades, except a step the stack shows at once", () => {
    expect(fadesIn("default", "web")).toBe(true);
    expect(fadesIn("fade", "web")).toBe(true);
    expect(fadesIn(undefined, "web")).toBe(true);
    expect(fadesIn("none", "web")).toBe(false);
  });

  test("never on a phone, whose stack draws its own transition", () => {
    expect(fadesIn("fade", "ios")).toBe(false);
    expect(fadesIn("default", "android")).toBe(false);
  });
});
