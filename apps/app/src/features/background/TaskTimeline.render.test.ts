/**
 * The Activity rail's moments, drawn by react-native-web with every "Read all" already pressed (useState starts true): what Sylo sent to the chat is one
 * surface like the handoff above it, never a chat bubble nested in it. Red if an opened moment draws a bubble again.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async () => {
  const react = await vi.importActual<typeof import("react")>("react");
  return { ...react, useState: (initial: unknown) => react.useState(initial === false ? true : initial) };
});
vi.mock("../chat/PlainBubble.tsx", () => ({ PlainBubble: () => createElement("div", { "data-testid": "plain-bubble" }) }));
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

import { TaskTimeline } from "./TaskTimeline.tsx";
import type { TaskStep } from "./task.ts";
import type { Node } from "./timeline.ts";

const LONG_WORDS = "Here is the whole comparison of the two bars, with the prices, the hours and which one is quieter on a weeknight. ".repeat(3).trim();
const moment = (kind: "brief" | "said", id: string): Node =>
  ({
    kind: "moment",
    id,
    entry: kind === "brief" ? { kind, id, at: 1_000_000, text: LONG_WORDS } : { kind, id, at: 1_060_000, text: LONG_WORDS, messageId: id },
  }) as unknown as Node;

describe("the rail's moments, opened", () => {
  const out = renderToStaticMarkup(
    createElement(TaskTimeline, {
      running: false,
      nodes: [moment("brief", "b"), moment("said", "s")],
      caption: (n) => (n.entry.kind === "said" ? "Sent to the chat" : "Handed this off"),
    }),
  );
  const moments = out.split('data-testid="task-moment"').slice(1);

  it("draws the sent-to-chat words as plain text on the same surface as the handoff, with no chat bubble anywhere", () => {
    expect(out).not.toContain("plain-bubble");
    expect(moments).toHaveLength(2);
    expect(moments[1]).toContain(LONG_WORDS);
    expect(moments[0]).toContain(LONG_WORDS);
  });

  it("gives each moment exactly one rounded surface", () => {
    const surfaces = (html: string) => (html.match(/border-radius:/g) ?? []).length;
    expect(surfaces(moments[1] as string)).toBe(surfaces(moments[0] as string));
  });
});

describe("an opened folded run stays on the one rail", () => {
  const st = (n: number, state: TaskStep["state"]): TaskStep => ({ id: `s${n}`, label: `I read page ${n}`, at: 1_000_000 + n * 1000, state, kind: "read" });
  const steps = [st(1, "done"), st(2, "running"), st(3, "running")];
  const out = renderToStaticMarkup(
    createElement(TaskTimeline, { running: true, nodes: [moment("brief", "b"), { kind: "run", id: "r", steps }, moment("said", "s")], caption: () => "x" }),
  );

  it("draws the steps as rows beside the moments, not inside the folded row and not in a second list", () => {
    const run = out.slice(out.indexOf('data-testid="task-run"'));
    expect(run.slice(0, run.indexOf('data-testid="task-step"'))).not.toContain("task-step");
    expect(out).not.toContain('data-testid="task-timeline"');
    expect(out.match(/data-testid="task-step"/g)).toHaveLength(3);
    // the one list is the rail itself
    expect(out.match(/role="list"/g)).toHaveLength(1);
    expect(out.match(/data-testid="task-milestones"/g)).toHaveLength(1);
  });

  it("turns only the latest live step's ring; a step that merely says running is a tick", () => {
    expect(out.match(/data-mark="running"/g)).toHaveLength(1);
    // the handoff's tick, the done step and the step that only says running
    expect(out.match(/data-mark="done"/g)).toHaveLength(3);
  });
});

describe("a step turns its ring only on a task at work", () => {
  const st = (n: number, state: TaskStep["state"]): TaskStep => ({ id: `s${n}`, label: `I read page ${n}`, at: 1_000_000 + n * 1000, state, kind: "read" });
  const nodes = [{ kind: "step", id: "s1", step: st(1, "running") }] as unknown as Node[];
  const draw = (running: boolean) => renderToStaticMarkup(createElement(TaskTimeline, { running, nodes, caption: () => "x" }));

  it("turns it while the task is running", () => {
    expect(draw(true)).toContain('data-mark="running"');
  });

  it("draws a leftover running step as done once the task is not running", () => {
    expect(draw(false)).not.toContain('data-mark="running"');
    expect(draw(false)).toContain('data-mark="done"');
  });
});

describe("the handoff row is ticked like the steps after it", () => {
  const st = (n: number, state: TaskStep["state"]): TaskStep => ({ id: `s${n}`, label: `I read page ${n}`, at: 1_000_000 + n * 1000, state, kind: "read" });
  const draw = (running: boolean, steps: TaskStep[]) =>
    renderToStaticMarkup(
      createElement(TaskTimeline, {
        running,
        nodes: [moment("brief", "b"), ...steps.map((step) => ({ kind: "step", id: step.id, step }) as unknown as Node), moment("said", "s")],
        caption: () => "x",
      }),
    );
  const markOf = (html: string) => /data-mark="(\w+)"/.exec(html)?.[1];
  // the row's mark is drawn before its words, so it sits at the end of the chunk before the row's test id
  const marks = (html: string) => {
    const parts = html.split(/data-testid="task-(?:moment|step)"/);
    return parts.slice(0, -1).map((before) => {
      const tail = before.slice(Math.max(before.lastIndexOf("data-mark="), before.lastIndexOf("data-glyph=")));
      return tail.startsWith("data-mark=") ? markOf(tail) : "ring";
    });
  };

  it("ticks the handoff of a finished task and keeps the glyph ring for what was sent to the chat", () => {
    expect(marks(draw(false, [st(1, "done"), st(2, "done")]))).toEqual(["done", "done", "done", "ring"]);
  });

  it("ticks the handoff of a running task while its live step turns", () => {
    expect(marks(draw(true, [st(1, "done"), st(2, "running")]))).toEqual(["done", "done", "running", "ring"]);
  });

  it("ticks the handoff of a task that failed or was stopped, and keeps the step's own mark", () => {
    expect(marks(draw(false, [st(1, "done"), st(2, "failed")]))).toEqual(["done", "done", "failed", "ring"]);
    expect(marks(draw(false, [st(1, "declined")]))).toEqual(["done", "declined", "ring"]);
  });

  it("draws no glyph ring on the handoff row", () => {
    const handoff = draw(false, []).split('data-testid="task-moment"')[0] as string;
    expect(handoff).toContain('data-mark="done"');
    expect(handoff).not.toContain("data-glyph");
  });
});
