import { describe, expect, it, vi } from "vitest";
import { longPressAfter, usePressDelay } from "./pressDelay.ts";

const env = vi.hoisted(() => ({ os: "ios", scroll: null as unknown }));
const SCROLL_CONTEXT = vi.hoisted(() => ({}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return env.os;
    },
  },
  ScrollView: { Context: SCROLL_CONTEXT },
}));
// the value a scroll view above would provide through React Native's own context, and nothing for any other context
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useContext: (context: unknown) => (context === SCROLL_CONTEXT ? env.scroll : null),
}));

describe("the wait before a press shows", () => {
  it("waits inside a scroll view on iOS and Android", () => {
    env.scroll = { horizontal: false };
    env.os = "ios";
    expect(usePressDelay(100)).toBe(100);
    env.os = "android";
    expect(usePressDelay(100)).toBe(100);
  });

  it("never waits outside a scroll view", () => {
    env.scroll = null;
    env.os = "ios";
    expect(usePressDelay(100)).toBe(0);
  });

  it("never waits on the web", () => {
    env.scroll = { horizontal: false };
    env.os = "web";
    expect(usePressDelay(100)).toBe(0);
  });
});

describe("a long press after a press delay", () => {
  it("still fires at the hold the caller asked for", () => {
    expect(longPressAfter(250, 100)).toBe(150);
  });

  it("leaves the hold alone with no press delay", () => {
    expect(longPressAfter(250, 0)).toBe(250);
  });

  it("leaves Pressability's own default alone, which already counts the press delay", () => {
    expect(longPressAfter(undefined, 100)).toBeUndefined();
    expect(longPressAfter(null, 100)).toBeNull();
  });

  it("never asks for less than Pressability's 10 ms floor", () => {
    expect(longPressAfter(50, 100)).toBe(10);
  });
});
