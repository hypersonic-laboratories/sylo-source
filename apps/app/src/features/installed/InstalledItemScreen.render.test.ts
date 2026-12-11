/**
 * An installed app's page (Manage apps opens it) drawn by react-native-web: a Sylo-made app shows the strip of figures its own detail page does (Sparks a week, Room kept, Last used), and
 * a built-in app keeps Place, Source and Kind.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const entries = vi.hoisted(() => ({ params: { kind: "app", id: "a-habits", origin: "pod" } as Record<string, string> }));

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-router", () => ({
  router: { canGoBack: () => false, replace: () => undefined, back: () => undefined },
  useLocalSearchParams: () => entries.params,
}));
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
vi.mock("@/apps/registry", () => ({
  appById: () => undefined,
  removePodOther: async () => true,
  setPodBuiltin: async () => undefined,
  useBundleHead: () => ({ description: "A short list of habits.", can: ["Keep your habits"], cannot: ["Reach the internet"] }),
  useDevSeed: () => undefined,
  sourceLine: () => "Made by your Sylo",
}));
vi.mock("@/features/apps/UninstallSheet", () => ({ UninstallSheet: () => null }));
vi.mock("@/features/apps/use-remove-app", () => ({ useRemoveApp: () => async () => "done" }));
vi.mock("@/features/apps-host/item-parts", () => ({
  GUTTER: 16,
  ItemHead: ({ title }: { title: string }) => createElement("h1", null, title),
  Lines: () => null,
  Facts: ({ facts }: { facts: { key: string; value: string }[] }) =>
    createElement("dl", { "data-testid": "item-facts" }, ...facts.map((fact) => createElement("div", { key: fact.key }, `${fact.key}=${fact.value}`))),
}));
vi.mock("@/features/sylo/customize/soul/use-soul", () => ({ useSoulSource: () => ({ save: () => undefined }) }));
vi.mock("@/features/sylo/open", () => ({ openYourSylo: () => undefined }));
vi.mock("@/features/things/handoff", () => ({ openInChat: () => undefined }));
vi.mock("@/nav/apps", () => ({ recordId: (id: string) => id }));
vi.mock("@/ui", () => ({
  Button: ({ label }: { label: string }) => createElement("button", { type: "button" }, label),
  Text: ({ children }: { children?: unknown }) => createElement("p", null, children as never),
}));
vi.mock("../settings/parts", () => ({
  Group: ({ children }: { children?: unknown }) => createElement("div", null, children as never),
  Row: ({ title }: { title: string }) => createElement("a", null, title),
  SettingsPage: ({ children }: { children?: unknown }) => createElement("main", null, children as never),
}));
vi.mock("./InstalledScreen", () => ({ soulAsk: () => "" }));
vi.mock("./parts", () => ({ ItemTile: () => createElement("i") }));
vi.mock("./use-entries", () => ({
  ownSoulName: () => "Soul",
  useEntries: () => ({
    apps: [
      { kind: "app", id: "a-habits", origin: "pod", name: "Daily habits", source: { kind: "own" }, group: "sidebar" },
      { kind: "app", id: "notes", origin: "builtin", name: "Notes", source: { kind: "sylo" }, group: "sidebar" },
    ],
    skills: [],
    souls: [],
    soulEdited: false,
    soulEditable: false,
  }),
}));

import { InstalledItemScreen } from "./InstalledItemScreen";

describe("the installed app's page", () => {
  it("shows a Sylo-made app's Sparks a week, Room kept and Last used", () => {
    entries.params = { kind: "app", id: "a-habits", origin: "pod" };
    const html = renderToStaticMarkup(
      createElement(InstalledItemScreen, {
        usePodFigures: (id) => (id === "" ? { sparksWeek: "-", storage: "-", lastUsed: "-" } : { sparksWeek: "42", storage: "3 KB", lastUsed: "2h ago" }),
      }),
    );
    expect(html).toContain("Sparks a week=42");
    expect(html).toContain("Room kept=3 KB");
    expect(html).toContain("Last used=2h ago");
    expect(html).not.toContain("Place=");
  });

  it("keeps Place, Source and Kind for what comes with Sylo", () => {
    entries.params = { kind: "app", id: "notes", origin: "builtin" };
    const html = renderToStaticMarkup(
      createElement(InstalledItemScreen, {
        usePodFigures: (id) => (id === "" ? { sparksWeek: "-", storage: "-", lastUsed: "-" } : { sparksWeek: "42", storage: "3 KB", lastUsed: "2h ago" }),
      }),
    );
    expect(html).toContain("Place=");
    expect(html).toContain("Kind=");
    expect(html).not.toContain("Sparks a week");
  });
});
