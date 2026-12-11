/**
 * The computer picker as the browser gets it (react-native-web, server markup): the pill is a 44 high touch target, the strip's rows wrap instead of cutting the
 * state word, the "All computers" row names an icon the web font holds, and a single computer has no picker.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

vi.stubGlobal("__DEV__", false);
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
vi.mock("expo-router", () => ({ router: { push: () => {}, replace: () => {} } }));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => {
  const { createElement: h } = await import("react");
  // the icon is drawn as its name, as the web build resolves it
  return { SymbolView: ({ name }: { name: { web: string } }) => h("i", { "data-icon": name.web }) };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/ui/ClampedText", () => ({ ClampedText: () => null }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("@/features/chat/live-chat", () => ({ isLive: () => true }));
vi.mock("@/features/chat/search/open-search", () => ({ useSearchOpen: { getState: () => ({ show: () => {} }) } }));
vi.mock("@/features/chat/store", () => ({ useChat: () => false }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/features/sidechats/open-chat", () => ({ composeChat: () => {}, openChat: () => {} }));
vi.mock("@/ui", async () => ({
  PressableScale: (await import("@/ui/PressableScale")).PressableScale,
  Text: (await import("@/ui/Text")).Text,
  useWell: () => "#222",
}));
vi.mock("@/design/theme", async () => {
  const { colors, elevation } = await import("@/design/tokens");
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
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("./useClock", () => ({ useClock: () => Date.now() }));

import { Text as RNText, StyleSheet, View } from "react-native";
import { filePathOf } from "../../../test-support/file-path";
import { MachinePicker } from "./MachinePicker";
import type { Machine } from "./machine";

const machine = (id: string, readiness: Machine["readiness"]): Machine => ({ id, label: id, count: 1, readiness });
const draw = (machines: Machine[], pick = "all") => renderToStaticMarkup(createElement(MachinePicker, { machines, pick, total: machines.length }));
const two = [machine("Mac mini", { kind: "remote_off" }), machine("Air", { kind: "ready" })];

// react-native-web turns a style into atomic classes: the class a probe of the wanted style gets is the one to look for
const classOf = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(el)
    .match(/class="([^"]*)"/)?.[1]
    ?.split(" ") ?? [];
const touch44 = classOf(createElement(View, { style: StyleSheet.create({ a: { minHeight: 44 } }).a })).filter((c) => c.startsWith("r-minHeight"));
const clamp = classOf(createElement(RNText, { numberOfLines: 1 }, "x")).filter((c) => c.startsWith("r-"));
const tag = (html: string, testID: string) => html.match(new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>(.*?)</button>`))?.[1] ?? "";

describe("MachinePicker", () => {
  it("makes the pill a touch target at least 44 high and every strip row too", () => {
    expect(touch44).toHaveLength(1);
    const html = draw(two);
    expect(tag(html, "machine-menu")).toContain(touch44[0]);
    expect(tag(html, "strip-Mac mini")).toContain(touch44[0]);
  });

  it("lets the strip row's words wrap instead of cutting the state word", () => {
    const row = tag(draw(two), "strip-Mac mini");
    expect(row).toContain("Turned off there");
    for (const c of clamp) expect(row).not.toContain(c);
  });

  it("names for All computers an icon the web font holds", () => {
    const icons = [...draw(two).matchAll(/data-icon="([^"]+)"/g)];
    expect(icons.length).toBeGreaterThan(0);
    const kept = new Set<string>(Object.keys(JSON.parse(read("../../../assets/fonts/material-symbols-glyphs.json"))));
    const source = read("./MachinePicker.tsx");
    for (const [, name] of source.matchAll(/sym\("[^"]+", "([^"]+)"\)/g)) expect(kept.has(name ?? ""), `${name} is in the web font`).toBe(true);
  });
});
