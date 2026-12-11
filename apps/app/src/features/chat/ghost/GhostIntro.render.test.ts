/**
 * The temporary chat's explainer, drawn by react-native-web to markup: its title, one line and the Personalized choice, in the empty chat's place until the first message.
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
vi.mock("react-native-svg", async () => {
  const web = await import("react-native-web");
  return { default: web.View, Svg: web.View, Path: web.View, Circle: web.View, Ellipse: web.View };
});
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("../../../ui/DetailSheet", async () => ({ DetailSheet: (await import("react-native-web")).View }));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("../../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../../../design/theme", async () => {
  const { colors, elevation } = await import("../../../design/tokens");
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

import { GhostIntro } from "./GhostIntro.tsx";

function draw(): string {
  AppRegistry.registerComponent("ghost-intro", () => () => createElement(GhostIntro));
  const { element } = AppRegistry.getApplication("ghost-intro", {});
  return renderToStaticMarkup(element);
}

describe("the temporary chat's explainer", () => {
  it("shows the title, the one line that it is not kept, and Personalized as the choice, with the sheet closed and no start or close of its own", () => {
    const html = draw();
    expect(html).toContain("Temporary chat");
    expect(html).toContain("Your Sylo won&#x27;t keep this chat.");
    expect(html).toContain("Personalized");
    expect(html).not.toContain("Unpersonalized");
    expect(html).not.toContain("Temporary chat settings");
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain("Start chat");
    expect(html).not.toContain("Close");
  });
});
