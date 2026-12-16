// The edge's tunnel route (the home spec, rule 1): it checks the request's shape alone, refuses a credential, an account that isn't one and an
// offer without `sylo.home`, holds a source to 30 upgrades a minute, and hands everything else to the account's Durable Object.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { homeFloor } from "../sylo.ts";

const ACCOUNT = "A".repeat(43);
const edgeEnv = env as unknown as EdgeEnv;

function tunnel(path = `/home/${ACCOUNT}`, headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request(`https://edge.example.com${path}`, { method, headers: { upgrade: "websocket", "sec-websocket-protocol": "sylo.home", ...headers } });
}

/** A limit that lets `left` upgrades through, then refuses, keyed as the route keys it. */
function limit(left: number): RateLimit & { readonly keys: string[] } {
  const keys: string[] = [];
  let remaining = left;
  return {
    keys,
    limit: async ({ key }: RateLimitOptions) => {
      keys.push(key);
      remaining -= 1;
      return { success: remaining >= 0 };
    },
  };
}

describe("the tunnel's route", () => {
  it("refuses a credential, an account that isn't 43 base64url characters, and an offer without sylo.home, before the upgrade", async () => {
    for (const headers of [{ authorization: "Bearer abc" }, { cookie: "s=1" }, { "sylo-signature": "x" }]) {
      const answer = await worker.fetch(tunnel(undefined, headers), edgeEnv);
      expect(answer.status).toBe(400);
      expect(await answer.text()).toBe("credential_sent\n");
    }
    expect((await worker.fetch(tunnel("/home/short"), edgeEnv)).status).toBe(400);
    expect((await worker.fetch(tunnel(`/home/${"A".repeat(42)}.`), edgeEnv)).status).toBe(400);
    expect((await worker.fetch(tunnel(undefined, { "sec-websocket-protocol": "sylo" }), edgeEnv)).status).toBe(400);
    expect((await worker.fetch(tunnel(undefined, {}, "POST"), edgeEnv)).status).toBe(405);
    expect((await worker.fetch(new Request(`https://edge.example.com/home/${ACCOUNT}`), edgeEnv)).status).toBe(426);
  });

  it("holds a source to its upgrades a minute, keyed by a hash of its address, with Retry-After", async () => {
    const limited = limit(1);
    const via = { ...edgeEnv, HOME_LIMIT: limited } as EdgeEnv;
    const first = await worker.fetch(tunnel(undefined, { "cf-connecting-ip": "192.0.2.7" }), via);
    expect(first.status).toBe(101);
    first.webSocket?.accept();
    first.webSocket?.close(1000);
    const second = await worker.fetch(tunnel(undefined, { "cf-connecting-ip": "192.0.2.7" }), via);
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("60");
    expect(limited.keys).toHaveLength(2);
    expect(limited.keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(limited.keys[0]).not.toContain("192.0.2.7");
  });

  it("is answered sylo.home by the account's Sylo, which a home's own deployment never serves", async () => {
    const answer = await worker.fetch(tunnel(), edgeEnv);
    expect(answer.status).toBe(101);
    expect(answer.headers.get("sec-websocket-protocol")).toBe("sylo.home");
    answer.webSocket?.accept();
    answer.webSocket?.close(1000);
    expect((await worker.fetch(tunnel(), { ...edgeEnv, SYLO_ENV: "home" } as EdgeEnv)).status).toBe(404);
  });
});

describe("the relay's floor", () => {
  it("is the deployment's whole number, or 0", () => {
    expect(homeFloor({})).toBe(0);
    expect(homeFloor({ HOME_MINOR_FLOOR: "1" })).toBe(1);
    expect(homeFloor({ HOME_MINOR_FLOOR: "-1" })).toBe(0);
    expect(homeFloor({ HOME_MINOR_FLOOR: "one" })).toBe(0);
  });
});

const MINUTE = 60_000;

/** A device's stop of a call (the home spec, rule 63), from `address`: a request proof of the form the route takes, for the relay to check. */
function stop(address: string, forged: Record<string, string> = {}): Request {
  return new Request(`https://edge.example.com/home/${ACCOUNT}/calls/call-1/end`, {
    method: "POST",
    headers: { "sylo-proof": "A".repeat(86), "cf-connecting-ip": address, ...forged },
  });
}

/** What a refusal says: its status, its body, and its wait. */
async function refusalOf(answer: Response): Promise<unknown[]> {
  return [answer.status, await answer.text(), answer.headers.get("retry-after"), answer.headers.get("content-type")];
}

describe("the tunnel's route on a standalone server, which binds no rate limit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts each source itself over the upgrades and a call's stop, 30 a minute, and refuses past it as the cloud's binding does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // A minute no other test in this file has reached, so the count is this test's alone.
    const start = MINUTE * (Math.floor(Date.now() / MINUTE) + 10);
    vi.setSystemTime(start);
    const { HOME_LIMIT: _home, PLACE_LIMIT: _place, ...unbound } = edgeEnv;
    const standalone = { ...unbound, SYLO_ENV: "standalone" } as EdgeEnv;
    for (let index = 0; index < 29; index++) {
      const forged = `198.51.100.${index}`;
      const answer = await worker.fetch(stop("192.0.2.60", { "x-real-ip": forged, "x-forwarded-for": forged, forwarded: `for=${forged}` }), standalone);
      expect(answer.status, String(index)).not.toBe(429);
      await answer.body?.cancel();
    }
    const thirtieth = await worker.fetch(tunnel(undefined, { "cf-connecting-ip": "192.0.2.60" }), standalone);
    expect(thirtieth.status).toBe(101);
    thirtieth.webSocket?.accept();
    thirtieth.webSocket?.close(1000);
    const upgrade = await worker.fetch(tunnel(undefined, { "cf-connecting-ip": "192.0.2.60", "x-real-ip": "198.51.100.99" }), standalone);
    const stopped = await worker.fetch(stop("192.0.2.60", { "x-forwarded-for": "198.51.100.99" }), standalone);
    const refusing = { ...edgeEnv, HOME_LIMIT: limit(0) } as EdgeEnv;
    const cloudUpgrade = await worker.fetch(tunnel(undefined, { "cf-connecting-ip": "192.0.2.60" }), refusing);
    const cloudStop = await worker.fetch(stop("192.0.2.60"), refusing);
    expect(await refusalOf(upgrade)).toEqual([429, "rate_limited\n", "60", "text/plain;charset=UTF-8"]);
    expect(await refusalOf(stopped)).toEqual([429, '{"error":"rate_limited"}', "60", "application/json"]);
    expect(await refusalOf(cloudUpgrade)).toEqual([429, "rate_limited\n", "60", "text/plain;charset=UTF-8"]);
    expect(await refusalOf(cloudStop)).toEqual([429, '{"error":"rate_limited"}', "60", "application/json"]);
    const another = await worker.fetch(stop("192.0.2.61"), standalone);
    expect(another.status).not.toBe(429);
    await another.body?.cancel();
    vi.setSystemTime(start + MINUTE);
    const later = await worker.fetch(stop("192.0.2.60"), standalone);
    expect(later.status).not.toBe(429);
    await later.body?.cancel();
  });

  it("counts /v1/place and the tunnel's route apart: a source past one's limit is still let through the other, either way round", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // A minute later than any other test in this file reaches, so these sources' counts are this test's alone.
    vi.setSystemTime(MINUTE * (Math.floor(Date.now() / MINUTE) + 20));
    const { HOME_LIMIT: _home, PLACE_LIMIT: _place, ...unbound } = edgeEnv;
    const standalone = { ...unbound, SYLO_ENV: "standalone" } as EdgeEnv;
    // With no identity in this configuration the place route signs nothing (503), but counts each request first, as it does every one.
    const place = (address: string) => worker.fetch(new Request("https://edge.example.com/v1/place", { headers: { "cf-connecting-ip": address } }), standalone);
    const statuses = async (asks: () => Promise<Response>, count: number) => {
      const seen: number[] = [];
      for (let index = 0; index < count; index++) {
        const answer = await asks();
        seen.push(answer.status);
        await answer.body?.cancel();
      }
      return seen;
    };
    expect(await statuses(() => place("192.0.2.70"), 31)).toEqual([...Array.from({ length: 30 }, () => 503), 429]);
    expect(await statuses(() => worker.fetch(stop("192.0.2.70"), standalone), 1)).toEqual([404]);
    expect(await statuses(() => worker.fetch(stop("192.0.2.71"), standalone), 31)).toEqual([...Array.from({ length: 30 }, () => 404), 429]);
    expect(await statuses(() => place("192.0.2.71"), 1)).toEqual([503]);
  });

  it("leaves the cloud as it was: with no binding no source is refused", async () => {
    const { HOME_LIMIT: _home, ...unbound } = edgeEnv;
    for (let index = 0; index < 31; index++) {
      const answer = await worker.fetch(stop("192.0.2.62"), unbound as EdgeEnv);
      expect(answer.status, String(index)).not.toBe(429);
      await answer.body?.cancel();
    }
  });
});
