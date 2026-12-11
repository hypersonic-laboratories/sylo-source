/** The running-task card in each state, drawn by react-native-web (server render, no browser), and read back as text. */

import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

// the language hook pulls in expo-localization, which needs a native runtime this test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => {},
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    withRepeat: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0, inOut: curve, out: curve, in: curve },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
    LinearTransition: {},
  };
});
vi.mock("react-native-svg", async () => {
  const web = await import("react-native-web");
  return { default: web.View, Svg: web.View, Path: web.View, Circle: web.View };
});
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
// a glyph is drawn as its own name, so the marks of the rows can be read back
vi.mock("expo-symbols", () => ({
  SymbolView: ({ name }: { name: { web?: string } }) => createElement("span", { "data-glyph": name.web }),
}));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
// the transcript's step marks are the fx barrel's; the rest of it (shaders, text effects) is not what these views are made of
vi.mock("../../state/onboarding.ts", () => ({ useAgentName: () => "your Sylo" }));
// the ui barrel pulls every illustration of the app: the views are made of these
vi.mock("../../ui/index.ts", async () => ({
  ...(await import("../../ui/Text.tsx")),
  ...(await import("../../ui/PressableScale.tsx")),
  ...(await import("../../ui/Timeline.tsx")),
  ...(await import("../../ui/SheetParts.tsx")),
  ...(await import("../../ui/Chip.tsx")),
  ...(await import("../../ui/LetterDisc.tsx")),
  ...(await import("../../ui/Button.tsx")),
}));
vi.mock("../../fx/index.ts", () => ({ StepMark: ({ state }: { state: string }) => createElement("i", { "data-mark": state }) }));
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({
  useReducedMotion: () => true,
  useAmbientMotion: () => false,
  useLivingMotion: () => false,
  useReduceTransparency: () => false,
}));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => ({
      scheme: "light",
      isDark: false,
      colors: colors.light,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.light])),
      light: { glow: { cta: "", picked: "" } },
      i: 0,
    }),
  };
});

const helpers = vi.hoisted(() => ({ working: [] as unknown[], finished: [] as unknown[] }));
vi.mock("@/features/background/source", () => ({ useChatHelpers: () => helpers }));
const live = vi.hoisted(() => ({ canRetry: true }));
vi.mock("./live-chat", () => ({ canRetryLive: () => live.canRetry, retryLive: () => true }));

import type { Helper } from "../background/model.ts";
import { TaskCard } from "./TaskCard.tsx";

const base: Helper = {
  id: "r1",
  title: "Finding hotels in Lisbon",
  state: "working",
  startedAt: 0,
  doing: "Comparing 14 hotels near Alfama",
  doingAt: 0,
  log: [],
  stop: "none",
  helpers: 0,
};
const draw = (h: Helper | undefined) => {
  helpers.working = h && (h.state === "working" || h.state === "asking") ? [h] : [];
  helpers.finished = h && !(h.state === "working" || h.state === "asking") ? [h] : [];
  return render(createElement(I18nProvider, { i18n }, createElement(TaskCard, { runId: "r1", title: "Finding hotels in Lisbon", emoji: "🏨" })));
};

describe("the running-task card", () => {
  it("working: name, the live step, a ring at the run's progress, one button for the card", () => {
    const html = draw({ ...base, progress: 55 });
    expect(html).toContain("Finding hotels in Lisbon");
    expect(html).toContain("Comparing 14 hotels near Alfama");
    expect(html).toContain('data-testid="task-card-ring"');
    expect(html).not.toContain(">Answer<");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("Started:");
  });
  it("needs you: the question whole and an Answer button, no ring", () => {
    const html = draw({ ...base, state: "asking", doing: "I need you to answer something", question: "Is $240 a night your limit?" });
    expect(html).toContain("Is $240 a night your limit?");
    expect(html).toContain(">Answer<");
    expect(html).not.toContain("task-card-ring");
  });
  it("done: a check and the time it took", () => {
    const html = draw({ ...base, state: "done", endedAt: 240_000, summary: "Found 3 hotels under $240" });
    expect(html).toContain("task-card-mark-done");
    expect(html).toContain("Found 3 hotels under $240");
    expect(html).toContain("4 min");
  });
  it("failed: the red mark and Try again", () => {
    const html = draw({ ...base, state: "failed", endedAt: 120_000, doing: "I couldn’t finish this" });
    expect(html).toContain("task-card-mark-failed");
    expect(html).toContain("Try again");
    expect(html).not.toContain("2 min");
  });
  it("failed on a connection with no silent retry: the red mark and no button that would have to send words", () => {
    live.canRetry = false;
    try {
      const html = draw({ ...base, state: "failed", endedAt: 120_000, doing: "I couldn’t finish this" });
      expect(html).toContain("task-card-mark-failed");
      expect(html).not.toContain("Try again");
    } finally {
      live.canRetry = true;
    }
  });
  it("stopped: a quiet dash, the line it stopped on and the time, with no button", () => {
    const html = draw({ ...base, state: "stopped", endedAt: 60_000, doing: "Stopped at the third hotel" });
    expect(html).toContain("task-card-mark-stopped");
    expect(html).toContain("Stopped at the third hotel");
    expect(html).toContain("1 min");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain(">Answer<");
    expect(html).not.toContain("task-card-ring");
  });
  it("no longer held: a quiet link to the task, no mark, no button, no ring", () => {
    const html = draw(undefined);
    expect(html).toContain("See the task");
    expect(html).toContain("Finding hotels in Lisbon");
    expect(html).not.toContain("task-card-mark");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("task-card-ring");
  });
  it("is exactly one card", () => {
    expect(draw(base).match(/data-testid="task-card"/g)).toHaveLength(1);
  });
});
