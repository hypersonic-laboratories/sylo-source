// The edge's `edge_place` in workerd (backend API spec, rule 141): a token of where Cloudflare saw the request, which the backend's check
// takes under the edge's key and no other; no credential, a limit per source, and a log line holding only the status.

import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { placeRoute } from "./place.ts";
import { readServiceKey } from "./service-key.ts";
import { type AddressLimits, serverLimits } from "./services/address-limits.ts";
import { testServer } from "./test-server.ts";

const edgeEnv = env as unknown as EdgeEnv;
const BERLIN = { country: "DE", region: "Berlin", city: "Berlin" };

function placeRequest(init: { readonly cf?: Record<string, unknown>; readonly headers?: Record<string, string>; readonly method?: string } = {}) {
  return new Request("https://edge.example.com/v1/place", {
    method: init.method ?? "GET",
    headers: { "cf-connecting-ip": "192.0.2.30", ...init.headers },
    ...(init.cf === undefined ? {} : { cf: init.cf }),
  });
}

/** The backend's check of a token, under the edge's test key as its list names it. */
function verified(place: unknown, now = Date.now(), environment: "local" | "staging" | "production" = "local") {
  const crypto = SyloCrypto.instantiate(cryptoModule, { environment });
  const key = readServiceKey(edgeEnv.EDGE_SERVICE_KEY);
  if (key === undefined) {
    throw new Error("the tests' edge has no service key");
  }
  const pk = crypto.importServiceKey(key.seed).publicKey();
  return crypto.verifyPlace({ keys: { [key.name]: { pk, caller: "edge" } }, now, place: place as never });
}

describe("edge_place", () => {
  it("answers a token of Cloudflare's country, region and city, signed with the edge's key, which the backend's check takes", async () => {
    const answer = await worker.fetch(placeRequest({ cf: BERLIN }), edgeEnv);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const { place } = (await answer.json()) as { readonly place: Record<string, unknown> };
    expect(place).toMatchObject({ ...BERLIN, key: "edge-test" });
    expect(verified(place)).toEqual({ ok: true, ...BERLIN });
  });

  it("says XX for a country it can't name, and leaves out what Cloudflare didn't give or the core doesn't take", async () => {
    const answer = await worker.fetch(placeRequest({ cf: { city: "c".repeat(65) } }), edgeEnv);
    const { place } = (await answer.json()) as { readonly place: Record<string, unknown> };
    expect(place.country).toBe("XX");
    expect(place).not.toHaveProperty("region");
    expect(place).not.toHaveProperty("city");
    expect(verified(place)).toEqual({ ok: true, country: "XX", region: null, city: null });
  });

  it("refuses a credential, a query and another method, and can't sign without the edge's key", async () => {
    const bearer = await worker.fetch(placeRequest({ headers: { authorization: "Bearer token" } }), edgeEnv);
    expect([bearer.status, await bearer.json()]).toEqual([400, { error: "invalid_request" }]);
    const query = await worker.fetch(new Request("https://edge.example.com/v1/place?city=x"), edgeEnv);
    expect([query.status, await query.json()]).toEqual([400, { error: "invalid_request" }]);
    const posted = await worker.fetch(placeRequest({ method: "POST" }), edgeEnv);
    expect([posted.status, await posted.json()]).toEqual([404, { error: "not_found" }]);
    const { EDGE_SERVICE_KEY: _key, ...keyless } = edgeEnv;
    const unsigned = await worker.fetch(placeRequest(), keyless as EdgeEnv);
    expect([unsigned.status, await unsigned.json()]).toEqual([503, { error: "unavailable" }]);
  });

  it("signs on a standalone server under the environment it names, production's unless it names staging, and not at all under another", async () => {
    const standalone = { ...edgeEnv, SYLO_ENV: "standalone", ...testServer().variables } as EdgeEnv;
    for (const [named, environment] of [
      [undefined, "production"],
      ["staging", "staging"],
    ] as const) {
      const answer = await worker.fetch(placeRequest({ cf: BERLIN }), named === undefined ? standalone : { ...standalone, STANDALONE_ENVIRONMENT: named });
      expect(answer.status, named).toBe(200);
      const { place } = (await answer.json()) as { readonly place: Record<string, unknown> };
      expect(verified(place, Date.now(), environment), named).toEqual({ ok: true, ...BERLIN });
    }
    const unnamed = await worker.fetch(placeRequest({ cf: BERLIN }), { ...standalone, STANDALONE_ENVIRONMENT: "local" });
    expect([unnamed.status, await unnamed.json()]).toEqual([503, { error: "unavailable" }]);
  });

  it("refuses a source its rate limit refuses, keyed by its address's hash alone, and logs only each answer's status", async () => {
    const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
    const keys: string[] = [];
    const seen = new Map<string, number>();
    // Cloudflare's binding as the route sees it: 2 a minute per key here, so the test sends few.
    const limit = {
      limit: ({ key }: RateLimitOptions) => {
        keys.push(key);
        seen.set(key, (seen.get(key) ?? 0) + 1);
        return Promise.resolve({ success: (seen.get(key) ?? 0) <= 2 });
      },
    };
    const limited = { ...edgeEnv, PLACE_LIMIT: limit } as EdgeEnv;
    const options = { log: (event: LogEvent, fields: LogFields) => logged.push({ event, fields }) };
    for (let index = 0; index < 2; index++) {
      expect((await placeRoute(placeRequest({ cf: BERLIN }), limited, cryptoModule, options)).status).toBe(200);
    }
    const refused = await placeRoute(placeRequest({ cf: BERLIN }), limited, cryptoModule, options);
    expect([refused.status, await refused.json(), refused.headers.get("retry-after")]).toEqual([429, { error: "rate_limited" }, "60"]);
    const other = placeRequest({ cf: BERLIN, headers: { "cf-connecting-ip": "192.0.2.31" } });
    expect((await placeRoute(other, limited, cryptoModule, options)).status).toBe(200);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((key) => /^[0-9a-f]{64}$/.test(key))).toBe(true);
    expect(new Set(logged.map((line) => JSON.stringify(line)))).toEqual(
      new Set([JSON.stringify({ event: "place.answered", fields: { status: 200 } }), JSON.stringify({ event: "place.answered", fields: { status: 429 } })]),
    );
  });
});

