/** An app's usage page draws how it stands in the caution tone once it is paused for the day, and in the success tone while it runs (client protocol, capability hub_says). */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AppPageEntry } from "./catalogue";

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-router", () => ({ router: { canGoBack: () => false, back: () => undefined }, useLocalSearchParams: () => ({}) }));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box = (tag: string) => (props: { children?: ReactNode }) => h(tag, null, props.children);
  return { View: box("div"), StyleSheet: { create: (sheet: object) => sheet, hairlineWidth: 1 } };
});
vi.mock("@/design", () => ({ useTheme: () => ({ colors: { accent: {} } }) }));
vi.mock("@/features/settings/parts", () => ({ Group: () => null, Row: () => null }));
vi.mock("./frame", () => ({
  HubFrame: ({ children }: { children?: ReactNode }) => children,
  leaveHub: () => undefined,
  useGutter: () => 0,
}));
vi.mock("./icons", () => ({ SparkIcon: () => null }));
vi.mock("./look", async () => {
  const { createElement: h } = await import("react");
  return { T: ({ children, tone }: { children?: ReactNode; tone?: string }) => h("span", { "data-tone": tone }, children) };
});
vi.mock("./parts", () => ({ Header: () => null, Picture: () => null }));
vi.mock("./use-actions", () => ({ useHubActions: () => ({}) }));
vi.mock("./use-hub", () => ({ useHub: () => ({}) }));
vi.mock("./use-shelves", () => ({ shelvesFor: () => [] }));

import { UsageView } from "./HubUsage";
import type { HubActions } from "./use-actions";
import { HUB_LINES } from "./words";

const entry = { id: "meeting-notes", app: "meeting-notes", kind: "app", title: "Meeting notes" } as unknown as AppPageEntry;

function standing(state: "running" | "paused"): string {
  const actions = { status: () => ({ state, manifest: "c".repeat(64) }), has: () => true } as unknown as HubActions;
  const html = renderToStaticMarkup(createElement(UsageView, { entry, actions }));
  const line = state === "paused" ? HUB_LINES.standing.paused : HUB_LINES.standing.running;
  return new RegExp(`<span data-tone="([^"]*)">${line}</span>`, "u").exec(html)?.[1] ?? "";
}

describe("how an app stands on its usage page", () => {
  it("client.paused-tone: is the caution tone once paused, not the success green of a running app", () => {
    expect(standing("paused")).toBe("warning");
    expect(standing("running")).toBe("success");
  });
});
