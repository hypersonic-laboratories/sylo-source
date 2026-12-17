// People is a Settings row only in a build that links people (`RELEASE.people`) and only on a device that has them: off, Settings draws nothing
// for it (no row, no empty card) and its pages are turned away with the rest of what the build leaves out. Privacy's Sharing row likewise.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const here = vi.hoisted(() => ({ people: false, links: undefined as object | undefined }));

vi.mock("@/release", () => ({
  RELEASE: {
    get people() {
      return here.people;
    },
    store: { plans: true },
    settings: { connectors: true, logins: true, recoveryWords: true, messaging: true, details: true, unlockLog: true },
  },
}));
vi.mock("@/session/session", () => ({ useSession: (select: (s: { links: object | undefined }) => unknown) => select({ links: here.links }) }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/features/settings/parts", async () => {
  const { createElement: h } = await import("react");
  return {
    Row: ({ title, href }: { title: string; href: string }) => h("a", { href }, title),
    Group: ({ children }: { children?: unknown }) => h("section", null, children as never),
    SettingsPage: ({ children }: { children?: unknown }) => h("main", null, children as never),
  };
});

beforeEach(() => {
  here.people = false;
  here.links = undefined;
});

describe("Settings' People row", () => {
  it("draws nothing with the switch off, even where the device has people", async () => {
    const { PeopleSettingsRow } = await import("./PeopleRow");
    here.links = {};
    expect(renderToStaticMarkup(createElement(PeopleSettingsRow))).toBe("");
  });

  it("draws nothing with the switch on where the device has no people (a browser logged in through a phone)", async () => {
    const { PeopleSettingsRow } = await import("./PeopleRow");
    here.people = true;
    expect(renderToStaticMarkup(createElement(PeopleSettingsRow))).toBe("");
  });

  it("draws the row to Settings › People with the switch on and people here", async () => {
    const { PeopleSettingsRow } = await import("./PeopleRow");
    here.people = true;
    here.links = {};
    expect(renderToStaticMarkup(createElement(PeopleSettingsRow))).toBe('<a href="/settings/people">People</a>');
  });
});

describe("Privacy's Sharing row", () => {
  it("is not there with the switch off, nor on a device with no people; Blocked people always is", async () => {
    const { PrivacyScreen } = await import("./PrivacyScreen");
    here.links = {};
    const off = renderToStaticMarkup(createElement(PrivacyScreen));
    expect(off).not.toContain("/settings/sharing");
    expect(off).toContain('<a href="/settings/blocked">Blocked people</a>');
    here.people = true;
    here.links = undefined;
    expect(renderToStaticMarkup(createElement(PrivacyScreen))).not.toContain("/settings/sharing");
  });

  it("leads to Settings › Privacy › Sharing with the switch on and people here", async () => {
    const { PrivacyScreen } = await import("./PrivacyScreen");
    here.people = true;
    here.links = {};
    const html = renderToStaticMarkup(createElement(PrivacyScreen));
    expect(html).toContain('<a href="/settings/sharing">Sharing</a>');
    expect(html.indexOf("/settings/sharing")).toBeLessThan(html.indexOf("/settings/blocked"));
  });
});

describe("the People pages' routes", () => {
  it("are turned away with the switch off, and kept with it on", async () => {
    vi.resetModules();
    here.people = false;
    const off = (await import("@/features/settings/shell/tabs")).HIDDEN_SETTINGS_ROUTES;
    expect(off.has("people")).toBe(true);
    expect(off.has("sharing")).toBe(true);
    expect(off.has("privacy")).toBe(false);
    vi.resetModules();
    here.people = true;
    const on = (await import("@/features/settings/shell/tabs")).HIDDEN_SETTINGS_ROUTES;
    expect(on.has("people")).toBe(false);
    expect(on.has("sharing")).toBe(false);
  });
});
