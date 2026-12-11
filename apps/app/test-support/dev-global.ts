/**
 * What a screen needs that Node lacks: `__DEV__` (Metro and Hermes define it; expo's modules read it at import), and a language to read: a test renders a
 * component on its own, with no provider above it, so `useLingui` and `<Trans>` read the app's one `i18n` as the provider would hand it over.
 */
import { type ComponentProps, createElement } from "react";
import { vi } from "vitest";

// biome-ignore lint/style/useNamingConvention: the global is named by Metro
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

vi.mock("@lingui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lingui/react")>();
  const { i18n } = await import("@/i18n");
  return {
    ...real,
    // biome-ignore lint/style/useNamingConvention: lingui's own name for its translate function
    useLingui: () => ({ i18n, _: i18n._.bind(i18n), defaultComponent: undefined }),
    // biome-ignore lint/style/useNamingConvention: a component is named in PascalCase
    Trans: (props: ComponentProps<typeof real.Trans>) => createElement(real.I18nProvider, { i18n }, createElement(real.Trans, props)),
  };
});

// A screen's language hook reaches the stores, and those reach the secure store, whose native module Node lacks: an in-memory one. A test that needs its own mocks it itself.
vi.mock("expo-secure-store", () => {
  const kept = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => kept.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => void kept.set(key, value),
    deleteItemAsync: async (key: string) => void kept.delete(key),
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    AFTER_FIRST_UNLOCK: 0,
    WHEN_UNLOCKED: 1,
  };
});
