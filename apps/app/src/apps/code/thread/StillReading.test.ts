// A thread with nothing yet draws the bones at once and, after STILL_READING_MS, one line naming the computer; ThreadView draws it only while loading and empty.
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

const drawn = vi.hoisted(() => ({ bones: 0, foot: undefined as string | undefined, words: [] as string[] }));
vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {}, create: (s: unknown) => s },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
  ActivityIndicator: () => null,
}));
vi.mock("@/design", () => ({
  radius: { full: 99 },
  useTheme: () => ({ colors: { bg: { surface: "#fff" }, text: { secondary: "#999" } }, elevation: { card: "" } }),
}));
vi.mock("@/features/chat/ThreadWait", () => ({
  ThreadWait: ({ foot }: { foot?: string }) => {
    drawn.bones += 1;
    drawn.foot = foot;
    return null;
  },
}));
vi.mock("@/ui", () => ({
  Text: ({ children }: { children?: string }) => {
    drawn.words.push(String(children));
    return null;
  },
}));

import { filePathOf } from "../../../../test-support/file-path";
import { STILL_READING_MS, StillReading } from "./StillReading";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

let root: HookRoot;
beforeEach(() => {
  vi.useFakeTimers();
  drawn.bones = 0;
  drawn.foot = undefined;
  drawn.words = [];
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("a thread loading with nothing to show", () => {
  it("draws the bones at once, and the line naming the computer only after the wait", () => {
    root.render(createElement(StillReading, { host: "Bison", top: 60 }));
    expect(drawn.bones).toBeGreaterThan(0);
    // the rows' area already ends at the composer: keeping the composer's room again would lift the bones off the wait frame's place
    expect(drawn.foot).toBe("rows");
    expect(drawn.words).toEqual([]);
    vi.advanceTimersByTime(STILL_READING_MS);
    root.flush();
    expect(drawn.words).toEqual(["Still reading from Bison"]);
    expect(drawn.words.join(" ")).not.toMatch(/agent|assistant|bot/i);
  });

  it("is drawn by ThreadView only while loading with no rows and no refusal, and only in the rows' area, never over the composer or its approval card", () => {
    const view = fs.readFileSync(filePathOf(new URL("./ThreadView.tsx", import.meta.url)), "utf8");
    expect(view).toMatch(/thread\.phase === "loading" && items\.length === 0 && !thread\.refusal \? <StillReading/);
    const bones = view.indexOf("<StillReading");
    expect(bones).toBeGreaterThan(view.indexOf("<ChatList"));
    // the rows' area (the View holding the list) closes before the composer opens
    expect(view.indexOf("</View>", bones)).toBeLessThan(view.indexOf("<Animated.View"));
    expect(bones).toBeLessThan(view.indexOf("styles.jump"));
    expect(bones).toBeLessThan(view.indexOf("<Animated.View"));
  });
});
