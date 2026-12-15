// The open edition, on its own and in a real backend: its gates are the open send limits and the spec's pairing limiter, it adds no route, ends
// no customer, stops no renewal, notes no use, runs no hourly job, reads no variable of its own and refuses another edition's, and its startup line
// says billing and the counts are off.
import { generateKeyPairSync } from "node:crypto";
import { billingPaths } from "@sylo/protocol/api/billing";
import { PAIRING_JOINER_PER_MINUTE } from "@sylo/protocol/api/pairing";
import { Hono } from "hono";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { OPEN_SEND_LIMITS, OpenSendCounts } from "./auth/open-send-limits.ts";
import { SessionTokens } from "./auth/tokens.ts";
import { ConfigError, checkEdition, loadConfig } from "./config.ts";
import type { HourlyDeps, OutboundDeps, RenewalDeps, RouteDeps } from "./edition.ts";
import { openEdition } from "./edition-open.ts";
import { bearer, devSignIn, json, newKeyPair, START, startBackend, TEST_ORIGIN, type TestBackend } from "./test/backend.ts";
import { approver, approverRead, joinerSend, pairingBackend } from "./test/pairing.ts";
import { FAILED_LOOKUP_WEIGHT, PAIRING_LIMITS, PairingCounts } from "./v1/limits.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const silent = { event: () => undefined };
// What any edition's settings might hold: the open edition reads none of it.
const SETTINGS = { billing: { secretKey: "not-a-key" }, counts: { accountId: "not-an-account" } };

function keyPair(): { readonly seed: string; readonly publicKey: string } {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { seed: String(jwk.d), publicKey: String(jwk.x) };
}

const PASSWORD = "not-a-real-password";
const SESSION = keyPair();
const VALID = {
  SYLO_ENV: "staging",
  DATABASE_URL: `postgresql://sylo:${PASSWORD}@postgres.example.invalid:6543/railway`,
  DATABASE_TLS: "off",
  EDGE_URL: "https://edge.example.com",
  SESSION_TOKEN_KEY: `session-1:${SESSION.seed}`,
  SESSION_TOKEN_KEYS: JSON.stringify({ "session-1": SESSION.publicKey }),
  SERVICE_KEYS: JSON.stringify({ "edge-1": keyPair().publicKey }),
};

/** A fetch that fails the test if anything calls it. */
function noCalls(): { readonly fetch: typeof fetch; readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (input) => {
      calls.push(String(input));
      return Promise.reject(new Error("the open edition called out"));
    },
  };
}

