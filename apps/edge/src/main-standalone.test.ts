// The edge of a standalone server (`SYLO_ENV=standalone`): what its health check asks of the server's configuration, and the session tokens it takes,
// which are its own backend's and no other deployment's.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import { PRODUCTION_GLITCHTIP_HOST } from "./errors.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { WARNINGS_HEADER } from "./services/choose.ts";
import { checkSessionToken } from "./session.ts";
import { type TestServer, testServer } from "./test-server.ts";
import { accountOf, type ClaimsOverride, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

/** What a standalone server's configuration does not bind: Cloudflare's own resources, and the tests' Max list, which names a dev user. */
const NOT_BOUND = [
  "KEYRELEASE",
  "IMAGES",
  "AI",
  "COUNTS",
  "NEWS_POOL",
  "PHONE_CALL",
  "CHAT",
  "BOX_BACKUPS",
  "PLACE_LIMIT",
  "HOME_LIMIT",
  "DEV_TOKENS",
  "ADMIN_ACCOUNTS",
];

let key: SessionKey;
let server: TestServer;
let another: TestServer;

beforeAll(async () => {
  key = await sessionKey("session-1");
  server = testServer();
  another = testServer();
});

/** A standalone server's edge: the backend's session keys, its address, the edge's service key and the server's identity, and nothing of Cloudflare's. */
function standalone(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  const kept = Object.entries(env as unknown as Record<string, unknown>).filter(([name]) => !NOT_BOUND.includes(name));
  return {
    ...(Object.fromEntries(kept) as unknown as EdgeEnv),
    SYLO_ENV: "standalone",
    SESSION_TOKEN_KEYS: keysSecret(key),
    ...server.variables,
    ...overrides,
  };
}

async function health(bindings: EdgeEnv): Promise<[number, string]> {
  const response = await worker.fetch(new Request("https://edge.example.com/health"), bindings);
  return [response.status, await response.text()];
}

function connect(token: string, bindings: EdgeEnv): Promise<Response> {
  const request = new Request("https://edge.example.com/connect", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `sylo, sylo.bearer.${token}` },
  });
  return worker.fetch(request, bindings);
}

describe("a standalone server's health check", () => {
  it("passes with its backend's session keys, its backend and the edge's service key, and none of Cloudflare's bindings", async () => {
    const bindings = standalone();
    for (const name of NOT_BOUND) {
      expect(bindings, name).not.toHaveProperty(name);
    }
    expect(await health(bindings)).toEqual([200, "ok"]);
  });

  it("fails without the backend's session keys, as production's does", async () => {
    const { SESSION_TOKEN_KEYS: _keys, ...unkeyed } = standalone();
    expect(await health(unkeyed)).toEqual([503, "session_keys_invalid\n"]);
  });

  it("fails without an https backend or the edge's service key, as production's does", async () => {
    const { BACKEND_URL: _url, ...noBackend } = standalone();
    const { EDGE_SERVICE_KEY: _key, ...noKey } = standalone();
    for (const unfit of [noBackend, noKey, standalone({ BACKEND_URL: "http://backend.example.com" }), standalone({ EDGE_SERVICE_KEY: "no-key" })]) {
      expect(await health(unfit)).toEqual([503, "backend_unconfigured\n"]);
    }
  });
});

