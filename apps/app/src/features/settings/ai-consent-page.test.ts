// Sharing with AI services in Settings: the iPhone app's page alone, as the consent screen is, with the same list and the way to withdraw.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

vi.mock("@/features/hands/store", () => ({ HANDS_HERE: false, useHands: () => false }));

const source = (relative: string) => ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";

async function tabsOn(os: "ios" | "android" | "web") {
  vi.resetModules();
  vi.stubEnv("EXPO_OS", os);
  return await import("./shell/tabs");
}

afterEach(() => vi.unstubAllEnvs());

describe("the page in Settings", () => {
  it("opens in the iPhone app, and is hidden on Android, the web and in the desktop app", async () => {
    expect((await tabsOn("ios")).HIDDEN_SETTINGS_ROUTES.has("ai-consent")).toBe(false);
    for (const os of ["android", "web"] as const) expect((await tabsOn(os)).HIDDEN_SETTINGS_ROUTES.has("ai-consent"), os).toBe(true);
  });

  it("is a row of Legal info, beside AI & your data, only where the app asks", () => {
    expect(source("./LegalScreen.tsx")).toMatch(/\{AI_CONSENT_ASKED \? <Row [^\n]*href=\{"\/settings\/ai-consent" as Href\} \/> : null\}/);
  });

  it("shows the consent screen's own list and withdraws through the one answer that deletes the record and signs out", () => {
    const screen = source("./AiConsentScreen.tsx");
    for (const shown of ["CONSENT.sent.map(", "CONSENT.sentTo", '<Recipients only="written"', "withdrawAndSignOut()"]) expect(screen).toContain(shown);
  });
});