describe("the open edition", () => {
  it("is named open, its gates the open send limits and the spec's pairing limiter at their own numbers, each backend's made new", () => {
    const edition = openEdition();
    expect(edition.name).toBe("open");
    expect(Object.isFrozen(edition)).toBe(true);
    const [sends, otherSends] = [edition.codeSends(), edition.codeSends()];
    expect(sends).toBeInstanceOf(OpenSendCounts);
    expect(sends instanceof OpenSendCounts && sends.limits).toEqual(OPEN_SEND_LIMITS);
    expect(otherSends).not.toBe(sends);
    const [pairing, otherPairing] = [edition.pairing(), edition.pairing()];
    expect(pairing).toBeInstanceOf(PairingCounts);
    expect(pairing instanceof PairingCounts && pairing.limits).toBe(PAIRING_LIMITS);
    expect(otherPairing).not.toBe(pairing);
  });

  it("counts to the limits a test gives, each backend's gates apart from another's", () => {
    const codeSends = { ...OPEN_SEND_LIMITS, addressHour: 1 };
    const pairingLimits = { joinerPerMinute: 1, failedLookupsPerMinute: 1 };
    const edition = openEdition({ codeSends, pairing: pairingLimits });
    const [first, second] = [edition.codeSends(), edition.codeSends()];
    expect(first instanceof OpenSendCounts && first.limits).toEqual(codeSends);
    expect(first.ask(undefined, "a@example.com", START, false)).toBeUndefined();
    expect(first.ask(undefined, "a@example.com", START, false)).toMatchObject({ limit: "address" });
    expect(second.ask(undefined, "a@example.com", START, false)).toBeUndefined();
    const [one, other] = [edition.pairing(), edition.pairing()];
    expect(one instanceof PairingCounts && one.limits).toBe(pairingLimits);
    expect(one.joiner("192.0.2.1", START)).toBeUndefined();
    expect(one.joiner("192.0.2.1", START)).toEqual(expect.any(Number));
    expect(other.joiner("192.0.2.1", START)).toBeUndefined();
  });

  it("can't be made with a send limit that is off", () => {
    const edition = openEdition({ codeSends: { ...OPEN_SEND_LIMITS, overallHour: Number.POSITIVE_INFINITY } });
    expect(() => edition.codeSends()).toThrow(RangeError);
  });

  it("notes no use, asking nothing of the database", async () => {
    const asked: unknown[] = [];
    const db = { query: (...args: unknown[]) => asked.push(args) } as unknown as Pick<pg.Pool, "query">;
    await expect(openEdition().noteActive(db, "user", START)).resolves.toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("adds no route, whatever the settings hold, so every billing path is the app's 404", async () => {
    const signing = newKeyPair();
    const pool = new pg.Pool();
    try {
      const outbound = noCalls();
      const deps: RouteDeps = {
        pool,
        config: { deployment: "staging", origin: TEST_ORIGIN, clientAddressHeader: "x-real-ip" },
        tokens: new SessionTokens({ kid: "session-1", signingKey: signing.privateKey, keys: new Map([["session-1", signing.publicKey]]) }, "staging"),
        now: () => START,
        log: silent,
        fetch: outbound.fetch,
        alert: () => undefined,
      };
      const app = new Hono();
      openEdition().routes(app, deps, SETTINGS);
      expect(app.routes).toEqual([]);
      app.notFound((c) => c.json({ error: "not_found" }, 404));
      for (const path of Object.values(billingPaths)) {
        const answer = await app.request(path, { method: "POST" });
        expect([path, answer.status, await answer.json()]).toEqual([path, 404, { error: "not_found" }]);
      }
      expect(outbound.calls).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  it("has no way to end a customer, whatever the settings hold, and calls out to nothing to say so", () => {
    const outbound = noCalls();
    const deps: OutboundDeps = { fetch: outbound.fetch, log: silent, alert: () => undefined };
    expect(openEdition().endCustomer(deps, {})).toBe("closed");
    expect(openEdition().endCustomer(deps, SETTINGS)).toBe("closed");
    expect(outbound.calls).toEqual([]);
  });

  it("has no way to stop a renewal, whatever the settings hold, and asks nothing of the database or anything outside to say so", () => {
    const outbound = noCalls();
    const pool = { query: () => Promise.reject(new Error("nothing asks the database")) } as unknown as pg.Pool;
    const deps: RenewalDeps = { pool, now: () => START, fetch: outbound.fetch, log: silent, alert: () => undefined };
    expect(openEdition().endRenewal(deps, {})).toBe("closed");
    expect(openEdition().endRenewal(deps, SETTINGS)).toBe("closed");
    expect(outbound.calls).toEqual([]);
  });

  it("runs no hourly job, and its startup line says billing and the counts are off, whatever the settings hold", () => {
    const outbound = noCalls();
    const pool = { query: () => Promise.reject(new Error("no job queries")) } as unknown as pg.Pool;
    const deps: HourlyDeps = { pool, now: () => START, log: silent, fetch: outbound.fetch, alert: () => undefined };
    const edition = openEdition();
    expect(edition.hourly(deps, {})).toEqual([]);
    expect(edition.hourly(deps, SETTINGS)).toEqual([]);
    expect(Object.entries(edition.startup({}))).toEqual([
      ["billing", "off"],
      ["stripe", "off"],
      ["apple_billing", "off"],
      ["counts_pull", "off"],
    ]);
    expect(edition.startup(SETTINGS)).toEqual({ billing: "off", stripe: "off", apple_billing: "off", counts_pull: "off" });
  });
});

describe("the open edition's variables", () => {
  const Foreign = [
    "APPLE_IAP_APP_ID",
    "APPLE_IAP_BUNDLE_ID",
    "APPLE_IAP_ISSUER_ID",
    "APPLE_IAP_KEY",
    "APPLE_IAP_KEY_ID",
    "BILLING_RETURN_SCHEMES",
    "COUNTS_ANALYTICS_TOKEN",
    "COUNTS_EVENTS_DATASET",
    "COUNTS_VIEWS_DATASET",
    "STRIPE_SECRET_KEY",
    "STRIPE_TAX",
    "STRIPE_WEBHOOK_SECRETS",
  ];
  const Refusal = "a variable of another edition, which this one refuses to start beside: start that edition's entry, or unset it";

  function refused(env: Record<string, string | undefined>): ConfigError {
    try {
      loadConfig(env, openEdition().variables);
    } catch (error) {
      if (error instanceof ConfigError) {
        return error;
      }
      throw error;
    }
    throw new Error("expected a ConfigError");
  }

  it("are none of its own, and another edition's, Apple's among them, that it refuses to start beside", () => {
    const { variables } = openEdition();
    expect(variables.fields).toEqual({});
    expect(variables.trailingFields).toEqual({});
    expect(variables.foreign).toEqual(Foreign);
    expect(Object.isFrozen(variables.foreign)).toBe(true);
  });

  it("refuse a start where one of another edition's is set, whatever its value, naming it and never the value", () => {
    for (const name of Foreign) {
      for (const value of ["k".repeat(513), "not-a-secret", "t", "Not A Dataset", "off"]) {
        const error = refused({ ...VALID, [name]: value });
        expect([error.code, error.variables, error.message]).toEqual(["config.invalid", [name], `${name}: ${Refusal}`]);
      }
    }
    const every = refused({ ...VALID, ...Object.fromEntries(Foreign.map((name) => [name, "set"])) });
    expect(every.variables).toEqual(Foreign);
    expect(every.message).toBe(Foreign.map((name) => `${name}: ${Refusal}`).join("; "));
  });

  it("start where each of another edition's is empty, as unset, reading nothing of them", () => {
    const config = loadConfig({ ...VALID, ...Object.fromEntries(Foreign.map((name) => [name, ""])) }, openEdition().variables);
    expect(config).not.toHaveProperty("billing");
    expect(config).not.toHaveProperty("counts");
    expect(Object.keys(config).sort()).toEqual(Object.keys(loadConfig(VALID)).sort());
  });

  it("refuse a start where one of another edition's holds only whitespace, which is a value someone set and not an empty one", () => {
    for (const name of Foreign) {
      for (const value of [" ", "   ", "\t", "\n", " \t\r\n "]) {
        const error = refused({ ...VALID, [name]: value });
        expect([error.code, error.variables, error.message]).toEqual(["config.invalid", [name], `${name}: ${Refusal}`]);
      }
    }
  });

  it("start where SYLO_EDITION names the open edition, or none, and refuse where it names the commercial one, naming both", () => {
    const edition = openEdition();
    expect(edition.naming).toBe("optional");
    for (const named of ["open", undefined]) {
      const config = loadConfig({ ...VALID, SYLO_EDITION: named }, edition.variables);
      expect(config.namedEdition).toBe(named);
      expect(() => checkEdition(config, edition)).not.toThrow();
    }
    const config = loadConfig({ ...VALID, SYLO_EDITION: "commercial" }, edition.variables);
    let refusal: unknown;
    try {
      checkEdition(config, edition);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ConfigError);
    expect(refusal).toMatchObject({
      code: "config.invalid",
      variables: ["SYLO_EDITION"],
      message: "SYLO_EDITION: names the commercial edition, and this entry starts the open one",
    });
  });
});

describe("the open edition in a backend", () => {
  const backends: TestBackend[] = [];
  afterEach(async () => {
    await Promise.all(backends.splice(0).map((backend) => backend.close()));
  });

  async function opened(options: Parameters<typeof openEdition>[0] = {}): Promise<TestBackend> {
    const backend = await startBackend({ edition: openEdition(options) });
    backends.push(backend);
    return backend;
  }

  const ask = (backend: TestBackend, email: string, source = "192.0.2.7") =>
    backend.send(json("POST", "/auth/email/start", { email }, [["x-real-ip", source]]));

  it("answers 404 on every billing path, by every method, signed in or not", async () => {
    const backend = await opened();
    const user = await devSignIn(backend);
    const paths = [...Object.values(billingPaths), "/billing/", "/billing/anything", "/billing/stripe/events"];
    for (const path of paths) {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        for (const headers of [[], [bearer(user.token)]]) {
          const answer = await backend.send(method === "GET" || method === "DELETE" ? { method, target: path, headers } : json(method, path, {}, headers));
          expect([method, path, answer.status, answer.json]).toEqual([method, path, 404, { error: "not_found" }]);
        }
      }
    }
  });

  it("holds the purge of an account with a billing customer as deletion.billing_off, keeping every row, and purges one without", async () => {
    const backend = await startBackend({ edition: openEdition(), devNames: ["dev-test", "no-customer"] });
    backends.push(backend);
    const due = async (name: string): Promise<string> => {
      const { user } = await devSignIn(backend, name);
      await backend.pool.query(
        "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
        [user, backend.clock.now],
      );
      return user;
    };
    const user = await due("dev-test");
    await backend.pool.query("INSERT INTO api.billing_accounts (user_id, customer_id, created) VALUES ($1, $2, 1)", [user, "cus_FAKEONE"]);
    const before = await rowCounts(backend);
    expect(before).toMatchObject({ users: 1, billing_accounts: 1, deletions: 1, sessions: 1 });
    expect((await backend.purge()).purged).toBe(0);
    expect(await rowCounts(backend)).toEqual(before);
    expect(backend.logged).toContainEqual({ event: "deletion.failed", fields: { user, err_name: "ApiError", err_code: "deletion.billing_off" } });
    // The next pass holds it the same way, and an account with no customer has nothing to end.
    const other = await due("no-customer");
    expect((await backend.purge()).purged).toBe(1);
    const held = backend.logged.filter(
      ({ event, fields }) => event === "deletion.failed" && fields.err_code === "deletion.billing_off" && fields.user === user,
    );
    expect(held).toHaveLength(2);
    const after = await rowCounts(backend);
    expect(after).toMatchObject({ users: 1, billing_accounts: 1, deletions: 1, sessions: 1 });
    const kept = await backend.pool.query(
      "SELECT u.id FROM api.users u JOIN api.billing_accounts b ON b.user_id = u.id JOIN api.deletions d ON d.user_id = u.id",
    );
    expect(kept.rows).toEqual([{ id: user }]);
    expect((await backend.pool.query("SELECT 1 FROM api.users WHERE id = $1", [other])).rowCount).toBe(0);
  });

  it("sends one address its hour's codes, then refuses it with the seconds to the clock hour's end, while other addresses go on", async () => {
    const backend = await opened();
    for (let each = 0; each < OPEN_SEND_LIMITS.addressHour; each++) {
      expect((await ask(backend, "person@example.com", `192.0.2.${each + 1}`)).status).toBe(200);
    }
    backend.clock.now += 20 * 60_000;
    const refused = await ask(backend, "person@example.com", "192.0.2.99");
    expect([refused.status, refused.json, refused.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, String(40 * 60)]);
    expect(backend.emails).toHaveLength(OPEN_SEND_LIMITS.addressHour);
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "address" } });
    expect((await ask(backend, "other@example.com")).status).toBe(200);
    // START is on the hour, so the window ends 40 minutes on, and not a millisecond sooner.
    backend.clock.now = START + HOUR - 1;
    expect((await ask(backend, "person@example.com")).status).toBe(429);
    backend.clock.now = START + HOUR;
    expect((await ask(backend, "person@example.com")).status).toBe(200);
  });

  it("counts a source's codes by the header the deployment names, refusing a source past its hour before the address is counted", async () => {
    const backend = await opened();
    for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour; each++) {
      expect((await ask(backend, `p${each}@example.com`, "192.0.2.7")).status).toBe(200);
    }
    const refused = await ask(backend, "person@example.com", "192.0.2.7");
    expect([refused.status, refused.json, refused.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, String(HOUR / 1000)]);
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "source" } });
    for (let each = 0; each < OPEN_SEND_LIMITS.addressHour; each++) {
      expect((await ask(backend, "person@example.com", `198.51.100.${each + 1}`)).status).toBe(200);
    }
    expect(JSON.stringify(backend.logged)).not.toContain("192.0.2.7");
  });

  it("counts a source's codes by the connection on a local backend with nothing set, where an x-real-ip of the asker's choosing is no new source", async () => {
    const backend = await startBackend({ edition: openEdition(), clientAddress: {} });
    backends.push(backend);
    for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour; each++) {
      expect((await ask(backend, `p${each}@example.com`, `192.0.2.${each + 1}`)).status).toBe(200);
    }
    const refused = await ask(backend, "person@example.com", "192.0.2.99");
    expect([refused.status, refused.json]).toEqual([429, { error: "rate_limited" }]);
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "source" } });
    expect(backend.emails).toHaveLength(OPEN_SEND_LIMITS.sourceHour);
  });

  it("stops the backend as a whole at its hour's limit of codes sent, charging no address for the code it didn't send", async () => {
    const backend = await opened({ codeSends: { ...OPEN_SEND_LIMITS, overallHour: 2, addressHour: 1 } });
    backend.clock.now = START - 5 * 60_000;
    expect((await ask(backend, "a@example.com")).status).toBe(200);
    expect((await ask(backend, "b@example.com")).status).toBe(200);
    backend.clock.now = START + 60_000;
    const refused = await ask(backend, "c@example.com");
    expect([refused.status, refused.json, refused.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, "600"]);
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "global" } });
    expect(backend.emails).toHaveLength(2);
    // Later in the same clock hour the database's hour has emptied, and c, whose one code an hour was never sent, may still have it.
    backend.clock.now = START + 56 * 60_000;
    expect((await ask(backend, "c@example.com")).status).toBe(200);
    expect((await ask(backend, "c@example.com")).json).toEqual({ error: "rate_limited" });
  });

  it("stops the backend at its day's limit of codes sent, whoever asks, until the oldest of them is a day old", async () => {
    const backend = await opened({ codeSends: { ...OPEN_SEND_LIMITS, overallDay: 3 } });
    for (const [index, email] of ["a@example.com", "b@example.com", "c@example.com"].entries()) {
      backend.clock.now = START + index * 2 * HOUR;
      expect((await ask(backend, email, `192.0.2.${index + 1}`)).status).toBe(200);
    }
    backend.clock.now = START + 7 * HOUR;
    const refused = await ask(backend, "d@example.com", "192.0.2.50");
    expect([refused.status, refused.headers["retry-after"]]).toEqual([429, "3600"]);
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "global" } });
    backend.clock.now = START + DAY + 1;
    expect((await ask(backend, "d@example.com")).status).toBe(200);
  });

  it("refuses a joiner's source past the spec's limit a minute, a lookup that finds nothing counting its weight, with Retry-After", async () => {
    const { backend } = await pairingBackend({ edition: openEdition() });
    backends.push(backend);
    for (let index = 0; index < PAIRING_JOINER_PER_MINUTE / FAILED_LOOKUP_WEIGHT; index++) {
      expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20")).json).toEqual({ error: "pairing_not_found" });
    }
    const refused = await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20");
    expect([refused.status, refused.json, refused.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, "60"]);
    expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.21")).json).toEqual({ error: "pairing_not_found" });
    backend.clock.now += 60_000;
    expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20")).json).toEqual({ error: "pairing_not_found" });
  });

  it("refuses an app's lookups once the spec's number of them found nothing in a minute", async () => {
    const { backend } = await pairingBackend({ edition: openEdition() });
    backends.push(backend);
    const phone = await approver(backend);
    for (let index = 0; index < PAIRING_LIMITS.failedLookupsPerMinute; index++) {
      expect((await approverRead(backend, phone, "/v1/pairings/find/2222")).json).toEqual({ error: "pairing_not_found" });
    }
    const refused = await approverRead(backend, phone, "/v1/pairings/find/2222");
    expect([refused.status, refused.json]).toEqual([429, { error: "rate_limited" }]);
  });

  it("notes no day of use as a session is renewed, today or the next day", async () => {
    const backend = await opened();
    const signedIn = await devSignIn(backend);
    for (const step of [0, 0, DAY]) {
      backend.clock.now += step;
      expect((await backend.send(json("POST", "/auth/token", { session: signedIn.session }))).status).toBe(200);
    }
    expect((await backend.pool.query("SELECT 1 FROM api.active_days")).rowCount).toBe(0);
  });
});

/** How many rows each of the backend's tables holds. */
async function rowCounts(backend: TestBackend): Promise<Record<string, number>> {
  const { rows } = await backend.pool.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'api' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const counts: Record<string, number> = {};
  for (const { name } of rows) {
    const counted = await backend.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM api."${name}"`);
    counts[name] = counted.rows[0]?.n ?? -1;
  }
  return counts;
}
