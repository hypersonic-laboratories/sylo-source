// boot.ts, the glue that hands the real browser to start.ts, run against stand-ins for the window, the document and the rest of the globals.
// An early bug lived here: `freeze` was listened for on the window, where Chrome never fires it.
import { STAGING_APP_ORIGIN, STAGING_KEY_PAGE, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the key page's script wiring", () => {
  it("listens for `freeze` on the document and for `message` and `pagehide` on the window, and not for `freeze` on the window", async () => {
    const heard = { window: [] as string[], document: [] as string[] };
    const target = (list: string[]) => {
      const events = new EventTarget();
      const add = events.addEventListener.bind(events);
      events.addEventListener = (type: string, listener: EventListenerOrEventListenerObject | null) => {
        list.push(type);
        add(type, listener);
      };
      return events;
    };
    const win = Object.assign(target(heard.window), { parent: {} });
    vi.stubGlobal("__SYLO_KEYS__", {
      environment: "staging",
      keyPage: STAGING_KEY_PAGE,
      rpId: STAGING_PASSKEY_DOMAIN,
      app: STAGING_APP_ORIGIN,
      core: { path: "/core.0123456789abcdef.wasm", integrity: "sha384-x" },
      serviceWorker: false,
    });
    vi.stubGlobal("location", { origin: STAGING_KEY_PAGE });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", target(heard.document));
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("navigator", { credentials: {}, userActivation: { isActive: true } });
    vi.stubGlobal("fetch", async () => new Response("no", { status: 404 }));
    await import("./boot.ts");
    expect(heard.document).toEqual(["freeze"]);
    expect(heard.window.sort()).toEqual(["message", "pagehide"]);
    // the file's first import of boot.ts transforms its whole graph (the protocol's schemas, the crypto core, start.ts): over 3 s on an idle
    // machine, past the default five seconds on a busy one
  }, 30_000);

  it("listens for nothing as a top-level page", async () => {
    const heard: string[] = [];
    const win = Object.assign(new EventTarget(), {});
    win.addEventListener = ((type: string) => heard.push(type)) as typeof win.addEventListener;
    Object.assign(win, { parent: win });
    vi.stubGlobal("__SYLO_KEYS__", {
      environment: "staging",
      keyPage: STAGING_KEY_PAGE,
      rpId: "x",
      app: STAGING_APP_ORIGIN,
      core: { path: "/c", integrity: "i" },
      serviceWorker: false,
    });
    vi.stubGlobal("location", { origin: STAGING_KEY_PAGE });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("navigator", { credentials: {} });
    await import("./boot.ts");
    expect(heard).toEqual([]);
  });
});

describe("the key page registers its service worker", () => {
  /** Runs boot.ts as a page in a frame (or at the top) of a build with or without release keys, and returns what it registered. */
  async function boot(build: { serviceWorker: boolean }, top = false) {
    const registered: [string, unknown][] = [];
    const win = Object.assign(new EventTarget(), {});
    Object.assign(win, { parent: top ? win : {} });
    vi.stubGlobal("__SYLO_KEYS__", {
      environment: "staging",
      keyPage: STAGING_KEY_PAGE,
      rpId: STAGING_PASSKEY_DOMAIN,
      app: STAGING_APP_ORIGIN,
      core: { path: "/core.0123456789abcdef.wasm", integrity: "sha384-x" },
      ...build,
    });
    vi.stubGlobal("location", { origin: STAGING_KEY_PAGE });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("navigator", {
      credentials: {},
      userActivation: { isActive: true },
      serviceWorker: {
        register: async (url: string, options: unknown) => {
          registered.push([url, options]);
        },
      },
    });
    vi.stubGlobal("fetch", async () => new Response("no", { status: 404 }));
    await import("./boot.ts");
    return registered;
  }

  it("registers /sw.js at the root, never from a cache, when the build pins release keys", async () => {
    expect(await boot({ serviceWorker: true })).toEqual([["/sw.js", { scope: "/", updateViaCache: "none" }]]);
  });

  it("registers nothing for a build that pins no release key", async () => {
    expect(await boot({ serviceWorker: false })).toEqual([]);
  });

  it("registers nothing where the page doesn't start, as a top-level page", async () => {
    expect(await boot({ serviceWorker: true }, true)).toEqual([]);
  });
});
