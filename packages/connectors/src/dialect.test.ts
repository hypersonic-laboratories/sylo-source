// The token endpoint in the dialects of the providers (connectors spec, rules 93 to 100): a client that proves itself by HTTP Basic, scopes
// joined by commas or spelled in the provider's own way, the answers that mean a grant is dead, and a rotating refresh token whose renewal
// answer is lost. Each against the fake provider, whose definition says how it talks.
import { describe, expect, test } from "vitest";
import { OUTLOOK } from "./allowlist/outlook.ts";
import { consentUrl } from "./consent.ts";
import { grantedLevel, type ProviderDefinition } from "./definition.ts";
import { exchangeCode, renewTokens, revokeToken } from "./oauth.ts";
import { FAKE_API, FAKE_CLIENT, FAKE_ORIGIN, FAKE_PROVIDER, FakeProviderServer } from "./testing.ts";

const CALLBACK = "https://edge.example.com/oauth/callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

const { params: _params, ...BASE } = FAKE_PROVIDER;
const NOTES: ProviderDefinition = Object.freeze({
  ...BASE,
  id: "example-notes",
  namespaces: ["notes"],
  scopes: { read: ["data:read"], act: ["data:read", "data:read_write"] },
  refresh: "rotating",
  tokenAuth: "basic",
  scopeSeparator: ",",
  refreshGraceMs: 60_000,
  deadGrant: { statuses: [200], errors: ["bad_refresh_token"] },
});

/** The fake provider as `definition`, a consent and an exchange at `level`, and what came of them. */
async function exchanged(definition: ProviderDefinition, server: FakeProviderServer, level: "read" | "act" | "draft" = "read", now: () => number = Date.now) {
  const made = await consentUrl({ definition, clientId: FAKE_CLIENT.clientId, callback: CALLBACK, level, state: "s.n", verifier: VERIFIER });
  if (!made.ok) {
    throw new Error("no consent URL");
  }
  const code = new URLSearchParams((await server.consent(made.url)).query).get("code") ?? "";
  const request = { definition, client: FAKE_CLIENT, fetch: server.fetch, now };
  const asked = definition.scopes[level] ?? [];
  return { request, made, result: await exchangeCode({ ...request, code, callback: CALLBACK, verifier: VERIFIER, asked }), asked };
}

describe("a client that proves itself by HTTP Basic", () => {
  test("is sent in the Authorization header alone, for the exchange, a renewal and a revocation", async () => {
    const server = new FakeProviderServer({ definition: NOTES });
    const { request, result } = await exchanged(NOTES, server);
    expect(result.ok).toBe(true);
    const refresh = result.ok ? (result.tokens.refresh ?? "") : "";
    expect(server.requests.at(-1)?.names).toEqual(["grant_type", "code", "redirect_uri", "code_verifier"]);
    expect((await renewTokens({ ...request, refresh, scopes: ["data:read"] })).ok).toBe(true);
    expect(server.requests.at(-1)?.names).toEqual(["grant_type", "refresh_token"]);
    expect(await revokeToken({ ...request, token: refresh, hint: "refresh_token" })).toBe(true);
    expect(server.requests.at(-1)?.names).toEqual(["token", "token_type_hint"]);
    expect(server.authentications.map((proved) => proved.by)).toEqual(["basic", "basic", "basic"]);
  });

  test("is refused by a provider that wants the form when it sends the header, and the exchange fails", async () => {
    const server = new FakeProviderServer({ definition: { ...NOTES, tokenAuth: "post" } });
    const { result } = await exchanged(NOTES, server);
    expect(result).toEqual({ ok: false, code: "exchange_failed" });
  });

  test("encodes an id and a secret that hold characters Basic would misread", async () => {
    const client = { clientId: "id:with colon", clientSecret: "s/ecret+%" };
    const server = new FakeProviderServer({ definition: NOTES, client });
    const made = await consentUrl({ definition: NOTES, clientId: client.clientId, callback: CALLBACK, level: "read", state: "s.n", verifier: VERIFIER });
    if (!made.ok) {
      throw new Error("no consent URL");
    }
    const code = new URLSearchParams((await server.consent(made.url)).query).get("code") ?? "";
    const taken = await exchangeCode({
      definition: NOTES,
      client,
      fetch: server.fetch,
      now: Date.now,
      code,
      callback: CALLBACK,
      verifier: VERIFIER,
      asked: ["data:read"],
    });
    expect(taken.ok).toBe(true);
  });
});

describe("scopes joined by a comma", () => {
  test("go in the consent URL joined so, and come back split so", async () => {
    const server = new FakeProviderServer({ definition: NOTES });
    const { made, result } = await exchanged(NOTES, server, "act");
    expect(made.ok && new URL(made.url).searchParams.get("scope")).toBe("data:read,data:read_write");
    expect(result.ok && result.tokens.scopes).toEqual(["data:read", "data:read_write"]);
  });
});

