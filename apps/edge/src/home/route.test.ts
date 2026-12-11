// The edge's tunnel route (the home spec, rule 1): it checks the request's shape alone, refuses a credential, an account that isn't one and an
// offer without `sylo.home`, holds a source to 30 upgrades a minute, and hands everything else to the account's Durable Object.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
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
