// The notifications core for a signed-in session (./use-notifications.ts), on an install pinned to a person's server and on one with none: a
// pinned install's server can send no push, so it makes no core, registers no token and asks no permission; any other install as before.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHost } from "../../session/host.ts";
import type { NotificationsCore } from "./notifications-core.ts";

const asked = vi.hoisted(() => ({ permission: 0, ask: 0, token: 0 }));

// biome-ignore-start lint/style/useNamingConvention: React Native's own names
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "background", addEventListener: () => ({ remove: () => undefined }) },
}));
// biome-ignore-end lint/style/useNamingConvention: React Native's own names
vi.mock("./push-module", () => ({
  pushModule: () => ({
    permission: async () => {
      asked.permission += 1;
      return { status: "granted", canAskAgain: true };
    },
    ask: async () => {
      asked.ask += 1;
      return "granted";
    },
    token: async () => {
      asked.token += 1;
      return "token";
    },
    onToken: () => () => undefined,
    onOpen: () => () => undefined,
    dismissAll: async () => undefined,
  }),
}));

const { notificationsCore } = await import("./use-notifications.ts");

/** A signed-in session's input, with a device that can register a push token. */
function input(pinned: boolean) {
  const push = { register: vi.fn(async () => undefined), unregister: vi.fn(async () => undefined) };
  return {
    isSignedIn: true,
    device: { push: () => push, noticeKeys: () => undefined },
    endpoints: { env: "staging" },
    sessions: { backendToken: async () => "b.t" },
    openThread: () => undefined,
    pinned,
  } as unknown as Parameters<typeof notificationsCore>[1];
}

/** The core the hooks make for `pinned`, after its effects ran. */
function made(pinned: boolean): NotificationsCore | undefined {
  let core: NotificationsCore | undefined;
  const host = createHost((h) => {
    core = notificationsCore(h, input(pinned));
  });
  host.run();
  host.dispose();
  return core;
}

afterEach(() => {
  asked.permission = 0;
  asked.ask = 0;
  asked.token = 0;
});

describe("the notifications core", () => {
  it("is none on a pinned install: no token is registered and no permission asked", async () => {
    expect(made(true)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual({ permission: 0, ask: 0, token: 0 });
  });

  it("is made for an install with no pin, as before", () => {
    expect(made(false)).toBeDefined();
  });
});
