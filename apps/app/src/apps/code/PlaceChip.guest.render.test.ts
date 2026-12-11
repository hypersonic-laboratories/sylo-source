/** A guest's "where" chip: the one folder, said and not pressable, and no "Start in" list even when it is asked open. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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

import { PlaceChip } from "./ComposerTools.tsx";

const host = { id: "h1", label: "Bison", online: true } as never;
const draw = (fixed: boolean, open: boolean) =>
  renderToStaticMarkup(
    createElement(PlaceChip, {
      hosts: [host],
      hostId: "h1",
      folder: "~/Developer/sylo-cloud",
      folders: () => [{ path: "~/Developer/sylo-cloud", name: "sylo-cloud", kind: "project" as const }],
      off: new Set<string>(),
      open,
      onOpenChange: () => {},
      onPick: () => {},
      fixed,
    }),
  );

describe("the where chip for a guest", () => {
  it("says the one folder and opens no list, and a full login's chip stays pressable", () => {
    const guest = draw(true, true);
    expect(guest).toContain("sylo-cloud");
    expect(guest).not.toContain("Start in");
    expect(guest).not.toContain("Another folder");
    expect(guest).toContain('aria-disabled="true"');
    expect(draw(false, false)).not.toContain('aria-disabled="true"');
  });
});