describe("what a standalone server's health check asks of its identity", () => {
  it("fails without an identity key it can read, as no app could set the server up or reach it", async () => {
    const unset = null as unknown as string;
    for (const change of [
      { SERVER_KEY: undefined },
      { SERVER_KEY: unset },
      { SERVER_KEY: "x".repeat(43) },
      { SERVER_KEY: `${server.variables.SERVER_KEY}A` },
      { SERVER_KEY_ID: undefined },
      { SERVER_KEY_ID: unset },
      { SERVER_KEY_ID: server.variables.SERVER_KEY_ID.slice(2) },
    ]) {
      expect(await health(standalone(change as Partial<EdgeEnv>)), JSON.stringify(change)).toEqual([503, "server_key_invalid\n"]);
    }
  });

  it("fails on a key whose id isn't the one its configuration names, the one its backend's core is made for", async () => {
    expect(await health(standalone({ SERVER_KEY_ID: another.variables.SERVER_KEY_ID }))).toEqual([503, "server_key_mismatch\n"]);
    expect(await health(standalone({ SERVER_KEY: another.variables.SERVER_KEY }))).toEqual([503, "server_key_mismatch\n"]);
  });

  it("fails when what its proofs state is missing or out of the form the core takes, so it would make no proof", async () => {
    const unset = null as unknown as string;
    for (const change of [
      { SERVER_ORIGIN: undefined },
      { SERVER_ORIGIN: unset },
      { SERVER_ORIGIN: "http://server.example.com" },
      { SERVER_ORIGIN: "https://Server.example.com" },
      { SERVER_ORIGIN: "https://server.example.com/" },
      { SERVER_ORIGIN: "https://server.example.com:443" },
      { SERVER_ORIGIN: "https://[2001:db8:0:0:0:0:0:1]" },
      { SIGN_IN_CODE: undefined },
      { SIGN_IN_CODE: "sms" },
      { SYLO_RELEASE: undefined },
      { SYLO_RELEASE: "" },
      { SYLO_RELEASE: "x".repeat(65) },
    ]) {
      expect(await health(standalone(change as Partial<EdgeEnv>)), JSON.stringify(change)).toEqual([503, "server_proof_unconfigured\n"]);
    }
    expect(await health(standalone({ SERVER_ORIGIN: "https://[2001:db8::1]:8443", SIGN_IN_CODE: "email" }))).toEqual([200, "ok"]);
  });

  it("names its environment first: an environment it can't sign under is said before anything of its key", async () => {
    const { SERVER_KEY: _key, ...keyless } = standalone({ STANDALONE_ENVIRONMENT: "local" });
    expect(await health(keyless as EdgeEnv)).toEqual([503, "standalone_environment_invalid\n"]);
  });

  it("asks nothing of an identity on Sylo's own deployments, whatever is set there", async () => {
    const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ADMIN_ACCOUNTS: _admins, ...local } = env as unknown as EdgeEnv;
    for (const change of [{}, { SERVER_KEY: "x" }, { ...server.variables, SERVER_KEY_ID: another.variables.SERVER_KEY_ID }]) {
      const response = await worker.fetch(new Request("https://edge.example.com/health"), { ...local, ...change } as EdgeEnv);
      expect([response.status, await response.text()], JSON.stringify(Object.keys(change))).toEqual([200, "ok"]);
    }
  });
});

