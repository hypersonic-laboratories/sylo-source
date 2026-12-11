// The join notice as the app sends and hears it (backend API spec, rules 154 to 156): one bare app request, no body, no proof and nothing of a
// pairing; and the desktop app's watch, which hears each new ask once while it is fresh.
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { JoinAskWatch, joinNoticeRoutes, type NewestAsk } from "./join-notice.ts";

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function server(answer: (seen: Seen) => Response): { readonly fetch: FetchFn; readonly seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      const one = { url, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) }, body: init.body };
      seen.push(one);
      return answer(one);
    },
  };
}

const API = "https://api.example.com";

describe("joinNoticeRoutes", () => {
  it("asks with the session's backend token alone: no body, no proof, nothing that names a pairing", async () => {
    const { fetch, seen } = server(() => Response.json({ tokens: 2, sent: 1 }));
    const routes = joinNoticeRoutes({ apiOrigin: API, backendToken: async () => "backend-token", fetch });
    expect(await routes.ask()).toEqual({ ok: true, tokens: 2, sent: 1 });
    expect(seen).toEqual([{ url: `${API}/v1/join-notice`, method: "POST", headers: { authorization: "Bearer backend-token" }, body: undefined }]);
  });

  it("reads a refusal's code, and no network as `network`", async () => {
    const refused = joinNoticeRoutes({
      apiOrigin: API,
      backendToken: async () => "t",
      fetch: server(() => Response.json({ error: "rate_limited" }, { status: 429 })).fetch,
    });
    expect(await refused.ask()).toEqual({ ok: false, code: "rate_limited" });
    const offline = joinNoticeRoutes({ apiOrigin: API, backendToken: async () => "t", fetch: () => Promise.reject(new Error("offline")) });
    expect(await offline.ask()).toEqual({ ok: false, code: "network" });
    const noToken = joinNoticeRoutes({
      apiOrigin: API,
      backendToken: () => Promise.reject(new Error("signed out")),
      fetch: server(() => Response.json({})).fetch,
    });
    expect(await noToken.ask()).toEqual({ ok: false, code: "network" });
  });

  it("reads the newest ask's time, none, or that it couldn't", async () => {
    const answers = [Response.json({ at: 1234 }), Response.json({}), Response.json({ error: "unauthenticated" }, { status: 401 })];
    const { fetch, seen } = server(() => answers.shift() ?? Response.json({}));
    const routes = joinNoticeRoutes({ apiOrigin: API, backendToken: async () => "t", fetch });
    expect(await routes.newest()).toEqual({ ok: true, at: 1234 });
    expect(await routes.newest()).toEqual({ ok: true, at: undefined });
    expect(await routes.newest()).toEqual({ ok: false });
    expect(seen.map((one) => one.method)).toEqual(["GET", "GET", "GET"]);
  });
});

describe("the desktop app's watch", () => {
  function watching(answers: NewestAsk[], now: number) {
    const heard: number[] = [];
    const nones: number[] = [];
    let next: (() => void) | undefined;
    const delays: number[] = [];
    const watch = new JoinAskWatch({
      newest: async () => answers.shift() ?? { ok: true, at: undefined },
      heard: (at) => heard.push(at),
      none: () => void nones.push(1),
      now: () => now,
      later: (act, ms) => {
        delays.push(ms);
        next = act;
        return () => {
          next = undefined;
        };
      },
    });
    const tick = async () => {
      const run = next;
      next = undefined;
      run?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { watch, heard, nones, delays, tick, stopped: () => next === undefined };
  }

  it("asks every 20 seconds and tells each new ask once, a failed look tried again at the next", async () => {
    const now = 1_000_000;
    const w = watching(
      [{ ok: true, at: undefined }, { ok: false }, { ok: true, at: now - 1000 }, { ok: true, at: now - 1000 }, { ok: true, at: now - 500 }],
      now,
    );
    w.watch.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let turn = 0; turn < 4; turn += 1) {
      await w.tick();
    }
    expect(w.heard).toEqual([now - 1000, now - 500]);
    expect(new Set(w.delays)).toEqual(new Set([20_000]));
    w.watch.stop();
    expect(w.stopped()).toBe(true);
  });

  it("tells no ask this device's clock already puts past its 5 minutes", async () => {
    const now = 1_000_000;
    const w = watching([{ ok: true, at: now - 300_000 }], now);
    w.watch.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(w.heard).toEqual([]);
    w.watch.stop();
  });

  it("says when a look finds no ask, never for a look that failed, so a sheet for an answered ask can go", async () => {
    const now = 1_000_000;
    const w = watching([{ ok: true, at: now - 1000 }, { ok: false }, { ok: true, at: undefined }], now);
    w.watch.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(w.nones).toEqual([]);
    await w.tick();
    expect(w.nones).toEqual([]);
    await w.tick();
    expect(w.nones).toEqual([1]);
    w.watch.stop();
  });
});
