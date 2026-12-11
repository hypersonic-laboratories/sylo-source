import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import { describe, expect, expectTypeOf, it } from "vitest";
import { syloJurisdiction, syloJurisdictionFor } from "./env.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { PlainStoreRefused } from "./plain-store.ts";
import { Sylo, syloId, syloNamespace, syloStub } from "./sylo.ts";

const ALICE_PHONE = "alice-phone-test-token-0000000000";
const ALICE_LAPTOP = "alice-laptop-test-token-000000000";
const BOB = "bob-test-token-00000000000000000000";
const DEV_TOKENS = JSON.stringify({ [ALICE_PHONE]: "alice", [ALICE_LAPTOP]: "alice", [BOB]: "bob" });
// A public key only the health checks read: what staging and production need to serve.
const SESSION_KEYS = JSON.stringify({ "session-1": "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM" });

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  // The tests' Max list names a dev user, an id only on a local edge: the deployments made here get none unless a test names one.
  const { ADMIN_ACCOUNTS: _localOnly, ...shared } = env as unknown as EdgeEnv;
  return { ...shared, DEV_TOKENS, ...overrides };
}

function connectRequest(protocols?: string, init: { method?: string; upgrade?: boolean } = {}): Request {
  const headers = new Headers();
  if (init.upgrade !== false) {
    headers.set("upgrade", "websocket");
  }
  if (protocols !== undefined) {
    headers.set("sec-websocket-protocol", protocols);
  }
  return new Request("https://edge.example.com/connect", { method: init.method ?? "GET", headers });
}

function offering(token: string): string {
  return `sylo, sylo.bearer.${token}`;
}

async function open(token: string, deployment: EdgeEnv = edgeEnv()): Promise<WebSocket> {
  const response = await worker.fetch(connectRequest(offering(token)), deployment);
  expect(response.status).toBe(101);
  expect(response.headers.get("sec-websocket-protocol")).toBe("sylo");
  const socket = response.webSocket;
  if (socket === null) {
    throw new Error("the upgrade returned no WebSocket");
  }
  socket.accept();
  return socket;
}

async function created(userId: string): Promise<boolean> {
  const ids = await listDurableObjectIds(env.SYLO);
  return ids.some((id) => id.equals(syloId(env, userId)));
}

// workerd has no jurisdictions: this namespace records the ones asked for and serves from the plain one.
function recordingNamespace(jurisdictions: string[]): DurableObjectNamespace<Sylo> {
  const plain = env.SYLO;
  return {
    newUniqueId: (options) => plain.newUniqueId(options),
    idFromName: (name) => plain.idFromName(name),
    idFromString: (id) => plain.idFromString(id),
    get: (id, options) => plain.get(id, options),
    getByName: (name, options) => plain.getByName(name, options),
    jurisdiction(jurisdiction) {
      jurisdictions.push(jurisdiction);
      return plain;
    },
  };
}

