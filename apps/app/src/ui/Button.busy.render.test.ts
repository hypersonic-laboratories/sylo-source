/**
 * A Button's busy words (`busyLabel`), drawn by react-native-web to markup: while `loading`, the words take the label's place and are what a screen reader hears, with
 * the button marked busy; without `loading`, or without `busyLabel`, the act's own label shows (the update card's never-cut guard holds that path to what it was).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../design/theme", async () => {
  const { colors, elevation } = await import("../design/tokens");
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

import { Button, type ButtonProps } from "./Button.tsx";

let n = 0;
function draw(props: ButtonProps): string {
  const name = `button-busy-${n++}`;
  AppRegistry.registerComponent(name, () => () => createElement(Button, { testID: "act", ...props }));
  const { element } = AppRegistry.getApplication(name, {});
  return renderToStaticMarkup(element);
}
/** The opening tag of the pressable (the element the screen reader lands on). */
const pressable = (html: string) => html.match(/<[^>]*data-testid="act"[^>]*>/)?.[0] ?? "";

describe("a Button's busy words", () => {
  it("while loading, shows the busy words in the label's place and says them, marked busy", () => {
    const html = draw({ label: "Approve", loading: true, busyLabel: "Approving…", onPress: () => {} });
    expect(html).toContain(">Approving…<");
    expect(html).not.toContain(">Approve<");
    const tag = pressable(html);
    expect(tag).toContain('aria-label="Approving…"');
    expect(tag).toContain('aria-busy="true"');
  });

  it("not loading, keeps the act's own label (the busy words wait for the busy state)", () => {
    const html = draw({ label: "Approve", busyLabel: "Approving…", onPress: () => {} });
    expect(html).toContain(">Approve<");
    expect(html).not.toContain("Approving…");
    const tag = pressable(html);
    expect(tag).toContain('aria-label="Approve"');
    expect(tag).not.toContain('aria-busy="true"');
  });

  it("loading without busy words, keeps the label and is busy at once, but dims it and spins only once the wait has lasted a beat", () => {
    const html = draw({ label: "Continue", loading: true, onPress: () => {} });
    expect(html).toContain(">Continue<");
    expect(pressable(html)).toContain('aria-busy="true"');
    // the first frame of a wait: an act that answers within duration.quick never flashes a dimmed label or a spinner
    expect(html).not.toMatch(/opacity:\s*0?\.45/);
    expect(html).not.toContain('role="progressbar"');
  });

  it("loading with busy words, does not dim them, and the spinner leads them at once (they are the wait's words)", () => {
    const html = draw({ label: "Approve", loading: true, busyLabel: "Approving…", onPress: () => {} });
    expect(html).not.toMatch(/opacity:\s*0?\.45/);
    expect(html).toContain('role="progressbar"');
  });
});