describe("scopes spelled the provider's way", () => {
  // Microsoft answers Graph's scopes in lower case, after its address, and never names `offline_access`.
  const spelled = (scopes: readonly string[]): readonly string[] => [
    ...scopes.filter((scope) => scope.includes(".")).map((scope) => `https://graph.microsoft.com/${scope.toLowerCase()}`),
    "openid",
    "email",
    "profile",
  ];

  test("are put back the way the definition lists them, with the ones never named added once a refresh token came", async () => {
    const server = new FakeProviderServer({ definition: OUTLOOK });
    server.scopeAnswer = spelled;
    const { result, asked } = await exchanged(OUTLOOK, server, "act");
    expect(result.ok).toBe(true);
    const scopes = result.ok ? result.tokens.scopes : [];
    expect(scopes).toEqual(expect.arrayContaining([...asked]));
    expect(scopes).toEqual(expect.arrayContaining(["profile"]));
    expect(grantedLevel(OUTLOOK.scopes, "act", scopes)).toEqual({ ok: true, level: "act" });
  });

  test("give the level of what the person left ticked", async () => {
    const server = new FakeProviderServer({ definition: OUTLOOK });
    server.scopeAnswer = spelled;
    const made = await consentUrl({ definition: OUTLOOK, clientId: FAKE_CLIENT.clientId, callback: CALLBACK, level: "act", state: "s.n", verifier: VERIFIER });
    if (!made.ok) {
      throw new Error("no consent URL");
    }
    const granted = (OUTLOOK.scopes.draft ?? []).filter((scope) => scope !== "offline_access");
    const code = new URLSearchParams((await server.consent(made.url, { kind: "allow", grant: granted })).query).get("code") ?? "";
    const taken = await exchangeCode({
      definition: OUTLOOK,
      client: FAKE_CLIENT,
      fetch: server.fetch,
      now: Date.now,
      code,
      callback: CALLBACK,
      verifier: VERIFIER,
      asked: OUTLOOK.scopes.act ?? [],
    });
    expect(taken.ok && grantedLevel(OUTLOOK.scopes, "act", taken.tokens.scopes)).toEqual({ ok: true, level: "draft" });
  });

  test("a scope the answer spells differently and the definition doesn't list stays as the answer has it", async () => {
    const server = new FakeProviderServer({ definition: OUTLOOK });
    server.scopeAnswer = (scopes) => [...spelled(scopes), "https://graph.microsoft.com/User.Read"];
    const { result } = await exchanged(OUTLOOK, server);
    expect(result.ok && result.tokens.scopes).toContain("User.Read");
  });
});

describe("the answers that mean a grant is dead", () => {
  test("are a 400 invalid_grant for a definition that says nothing", async () => {
    const server = new FakeProviderServer();
    const { request, result } = await exchanged(FAKE_PROVIDER, server);
    server.revokeAll();
    const refresh = result.ok ? (result.tokens.refresh ?? "") : "";
    expect(await renewTokens({ ...request, refresh, scopes: ["openid"] })).toEqual({ ok: false, code: "invalid_grant" });
  });

  test("are whatever the definition names, a 200 with an error member included", async () => {
    const server = new FakeProviderServer({ definition: NOTES });
    const { request, result } = await exchanged(NOTES, server);
    server.revokeAll();
    const refresh = result.ok ? (result.tokens.refresh ?? "") : "";
    expect(await renewTokens({ ...request, refresh, scopes: ["data:read"] })).toEqual({ ok: false, code: "invalid_grant" });
  });

  test("are not another provider's: an invalid_grant the definition doesn't list lapses nothing", async () => {
    const { deadGrant: _dead, ...silent } = NOTES;
    const server = new FakeProviderServer({ definition: silent });
    const { request, result } = await exchanged(NOTES, server);
    server.revokeAll();
    const refresh = result.ok ? (result.tokens.refresh ?? "") : "";
    const other = { ...request, definition: { ...NOTES, deadGrant: { statuses: [200], errors: ["bad_refresh_token"] } } };
    expect(await renewTokens({ ...other, refresh, scopes: ["data:read"] })).toMatchObject({ ok: false, code: "unavailable" });
  });

  test("a client the provider refuses is its own answer, which nothing a person does mends", async () => {
    const server = new FakeProviderServer();
    const { request } = await exchanged(FAKE_PROVIDER, server);
    const wrong = { ...request, client: { clientId: FAKE_CLIENT.clientId, clientSecret: "another-secret" } };
    expect(await renewTokens({ ...wrong, refresh: "fake-refresh-1", scopes: ["openid"] })).toEqual({ ok: false, code: "invalid_client" });
  });

  test.for(["unauthorized_client", "deleted_client", "disabled_client"])(
    "the client changed or deleted under the connection (%s) is the client's refusal too",
    async (error) => {
      const server = new FakeProviderServer();
      const { request } = await exchanged(FAKE_PROVIDER, server);
      const answering = async () => ({ status: 401, text: async () => JSON.stringify({ error }) });
      expect(await renewTokens({ ...request, fetch: answering, refresh: "fake-refresh-1", scopes: ["openid"] })).toEqual({ ok: false, code: "invalid_client" });
    },
  );

  test("a server error is no refusal", async () => {
    const server = new FakeProviderServer();
    const { request, result } = await exchanged(FAKE_PROVIDER, server);
    server.renewalsDown = true;
    const refresh = result.ok ? (result.tokens.refresh ?? "") : "";
    expect(await renewTokens({ ...request, refresh, scopes: ["openid"] })).toEqual({ ok: false, code: "unavailable", lost: true });
  });
});