/** A standalone server's edge: no rate limiting binding, and the server's identity, which it signs under. */
function standaloneEdge(): EdgeEnv {
  const { PLACE_LIMIT: _place, HOME_LIMIT: _home, ...unbound } = edgeEnv;
  return { ...unbound, SYLO_ENV: "standalone", ...testServer().variables } as EdgeEnv;
}

/** What a refusal says: its status, its body, and the headers it is answered with. */
async function refusalOf(answer: Response): Promise<unknown[]> {
  const headers = ["retry-after", "cache-control", "access-control-allow-origin", "content-type"].map((name) => answer.headers.get(name));
  return [answer.status, await answer.text(), ...headers];
}

describe("edge_place on a standalone server, which binds no rate limit", () => {
  it("counts each source itself, 30 a minute, by the address its front door writes, and refuses past it as the cloud's binding does", async () => {
    const now = Date.now();
    const standalone = standaloneEdge();
    const ask = (address: string, forged: Record<string, string> = {}, at = now) =>
      placeRoute(placeRequest({ cf: BERLIN, headers: { "cf-connecting-ip": address, ...forged } }), standalone, cryptoModule, { now: at });
    for (let index = 0; index < 30; index++) {
      const forged = `198.51.100.${index}`;
      expect((await ask("192.0.2.40", { "x-real-ip": forged, "x-forwarded-for": forged, forwarded: `for=${forged}` })).status, String(index)).toBe(200);
    }
    const refused = await ask("192.0.2.40", { "x-real-ip": "198.51.100.99", "x-forwarded-for": "198.51.100.99" });
    const refusing = { ...edgeEnv, PLACE_LIMIT: { limit: () => Promise.resolve({ success: false }) } } as EdgeEnv;
    const cloud = await placeRoute(placeRequest({ cf: BERLIN }), refusing, cryptoModule, { now });
    const said = await refusalOf(refused);
    expect(said).toEqual([429, '{"error":"rate_limited"}', "60", "no-store", "*", "application/json"]);
    expect(said).toEqual(await refusalOf(cloud));
    expect((await ask("192.0.2.41")).status).toBe(200);
    expect((await ask("192.0.2.40", {}, now + 60_000)).status).toBe(200);
  });

  it("leaves the cloud as it was: with no binding no source is refused, and where one is bound only the binding is asked", async () => {
    const now = Date.now();
    const { PLACE_LIMIT: _place, ...unbound } = edgeEnv;
    for (let index = 0; index < 31; index++) {
      const answer = await placeRoute(placeRequest({ headers: { "cf-connecting-ip": "192.0.2.42" } }), unbound as EdgeEnv, cryptoModule, { now });
      expect(answer.status, String(index)).toBe(200);
    }
    const own = serverLimits() as AddressLimits;
    const held = own.held("place", now);
    const keys: string[] = [];
    const limit = (options: RateLimitOptions) => {
      keys.push(options.key);
      return Promise.resolve({ success: true });
    };
    const bound = { ...standaloneEdge(), PLACE_LIMIT: { limit } } as EdgeEnv;
    expect((await placeRoute(placeRequest({ headers: { "cf-connecting-ip": "192.0.2.43" } }), bound, cryptoModule, { now })).status).toBe(200);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(own.held("place", now)).toBe(held);
  });
});
