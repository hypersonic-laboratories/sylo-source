// Obsidian's row in Settings → Connectors, as it draws (react-native-web, server markup): in a PC's desktop window, whose host is ready for a
// vault, its line names this PC; in a Mac's window and on a phone, which has no host of its own to name, it says a Mac.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const here = vi.hoisted(() => ({ system: undefined as string | undefined, hands: false }));

const box =
  (tag: string) =>
  ({ title, line, children }: { title?: string; line?: string; children?: ReactNode }) =>
    createElement(tag, null, title, line, children);

// a host linked and not paused, with no vault yet: the row offers Connect
const STATE = { linked: true, paused: false, folders: [] };

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/core/desktop/system", () => ({ desktopSystem: () => here.system }));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
vi.mock("@/core/links/open-url", () => ({ openSystem: async () => {} }));
vi.mock("@/release", () => ({ RELEASE: { computerUse: true } }));
vi.mock("@/session/session", () => ({ useSession: (pick: (s: object) => unknown) => pick({ endpoints: {} }) }));
vi.mock("@/features/hands/parts", () => ({ Note: () => null, sayAnswer: () => {}, TargetIcon: () => null }));
vi.mock("@/features/onboarding/connect/ProviderRow", () => ({ ProviderRow: box("p") }));
vi.mock("./parts", () => ({ Group: box("section"), Row: box("p"), TextAction: () => null }));
vi.mock("@/features/hands/store", () => ({
  get HANDS_HERE() {
    return here.hands;
  },
  ask: async () => null,
  hands: {},
  say: () => {},
  useHands: (pick: (s: object) => unknown) => pick({ state: here.hands ? STATE : null, busy: null }),
}));

async function row(): Promise<string> {
  const { ObsidianRow } = await import("./ObsidianVaults");
  return renderToStaticMarkup(createElement(ObsidianRow, { vaults: 0 }));
}

// breaks if the row names a Mac in a PC's window, or this PC anywhere else
describe("Obsidian's row", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("names this PC in a PC's window", async () => {
    here.system = "windows";
    here.hands = true;
    const drawn = await row();
    expect(drawn).toContain("Your notes, from a vault on this PC");
    expect(drawn).not.toMatch(/\bMac\b/);
  });

  it("says a Mac in a Mac's window", async () => {
    here.system = "macos";
    here.hands = true;
    expect(await row()).toContain("Your notes, from a vault on a Mac");
  });

  it("says a Mac on a phone, which has no host of its own", async () => {
    here.system = undefined;
    here.hands = false;
    const drawn = await row();
    expect(drawn).toContain("Your notes, from a vault on a Mac");
    expect(drawn).not.toContain("PC");
  });
});
