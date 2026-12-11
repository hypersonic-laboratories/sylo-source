/** The guest shell: Code's session list with New session and Sign out beside the page on a wide window, over it on a phone, and nothing of the rest of the app. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const size = { width: 1440, drawer: false };
vi.stubGlobal("__DEV__", false);
vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  useWindowDimensions: () => ({ width: size.width, height: 800, scale: 1, fontScale: 1 }),
}));
vi.mock("@/nav/app-sidebar", () => ({
  useAppSidebar: () => ({ Section: () => createElement("div", { "data-testid": "code-list" }), add: { run: () => {} } }),
}));
vi.mock("@/auth/endSession", () => ({ endSession: async () => {} }));
vi.mock("@/features/sidechats/store", () => ({
  useSideChats: Object.assign((select: (state: { drawer: boolean }) => boolean) => select({ drawer: size.drawer }), {
    getState: () => ({ setDrawer: (open: boolean) => void (size.drawer = open) }),
  }),
}));
vi.mock("@/ui", () => ({ Text: ({ children }: { children?: unknown }) => createElement("span", null, children as never) }));
vi.mock("@/design", async () => {
  const { colors } = await import("@/design/tokens");
  return { useTheme: () => ({ colors: colors.dark }) };
});

async function draw(width: number, open: boolean): Promise<string> {
  size.width = width;
  size.drawer = open;
  const { GuestShell } = await import("./GuestShell");
  return renderToStaticMarkup(createElement(GuestShell, null, createElement("main", { id: "page" })));
}

describe("the guest shell", () => {
  it("docks the session list, New session and Sign out beside the page on a desktop window", async () => {
    const html = await draw(1440, true);
    for (const part of ["guest-sessions", "code-list", "guest-new-session", "guest-sign-out", 'id="page"']) {
      expect(html).toContain(part);
    }
  });

  it("keeps the list away on a phone until the page asks for it, then draws it over the page", async () => {
    expect(await draw(390, false)).not.toContain("guest-sessions");
    const html = await draw(390, true);
    for (const part of ["guest-sessions", "code-list", "guest-new-session", "guest-sign-out", 'id="page"']) {
      expect(html).toContain(part);
    }
  });
});
