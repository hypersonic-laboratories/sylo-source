// The developer route that makes a Hub app's next storage calls fail on demand (`/dev/app-faults`, src/dev-app-faults.ts): what it asks, that it queues in the caller's own Sylo,
// and that it is reached only with a dev session, here and at staging, and does not exist in production or at a home (N3 of the D7 spec).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { type AppFaultAsk, devAppFaults, readAppFaultAsk } from "./dev-app-faults.ts";
import { refusalOf } from "./files/storage-refusal.ts";
import { AppFaults } from "./hub-apps/faults.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { syloStub } from "./sylo.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const APP = "meeting-notes";

describe("what the dev route asks", () => {
  const read = (body: unknown): AppFaultAsk | "malformed" => readAppFaultAsk(JSON.stringify(body));

  it("takes an app, one of the five codes and a count, and for a code its one extra member, and nothing else", () => {
    expect(read({ app: APP, code: "drive_full" })).toEqual({ app: APP, refusal: { code: "drive_full", where: "drive" }, count: 1 });
    expect(read({ app: APP, code: "drive_full", where: "app", count: 3 })).toEqual({ app: APP, refusal: { code: "drive_full", where: "app" }, count: 3 });
    expect(read({ app: APP, code: "too_large", limit: 99 })).toEqual({ app: APP, refusal: { code: "too_large", limit: 99 }, count: 1 });
    expect(read({ app: APP, code: "not_found", count: 50 })).toEqual({ app: APP, refusal: { code: "not_found" }, count: 50 });
    expect(read({ app: APP, code: "rate_limited", retryAfter: 30 })).toEqual({ app: APP, refusal: { code: "rate_limited", retryAfter: 30 }, count: 1 });
    expect(read({ app: APP, code: "unavailable", why: "away" })).toEqual({ app: APP, refusal: { code: "unavailable", why: "away" }, count: 1 });
    expect(read({ app: APP, clear: true })).toEqual({ app: APP, clear: true });
  });

  it("refuses anything else as malformed", () => {
    for (const body of [
      "",
      "[]",
      "null",
      {},
      { code: "drive_full" },
      { app: "Not An App", code: "drive_full" },
      { app: APP },
      { app: APP, code: "quota_exceeded" },
      { app: APP, code: "drive_full", count: 0 },
      { app: APP, code: "drive_full", count: 51 },
      { app: APP, code: "drive_full", count: 1.5 },
      { app: APP, code: "drive_full", where: "everywhere" },
      { app: APP, code: "drive_full", limit: 5 },
      { app: APP, code: "too_large", limit: -1 },
      { app: APP, code: "rate_limited", retryAfter: 0 },
      { app: APP, code: "unavailable", why: "bored" },
      { app: APP, code: "not_found", extra: true },
      { app: APP, clear: false },
      { app: APP, clear: true, code: "drive_full" },
      { account: "x", app: APP, code: "drive_full" },
    ]) {
      expect(read(body), JSON.stringify(body)).toBe("malformed");
    }
    expect(readAppFaultAsk(`{"app":"${APP}","code":"not_found","pad":"${"x".repeat(2000)}"}`)).toBe("malformed");
  });

  it("queues and clears in the queue it is given", () => {
    const faults = new AppFaults();
    expect(devAppFaults({ app: APP, refusal: refusalOf("full"), count: 2 }, faults)).toEqual({ app: APP, pending: 2 });
    expect(devAppFaults({ app: APP, clear: true }, faults)).toEqual({ app: APP, pending: 0 });
  });
});

let key: SessionKey;
beforeAll(async () => {
  key = await sessionKey("session-1");
});

const TOKEN = "app-faults-route-token".padEnd(40, "0");
const BODY = JSON.stringify({ app: APP, code: "drive_full", count: 3 });

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS: JSON.stringify({ [TOKEN]: "app-faults-route" }), SESSION_TOKEN_KEYS: keysSecret(key), ...overrides } as EdgeEnv;
}

function ask(bearer: string | undefined, init: { readonly method?: string; readonly body?: string } = {}, overrides: Partial<EdgeEnv> = {}): Promise<Response> {
  return worker.fetch(
    new Request("https://edge.example.com/dev/app-faults", {
      method: init.method ?? "POST",
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
    edgeEnv(overrides),
  );
}

describe("the dev route's gate", () => {
  it("dev.app-faults-gate: does not exist in production or at a home, and takes only a dev session at staging", async () => {
    for (const deployment of ["production", "Production", "home", "development"]) {
      const response = await ask(TOKEN, { body: BODY }, { SYLO_ENV: deployment });
      expect([response.status, await response.text()], deployment).toEqual([404, "Not found\n"]);
      expect((await ask(undefined, { body: BODY }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
      expect((await ask(TOKEN, { method: "GET" }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
    }
    expect((await ask(undefined, { body: BODY })).status).toBe(401);
    const email = await ask(await mintToken(key, { acct: accountOf(53), dev: undefined }), { body: BODY });
    expect([email.status, await email.text()]).toEqual([403, "The dev routes take only a session from dev sign-in\n"]);
    expect((await ask(TOKEN, { method: "GET" })).status).toBe(405);
    expect((await ask(TOKEN, { method: "PUT", body: BODY })).status).toBe(405);
    for (const body of ["", "{}", '{"app":"meeting-notes"}', '{"app":"meeting-notes","code":"nope"}', '{"account":"x","app":"a","code":"drive_full"}']) {
      expect((await ask(TOKEN, { body })).status, body).toBe(400);
    }
  });

  it("queues in the caller's own Sylo, answers how many calls are left, and clears", async () => {
    const queued = await ask(TOKEN, { body: BODY });
    expect([queued.status, await queued.json()]).toEqual([200, { app: APP, pending: 3 }]);
    const cleared = await ask(TOKEN, { body: JSON.stringify({ app: APP, clear: true }) });
    expect([cleared.status, await cleared.json()]).toEqual([200, { app: APP, pending: 0 }]);
  });
});

describe("the object's own refusal", () => {
  it("dev.app-faults-object: is refused for a name that is not the object's own, and in production, so the refusal does not rest on the route", async () => {
    const request: AppFaultAsk = { app: APP, refusal: refusalOf("full"), count: 1 };
    const stub = syloStub(env, "app-faults-own");
    expect(await stub.appFaultsForDev("someone-else", request)).toBe("refused");
    expect(await stub.appFaultsForDev("app-faults-own", request)).toEqual({ app: APP, pending: 1 });
    // The object reads where it runs from its own environment: a production one refuses its own name too; the queue itself is built only where `offersDevRoutes` holds (sylo.ts `#appFaults`).
    const production = await runInDurableObject(syloStub(env, "app-faults-prod"), async (instance) => {
      const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
      const was = mutable.env.SYLO_ENV;
      mutable.env = { ...mutable.env, SYLO_ENV: "production" };
      try {
        return await instance.appFaultsForDev("app-faults-prod", request);
      } finally {
        mutable.env = { ...mutable.env, ...(was === undefined ? {} : { SYLO_ENV: was }) };
      }
    });
    expect(production).toBe("refused");
  });
});
