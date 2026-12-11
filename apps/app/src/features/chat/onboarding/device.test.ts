// What the guided-start cards' taps hand the connect sheet on this device (./device): the email card asks for the person's email and never for one
// mailbox, so the sheet asks which where more than one is offered; a card that names an app opens that app's sheet. The router, the connect sheet's
// intent and the device's own modules are stood in for.
import { beforeEach, describe, expect, test, vi } from "vitest";

const seen = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("expo-router", () => ({ router: { push: (href: string) => seen.calls.push(["push", href]) } }));
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));
vi.mock("@/features/mepedia/assistant-apps", () => ({
  ASSISTANT_APPS: [],
  preferredAssistantApp: () => "chatgpt",
  installedAssistantApps: async () => [],
  noteSiteOpened: () => {},
  openAddress: async () => true,
  openAssistantApp: async () => true,
}));
vi.mock("@/features/onboarding/connect/use-connectors", () => ({
  connectIntent: { set: (intent: unknown) => seen.calls.push(["intend", intent]) },
}));
vi.mock("./live", () => ({ liveOnboarding: { skip: () => true, tellPlace: () => true, locatePlace: async () => {}, typePlace: () => {} } }));

const { act } = await import("./device");
const { CONNECT_SHEET, CONNECTORS } = await import("./actions");

beforeEach(() => {
  seen.calls = [];
});

describe("the cards' taps on this device", () => {
  test("the email card opens the connect sheet for the person's email, naming no mailbox: the sheet opens on the one offered, or asks which", () => {
    act.connect();
    expect(seen.calls).toEqual([
      ["intend", { email: true }],
      ["push", CONNECT_SHEET],
    ]);
  });

  test("a card that names an app still opens that app's sheet, a mailbox among them, and a lapsed account is connected again", () => {
    act.connectApp("gmail", true);
    act.connectApp("slack", true, "conn-1");
    act.connectApp("evil-site", false);
    expect(seen.calls).toEqual([
      ["intend", { provider: "gmail" }],
      ["push", CONNECT_SHEET],
      ["intend", { provider: "slack", again: "conn-1" }],
      ["push", CONNECT_SHEET],
      ["push", CONNECTORS],
    ]);
  });
});
