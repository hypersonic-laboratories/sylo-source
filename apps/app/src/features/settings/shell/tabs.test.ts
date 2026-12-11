// Computer use is this Mac's tab: it is in Settings only in the desktop app's window, in a build that has it, and shows only once the Mac's
// host says it has hands. Everywhere else its routes are hidden with the rest of what the build leaves out. The Macs linked to your Sylo are in Devices.
import { beforeEach, describe, expect, it, vi } from "vitest";

const here = vi.hoisted(() => ({ hands: false, state: undefined as object | null | undefined, yourMac: false }));

vi.mock("@/features/hands/store", () => ({
  get HANDS_HERE() {
    return here.hands;
  },
  useHands: (select: (s: { state: object | null | undefined }) => unknown) => select({ state: here.state }),
}));
vi.mock("@/release", () => ({
  RELEASE: {
    store: { plans: true },
    get yourMac() {
      return here.yourMac;
    },
    settings: {
      connectors: false,
      logins: false,
      recoveryWords: true,
      messaging: true,
    },
  },
}));

// the tabs every build has, whatever else it leaves out, in their groups' order (TAB_GROUPS)
const ALWAYS = ["general", "appearance", "autonomy", "messaging", "phone", "wallet", "devices", "data", "help", "legal"];

async function tabs(hands: boolean, yourMac = false) {
  here.hands = hands;
  here.yourMac = yourMac;
  vi.resetModules();
  return await import("./tabs");
}

beforeEach(() => {
  here.state = undefined;
});

describe("the Computer use tab", () => {
  it("is in no list, and its routes are hidden, outside the desktop window or in a build without it", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES, useSettingsTabs } = await tabs(false);
    here.state = {};
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(ALWAYS);
    expect(useSettingsTabs().map((t) => t.id)).toEqual(ALWAYS);
    for (const route of ["computer", "computer-app", "computer-setup"]) expect(HIDDEN_SETTINGS_ROUTES.has(route), route).toBe(true);
  });

  it("hides Sylo in Chrome's dialog in a build without it, and lays it over the page beneath", async () => {
    const { HIDDEN_SETTINGS_ROUTES, OVERLAY_ROUTES } = await tabs(false);
    expect(HIDDEN_SETTINGS_ROUTES.has("chrome")).toBe(true);
    expect(OVERLAY_ROUTES.has("chrome")).toBe(true);
  });

  it("lays every sheet route and the report over the page beneath them: one list of sheets (nav/settings-links), plus the report", async () => {
    const { OVERLAY_ROUTES } = await tabs(true);
    for (const route of ["connect-sheet", "detail", "model-add", "model-detail", "model-remove", "logout", "report"])
      expect(OVERLAY_ROUTES.has(route), route).toBe(true);
    expect(OVERLAY_ROUTES.has("model")).toBe(false);
  });

  it("shows in the desktop window only once the Mac says it has hands", async () => {
    const { HIDDEN_SETTINGS_ROUTES, useSettingsTabs } = await tabs(true);
    // not read yet, and a system without hands: no tab
    expect(useSettingsTabs().map((t) => t.id)).toEqual(ALWAYS);
    here.state = null;
    expect(useSettingsTabs().map((t) => t.id)).toEqual(ALWAYS);
    here.state = {};
    expect(useSettingsTabs().map((t) => t.id)).toEqual(["general", "appearance", "autonomy", "computer", ...ALWAYS.slice(3)]);
    for (const route of ["computer", "computer-app", "computer-setup"]) expect(HIDDEN_SETTINGS_ROUTES.has(route), route).toBe(false);
  });

  it("keeps its pages under its own tab, with setup over it", async () => {
    const { tabOfRoute, OVERLAY_ROUTES, TAB_ROUTES } = await tabs(true);
    for (const route of ["computer", "computer-app", "computer-setup"])
      expect(
        tabOfRoute(route, undefined, () => false),
        route,
      ).toBe("computer");
    expect(OVERLAY_ROUTES.has("computer-setup")).toBe(true);
    expect(TAB_ROUTES.has("computer")).toBe(true);
    expect(TAB_ROUTES.has("computer-app")).toBe(false);
  });

  it("lights no tab for the Emergency Kit, which Tasks opens and no tab owns", async () => {
    const { NO_TAB_ROUTES, TAB_ROUTES } = await tabs(false);
    expect(NO_TAB_ROUTES.has("emergency-kit")).toBe(true);
    expect(NO_TAB_ROUTES.has("account")).toBe(false);
    expect(TAB_ROUTES.has("emergency-kit")).toBe(false);
  });
});

