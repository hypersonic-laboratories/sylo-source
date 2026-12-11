/**
 * A sidebar row's `end` act is the row's sibling, never inside its press. Remote's archived rows drew their "Unarchive" button as the row's `trailing`, inside the
 * row's pressable (a button in a button on the web): the row's press took the tap and the visible Unarchive did nothing (owner test, 11-07). The row is drawn here
 * by react-native-web, the markup the browser gets, and the act must not sit inside any other button; `trailing` stays a quiet part of the row's face.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pressable, Text as WebText } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("@/features/chat/live-chat", () => ({ isLive: () => true }));
vi.mock("@/features/chat/search/open-search", () => ({ useSearchOpen: { getState: () => ({ show: () => {} }) } }));
vi.mock("@/features/chat/store", () => ({ useChat: () => false }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));
vi.mock("./open-chat", () => ({ composeChat: () => {}, openChat: () => {} }));
vi.mock("@/ui", async () => ({
  FINE_POINTER: false,
  PressableScale: (await import("../../ui/PressableScale.tsx")).PressableScale,
  Text: (await import("../../ui/Text.tsx")).Text,
}));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => ({
      scheme: "dark",
      isDark: true,
      colors: colors.dark,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.dark])),
      i: 1,
    }),
  };
});

import { ChatRow } from "./parts.tsx";

/** How many `<button>` elements an element of `markup` sits inside, by walking the tags (react-native-web draws a press as a button). */
function buttonDepth(markup: string, marker: string): number {
  const at = markup.indexOf(marker);
  if (at < 0) return -1;
  let depth = 0;
  for (const tag of markup.slice(0, at).matchAll(/<(\/?)button\b/g)) depth += tag[1] ? -1 : 1;
  return depth;
}

const draw = (props: object) => renderToStaticMarkup(createElement(ChatRow, { label: "A session", onPress: () => {}, ...props }));
const act = createElement(Pressable, { accessibilityLabel: "Unarchive", testID: "the-act" }, createElement(WebText, null, "Unarchive"));

describe("a sidebar row's end act", () => {
  it("is drawn beside the row's press, inside no other button", () => {
    const markup = draw({ end: act });
    // the row is one button; the act is its own, outside it (inside: depth 1, the row's)
    expect(buttonDepth(markup, 'data-testid="the-act"')).toBe(0);
  });

  it("is what a `trailing` act was not: the same element as a row's trailing sits inside the row's button", () => {
    // the control: the old shape (an act passed as `trailing`) is nested, and the check above would have caught it
    const markup = draw({ trailing: act });
    expect(buttonDepth(markup, 'data-testid="the-act"')).toBe(1);
  });
});
