// The developer route for storage past the plan (`/dev/storage`, src/dev-storage.ts): what it asks, the order it applies it in, and that it is reached only with a
// dev session, here and at staging, and does not exist in production or at a home.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { DEV_BALANCE_MAX, DEV_CREDIT_MAX, type DevStorageDeps, devStorage, readStorageAsk } from "./dev-storage.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { STORAGE_SPARKS_PER_BYTE_DAY } from "./sparks.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

describe("what the dev route asks", () => {
  it("takes a limit, credit, balance and days alone, each a whole number in range, and nothing else", () => {
    expect(readStorageAsk('{"limit":20000000,"credit":5,"balance":0,"days":31}')).toEqual({ limit: 20_000_000, credit: 5, balance: 0, days: 31 });
    expect(readStorageAsk('{"limit":null}')).toEqual({ limit: null });
    expect(readStorageAsk("{}")).toEqual({});
    for (const body of [
      "",
      "[]",
      "null",
      '{"limit":999999}',
      '{"limit":1.5}',
      '{"credit":0}',
      `{"credit":${DEV_CREDIT_MAX + 1}}`,
      `{"balance":${DEV_BALANCE_MAX + 1}}`,
      '{"balance":-1}',
      '{"days":0}',
      '{"days":32}',
      '{"days":"3"}',
      '{"price":1}',
    ]) {
      expect(readStorageAsk(body), body).toBe("malformed");
    }
  });
});

function deps(balance: number): { calls: string[]; state: { balance: number }; value: DevStorageDeps } {
  const calls: string[] = [];
  const state = { balance };
  return {
    calls,
    state,
    value: {
      spend: {
        balance: () => state.balance,
        credit: (sparks: number) => {
          calls.push(`credit ${sparks}`);
          state.balance += sparks;
          return "credited" as const;
        },
        bookStorage: (sparks: number) => {
          calls.push(`book ${sparks}`);
          state.balance -= sparks;
          return sparks;
        },
      },
      overage: {
        testLimit: async (limit: number | null) => {
          calls.push(`limit ${limit}`);
          return true;
        },
        rewind: (days: number) => void calls.push(`rewind ${days}`),
      },
      look: async () => {
        calls.push("look");
        return {
          bytes: 1_000_000_000,
          monthly: Math.ceil(1_000_000_000 * STORAGE_SPARKS_PER_BYTE_DAY * 30),
          balance: state.balance,
          held: state.balance < 7_500_000,
        };
      },
      now: () => 1,
    },
  };
}

describe("what the dev route does", () => {
  it("applies the limit, then the balance, then the credit, then the days, and looks once last", async () => {
    const rig = deps(100);
    const state = await devStorage({ days: 3, credit: 10, balance: 500, limit: 20_000_000 }, rig.value);
    expect(rig.calls).toEqual(["limit 20000000", "credit 400", "credit 10", "rewind 3", "look"]);
    expect(state).toMatchObject({ balance: 510, over: 1_000_000_000, held: true, looked: true });
  });

  it("books a balance set lower as a storage line, never a credit, and an empty ask only looks", async () => {
    const rig = deps(1000);
    await devStorage({ balance: 250 }, rig.value);
    expect(rig.calls).toEqual(["book 750", "look"]);
    const bare = deps(5);
    expect(await devStorage({}, bare.value)).toMatchObject({ balance: 5, looked: true });
    expect(bare.calls).toEqual(["look"]);
  });

  it("says it did not look when the backend refused the limit or the storage could not be seen", async () => {
    const refused = deps(0);
    const overage = { ...refused.value.overage, testLimit: async () => false };
    expect((await devStorage({ limit: 5_000_000 }, { ...refused.value, overage })).looked).toBe(false);
    const blind = deps(0);
    expect(await devStorage({}, { ...blind.value, look: async () => undefined })).toMatchObject({ over: 0, held: false, looked: false });
  });
});

let key: SessionKey;
beforeAll(async () => {
  key = await sessionKey("session-1");
});

const TOKEN = "storage-route-token".padEnd(40, "0");

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS: JSON.stringify({ [TOKEN]: "storage-route" }), SESSION_TOKEN_KEYS: keysSecret(key), ...overrides } as EdgeEnv;
}

function ask(bearer: string | undefined, init: { readonly method?: string; readonly body?: string } = {}, overrides: Partial<EdgeEnv> = {}): Promise<Response> {
  return worker.fetch(
    new Request("https://edge.example.com/dev/storage", {
      method: init.method ?? "POST",
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
    edgeEnv(overrides),
  );
}

describe("the dev route's gate", () => {
  it("does not exist in production or at a home, and takes only a dev session at staging", async () => {
    for (const deployment of ["production", "home"]) {
      expect((await ask(TOKEN, { body: '{"credit":5}' }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
      expect((await ask(undefined, { body: "{}" }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
    }
    expect((await ask(undefined, { body: "{}" })).status).toBe(401);
    const email = await ask(await mintToken(key, { acct: accountOf(51), dev: undefined }), { body: "{}" });
    expect([email.status, await email.text()]).toEqual([403, "The dev routes take only a session from dev sign-in\n"]);
    expect((await ask(TOKEN, { method: "GET" })).status).toBe(405);
    const malformed = await ask(TOKEN, { body: '{"credit":-1}' });
    expect(malformed.status).toBe(400);
  });
});
