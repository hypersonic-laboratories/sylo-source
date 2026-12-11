// The router's boundary (the one the root layout exports) starts again the way the app's own does: after a chunk of the web build failed to load, by loading the
// page afresh, since drawing the route again would only meet the failure React keeps; after anything else, by drawing it again.
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../fx/test-hook-root";

const pressed = vi.hoisted(() => ({ current: undefined as (() => void) | undefined }));

vi.mock("react-native", () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: "View", Platform: { OS: "web" }, useColorScheme: () => "light" }));
vi.mock("../core/ui/button.tsx", () => ({
  Button: (props: { onPress: () => void }) => {
    pressed.current = props.onPress;
    return null;
  },
}));
vi.mock("../core/ui/text.tsx", () => ({ Text: () => null }));
vi.mock("../core/theme/theme.tsx", () => ({
  ThemeProvider: ({ children }: { children: unknown }) => children,
  useTheme: () => ({ colors: { background: "#fff" } }),
}));
vi.mock("@lingui/react", () => ({
  I18nProvider: ({ children }: { children: unknown }) => children,
  useLingui: () => ({ _: (d: unknown) => String(d), i18n: { _: (d: unknown) => String(d) } }),
}));
vi.mock("../core/errors/reporting.ts", () => ({ reportError: () => undefined }));

const reload = vi.fn();

beforeEach(() => {
  reload.mockClear();
  pressed.current = undefined;
  vi.stubGlobal("location", { reload, pathname: "/" });
  vi.stubGlobal("document", {});
});

async function pressStartAgainAfter(error: Error): Promise<ReturnType<typeof vi.fn>> {
  const { RouteErrorBoundary } = await import("../core/errors/route-boundary.tsx");
  const retry = vi.fn();
  const root = hookRoot();
  root.render(createElement(RouteErrorBoundary, { error, retry }));
  pressed.current?.();
  root.unmount();
  return retry;
}

describe("the router's boundary's Start again", () => {
  // breaks when it hands the press to the router's retry alone: a chunk's failure is drawn again for ever
  it("loads the page afresh after a chunk failed to load", async () => {
    const retry = await pressStartAgainAfter(new Error("Loading chunk /_expo/static/js/web/walk-0.js failed."));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it("draws the route again after anything else", async () => {
    const retry = await pressStartAgainAfter(new TypeError("Cannot read properties of undefined (reading 'name')"));
    expect(reload).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
