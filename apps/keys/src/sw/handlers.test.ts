import { describe, expect, it } from "vitest";
import { testKey } from "../release/sign.ts";
import { type FetchEvent, type Scope, type WaitEvent, wire } from "./handlers.ts";
import { Keeper } from "./keeper.ts";
import { HEADERS, LOCAL, memoryCaches, server, subtle } from "./release.fixture.ts";

const KEY = testKey("handlers", "local", 1);
const PINNED = [{ generation: 1, publicKey: KEY.publicKey }];
const ORIGIN = LOCAL.keyPage;

/** The service worker's global scope, as far as the handlers use it, with the events a test fires. */
function fakeScope() {
  const listeners = { install: [] as ((event: WaitEvent) => void)[], fetch: [] as ((event: FetchEvent) => void)[] };
  const skipped: boolean[] = [];
  const scope: Scope = {
    location: new URL(`${ORIGIN}/sw.js`) as unknown as Location,
    skipWaiting: async () => {
      skipped.push(true);
    },
    addEventListener: ((type: string, listener: (event: never) => void) => {
      if (type === "install") {
        listeners.install.push(listener as (event: WaitEvent) => void);
      } else if (type === "fetch") {
        listeners.fetch.push(listener as (event: FetchEvent) => void);
      }
    }) as Scope["addEventListener"],
  };
  const install = async (): Promise<"installed" | string> => {
    const waits: Promise<unknown>[] = [];
    for (const listener of listeners.install) {
      listener({ waitUntil: (promise) => waits.push(promise) });
    }
    try {
      await Promise.all(waits);
      return "installed";
    } catch (error) {
      return String((error as Error).message);
    }
  };
  /** Fires a fetch event: the response the worker gave (undefined when it left the request to the network), and what it waited on. */
  const fetchEvent = async (url: string, method = "GET", mode?: RequestMode): Promise<{ response: Response | undefined; waits: number }> => {
    let answer: Promise<Response> | undefined;
    let waits = 0;
    const waiting: Promise<unknown>[] = [];
    for (const listener of listeners.fetch) {
      const request = new Request(url, { method });
      if (mode !== undefined) {
        // `new Request` refuses mode "navigate", which only the browser sets for a navigation: put it on the instance.
        Object.defineProperty(request, "mode", { value: mode });
      }
      listener({
        request,
        respondWith: (promise) => {
          answer = promise;
        },
        waitUntil: (promise) => {
          waits += 1;
          waiting.push(promise);
        },
      });
    }
    const response = await answer;
    await Promise.all(waiting);
    return { response, waits };
  };
  return { scope, skipped, install, fetchEvent };
}

function worker(remote = server(), caches = memoryCaches(), sub: SubtleCrypto = subtle) {
  const events = fakeScope();
  const keeper = new Keeper({ fetch: remote.fetch, caches, subtle: sub }, { deployment: LOCAL, keys: PINNED, headers: HEADERS });
  wire(events.scope, keeper);
  return { ...events, remote, caches, keeper };
}

describe("install: never a service worker that passes everything through", () => {
  it("installs once a signed release is held, and activates at once", async () => {
    const w = worker();
    await w.remote.release(1, "one", KEY);
    expect(await w.install()).toBe("installed");
    expect(w.skipped).toEqual([true]);
  });

  it("fails to install when the first update is unreachable", async () => {
    const w = worker();
    expect(await w.install()).toMatch(/no signed release/);
    expect(w.skipped).toEqual([]);
  });

  it("fails to install when the first update is refused: not signed by a pinned key, or a file off its hash", async () => {
    const w = worker();
    await w.remote.release(1, "one", testKey("other", "local", 1));
    expect(await w.install()).toMatch(/no signed release/);
    const core = (await w.remote.release(1, "one", KEY)).core;
    w.remote.files.set(core, new TextEncoder().encode("\0asX"));
    expect(await w.install()).toMatch(/no signed release/);
    expect(w.skipped).toEqual([]);
    expect(await w.caches.keys()).toEqual([]);
  });

  it("fails to install in a browser whose WebCrypto has no Ed25519", async () => {
    const noEd25519 = new Proxy(subtle, {
      get: (target, name) => (name === "importKey" ? () => Promise.reject(new Error("Unrecognized algorithm name")) : Reflect.get(target, name).bind(target)),
    });
    const w = worker(server(), memoryCaches(), noEd25519);
    await w.remote.release(1, "one", KEY);
    expect(await w.install()).toMatch(/no signed release/);
    expect(w.skipped).toEqual([]);
  });

  it("installs when it is offline but already holds a release the pinned keys still accept", async () => {
    const remote = server();
    const caches = memoryCaches();
    const first = worker(remote, caches);
    await remote.release(1, "one", KEY);
    expect(await first.install()).toBe("installed");
    remote.files.clear();
    const next = worker(remote, caches);
    expect(await next.install()).toBe("installed");
  });
});

