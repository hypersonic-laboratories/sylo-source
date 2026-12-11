/**
 * The update-required gate on Android (./UpdateRequired.tsx), react-native stood in by elements that print the props TalkBack and the text size read: until the core
 * refuses the chain the app is drawn as it is; once it does, the app stays mounted but hidden from TalkBack (`no-hide-descendants`), and the cover is a modal view
 * whose title is a heading, whose text scales with the system size (no cap, no line limit) inside a scroll, and whose one button opens Google Play through the link
 * host, with words TalkBack reads. The browser render (update-required.render.test.ts) measures the same view at phone and desktop width.
 */
import { STAGING_DOWNLOAD_PAGE, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ urls: [] as string[] }));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? (style as Record<string, unknown>) : {};
  const element =
    (tag: string) =>
    ({ children, style, contentContainerStyle: _content, ...props }: Record<string, unknown> & { children?: ReactNode; style?: unknown }) =>
      h(
        tag,
        {
          "data-style": JSON.stringify(flatten(style)),
          ...Object.fromEntries(
            Object.entries(props)
              .filter(([, v]) => typeof v !== "function")
              .map(([k, v]) => [`data-${k.toLowerCase()}`, String(v)]),
          ),
        },
        children,
      );
  return {
    Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
    StyleSheet: { create: <T>(s: T) => s, flatten, hairlineWidth: 1, absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } },
    View: element("view"),
    ScrollView: element("scroll"),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }) }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("../../design/theme", async () => {
  const tokens = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", isDark: false, colors: tokens.colors.light }) };
});
vi.mock("../../session/session", () => ({
  useSession: (pick: (s: { endpoints: { downloadPage: string } }) => unknown) => pick({ endpoints: { downloadPage: STAGING_DOWNLOAD_PAGE } }),
}));
vi.mock("../../core/links/open-url.ts", () => ({
  openSystem: async (url: string) => {
    opened.urls.push(url);
    return true;
  },
}));
vi.mock("../../nav/desktop", () => ({ DESKTOP: false }));
// the shared Text and Button have their own tests: here they print what they were given
vi.mock("../../ui/Text", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: ({ children, variant, accessibilityRole, numberOfLines, maxFontSizeMultiplier, testID }: Record<string, unknown> & { children?: ReactNode }) =>
      h(
        "text",
        { "data-variant": variant, "data-role": accessibilityRole, "data-lines": numberOfLines, "data-cap": maxFontSizeMultiplier, "data-testid": testID },
        children,
      ),
  };
});
const pressed = vi.hoisted(() => ({ press: undefined as (() => void) | undefined }));
vi.mock("../../ui/Button", async () => {
  const { createElement: h } = await import("react");
  return {
    Button: ({ label, accessibilityHint, onPress, testID }: { label: string; accessibilityHint?: string; onPress?: () => void; testID?: string }) => {
      pressed.press = onPress;
      return h("button", { "data-hint": accessibilityHint, "data-testid": testID }, label);
    },
  };
});

import { noteChainRefusal, resetUpdateRequiredForTests, UPDATE_REQUIRED_CODE } from "../../core/device/update-required.ts";
import { UpdateRequiredGate } from "./UpdateRequired.tsx";

afterEach(() => {
  resetUpdateRequiredForTests();
  opened.urls.length = 0;
  pressed.press = undefined;
});

const draw = () => renderToStaticMarkup(createElement(UpdateRequiredGate, null, createElement("app", null, "the app")));

describe("the update-required gate on Android", () => {
  it("draws the app as it is while the core follows the chain", () => {
    noteChainRefusal("bad_signature");
    const html = draw();
    expect(html).toContain("<app>the app</app>");
    expect(html).not.toContain("update-required");
    expect(html).toContain('data-importantforaccessibility="auto"');
  });

  it("covers the app, keeps it mounted and hidden from TalkBack, once the core refuses the chain for a critical extension it predates", () => {
    noteChainRefusal(UPDATE_REQUIRED_CODE);
    const html = draw();
    expect(html).toContain("<app>the app</app>");
    expect(html).toContain('data-importantforaccessibility="no-hide-descendants"');
    expect(html).toContain('data-aria-hidden="true"');
    expect(html).toMatch(/data-accessibilityviewismodal="true"/);
    expect(html).toMatch(/<text data-variant="title\.1" data-role="header" data-testid="update-required-title">Update Sylo to keep using this account<\/text>/);
    expect(html).toContain("Nothing on this device was changed or removed.");
    // the system text size reaches every line: no cap, no line limit, and a scroll to grow into
    expect(html).not.toMatch(/data-cap=|data-lines=/);
    expect(html).toContain("<scroll");
    expect(html).toMatch(/<button data-hint="Opens Sylo&#x27;s page in the store" data-testid="update-required-action">Open Google Play<\/button>/);
  });

  it("opens the store through the link host, and does nothing else", () => {
    noteChainRefusal(UPDATE_REQUIRED_CODE);
    draw();
    pressed.press?.();
    expect(opened.urls).toEqual([`https://${STAGING_LINK_HOST}/p`]);
  });
});