describe("what a standalone server's health check asks of its own configuration", () => {
  it("takes the environment it signs under unset, empty, null as workerd binds it, production or staging, and refuses any other", async () => {
    for (const fit of ["", null, "production", "staging"]) {
      expect(await health(standalone({ STANDALONE_ENVIRONMENT: fit as string })), String(fit)).toEqual([200, "ok"]);
    }
    for (const unfit of ["local", "preview", "Production", "home"]) {
      expect(await health(standalone({ STANDALONE_ENVIRONMENT: unfit })), unfit).toEqual([503, "standalone_environment_invalid\n"]);
    }
  });

  it("passes with no warning for a day ceiling unset, empty, null, a positive number of dollars or off", async () => {
    for (const fit of ["", null, "5", "0.5", "off"]) {
      const response = await worker.fetch(new Request("https://edge.example.com/health"), standalone({ SPEND_DAY_USD: fit as string }));
      expect([response.status, await response.text(), response.headers.get(WARNINGS_HEADER)], String(fit)).toEqual([200, "ok", null]);
    }
  });

  it("passes with a warning, and its answer still ok, for a day ceiling it cannot read, which it takes as the default", async () => {
    for (const unreadable of ["0", "-5", "20$", "OFF", "none", "1e3"]) {
      const response = await worker.fetch(new Request("https://edge.example.com/health"), standalone({ SPEND_DAY_USD: unreadable }));
      expect([response.status, await response.text(), response.headers.get(WARNINGS_HEADER)], unreadable).toEqual([200, "ok", "spend_day_unreadable"]);
    }
  });

  it("fails on an environment it cannot sign under before it warns of anything", async () => {
    const response = await worker.fetch(new Request("https://edge.example.com/health"), standalone({ STANDALONE_ENVIRONMENT: "local", SPEND_DAY_USD: "x" }));
    expect([response.status, await response.text(), response.headers.get(WARNINGS_HEADER)]).toEqual([503, "standalone_environment_invalid\n", null]);
  });

  it("reads neither variable on another deployment, and warns of nothing there", async () => {
    const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ADMIN_ACCOUNTS: _admins, ...local } = env as unknown as EdgeEnv;
    const response = await worker.fetch(new Request("https://edge.example.com/health"), {
      ...local,
      STANDALONE_ENVIRONMENT: "preview",
      SPEND_DAY_USD: "twenty",
    });
    expect([response.status, await response.text(), response.headers.get(WARNINGS_HEADER)]).toEqual([200, "ok", null]);
  });

  it("refuses the key-release Worker's binding: there is no key set to check its receipts against", async () => {
    const { KEYRELEASE } = env as unknown as EdgeEnv;
    if (KEYRELEASE === undefined) {
      throw new Error("the tests bind the key-release Worker");
    }
    expect(await health(standalone({ KEYRELEASE }))).toEqual([503, "key_set_missing\n"]);
  });

  it("refuses the backend's keys, address or the edge's key bound as null, as workerd binds a variable given no value", async () => {
    const unset = null as unknown as string;
    expect(await health(standalone({ SESSION_TOKEN_KEYS: unset }))).toEqual([503, "session_keys_invalid\n"]);
    expect(await health(standalone({ BACKEND_URL: unset }))).toEqual([503, "backend_unconfigured\n"]);
    expect(await health(standalone({ EDGE_SERVICE_KEY: unset }))).toEqual([503, "backend_unconfigured\n"]);
  });

  it("needs no model key, no key for the quick replies' filters, no tracker and no backend binding, and refuses none of ours set", async () => {
    const { OPENROUTER_API_KEY: _model, HOME_TOKEN_KEY: _taps, GLITCHTIP_DSN: _dsn, ...bare } = standalone();
    expect(await health(bare)).toEqual([200, "ok"]);
    expect(await health(standalone({ GLITCHTIP_DSN: `https://key@${PRODUCTION_GLITCHTIP_HOST}/7` }))).toEqual([200, "ok"]);
    expect(await health(standalone({ BACKEND: { fetch: async () => new Response() } as unknown as Fetcher }))).toEqual([200, "ok"]);
  });
});

describe("the session tokens a standalone server takes", () => {
  it("are its own backend's, which stamps them standalone: production's, staging's and a local one are refused", async () => {
    const own = await mintToken(key, { acct: accountOf(41), env: "standalone", dev: undefined });
    expect(await checkSessionToken(own, keysSecret(key), "standalone", Date.now())).toMatchObject({ ok: true, name: `${accountOf(41)}.main` });
    for (const other of ["production", "staging", "local"]) {
      const token = await mintToken(key, { acct: accountOf(41), env: other, dev: undefined });
      expect(await checkSessionToken(token, keysSecret(key), "standalone", Date.now()), other).toEqual({ ok: false, refusal: "invalid" });
    }
  });

  it("are refused by every other deployment's edge, whichever keys it holds", async () => {
    const own = await mintToken(key, { acct: accountOf(42), env: "standalone", dev: undefined });
    for (const deployment of ["production", "staging", "local"]) {
      expect(await checkSessionToken(own, keysSecret(key), deployment, Date.now()), deployment).toEqual({ ok: false, refusal: "invalid" });
    }
  });

  it("open a connection to the account's Sylo, and a production token opens none", async () => {
    const refused = await connect(await mintToken(key, { acct: accountOf(43), env: "production", dev: undefined }), standalone());
    expect(refused.status).toBe(401);
    const opened = await connect(await mintToken(key, { acct: accountOf(43), env: "standalone", dev: undefined }), standalone());
    expect(opened.status).toBe(101);
    opened.webSocket?.accept();
    opened.webSocket?.close(1000);
  });
});