describe("the Macs linked to your Sylo", () => {
  it("have no tab of their own: they are in Devices, and the old page's address leads there", async () => {
    const { SETTINGS_TABS, tabOfRoute, TAB_ROUTES, useSettingsTabs } = await tabs(false, true);
    here.state = undefined;
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(ALWAYS);
    expect(useSettingsTabs().map((t) => t.id)).toEqual(ALWAYS);
    expect(tabOfRoute("your-mac", undefined, () => false)).toBe("devices");
    expect(TAB_ROUTES.has("your-mac")).toBe(false);
  });

  it("keeps a device's page under the Devices tab", async () => {
    const { tabOfRoute } = await tabs(false);
    expect(tabOfRoute("device/[id]", { id: "abc" }, () => false)).toBe("devices");
  });
});

describe("the tabs Messaging leaves out", () => {
  async function without(opts: { messaging: boolean }) {
    vi.resetModules();
    vi.doMock("@/release", () => ({
      RELEASE: {
        store: { plans: true },
        yourMac: false,
        settings: { connectors: false, logins: false, recoveryWords: true, messaging: opts.messaging },
      },
    }));
    return await import("./tabs");
  }

  it("drops Messaging channels and its route in a build without them", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES } = await without({ messaging: false });
    expect(SETTINGS_TABS.map((t) => t.id)).not.toContain("messaging");
    for (const route of ["messaging", "channel"]) expect(HIDDEN_SETTINGS_ROUTES.has(route), route).toBe(true);
  });
});

describe("the tabs' groups", () => {
  it("list every tab once, in the tab list's own order, so the arrow keys walk them as they are seen", async () => {
    here.hands = true;
    vi.resetModules();
    const { TAB_GROUPS, TAB } = await import("./tabs");
    const grouped = TAB_GROUPS.flatMap((g) => g.ids);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(grouped).toEqual(Object.keys(TAB));
  });

  it("leave out a group whose tabs a build has none of, and label only your Sylo's, the Vault and Security", async () => {
    const { groupTabs, groupTitle, SETTINGS_TABS } = await tabs(false);
    const groups = groupTabs(SETTINGS_TABS);
    expect(groups.map((g) => g.key)).toEqual(["general", "sylo", "vault", "safety", "help"]);
    expect(groups.flatMap((g) => g.tabs.map((t) => t.id))).toEqual(SETTINGS_TABS.map((t) => t.id));
    expect(groupTabs(SETTINGS_TABS.filter((t) => t.id === "general" || t.id === "help")).map((g) => g.key)).toEqual(["general", "help"]);
    expect(groups.map((g) => groupTitle(g.key, "Nova"))).toEqual([null, "Nova", "Vault", "Security", null]);
  });
});

describe("the Appearance tab", () => {
  it("sits under General, in its group, and keeps its pages lit: the page itself, the old Look address and the background's editor", async () => {
    const { SETTINGS_TABS, TAB_GROUPS, TAB_ROUTES, tabOfRoute } = await tabs(false);
    expect(SETTINGS_TABS.map((t) => t.id).slice(0, 2)).toEqual(["general", "appearance"]);
    expect(TAB_GROUPS.find((g) => g.key === "general")?.ids).toEqual(["general", "appearance"]);
    for (const route of ["appearance", "look", "background"])
      expect(
        tabOfRoute(route, undefined, () => false),
        route,
      ).toBe("appearance");
    expect(TAB_ROUTES.has("appearance")).toBe(true);
    expect(TAB_ROUTES.has("background")).toBe(false);
  });
});

describe("the Slack tab", () => {
  async function withSlack(slack: boolean) {
    vi.resetModules();
    vi.doMock("@/release", () => ({
      RELEASE: {
        slack,
        store: { plans: true },
        yourMac: false,
        settings: { connectors: false, logins: false, recoveryWords: true, messaging: true },
      },
    }));
    return await import("./tabs");
  }

  it("is hidden, with its route, while RELEASE.slack is off, and listed once it is on", async () => {
    const off = await withSlack(false);
    expect(off.SETTINGS_TABS.map((t) => t.id)).not.toContain("slack");
    expect(off.HIDDEN_SETTINGS_ROUTES.has("slack")).toBe(true);
    const on = await withSlack(true);
    expect(on.SETTINGS_TABS.map((t) => t.id)).toContain("slack");
    expect(on.HIDDEN_SETTINGS_ROUTES.has("slack")).toBe(false);
  });
});