describe("the edge Worker", () => {
  it("answers the health check", async () => {
    const response = await exports.default.fetch("https://edge.test/health");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
  });

  it("answers 404 for anything else", async () => {
    const response = await exports.default.fetch("https://edge.test/");
    expect(response.status).toBe(404);
  });

  it("fails its health check without a known environment", async () => {
    const { SYLO_ENV: _known, ...unmarked } = edgeEnv();
    for (const deployment of [unmarked, edgeEnv({ SYLO_ENV: "development" })]) {
      const response = await worker.fetch(new Request("https://edge.test/health"), deployment);
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("unknown_environment\n");
    }
  });

  it("fails its health check, and takes no connection, when it is told it is a home: a home has a Worker of its own", async () => {
    const home = edgeEnv({ SYLO_ENV: "home" });
    const response = await worker.fetch(new Request("https://edge.test/health"), home);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("home_is_not_the_edge\n");
    expect((await worker.fetch(connectRequest(offering(BOB)), home)).status).toBe(401);
  });

  it("fails its health check in production while dev tokens are bound", async () => {
    const production = edgeEnv({ SYLO_ENV: "production", SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
    const unfit = await worker.fetch(new Request("https://edge.test/health"), production);
    expect(unfit.status).toBe(503);
    expect(await unfit.text()).toBe("dev_tokens_in_production\n");
    const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ...withoutTokens } = production;
    const fit = await worker.fetch(new Request("https://edge.test/health"), withoutTokens);
    expect(await fit.text()).toBe("ok");
  });

  it("fails its health check in production while the made-up company's HQ is named, as it does with dev tokens", async () => {
    const {
      DEV_TOKENS: _tokens,
      KEYRELEASE: _binding,
      ...production
    } = edgeEnv({ SYLO_ENV: "production", SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
    const asked = async (bindings: EdgeEnv): Promise<string> => await (await worker.fetch(new Request("https://edge.test/health"), bindings)).text();
    expect(await asked({ ...production, HQ_FIXTURE_ACCOUNTS: `${"ru8c".padEnd(42, "y")}A` })).toBe("hq_fixture_in_production\n");
    expect(await asked({ ...production, HQ_ACCOUNTS: `${"PVvQ".padEnd(42, "x")}A` })).toBe("hq_unconfigured\n");
    expect(await asked(production)).toBe("ok");
    // Locally the bench lists its dev users.
    expect(await asked(edgeEnv({ HQ_FIXTURE_ACCOUNTS: "alice" }))).toBe("ok");
  });

  // The binding alone turns on what is released keys, so a deployed edge with it and no key set in its build would start work no receipt can end.
  it("fails its health check where the key-release Worker is bound and the build carries no key set for the deployment", async () => {
    const { DEV_TOKENS: _tokens, ...deployed } = edgeEnv({ SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
    expect(deployed.KEYRELEASE).toBeDefined();
    const asked = async (bindings: EdgeEnv): Promise<string> => await (await worker.fetch(new Request("https://edge.test/health"), bindings)).text();
    for (const deployment of ["staging", "production"] as const) {
      const built = readKeySet(deployment);
      const carried = built.ok && built.set !== undefined;
      expect(await asked({ ...deployed, SYLO_ENV: deployment }), deployment).toBe(carried ? "ok" : "key_set_missing\n");
      const { KEYRELEASE: _binding, ...unbound } = deployed;
      expect(await asked({ ...unbound, SYLO_ENV: deployment }), deployment).toBe("ok");
    }
    // Staging's set is built in, which is what lets its environment with the binding serve.
    expect(readKeySet("staging")).toMatchObject({ ok: true, set: { env: "staging" } });
  });

  it("fails its health check while ADMIN_ACCOUNTS holds an entry that names no account, so nobody it meant is put on Free in silence", async () => {
    // A deployed edge, where only an account's whole id (43 characters, 32 bytes) is one.
    const deployed = (admin: string | undefined): EdgeEnv => {
      const {
        DEV_TOKENS: _tokens,
        KEYRELEASE: _binding,
        ...rest
      } = edgeEnv({ SYLO_ENV: "production", SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
      return admin === undefined ? rest : { ...rest, ADMIN_ACCOUNTS: admin };
    };
    const id = `${"PVvQ".padEnd(42, "x")}A`;
    const other = `${"ru8c".padEnd(42, "y")}A`;
    const seventeen = Array.from({ length: 17 }, (_, index) => `${String(index).padStart(2, "0").padEnd(42, "z")}A`).join(",");
    // An email, a path, a cut-off id, a word beside an id, a 17th account.
    for (const bad of [`${id},maker@example.com`, `${id} not/an/id`, `${id},${other.slice(1)}`, `${id} Jack`, seventeen]) {
      const unfit = await worker.fetch(new Request("https://edge.test/health"), deployed(bad));
      expect([unfit.status, await unfit.text()], bad).toEqual([503, "admin_accounts_invalid\n"]);
    }
    for (const good of [undefined, "", id, `"${id}.main",\n${other}`, `${id};${other};${id}`]) {
      const fit = await worker.fetch(new Request("https://edge.test/health"), deployed(good));
      expect(await fit.text(), String(good)).toBe("ok");
    }
    // Locally a dev user's id is one too.
    expect(await (await worker.fetch(new Request("https://edge.test/health"), edgeEnv({ ADMIN_ACCOUNTS: "alice, bob" }))).text()).toBe("ok");
  });

  // Breaks if production serves with staging's trace key set (a Worker secret the repo can't see): the deploy must stop instead.
  it("fails its health check in production while its trace key is staging's, and nowhere else", async () => {
    // biome-ignore lint/security/noSecrets: staging's trace key's public half, written in staging's section, not a secret
    const staging = "juPj0kiV6wE04JOlh9uXzXV7j7tKk0qk_RHIWmeulQQ";
    const deployed = (deployment: string, recipient: string): EdgeEnv => {
      const {
        DEV_TOKENS: _tokens,
        KEYRELEASE: _binding,
        ...rest
      } = edgeEnv({ SYLO_ENV: deployment, SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
      return { ...rest, DEBUG_TEAM_RECIPIENT: recipient, DEBUG_ACCOUNTS: "acct-a" };
    };
    const health = async (environment: EdgeEnv) => {
      const response = await worker.fetch(new Request("https://edge.test/health"), environment);
      return [response.status, await response.text()];
    };
    expect(await health(deployed("production", staging))).toEqual([503, "trace_key_of_staging\n"]);
    expect(await health(deployed("production", `${staging}\n`))).toEqual([503, "trace_key_of_staging\n"]);
    expect(await health(deployed("production", "P".repeat(43)))).toEqual([200, "ok"]);
    expect(await health(deployed("staging", staging))).toEqual([200, "ok"]);
  });

  it("refuses to start in production with dev tokens or the plaintext store", async () => {
    const production = edgeEnv({ SYLO_ENV: "production", SYLO: recordingNamespace([]) });
    const health = await worker.fetch(new Request("https://edge.test/health"), production);
    expect(health.status).toBe(503);
    expect(await health.text()).toBe("dev_tokens_in_production\n");
    expect((await worker.fetch(connectRequest(offering(BOB)), production)).status).toBe(401);
    // Nothing in production can reach a Sylo yet; were one created there, it would refuse to open its plaintext store.
    await runInDurableObject(syloStub(env, "bob"), (_instance, state) => {
      expect(() => new Sylo(state, production)).toThrow(PlainStoreRefused);
    });
  });

  it("fails its health check on staging and in production without the backend's session keys", async () => {
    for (const deployment of ["staging", "production"]) {
      const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ...unkeyed } = edgeEnv({ SYLO_ENV: deployment, SYLO: recordingNamespace([]) });
      const health = await worker.fetch(new Request("https://edge.test/health"), unkeyed);
      expect(await health.text()).toBe("session_keys_invalid\n");
      const keyed = await worker.fetch(new Request("https://edge.test/health"), { ...unkeyed, SESSION_TOKEN_KEYS: SESSION_KEYS });
      expect(await keyed.text()).toBe("ok");
    }
  });

  it("fails its health check on staging and in production without the backend's address or the edge's service key", async () => {
    for (const deployment of ["staging", "production"]) {
      const {
        DEV_TOKENS: _tokens,
        KEYRELEASE: _binding,
        ...fit
      } = edgeEnv({ SYLO_ENV: deployment, SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace([]) });
      const { BACKEND_URL: _url, ...noBackend } = fit;
      const { EDGE_SERVICE_KEY: _key, ...noKey } = fit;
      const unfits: EdgeEnv[] = [
        noBackend,
        { ...fit, BACKEND_URL: "http://backend.example.invalid" },
        { ...fit, BACKEND_URL: "not an address" },
        noKey,
        { ...fit, EDGE_SERVICE_KEY: "no-key" },
      ];
      for (const unfit of unfits) {
        expect(await (await worker.fetch(new Request("https://edge.test/health"), unfit)).text()).toBe("backend_unconfigured\n");
      }
      expect(await (await worker.fetch(new Request("https://edge.test/health"), fit)).text()).toBe("ok");
    }
  });

  it("fails its health check locally with a key set that breaks the key release spec's rule 4, and passes without one", async () => {
    const set = (envName: string) =>
      JSON.stringify({ env: envName, generations: [{ generation: 1, sign: "A".repeat(43), recipient: "A".repeat(43), kem: 32 }] });
    for (const unfit of ["{", set("staging"), JSON.stringify({ env: "local", generations: [] })]) {
      expect(await (await worker.fetch(new Request("https://edge.test/health"), edgeEnv({ KEYRELEASE_KEY_SET: unfit }))).text()).toBe("key_set_invalid\n");
    }
    for (const fit of [set("local"), ""]) {
      expect(await (await worker.fetch(new Request("https://edge.test/health"), edgeEnv({ KEYRELEASE_KEY_SET: fit }))).text()).toBe("ok");
    }
    const { KEYRELEASE_KEY_SET: _set, ...unset } = edgeEnv();
    expect(await (await worker.fetch(new Request("https://edge.test/health"), unset)).text()).toBe("ok");
  });

  it("fails its health check where the EU jurisdiction is missing", async () => {
    const missing = await worker.fetch(new Request("https://edge.test/health"), edgeEnv({ SYLO_ENV: "staging", SESSION_TOKEN_KEYS: SESSION_KEYS }));
    expect(missing.status).toBe(503);
    expect(await missing.text()).toBe("eu_jurisdiction_unavailable\n");
    const jurisdictions: string[] = [];
    const present = await worker.fetch(
      new Request("https://edge.test/health"),
      edgeEnv({ SYLO_ENV: "staging", SESSION_TOKEN_KEYS: SESSION_KEYS, SYLO: recordingNamespace(jurisdictions) }),
    );
    expect(await present.text()).toBe("ok");
    expect(jurisdictions).toEqual(["eu"]);
  });

  // The code keeps its name: it says the deployment's own jurisdiction is missing, which in production is the United States'.
  it("proves production's own jurisdiction in its health check, the United States' and never the EU's", async () => {
    const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ...production } = edgeEnv({ SYLO_ENV: "production", SESSION_TOKEN_KEYS: SESSION_KEYS });
    const missing = await worker.fetch(new Request("https://edge.test/health"), production);
    expect(missing.status).toBe(503);
    expect(await missing.text()).toBe("eu_jurisdiction_unavailable\n");
    const jurisdictions: string[] = [];
    const present = await worker.fetch(new Request("https://edge.test/health"), { ...production, SYLO: recordingNamespace(jurisdictions) });
    expect(await present.text()).toBe("ok");
    expect(jurisdictions).toEqual(["us"]);
  });

  it("marks each wrangler environment, production as production", () => {
    expectTypeOf<Cloudflare.ProductionEnv["SYLO_ENV"]>().toEqualTypeOf<"production">();
    expectTypeOf<Cloudflare.StagingEnv["SYLO_ENV"]>().toEqualTypeOf<"staging">();
    expect(env.SYLO_ENV).toBe("local");
  });
});

describe("connecting to your Sylo", () => {
  it("takes only a WebSocket upgrade", async () => {
    const plain = await worker.fetch(connectRequest(offering(BOB), { upgrade: false }), edgeEnv());
    expect(plain.status).toBe(426);
    expect(plain.headers.get("upgrade")).toBe("websocket");
    expect(await plain.text()).toBe("This route takes only a WebSocket upgrade\n");
    const posted = await worker.fetch(connectRequest(offering(BOB), { method: "POST" }), edgeEnv());
    expect(posted.status).toBe(405);
    expect(posted.headers.get("allow")).toBe("GET");
  });

  it("needs the sylo subprotocol offered", async () => {
    for (const protocols of [undefined, `sylo.bearer.${BOB}`]) {
      const response = await worker.fetch(connectRequest(protocols), edgeEnv());
      expect(response.status).toBe(400);
    }
  });

  it("answers 401 without a good token", async () => {
    const refused = ["sylo", offering("not-a-token"), offering(`${BOB}0`), offering(BOB.slice(0, -1)), `${offering(BOB)}, sylo.bearer.${ALICE_PHONE}`];
    for (const protocols of refused) {
      const response = await worker.fetch(connectRequest(protocols), edgeEnv());
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("Unauthorized\n");
    }
  });

  it("answers 401 when the secret is missing or malformed", async () => {
    const missing = await exports.default.fetch(connectRequest(offering(BOB)));
    expect(missing.status).toBe(401);
    for (const secret of ["", "{", JSON.stringify({ [BOB]: "bob", short: "carol" }), JSON.stringify([BOB])]) {
      const response = await worker.fetch(connectRequest(offering(BOB)), edgeEnv({ DEV_TOKENS: secret }));
      expect(response.status).toBe(401);
    }
  });

  it("reaches a different Sylo for each person", async () => {
    const sockets = [await open(ALICE_PHONE), await open(BOB)];
    const alice = syloId(env, "alice");
    const bob = syloId(env, "bob");
    expect(alice.equals(bob)).toBe(false);
    expect(await created("alice")).toBe(true);
    expect(await created("bob")).toBe(true);
    for (const [userId, id] of [
      ["alice", alice],
      ["bob", bob],
    ] as const) {
      const identity = await runInDurableObject(syloStub(env, userId), (instance, state) => ({
        userId: instance.userId,
        stored: state.storage.kv.get("userId"),
        id: state.id.toString(),
      }));
      expect(identity).toEqual({ userId, stored: userId, id: id.toString() });
    }
    for (const socket of sockets) {
      socket.close(1000);
    }
  });

  it("reaches the same Sylo from each of a person's tokens", async () => {
    const sockets = [await open(ALICE_PHONE), await open(ALICE_LAPTOP)];
    const connections = await runInDurableObject(syloStub(env, "alice"), (_instance, state) => state.getWebSockets().length);
    expect(connections).toBeGreaterThanOrEqual(2);
    for (const socket of sockets) {
      socket.close(1000);
    }
  });

  /** The jurisdictions a deployment's namespace, ids and stubs ask for, one entry per ask. */
  function askedBy(deployment: string | undefined, usSylos?: string): string[] {
    const jurisdictions: string[] = [];
    const listed = usSylos === undefined ? {} : { US_SYLOS: usSylos };
    const namespaceEnv =
      deployment === undefined
        ? { SYLO: recordingNamespace(jurisdictions), ...listed }
        : { SYLO: recordingNamespace(jurisdictions), SYLO_ENV: deployment, ...listed };
    syloNamespace(namespaceEnv, "someone.main");
    syloId(namespaceEnv, "someone.main");
    syloStub(namespaceEnv, "someone.main");
    return jurisdictions;
  }

  it("creates every Sylo in the EU jurisdiction on staging and under an unknown name, as it always has", () => {
    for (const deployment of ["staging", "development", "Production", "production ", "us", "", undefined]) {
      expect(askedBy(deployment), String(deployment)).toEqual(["eu", "eu", "eu"]);
    }
    expect(syloJurisdiction("staging")).toBe("eu");
    expect(syloJurisdiction(undefined)).toBe("eu");
  });

  it("creates every Sylo of production in the United States' jurisdiction, and never in the EU's", () => {
    expect(askedBy("production")).toEqual(["us", "us", "us"]);
    expect(syloJurisdiction("production")).toBe("us");
  });

  it("creates a staging Sylo in the United States' jurisdiction only for an account US_SYLOS names, and never moves one of another deployment", () => {
    expect(askedBy("staging", "other, someone")).toEqual(["us", "us", "us"]);
    expect(askedBy("staging", "other")).toEqual(["eu", "eu", "eu"]);
    expect(askedBy("staging", "")).toEqual(["eu", "eu", "eu"]);
    expect(askedBy("production", "someone")).toEqual(["us", "us", "us"]);
    expect(askedBy(undefined, "someone")).toEqual(["eu", "eu", "eu"]);
    expect(askedBy("local", "someone")).toEqual([]);
    expect(syloJurisdictionFor("staging", "someone.main", "someone")).toBe("us");
    expect(syloJurisdictionFor("staging", "someone", "someone")).toBe("us");
    expect(syloJurisdictionFor("staging", "someone2.main", "someone")).toBe("eu");
    expect(syloJurisdictionFor("home", "someone.main", "someone")).toBeUndefined();
  });

  it("asks for no jurisdiction in local dev, the tests and a home, where workerd has none", () => {
    for (const deployment of ["local", "home"] as const) {
      expect(askedBy(deployment), deployment).toEqual([]);
      expect(syloJurisdiction(deployment)).toBeUndefined();
    }
  });

  it("takes dev tokens on local dev, where there may be no backend to sign in at", async () => {
    const jurisdictions: string[] = [];
    const socket = await open(BOB, edgeEnv({ SYLO_ENV: "local", SYLO: recordingNamespace(jurisdictions) }));
    expect(jurisdictions).toEqual([]);
    socket.close(1000);
  });

  it("refuses dev tokens on staging and in production, which sign in at the backend, and anywhere it can't tell where it runs", async () => {
    const carol = "carol-test-token-000000000000000000";
    const tokens = JSON.stringify({ [carol]: "carol" });
    for (const deployment of ["staging", "production", "preview", "development", "Production"]) {
      const response = await worker.fetch(connectRequest(offering(carol)), edgeEnv({ SYLO_ENV: deployment, DEV_TOKENS: tokens, SYLO: recordingNamespace([]) }));
      expect(response.status).toBe(401);
    }
    expect(await created("carol")).toBe(false);
  });
});

describe("the debug traces route", () => {
  const readToken = "debug-read-token-0123456789";

  async function read(name: string, namespace: DurableObjectNamespace<Sylo>): Promise<Response> {
    const hash = encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(readToken))));
    const request = new Request(`https://edge.example.com/debug/traces/${name}`, { headers: { authorization: `Bearer ${readToken}` } });
    return worker.fetch(request, edgeEnv({ SYLO_ENV: "staging", DEBUG_READ_HASH: hash, SYLO: namespace }));
  }

  it("answers 404 for a name that is not an account id, and builds no object for it", async () => {
    const asked: string[] = [];
    const watching = {
      ...recordingNamespace([]),
      idFromName: (name: string) => {
        asked.push(name);
        return env.SYLO.idFromName(name);
      },
    } as DurableObjectNamespace<Sylo>;
    expect((await read("dev-bench", watching)).status).toBe(404);
    expect(asked).toEqual([]);
    expect(await created("dev-bench")).toBe(false);
  });
});
