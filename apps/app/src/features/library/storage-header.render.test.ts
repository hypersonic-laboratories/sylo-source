/**
 * The Drive's strip says what is kept past the plan under "37 GB of 25 GB used", in the words the Storage page and the Plan row use, in a paid and an unpaid
 * Drive alike (client protocol, rule 780). Drawn by react-native-web, the web build's renderer.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, ScrollView: (web as unknown as Record<string, unknown>).ScrollView },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("@/../modules/sylo-clamp", () => ({ SyloClampText: () => null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/theme", async () => {
  const tokens = await import("@/design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  const motion = await import("@/design/motion");
  const typography = await import("@/design/typography");
  return {
    radius: tokens.radius,
    layout: tokens.layout,
    duration: motion.duration,
    cssEase: motion.cssEase,
    typeScale: typography.typeScale,
    useTheme: () => ({ scheme: "light", colors: tokens.colors.light, elevation: {} }),
  };
});
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    Text: ({ children }: { children?: unknown }) => h(web.Text, null, children as never),
    PressableScale: ({ children }: { children?: unknown }) => h(web.View, null, children as never),
    Clay: () => null,
  };
});
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/features/settings/shell/open-page", () => ({ openSettingsPage: () => {} }));
vi.mock("@/features/settings/sparks", () => ({
  usePlanStorage: () => ({ used: 51_000_000, limit: 10_000_000 }),
  bytes: (n: number) => `${Math.round(n / 1e6)} MB`,
}));
vi.mock("@/presence/media/EmptyArt", () => ({ EmptyArt: () => null, useEmptyArt: () => undefined }));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("./library-store", () => ({ SLOW_AFTER: 3 }));
vi.mock("./store", () => ({ useLibrary: (pick: (s: { loading: boolean; misses: number }) => unknown) => pick({ loading: false, misses: 0 }) }));
vi.mock("./sync", () => ({ useStorageKnown: () => true }));
vi.mock("./storage/parts", () => ({ StorageBar: () => null }));
const seen = vi.hoisted(() => ({ view: undefined as unknown }));
vi.mock("./storage/use", () => ({ useStorageView: () => seen.view }));

import { StorageHeader } from "./parts";
import { viewOf } from "./storage/model";

const MB = 1_000_000;
const usage = { used: 51 * MB, limit: 10 * MB };
const paid = { bytes: 15 * MB, monthly: 112_500, balance: 40_000_000, held: false };
const unpaid = { bytes: 15 * MB, monthly: 112_500, balance: 0, held: true };
const html = (overage?: typeof paid) => {
  seen.view = viewOf({ ...usage, ...(overage ? { overage } : {}) });
  return renderToStaticMarkup(createElement(StorageHeader, { items: [] }));
};

describe("the Drive's strip", () => {
  it("says what is kept past the plan under the used line, paid", () => {
    const out = html(paid);
    expect(out).toContain("51 MB of 10 MB used");
    expect(out).toContain("15 MB over your plan, about 112K Sparks a month");
    expect(out.indexOf("over your plan")).toBeGreaterThan(out.indexOf("of 10 MB used"));
  });

  it("says it unpaid too, with the notice that asks for Sparks after it", () => {
    const out = html(unpaid);
    expect(out).toContain("15 MB over your plan. New saves wait until you add Sparks or free up space.");
    expect(out).toContain("Your Drive is full.");
    expect(out.indexOf("Your Drive is full.")).toBeGreaterThan(out.indexOf("over your plan"));
  });

  it("says nothing more under the plan", () => {
    expect(html(undefined)).not.toContain("over your plan");
  });
});
