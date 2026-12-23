import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatProbe, healthProbe, healthUrlOf } from "./health.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("where the edge is asked", () => {
  it("is the connection's own host, over https or http as the socket is secure or not", () => {
    expect(healthUrlOf("wss://edge.example.com/connect")).toBe("https://edge.example.com/health");
    expect(healthUrlOf("ws://localhost:8787/connect")).toBe("http://localhost:8787/health");
    expect(healthUrlOf("not a url")).toBeUndefined();
  });
});

describe("asking the edge", () => {
  it("says whether anything answered, whatever it said", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("no", { status: 503 })));
    expect(await healthProbe("https://edge.example.com/health")()).toBe(true);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network request failed")));
    expect(await healthProbe("https://edge.example.com/health")()).toBe(false);
  });

  it("gives up on a request that never ends, after its moment", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const asked = healthProbe("https://edge.example.com/health", 1500)();
    await vi.advanceTimersByTimeAsync(1499);
    let settled = false;
    void asked.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBe(false);
  });
});

describe("the health check a chat asks", () => {
  const Address = "wss://sylo.example.com/connect";

  const Server = "https://sylo.example.com";

  /** Where each request the check made went, and what it was given. */
  function fetches(answer: () => Promise<Response>): [string, RequestInit][] {
    const asked: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push([url, init]);
      return answer();
    });
    return asked;
  }

  it("is a phone's, asked as it always was", async () => {
    const asked = fetches(() => Promise.resolve(new Response("ok")));
    for (const platform of ["ios", "android"]) {
      expect(await chatProbe(platform, Address, undefined)?.()).toBe("reached");
      expect(await chatProbe(platform, Address, Server)?.()).toBe("reached");
    }
    expect(asked.map(([url, init]) => [url, init.mode, init.method])).toEqual(
      Array.from({ length: 4 }, () => ["https://sylo.example.com/health", undefined, "GET"]),
    );
  });

  // Breaks if a page with no pin asks one: a browser tab and the desktop window on Sylo's own servers hear the browser's network events, as before
  it("is none on the web, but in the desktop window pinned to a server of the person's own", () => {
    expect(chatProbe("web", Address, undefined)).toBeUndefined();
    expect(chatProbe("web", Address, Server)).toBeDefined();
    expect(chatProbe("ios", "not a url", undefined)).toBeUndefined();
  });

  // Breaks if the window asks a route it can't read, or asks it opaque: a browser refuses the page the answer, and a server that answered reads as none
  it("is a request the pinned window can read, to its server's proof route, in the browser's own mode", async () => {
    const asked = fetches(() => Promise.resolve(new Response(null, { status: 404 })));
    expect(await chatProbe("web", Address, Server)?.()).toBe("reached");
    expect(asked.map(([url, init]) => [url, init.mode, init.method, init.cache])).toEqual([
      ["https://sylo.example.com/.well-known/sylo-server", undefined, "GET", "no-store"],
    ]);
  });

  /** An answer as a server gives one: its status and headers, or none at all. */
  type Answer = { readonly status: number; readonly headers: Readonly<Record<string, string>> } | undefined;
  /** What a server's edge answers a GET on its proof's route (apps/edge/src/server-proof.ts, held there by its tests and in the image's trials). */
  const ProofRoute: Answer = { status: 404, headers: { "access-control-allow-origin": "*", "cache-control": "no-store", "content-type": "application/json" } };
  /** What a server's backend answers on `/health` (its secure headers, apps/api/src/app.ts), and the front door while the edge behind it is away. */
  const BackendHealth: Answer = { status: 200, headers: { "cross-origin-resource-policy": "same-origin", "cross-origin-opener-policy": "same-origin" } };
  const FrontDoorAway: Answer = { status: 502, headers: {} };

  /**
   * A browser's fetch from the desktop window's page, another origin than the server's, as the Fetch standard has it for these answers: in the default
   * mode the page reads an answer only where Access-Control-Allow-Origin names it or `*`, and an opaque request ("no-cors") is refused an answer that
   * says Cross-Origin-Resource-Policy: same-origin. A refused answer, like no answer, is a network error. `answerOf` is the server, by the path asked.
   */
  function asBrowser(answerOf: (path: string) => Answer): (url: string, init?: RequestInit) => Promise<Response> {
    return async (url, init = {}) => {
      const answer = answerOf(new URL(url).pathname);
      if (answer === undefined) {
        throw new TypeError("Failed to fetch");
      }
      const headers = new Headers(answer.headers);
      if (init.mode === "no-cors") {
        if (headers.get("cross-origin-resource-policy") === "same-origin") {
          throw new TypeError("Failed to fetch");
        }
        return new Response(null, { status: 200 });
      }
      const allowed = headers.get("access-control-allow-origin");
      if (allowed !== "*" && allowed !== "https://tauri.localhost") {
        throw new TypeError("Failed to fetch");
      }
      return new Response(null, { status: answer.status, headers });
    };
  }

  /** A server behind its front door, as the window sees it: up, its edge away while the rest answers, or nothing answering at all. */
  const answeredUp: Readonly<Record<string, Answer>> = { "/health": BackendHealth, "/.well-known/sylo-server": ProofRoute };
  const ServerStates = {
    up: (path: string): Answer => answeredUp[path] ?? { status: 404, headers: {} },
    "edge away": (path: string): Answer => (path === "/health" ? BackendHealth : FrontDoorAway),
    down: (): Answer => undefined,
  } as const;

  // Breaks if the window's word that its server is back comes from anything but its edge's own answer: a check of /health, read or opaque, is
  // refused by the browser with the server up, and the refused token is never handed back
  it("says the window's server is reached only when its edge answers, as a browser lets the page read it", async () => {
    for (const [state, result] of [
      ["up", "reached"],
      ["edge away", "failed"],
      ["down", "failed"],
    ] as const) {
      vi.stubGlobal("fetch", asBrowser(ServerStates[state]));
      expect(await chatProbe("web", Address, Server)?.(), state).toBe(result);
    }
  });

  // Why the window doesn't ask `/health`: a browser gives the page that answer neither way, so a server that answered would read as no network
  it("could not be the server's health route, read or opaque", async () => {
    const browser = asBrowser(ServerStates.up);
    await expect(browser(`${Server}/health`)).rejects.toThrow(TypeError);
    await expect(browser(`${Server}/health`, { mode: "no-cors" })).rejects.toThrow(TypeError);
  });
});
