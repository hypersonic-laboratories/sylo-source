// The pages that are only a promise (./soon.ts): their words, and the tab table's Wallet and Logins.
import { describe, expect, it, vi } from "vitest";

import { CALENDAR_SOON, SOON_PAGES } from "./soon";

vi.mock("@/features/hands/store", () => ({ HANDS_HERE: false, useHands: () => false }));

describe("the words", () => {
  it("are plain: one sentence that nothing is asked of you yet, and no jargon or dashes", () => {
    const text = [...Object.values(SOON_PAGES).flatMap((page) => [page.title, page.lede, page.note]), ...Object.values(CALENDAR_SOON)].join(" ");
    expect(text).not.toMatch(/\b(AI|assistant|bot|agent)\b/i);
    expect(text).not.toContain("—");
    for (const page of Object.values(SOON_PAGES)) expect(page.note.startsWith("Coming soon.")).toBe(true);
  });
});

async function tabsWith(settings: Record<string, boolean>) {
  vi.resetModules();
  vi.doMock("@/release", () => ({
    RELEASE: {
      store: { plans: true },
      settings: {
        connectors: true,
        autonomy: true,
        recoveryWords: true,
        messaging: true,
        ...settings,
      },
    },
  }));
  return await import("./shell/tabs");
}

describe("Wallet and Logins in the tab table", () => {
  it("has Wallet always, and Logins as a page while its flag is on", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES } = await tabsWith({ logins: true });
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual([
      "general",
      "appearance",
      "connectors",
      "autonomy",
      "messaging",
      "phone",
      "wallet",
      "logins",
      "devices",
      "data",
      "help",
      "legal",
    ]);
    expect(SETTINGS_TABS.find((t) => t.id === "logins")?.title).toBe("Logins");
    expect(HIDDEN_SETTINGS_ROUTES.has("wallet")).toBe(false);
    expect(HIDDEN_SETTINGS_ROUTES.has("logins")).toBe(false);
    expect(HIDDEN_SETTINGS_ROUTES.has("never-fill")).toBe(false);
    expect(HIDDEN_SETTINGS_ROUTES.has("vault")).toBe(false);
  });

  it("a build without Logins has no tab for it and hides its route and the Vault's combined page", async () => {
    const { SETTINGS_TABS, HIDDEN_SETTINGS_ROUTES } = await tabsWith({ logins: false });
    expect(SETTINGS_TABS.map((t) => t.id)).not.toContain("logins");
    expect(HIDDEN_SETTINGS_ROUTES.has("logins")).toBe(true);
    expect(HIDDEN_SETTINGS_ROUTES.has("never-fill")).toBe(true);
    expect(HIDDEN_SETTINGS_ROUTES.has("vault")).toBe(true);
    expect(HIDDEN_SETTINGS_ROUTES.has("wallet")).toBe(false);
  });
});
