// The owner's body runs with no component mounted, so what reacts to the app going to the background and back is attached in it: the chat lets go of its
// connection when the app is away and connects again on its return, and the Vault writes what its copy waits to keep as the app is hidden. Both builders
// are the real ones, run by the host (./host.ts), driven by the app's presence (core/app-presence.ts) with nothing of React in the room.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hooks } from "./host.ts";
import { createHost } from "./host.ts";

const ghost = vi.hoisted(() => {
  const make = (): never =>
    // biome-ignore lint/complexity/useArrowFunction: a Proxy's target must be a function that can be constructed, which an arrow function is not
    new Proxy(function () {}, {
      get: (_target, key) => (key === "then" || key === "constructor" || typeof key === "symbol" ? undefined : make()),
      apply: () => make(),
      construct: () => make(),
      has: () => true,
    }) as never;
  return () => new Proxy({}, { get: (_target, key) => (key === "then" || typeof key === "symbol" ? undefined : make()), has: () => true }) as never;
});

const world = vi.hoisted(() => ({
  log: [] as string[],
  appState: (_state: string) => {},
}));

vi.mock("react-native", () => ({ Platform: { OS: "android" }, AppState: { addEventListener: () => ({ remove: () => undefined }) } }));
vi.mock("../core/app-presence-platform.ts", async () => {
  const { createAppPresence } = await import("../core/app-presence.ts");
  return {
    appPresence: createAppPresence({
      onState: (listener) => {
        world.appState = listener;
        return () => undefined;
      },
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    }),
  };
});
vi.mock("../core/chat/store.ts", () => ({
  // a function a `new` may call, whose object answers whatever else the builder's keepers ask of the store (a watch, a subscription) as nothing
  // biome-ignore lint/complexity/useArrowFunction: `new` needs a function that can be constructed
  ChatStore: function () {
    const store = {
      takesVisibility: false,
      url: "wss://edge.example.invalid/connect",
      start: () => void world.log.push("chat.start"),
      stop: () => void world.log.push("chat.stop"),
      retryNow: () => void world.log.push("chat.retryNow"),
      setHidden: (hidden: boolean) => void world.log.push(`chat.setHidden ${hidden}`),
      getSnapshot: () => ({ isCompanion: false, status: "idle", isOpen: false }),
      subscribe: () => () => undefined,
      onClosed: () => () => undefined,
    };
    return new Proxy(store, { get: (target, key, receiver) => (key in target ? Reflect.get(target, key, receiver) : () => () => undefined) });
  },
}));
for (const mocked of [
  "../core/browser/live-trace.ts",
  "../core/desktop/this-machine.ts",
  "../core/desktop/wake.ts",
  "../core/diagnostics/start.ts",
  "../core/platform/random.ts",
  "../core/platform/web-passkey.ts",
  "../core/chat/companion-where.ts",
  "../core/chat/first-frame.ts",
  "../core/chat/health.ts",
  "../core/chat/kept-chat.ts",
  "../core/chat/network-events.ts",
  "../core/chat/offline-watch.ts",
  "../core/vault/import-file.ts",
  "../core/vault/import-platform",
  "../core/vault/page-check.ts",
  "../core/vault/pod-copy.ts",
  "../core/vault/signin-core.ts",
  "../core/vault/audit.ts",
]) {
  vi.doMock(mocked, () => ghost());
}

vi.doMock("../core/cache/cache.ts", () => ({
  isCacheOpen: () => false,
  readCached: () => undefined,
  dropCached: () => undefined,
  onCacheOpen: () => () => undefined,
  onCacheWipe: () => () => undefined,
  writeCached: () => undefined,
}));

beforeEach(() => {
  vi.useFakeTimers();
  world.log.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("hidden with no surface lets the connection go and flushes; back reconnects", () => {
  it("runs the chat's own following of the app's presence in a host", async () => {
    const { chatStore } = await import("../core/chat/use-chat.ts");
    const host = createHost((h: Hooks) => {
      chatStore(h, { url: "wss://edge.example.invalid/connect", token: async () => "t", heldToken: undefined } as never);
    });
    host.run();
    expect(world.log).toEqual(["chat.start"]);
    world.log.length = 0;

    // the task is removed: the app is in the background for good, and the connection is let go of
    world.appState("background");
    vi.advanceTimersByTime(60_000);
    expect(world.log).toContain("chat.stop");
    world.log.length = 0;

    // and the person comes back to the process, with no tree mounted yet
    world.appState("active");
    expect(world.log).toContain("chat.start");
    host.dispose();
    expect(world.log.at(-1)).toBe("chat.stop");
  });

  it("writes what the Vault's copy waits to keep when the app is hidden, with no component mounted", async () => {
    const flushed: string[] = [];
    vi.doMock("../core/vault/vault-core.ts", () => ({
      VaultCore: class {
        refresh() {
          return Promise.resolve();
        }
        flushCopy() {
          flushed.push("flushCopy");
        }
        dispose() {
          flushed.push("dispose");
        }
      },
    }));
    vi.resetModules();
    const { vaultCore } = await import("../core/vault/use-vault.ts");
    const { appPresence } = await import("../core/app-presence-platform.ts");
    const device = { vault: () => ({ keys: {}, records: {}, target: {}, store: {}, copy: {} }) };
    const host = createHost((h: Hooks) => {
      vaultCore(h, { device: device as never, sessions: { backendToken: () => "t" } as never, presence: appPresence });
    });
    host.run();
    world.appState("background");
    expect(flushed).toContain("flushCopy");
    host.dispose();
    expect(flushed).toContain("dispose");
  });
});