describe("fetch: every request to the key page's own origin is the release's or refused", () => {
  it("answers a navigation to a path the release doesn't hold with a 404 of its own, and never leaves it to the network", async () => {
    const w = worker();
    await w.remote.release(1, "one", KEY);
    await w.install();
    w.remote.requests.length = 0;
    // The review's probe: a page at /x on the same origin, which the server would gladly serve.
    for (const path of ["/x", "/x.js", "/manifest.json", "/sw.js", "/index.html", "/page.ffffffffffffffff.js", "/?q=1", "//x"]) {
      const { response } = await w.fetchEvent(`${ORIGIN}${path}`);
      expect([path, response === undefined ? "network" : response.status]).toEqual([path, path === "/?q=1" ? 200 : 404]);
    }
    expect((await w.fetchEvent(`${ORIGIN}/x`, "POST")).response?.status).toBe(405);
    expect(w.remote.requests.filter((path) => path !== "/manifest.json" && path !== "/manifest.sig")).toEqual([]);
  });

  it("answers a navigation (request.mode navigate) to a path other than / with its own 404 too, never the network's", async () => {
    const w = worker();
    await w.remote.release(1, "one", KEY);
    await w.install();
    w.remote.requests.length = 0;
    for (const path of ["/x", "/x.html", "/manifest.json", "/sw.js", "/index.html", "/a/b/", "//x", "/%2e%2e/x"]) {
      for (const mode of ["navigate", "same-origin", "no-cors", "cors"] as const) {
        const { response } = await w.fetchEvent(`${ORIGIN}${path}`, "GET", mode);
        expect([path, mode, response === undefined ? "network" : response.status]).toEqual([path, mode, 404]);
      }
    }
    // The page itself, as a navigation, is the release's.
    const page = await w.fetchEvent(`${ORIGIN}/`, "GET", "navigate");
    expect([page.response?.status, await page.response?.text()]).toEqual([200, "page one"]);
    expect(w.remote.requests.filter((path) => path !== "/manifest.json" && path !== "/manifest.sig")).toEqual([]);
  });

  it("answers the page and its files from the release, and checks for a newer one only when the page itself is asked for", async () => {
    const w = worker();
    const one = await w.remote.release(1, "one", KEY);
    await w.install();
    expect((await w.fetchEvent(`${ORIGIN}/`)).waits).toBe(1);
    const script = await w.fetchEvent(`${ORIGIN}${one.script}`);
    expect([script.response?.status, await script.response?.text(), script.waits]).toEqual([200, "script one", 0]);
    // The page's load takes a newer release for the next one.
    await w.remote.release(2, "two", KEY);
    expect(await (await w.fetchEvent(`${ORIGIN}/`)).response?.text()).toBe("page one");
    expect(await (await w.fetchEvent(`${ORIGIN}/`)).response?.text()).toBe("page two");
  });

  it("leaves other origins to the browser, and a service worker with nothing held answers 503 rather than passing through", async () => {
    const w = worker();
    expect((await w.fetchEvent("https://elsewhere.example/x")).response).toBeUndefined();
    const { response } = await w.fetchEvent(`${ORIGIN}/`);
    expect(response?.status).toBe(503);
  });
});
