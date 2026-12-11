// Settings' one header (./SettingsHeader): the rule for its one button, and the row it draws (title first, the button after it on the same centre line).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/ui", () => ({
  Text: ({ children }: { children: unknown }) => createElement("h1", null, children as string),
  GlassIconButton: ({ label, testID }: { label: string; testID: string }) =>
    createElement("button", { type: "button", "aria-label": label, "data-testid": testID }),
  PressableScale: ({ accessibilityLabel, testID }: { accessibilityLabel: string; testID: string }) =>
    createElement("button", { type: "button", "aria-label": accessibilityLabel, "data-testid": testID }),
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children, ...rest }: { children: unknown; "aria-hidden"?: boolean }) =>
      createElement("div", { "data-animated": "", ...(rest["aria-hidden"] ? { "aria-hidden": "true" } : {}) }, children as never),
  },
  useAnimatedReaction: () => undefined,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ get: () => value, set: () => undefined }),
  withTiming: (to: number) => to,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: (insets: { top: number }) => insets.top + 8 }));
vi.mock("@/ui/EdgeFade", () => ({
  EdgeFade: ({ strip, height }: { strip: number; height: number }) => createElement("i", { "data-fade": `${strip}/${height}` }),
}));
vi.mock("@/design", () => ({
  ease: { out: (x: number) => x },
  ms: (value: number) => value,
  layout: { hit: 44, gutter: { compact: 16 } },
  radius: { full: 999 },
  useTheme: () => ({ colors: { bg: { muted: "#eee" }, text: { secondary: "#666" } } }),
}));

const { headerButton, SettingsBar, SettingsHeader } = await import("./SettingsHeader.tsx");

const page = (over: Partial<Parameters<typeof headerButton>[0]>) => ({ route: "logins", root: false, tabRoute: false, alone: false, wide: false, ...over });

describe("the header's one button", () => {
  it("is Close on Settings' first page and on a page alone on its stack", () => {
    expect(headerButton(page({ route: "index" }))).toBe("close");
    expect(headerButton(page({ root: true }))).toBe("close");
    expect(headerButton(page({ alone: true, tabRoute: true }))).toBe("close");
  });

  it("is Back on every page pushed over another on a phone, the tabs' own pages included", () => {
    expect(headerButton(page({ route: "logins", tabRoute: true }))).toBe("back");
    expect(headerButton(page({ route: "connectors", tabRoute: true }))).toBe("back");
    expect(headerButton(page({ route: "plan" }))).toBe("back");
  });

  it("is Close on a tab's page in the web's two-pane modal, where the tabs sit beside it, and Back on a page pushed there", () => {
    expect(headerButton(page({ wide: true, tabRoute: true }))).toBe("close");
    expect(headerButton(page({ wide: true, route: "plan" }))).toBe("back");
  });
});

describe("the header's row", () => {
  const html = (button: "close" | "back") => renderToStaticMarkup(createElement(SettingsHeader, { title: "Logins", button, onPress: () => {} }));

  it("puts the title first and the button after it, on one row centred on the title", () => {
    const out = html("back");
    expect(out.indexOf("Logins")).toBeLessThan(out.indexOf('aria-label="Back"'));
    expect(out).toMatch(/flex-direction:\s*row|r-flexDirection-18u37iz/);
    expect(out).toMatch(/align-items:\s*center|r-alignItems-1awozwy/);
  });

  it("a phone's first page keeps only its large title: the button is the row's that stays", () => {
    const out = renderToStaticMarkup(createElement(SettingsHeader, { title: "Settings", button: "close", onPress: () => {}, bare: true }));
    expect(out).toContain("Settings");
    expect(out).not.toContain("<button");
  });

  it("puts a page's own act beside the button in the web's pane", () => {
    const action = { icon: { ios: "plus", android: "add", web: "add" }, label: "Add a device", onPress: () => {}, testID: "devices-add" };
    const out = renderToStaticMarkup(createElement(SettingsHeader, { title: "Devices", button: "close", onPress: () => {}, pane: true, action }));
    expect(out.indexOf('aria-label="Add a device"')).toBeLessThan(out.indexOf('aria-label="Close Settings"'));
  });

  it("names the button for what it does", () => {
    expect(html("close")).toContain('aria-label="Close Settings"');
    expect(html("close")).toContain('data-testid="settings-close"');
    expect(html("back")).toContain('data-testid="settings-back"');
  });
});

describe("Settings' pages", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const parts = fs.readFileSync(filePathOf(new URL("./parts.tsx", import.meta.url)), "utf8");

  it("all draw this header, on the phone's page and in the web's pane, with the button the rule picks", () => {
    // a phone: the first page's large title in the page and the row that stays (the button, a page's title and act), both from the one rule
    expect(parts).toMatch(/<SettingsHeader bare title=\{title\} button=\{button\} onPress=\{press\}/);
    expect(parts).toMatch(/<SettingsBar\s+title=\{title\}\s+button=\{button\}\s+onPress=\{press\}/);
    expect(parts).toMatch(/<SettingsHeader pane title=\{title\} button=\{button\} onPress=\{press\} action=\{action\}/);
    // a page opened from another has no large title: its title is the row's
    expect(parts).toMatch(/const opened = !wide && button === "back";/);
    expect(parts).toMatch(/wide \|\| opened \? null :/);
    expect(parts).toMatch(/const button = headerButton\(\{/);
    expect(parts).not.toMatch(/<PageTop\b/);
  });
});

describe("the row that stays on a phone", () => {
  const zero = { get: () => 0 } as never;
  const action = { icon: { ios: "plus", android: "add", web: "add" }, label: "Add a device", onPress: () => {}, testID: "devices-add" };
  const html = (button: "close" | "back", withAction = false) =>
    renderToStaticMarkup(
      createElement(SettingsBar, {
        title: "Devices",
        button,
        onPress: () => {},
        shown: zero,
        ground: zero,
        color: "#f2f2f7",
        ...(withAction ? { action } : {}),
      }),
    );

  it("on a page opened from another: Back first, the title (the page's header), then the page's act", () => {
    const out = html("back", true);
    expect(out).toContain('data-testid="settings-back"');
    expect(out).toContain('aria-label="Back"');
    expect(out.indexOf('aria-label="Back"')).toBeLessThan(out.indexOf('aria-label="Add a device"'));
    expect(out).toContain('data-testid="devices-add"');
    // the title is the page's one header here, so it is not hidden from assistive tech
    expect(out).not.toMatch(/aria-hidden="true"[^>]*>(<[^>]+>)*Devices/);
  });

  it("on Settings' first page: the X at the row's end, the small title for the eye only", () => {
    const out = html("close");
    expect(out).toContain('aria-label="Close Settings"');
    expect(out).not.toContain('aria-label="Back"');
    expect(out).toMatch(/aria-hidden="true"[^>]*>(<[^>]+>)*Devices/);
  });

  it("stands a breath under the top, on the header fade, whole down to under the row", () => {
    // top inset 8 and the row's 8 of air, the 44 pt row, 8 under it: 68 held of a fade 114 tall
    expect(html("back")).toContain('data-fade="68/114"');
    expect(html("back")).toContain("margin-top:16px");
  });
});
