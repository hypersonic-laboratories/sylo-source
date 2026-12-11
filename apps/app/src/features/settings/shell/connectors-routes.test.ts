// Connectors in Settings' route table: its page, the sheet before a sign-in and the question before a disconnect belong to its tab, the two
// lay over the page, and the plain page it replaced (accounts) is its too. A build without Connectors hides all of them.
import { describe, expect, it, vi } from "vitest";

const build = vi.hoisted(() => ({ connectors: true }));

vi.mock("@/features/hands/store", () => ({ HANDS_HERE: false, useHands: () => false }));
vi.mock("@/release", () => ({
  RELEASE: {
    store: { plans: true },
    settings: {
      get connectors() {
        return build.connectors;
      },
      logins: false,
      recoveryWords: true,
      messaging: true,
    },
  },
}));

// the tabs every build has, whatever else it leaves out
const ALWAYS = ["general", "appearance", "autonomy", "messaging", "phone", "wallet", "devices", "data", "help", "legal"];

async function tabs(connectors: boolean) {
  build.connectors = connectors;
  vi.resetModules();
  return await import("./tabs");
}

const ROUTES = ["connectors", "connector", "connector-permissions", "connect-sheet", "disconnect", "accounts"];

describe("Connectors' routes", () => {
  it("are in the build, on the Connectors tab, with the sheet and the question over the page", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES, OVERLAY_ROUTES, TAB_ROUTES, tabOfRoute } = await tabs(true);
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(["general", "appearance", "connectors", ...ALWAYS.slice(2)]);
    for (const route of ROUTES) {
      expect(HIDDEN_SETTINGS_ROUTES.has(route), route).toBe(false);
      expect(
        tabOfRoute(route, undefined, () => false),
        route,
      ).toBe("connectors");
    }
    expect(TAB_ROUTES.has("connectors")).toBe(true);
    expect(OVERLAY_ROUTES.has("connect-sheet")).toBe(true);
    expect(OVERLAY_ROUTES.has("disconnect")).toBe(true);
    expect(OVERLAY_ROUTES.has("connectors")).toBe(false);
  });

  it("are all hidden in a build without Connectors", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES } = await tabs(false);
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(ALWAYS);
    for (const route of ROUTES) expect(HIDDEN_SETTINGS_ROUTES.has(route), route).toBe(true);
  });
});
