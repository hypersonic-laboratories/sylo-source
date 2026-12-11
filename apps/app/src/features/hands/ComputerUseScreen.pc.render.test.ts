// Computer use in a PC's window, as the page draws it (react-native-web, server markup): Windows' host says it has hands, linked, with no macOS
// permission to ask for. The page calls the computer this PC, draws no macOS permission rows and no Remote switch (Code sessions on a PC are not
// built), and keeps what a PC has: open at login, keeping it awake, unlinking it.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const box =
  (tag: string) =>
  ({ title, line, note, children }: { title?: string; line?: string; note?: string; children?: ReactNode }) =>
    createElement(tag, null, title, line, children, note);

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/core/desktop/system", () => ({ desktopSystem: () => "windows" }));
vi.mock("expo-router", () => ({ Redirect: () => null, router: { push: () => {} } }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/state/onboarding", () => ({ sentenceCase: (s: string) => s.charAt(0).toUpperCase() + s.slice(1), useAgentName: () => "your Sylo" }));
vi.mock("@/ui", () => ({ lastWordsTogether: (s: string) => s, Text: box("span") }));
vi.mock("@/features/settings/parts", () => ({ Group: box("section"), PLATE_INSET: 0, Row: box("p"), SettingsPage: box("main") }));
vi.mock("./ComputerActivity", () => ({ ComputerActivity: () => null }));
vi.mock("./AwakeRow", () => ({ AwakeToggle: () => createElement("i", null, "awake-switch") }));
vi.mock("./LoginRow", () => ({ LoginToggle: () => createElement("i", null, "login-switch"), useLoginItem: () => true }));
vi.mock("./RemoteRow", () => ({ RemoteToggle: () => createElement("i", null, "remote-switch") }));
vi.mock("./parts", () => ({
  Note: () => null,
  PermissionNotice: () => null,
  StatusCard: box("header"),
  sayAnswer: () => {},
  TargetIcon: () => null,
  useDevReducedMotion: () => {},
  usePermissionRows: () => [createElement("i", { key: "row" }, "macos-permission-row")],
}));
// what Windows' host answers (hands/windows: Accessibility and Screen Recording held, the rest not a PC's to say), linked and set up
const STATE = {
  version: 1,
  paused: false,
  reset: false,
  linked: true,
  connection: "connected",
  wantsToken: false,
  acting: undefined,
  asking: false,
  confirming: false,
  permissions: { accessibility: "granted", screenRecording: "granted", fullDiskAccess: "unknown", calendars: "unknown", contacts: "unknown" },
  folders: [{ folder: "~\\Documents\\Sylo", sylo: true, see: "allow", change: "allow", delete: "allow" }],
  remote: false,
  slackCode: false,
  keepAwake: false,
  chromeExtension: false,
};
vi.mock("./store", () => ({
  HANDS_HERE: true,
  ask: async () => undefined,
  hands: {},
  pauseNow: async () => undefined,
  useHands: (pick: (s: object) => unknown) => pick({ state: STATE, busy: null, linkWhy: null }),
}));

const { ComputerUseScreen } = await import("./ComputerUseScreen");

// breaks if the page draws a Mac's rows and words whatever the window's system
describe("Computer use in a PC's window", () => {
  const page = renderToStaticMarkup(createElement(ComputerUseScreen));

  it("calls the computer this PC, never a Mac", () => {
    expect(page).toContain("This PC");
    expect(page).toContain("Unlink this PC");
    expect(page).toContain("Linking again asks you on this PC.");
    expect(page).not.toMatch(/\bMac\b|macOS/);
  });

  it("draws no macOS permission rows and no Remote switch", () => {
    expect(page).not.toContain("macos-permission-row");
    expect(page).not.toContain("Full permission");
    expect(page).not.toContain("remote-switch");
  });
});