describe("a standalone server's start, before which its edge takes no token", () => {
  const started = () => Number(server.variables.SERVER_STARTED);
  /** A token of the server's own backend issued `before` ms before the server's start (0 at it, below 0 after it), good for 15 minutes from now. */
  const issued = (account: number, before: number, claims: ClaimsOverride = {}) =>
    mintToken(key, { acct: accountOf(account), env: "standalone", dev: undefined, iat: started() - before, exp: Date.now() + 15 * 60_000, ...claims });
  const grant = encodeBase64url(new Uint8Array(32).fill(9));

  it("opens no connection with a token issued before the server started, a browser's included, refusing it as an invalid one", async () => {
    for (const claims of [{}, { grant }]) {
      const refused = await connect(await issued(44, 1, claims), standalone());
      expect([refused.status, await refused.text()], JSON.stringify(claims)).toEqual([401, "Unauthorized\n"]);
    }
  });

  it("opens one with a token issued at the start or since, which is what every renewal after it gives", async () => {
    for (const before of [0, -1_000]) {
      const opened = await connect(await issued(44, before), standalone());
      expect(opened.status, String(before)).toBe(101);
      opened.webSocket?.accept();
      opened.webSocket?.close(1000);
    }
  });

  it("wipes nothing on a purge token issued before the start, and wipes on one issued since", async () => {
    const account = accountOf(46);
    // A start a second ago, so a purge token from before it is still in its minute.
    const at = Date.now() - 1_000;
    const purge = async (before: number) => {
      const iat = at - before;
      const token = await mintToken(key, { acct: account, aud: "purge", env: "standalone", dev: undefined, iat, exp: iat + 60_000 });
      const request = new Request(`https://edge.example.com/v1/purge/${account}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      const answer = await worker.fetch(request, standalone({ SERVER_STARTED: String(at) }));
      return [answer.status, await answer.json()];
    };
    expect(await purge(1)).toEqual([401, { error: "unauthenticated" }]);
    expect(await purge(0)).toEqual([200, {}]);
  });

  it("fails its health check without a start it can read, as every token would then be refused", async () => {
    const unset = null as unknown as string;
    for (const unfit of [undefined, unset, "", "soon", "-1", "1.5", "1e3", " 1", "9007199254740992"]) {
      expect(await health(standalone({ SERVER_STARTED: unfit as string })), String(unfit)).toEqual([503, "server_start_invalid\n"]);
    }
    for (const fit of ["0", String(Date.now())]) {
      expect(await health(standalone({ SERVER_STARTED: fit })), fit).toEqual([200, "ok"]);
    }
  });

  it("is no rule of Sylo's own deployments: their edges take a session or purge token of any age within its time, whatever start is bound", async () => {
    const plain = (env as unknown as EdgeEnv).SYLO;
    // workerd has no jurisdictions: one asked for serves from the plain namespace.
    const anywhere: typeof plain = {
      newUniqueId: (options) => plain.newUniqueId(options),
      idFromName: (name) => plain.idFromName(name),
      idFromString: (id) => plain.idFromString(id),
      get: (id, options) => plain.get(id, options),
      getByName: (name, options) => plain.getByName(name, options),
      jurisdiction: () => plain,
    };
    for (const deployment of ["staging", "production"]) {
      const old = await mintToken(key, { acct: accountOf(47), env: deployment, dev: undefined, iat: Date.now() - 10 * 60_000, exp: Date.now() + 5 * 60_000 });
      const bindings = { ...standalone(), SYLO_ENV: deployment, SYLO: anywhere, SERVER_STARTED: String(Date.now()) };
      const opened = await connect(old, bindings);
      expect(opened.status, deployment).toBe(101);
      opened.webSocket?.accept();
      opened.webSocket?.close(1000);
      const iat = Date.now() - 30_000;
      const purgeToken = await mintToken(key, { acct: accountOf(48), aud: "purge", env: deployment, dev: undefined, iat, exp: iat + 60_000 });
      const headers = { authorization: `Bearer ${purgeToken}` };
      const purged = await worker.fetch(new Request(`https://edge.example.com/v1/purge/${accountOf(48)}`, { method: "POST", headers }), bindings);
      expect([purged.status, await purged.json()], deployment).toEqual([200, {}]);
    }
    const { DEV_TOKENS: _tokens, KEYRELEASE: _binding, ADMIN_ACCOUNTS: _admins, ...local } = env as unknown as EdgeEnv;
    const response = await worker.fetch(new Request("https://edge.example.com/health"), { ...local, SERVER_STARTED: "soon" });
    expect([response.status, await response.text()]).toEqual([200, "ok"]);
  });
});
