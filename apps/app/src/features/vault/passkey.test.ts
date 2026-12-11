// Where the confirm step goes: in the desktop app's window, whose web view offers no WebAuthn, to the vault's check through this computer's device
// key; in a browser, still to WebAuthn; never a tap.
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  desktop: true,
  webauthn: false,
  confirm: null as null | { available: () => Promise<boolean>; confirm: (reason: string) => Promise<"ok" | "failed" | "cancelled" | "unable"> },
  listeners: new Set<() => void>(),
  webCalls: 0,
}));

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-local-authentication", () => ({
  getEnrolledLevelAsync: async () => 0,
  SecurityLevel: { NONE: 0 },
  authenticateAsync: async () => ({ success: false, error: "unknown" }),
}));
vi.mock("@/core/platform/web-passkey", () => ({
  inDesktopApp: () => world.desktop,
  webPasskeyAvailable: async () => world.webauthn,
  webPasskeyCheck: async () => {
    world.webCalls += 1;
    return "ok";
  },
}));
vi.mock("./store", () => ({
  useVault: {
    getState: () => ({ deviceConfirm: world.confirm }),
    subscribe: (listener: () => void) => {
      world.listeners.add(listener);
      return () => world.listeners.delete(listener);
    },
  },
}));

const { canConfirmWithPasskey, confirmWithPasskey } = await import("./passkey.ts");

beforeEach(() => {
  world.desktop = true;
  world.webauthn = false;
  world.confirm = null;
  world.webCalls = 0;
});

describe("the passkey confirm step in the desktop window", () => {
  it("confirms with the vault's check, since the window has no WebAuthn", async () => {
    const asked: string[] = [];
    world.confirm = {
      available: async () => true,
      confirm: async (reason) => {
        asked.push(reason);
        return "ok";
      },
    };
    expect(await canConfirmWithPasskey()).toBe(true);
    expect(await confirmWithPasskey("Save your example.com login")).toBe("ok");
    expect(asked).toEqual(["Save your example.com login"]);
    expect(world.webCalls).toBe(0);
  });

  it("passes on a dismissed sheet, and is unable where the device's keys give no check", async () => {
    world.confirm = { available: async () => true, confirm: async () => "cancelled" };
    expect(await confirmWithPasskey("Save your example.com login")).toBe("cancelled");
    world.confirm = { available: async () => false, confirm: async () => "ok" };
    expect(await canConfirmWithPasskey()).toBe(false);
    expect(await confirmWithPasskey("Save your example.com login")).toBe("unable");
  });
});

describe("the desktop window confirming a change of autonomy", () => {
  it("takes the same check as a save, so the desktop can approve any level a request names, Transcendence included", async () => {
    const asked: string[] = [];
    world.confirm = {
      available: async () => true,
      confirm: async (reason) => {
        asked.push(reason);
        return "ok";
      },
    };
    // the dock's reason for an autonomy request (features/chat/vault/VaultRequestDock.tsx)
    expect(await confirmWithPasskey("Change how much Sylo does on its own to Transcendence")).toBe("ok");
    expect(asked).toEqual(["Change how much Sylo does on its own to Transcendence"]);
    expect(world.webCalls).toBe(0);
  });
});

describe("the passkey confirm step in a browser", () => {
  it("still asks WebAuthn, and is unable without a platform authenticator", async () => {
    world.desktop = false;
    world.confirm = { available: async () => true, confirm: async () => "ok" };
    expect(await canConfirmWithPasskey()).toBe(false);
    expect(await confirmWithPasskey("Save your example.com login")).toBe("unable");
    world.webauthn = true;
    expect(await confirmWithPasskey("Save your example.com login")).toBe("ok");
    expect(world.webCalls).toBe(1);
  });
});