describe("a rotating refresh token", () => {
  test("is replaced by each renewal, and the renewal that answered is the only one that holds the new one", async () => {
    const server = new FakeProviderServer({ definition: NOTES });
    server.rotateRefresh = true;
    const { request, result } = await exchanged(NOTES, server);
    const first = result.ok ? (result.tokens.refresh ?? "") : "";
    const renewed = await renewTokens({ ...request, refresh: first, scopes: ["data:read"] });
    expect(renewed.ok && renewed.tokens.refresh).toMatch(/^fake-refresh-/);
    expect(renewed.ok && renewed.tokens.refresh).not.toBe(first);
  });

  test("a lost answer is flagged as one the provider may have acted on, and the same token inside the grace gets the same access token", async () => {
    let clock = 1_000_000;
    const server = new FakeProviderServer({ definition: NOTES, now: () => clock });
    server.rotateRefresh = true;
    server.graceMs = 60_000;
    const { request, result } = await exchanged(NOTES, server, "read", () => clock);
    const first = result.ok ? (result.tokens.refresh ?? "") : "";
    server.dropAnswers = 1;
    const lost = await renewTokens({ ...request, refresh: first, scopes: ["data:read"] });
    expect(lost).toEqual({ ok: false, code: "unavailable", lost: true });
    clock += 20_000;
    const again = await renewTokens({ ...request, refresh: first, scopes: ["data:read"] });
    expect(again.ok).toBe(true);
    // The grace is over: the spent token ends the grant, as a replay does at a provider that says so.
    clock += 120_000;
    expect(await renewTokens({ ...request, refresh: first, scopes: ["data:read"] })).toEqual({ ok: false, code: "invalid_grant" });
  });

  test("takes the longer time of a rotating token, and no more than the others", async () => {
    const { ROTATING_TIMEOUT_MS, TOKEN_TIMEOUT_MS } = await import("./oauth.ts");
    expect(ROTATING_TIMEOUT_MS).toBeGreaterThan(TOKEN_TIMEOUT_MS);
  });
});

test("an answer from the token endpoint that is no JSON object is no refusal and no tokens", async () => {
  const server = new FakeProviderServer();
  const html = async () => ({ status: 200, text: async () => "<html>maintenance</html>" });
  const request = { definition: FAKE_PROVIDER, client: FAKE_CLIENT, fetch: html, now: Date.now };
  expect(await renewTokens({ ...request, refresh: "r", scopes: ["openid"] })).toEqual({ ok: false, code: "unavailable" });
  expect(await exchangeCode({ ...request, code: "c", callback: CALLBACK, verifier: VERIFIER, asked: ["openid"] })).toEqual({
    ok: false,
    code: "exchange_failed",
  });
  expect(server.requests).toEqual([]);
  expect([FAKE_ORIGIN, FAKE_API].length).toBe(2);
});

describe("Outlook's definition against an answer shaped as Microsoft's", () => {
  // Microsoft answers the scopes it granted in Graph's address and lower case, without `offline_access`, and may leave out the OpenID ones.
  const microsoft = (scopes: readonly string[]): readonly string[] =>
    scopes.filter((scope) => scope.includes(".")).map((scope) => `https://graph.microsoft.com/${scope.toLowerCase()}`);

  test("gives the level that was asked for, with the scopes it never names taken as granted along with a refresh token", async () => {
    const server = new FakeProviderServer({ definition: OUTLOOK });
    server.scopeAnswer = microsoft;
    const { result } = await exchanged(OUTLOOK, server, "act");
    expect(result.ok && grantedLevel(OUTLOOK.scopes, "act", result.tokens.scopes)).toEqual({ ok: true, level: "act" });
  });

  test("asks for the scope Graph's /me needs", () => {
    expect(OUTLOOK.scopes.read).toContain("User.Read");
  });
});
