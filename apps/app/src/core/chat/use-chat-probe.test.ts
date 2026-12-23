// The health check the chat's connection is given (./use-chat.ts `chatStore`), as the app builds it: a phone's always, the desktop window's only once it
// is pinned to a server of the person's own (./health.ts `chatProbe`). The builder is the real one, run by the host; only the store it makes is a stand-in
// that keeps the options it was made with.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHost, type Hooks } from "../../session/host.ts";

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

const world = vi.hoisted(() => ({ os: "web", made: [] as Record<string, unknown>[] }));

vi.mock("react-native", () => ({
  // biome-ignore lint/style/useNamingConvention: React Native's own names.
  Platform: {
    // biome-ignore lint/style/useNamingConvention: React Native's own names.
    get OS() {
      return world.os;
    },
  },
  // biome-ignore lint/style/useNamingConvention: React Native's own names.
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("./store.ts", () => ({
  // a function a `new` may call, which keeps what it was made with and answers anything else asked of it as nothing
  // biome-ignore lint/style/useNamingConvention: the module's own class name.
  // biome-ignore lint/complexity/useArrowFunction: `new` needs a function that can be constructed
  ChatStore: function (options: Record<string, unknown>) {
    world.made.push(options);
    const store = {
      url: options.url,
      start: () => undefined,
      stop: () => undefined,
      getSnapshot: () => ({ isCompanion: false, status: "idle", isOpen: false }),
      subscribe: () => () => undefined,
    };
    return new Proxy(store, { get: (target, key, receiver) => (key in target ? Reflect.get(target, key, receiver) : () => () => undefined) });
  },
}));
for (const mocked of [
  "../app-presence-platform.ts",
  "../browser/live-trace.ts",
  "../desktop/this-machine.ts",
  "../desktop/wake.ts",
  "../diagnostics/start.ts",
  "../errors/reporting.ts",
  "../platform/random.ts",
  "../platform/web-passkey.ts",
  "./companion-where.ts",
  "./first-frame.ts",
  "./follow-presence.ts",
  "./kept-chat.ts",
  "./kept-outbox.ts",
  "./network-events.ts",
  "./offline-watch.ts",
]) {
  vi.doMock(mocked, () => ghost());
}
vi.doMock("../cache/cache.ts", () => ({
  isCacheOpen: () => false,
  readCached: () => undefined,
  dropCached: () => undefined,
  onCacheOpen: () => () => undefined,
  onCacheWipe: () => () => undefined,
  writeCached: () => undefined,
}));

beforeEach(() => {
  world.made.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const URL_OF_EDGE = "wss://sylo.example.com/connect";
const SERVER = { origin: "https://sylo.example.com", socket: async () => ({ token: "t", proves: true }) };

/** The options the chat's store is made with on `os`, for a chat input with or without a pinned server's part. */
async function madeWith(os: string, pinned: boolean): Promise<Record<string, unknown>> {
  world.os = os;
  const { chatStore } = await import("./use-chat.ts");
  const input = { url: URL_OF_EDGE, token: async () => "t", ...(pinned ? { server: SERVER } : {}) };
  const host = createHost((h: Hooks) => {
    chatStore(h, input as never);
  });
  host.run();
  host.dispose();
  const made = world.made.at(-1);
  if (made === undefined) {
    throw new Error("no chat store was made");
  }
  return made;
}

describe("the health check the chat is given", () => {
  // Breaks if a pinned window is given none, or one it can't read: a refused token would be offered again after its server's restart until its last minute
  it("is the pinned desktop window's, a request it can read to its server's proof route", async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(null, { status: 404 });
    });
    const made = await madeWith("web", true);
    expect(typeof made.probe).toBe("function");
    expect(await (made.probe as () => Promise<string>)()).toBe("reached");
    expect(calls.map(([url, init]) => [url, init.mode])).toEqual([["https://sylo.example.com/.well-known/sylo-server", undefined]]);
  });

  // Breaks if every page is given one: a browser tab and a window on Sylo's own servers asked none before, and hear the browser's network events
  it("is none on the web with no pinned server, as before", async () => {
    const made = await madeWith("web", false);
    expect(made).not.toHaveProperty("probe");
  });

  it("is a phone's whatever it is pinned to, as before", async () => {
    for (const pinned of [false, true]) {
      const made = await madeWith("android", pinned);
      expect(typeof made.probe).toBe("function");
    }
  });
});
