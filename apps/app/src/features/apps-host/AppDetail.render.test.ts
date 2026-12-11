/**
 * An installed app's detail page drawn by react-native-web: built from the same parts as the permission sheet (head, section heads, tick and cross rows, capability and key rows), with
 * the strip of figures, a Revoke on what is held, and an Uninstall only for an app that can leave.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/nav/frame", () => ({ usePageColumn: () => ({ width: "100%" }) }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
vi.mock("@/features/hub/look", () => ({
  T: ({ children, kind, tone }: { children?: unknown; kind: string; tone?: string }) =>
    createElement("p", { "data-kind": kind, "data-tone": tone }, children as never),
}));
vi.mock("@/features/hub/detail-parts", () => ({
  Block: ({ title, children, testID }: { title?: string; children?: unknown; testID?: string }) =>
    createElement("section", { "data-block": title, "data-testid": testID }, children as never),
  Hair: () => createElement("hr"),
  Sites: () => createElement("ul"),
}));
vi.mock("@/features/hub/icons", () => {
  const icon = (name: string) => () => createElement("svg", { "data-icon": name });
  return { CheckIcon: icon("check"), CloseIcon: icon("close"), ChevronRight: icon("chevron") };
});
vi.mock("@/ui", () => ({
  Button: ({ label, testID }: { label: string; testID: string }) => createElement("button", { type: "button", "data-testid": testID }, label),
  PressableScale: ({ children, testID }: { children?: unknown; testID?: string }) => createElement("a", { "data-testid": testID }, children as never),
}));

import { AppDetail, type AppDetailProps } from "./AppDetail";

const base: AppDetailProps = {
  title: "Usage",
  source: "Made by your Sylo",
  tile: createElement("i"),
  can: ["Read the week's numbers"],
  cannot: ["Sign in to any account"],
  capabilities: [
    { api: "files", label: "Your files", why: "Keep a picture of the week", sensitive: true, allowed: true },
    { api: "notify", label: "Notifications", why: "Tell you when a limit nears", sensitive: false, allowed: false },
  ],
  keys: [{ name: "claude", label: "Claude sign-in", set: false }],
  onKeys: () => {},
  activity: [],
  usage: { sparksWeek: "12", storage: "3 KB", lastUsed: "2h ago" },
  onRevoke: () => {},
  onOpen: () => {},
  onDone: () => {},
};

describe("AppDetail", () => {
  const html = renderToStaticMarkup(createElement(AppDetail, base));

  it("is drawn from the permission sheet's parts: the figures, ticks and crosses, what it may use, its keys", () => {
    expect(html).toContain('data-testid="item-facts"');
    for (const word of ["Sparks a week", "Room kept", "Last used", "12", "3 KB", "2h ago"]) expect(html).toContain(word);
    expect(html).toContain('data-block="What it can do"');
    expect(html).toContain('data-block="What it cannot do"');
    expect(html).toContain('data-block="What it may use"');
    expect(html).toContain('data-testid="grant-capability-files"');
    expect(html).toContain('data-testid="grant-key-claude"');
    expect(html).not.toContain("data-eyebrow");
  });

  it("offers Revoke only on what is held, and Uninstall only for an app that can leave", () => {
    expect(html).toContain('data-testid="detail-revoke-files"');
    expect(html).not.toContain('data-testid="detail-revoke-notify"');
    expect(html).not.toContain('data-testid="detail-uninstall"');
    expect(renderToStaticMarkup(createElement(AppDetail, { ...base, onUninstall: () => {} }))).toContain('data-testid="detail-uninstall"');
  });

  it("says Allowed or Not allowed on each capability", () => {
    expect(html).toContain("Allowed");
    expect(html).toContain("Not allowed");
  });
});
