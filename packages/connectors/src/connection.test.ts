// A connection's calls and the token endpoint, against the fake provider: the token goes only to the API's origins, renews before it expires and
// once after a 401, a refused refresh token lapses the connection, and no token ever shows in a failure.
import { describe, expect, test } from "vitest";
import { type AccessTokens, CallFailure, type ConnectionHost, ProviderConnection, type Renewed } from "./connection.ts";
import { consentUrl } from "./consent.ts";
import { exchangeCode, renewTokens, revokeToken } from "./oauth.ts";
import { FAKE_API, FAKE_CLIENT, FAKE_PROVIDER, FakeProviderServer } from "./testing.ts";

const CALLBACK = "https://edge.example.com/oauth/callback";
const RUN = new AbortController().signal;
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

/** A connection of the fake provider's, connected through a consent and an exchange, with the host's renewals counted. */
async function connected(server: FakeProviderServer, now: () => number = Date.now) {
  const made = await consentUrl({
    definition: FAKE_PROVIDER,
    clientId: FAKE_CLIENT.clientId,
    callback: CALLBACK,
    level: "read",
    state: "s.n",
    verifier: VERIFIER,
  });
  if (!made.ok) {
    throw new Error("no consent URL");
  }
  const code = new URLSearchParams((await server.consent(made.url)).query).get("code") ?? "";
  const request = { definition: FAKE_PROVIDER, client: FAKE_CLIENT, fetch: server.fetch, now };
  const exchanged = await exchangeCode({ ...request, code, callback: CALLBACK, verifier: VERIFIER, asked: FAKE_PROVIDER.scopes.read });
  if (!exchanged.ok) {
    throw new Error("the exchange failed");
  }
  let tokens: AccessTokens = { generation: 1, access: exchanged.tokens.access, accessExpires: exchanged.tokens.accessExpires };
  const refresh = exchanged.tokens.refresh ?? "";
  const renewals: number[] = [];
  const host: ConnectionHost = {
    fetch: server.fetch,
    now,
    renew: async (from): Promise<Renewed> => {
      renewals.push(from);
      const renewed = await renewTokens({ ...request, refresh, scopes: exchanged.tokens.scopes });
      if (!renewed.ok) {
        return { ok: false, code: renewed.code === "invalid_grant" ? "not_connected" : "unavailable" };
      }
      tokens = { generation: from + 1, access: renewed.tokens.access, accessExpires: renewed.tokens.accessExpires };
      return { ok: true, tokens };
    },
  };
  const view = { id: "c1", provider: FAKE_PROVIDER.id, label: "ana@example.com", level: "read" as const };
  return { connection: new ProviderConnection(view, FAKE_PROVIDER, tokens, host), renewals, exchanged, refresh };
}

describe("the code exchange", () => {
  test("proves the verifier and gives the tokens, the scopes and the account's answer", async () => {
    const server = new FakeProviderServer();
    const { exchanged } = await connected(server);
    expect(exchanged.tokens.scopes).toEqual(["openid", "mail.read"]);
    expect(exchanged.tokens.refresh).toMatch(/^fake-refresh-/);
    expect(await FAKE_PROVIDER.account(exchanged.answer, async () => ({ status: 500, text: "" }))).toEqual({ subject: "subject-1", label: "ana@example.com" });
    expect(server.requests.at(-1)).toEqual({
      url: FAKE_PROVIDER.token,
      method: "POST",
      names: ["grant_type", "code", "redirect_uri", "client_id", "code_verifier", "client_secret"],
      grant: "authorization_code",
    });
  });

  test("fails exchange_failed for a code used twice, a wrong verifier, or no answer", async () => {
    const server = new FakeProviderServer();
    const made = await consentUrl({
      definition: FAKE_PROVIDER,
      clientId: FAKE_CLIENT.clientId,
      callback: CALLBACK,
      level: "read",
      state: "s.n",
      verifier: VERIFIER,
    });
    const code = new URLSearchParams((await server.consent(made.ok ? made.url : "")).query).get("code") ?? "";
    const request = { definition: FAKE_PROVIDER, client: FAKE_CLIENT, fetch: server.fetch, now: Date.now, code, callback: CALLBACK, asked: ["openid"] };
    expect(await exchangeCode({ ...request, verifier: "another-verifier-of-forty-three-characters-x" })).toEqual({ ok: false, code: "exchange_failed" });
    expect(await exchangeCode({ ...request, verifier: VERIFIER })).toEqual({ ok: false, code: "exchange_failed" });
    const down = async (): Promise<never> => {
      throw new TypeError("network");
    };
    expect(await exchangeCode({ ...request, fetch: down, verifier: VERIFIER })).toEqual({ ok: false, code: "exchange_failed" });
  });

  test("takes an hour when the answer gives no expiry, and the scopes asked when it names none", async () => {
    const fetch = async () => ({ status: 200, text: async () => JSON.stringify({ access_token: "only-access" }) });
    const exchanged = await exchangeCode({
      definition: FAKE_PROVIDER,
      client: FAKE_CLIENT,
      fetch,
      now: () => 1000,
      code: "c",
      callback: CALLBACK,
      verifier: VERIFIER,
      asked: ["openid", "mail.read"],
    });
    expect(exchanged).toMatchObject({ ok: true, tokens: { access: "only-access", accessExpires: 1000 + 3_600_000, scopes: ["openid", "mail.read"] } });
  });
});

describe("a connection's calls", () => {
  test("carry the token to the API, and give the provider's answer back", async () => {
    const server = new FakeProviderServer();
    const { connection, renewals } = await connected(server);
    const answer = await connection.call({ method: "GET", url: `${FAKE_API}/v1/messages?q=lunch` }, RUN);
    expect(answer).toMatchObject({ status: 200, headers: { "content-type": "application/json" }, truncated: false });
    expect(JSON.parse(answer.text)).toMatchObject({ subject: "subject-1", path: "/v1/messages" });
    expect(renewals).toEqual([]);
  });

  test("never leave for another origin, or with a handler's own Authorization", async () => {
    const server = new FakeProviderServer();
    const { connection } = await connected(server);
    const before = server.requests.length;
    for (const request of [
      { method: "GET", url: "https://evil.example.com/v1/messages" },
      { method: "GET", url: `${FAKE_API}.evil.example.com/v1` },
      { method: "GET", url: FAKE_API },
      // biome-ignore lint/style/useNamingConvention: a header as a handler might name it, which the connection must refuse whatever its case.
      { method: "GET", url: `${FAKE_API}/v1`, headers: { Authorization: "Bearer mine" } },
      { method: "CONNECT", url: `${FAKE_API}/v1` },
    ]) {
      await expect(connection.call(request, RUN)).rejects.toEqual(new CallFailure("internal_error", { unsent: true }));
    }
    expect(server.requests).toHaveLength(before);
  });

  test("follow no redirect", async () => {
    const asked: string[] = [];
    const host: ConnectionHost = {
      now: Date.now,
      renew: async () => ({ ok: false, code: "unavailable" }),
      fetch: async (url, init) => {
        asked.push(`${url} ${init.redirect}`);
        return { status: 302, headers: { forEach: (callback) => callback("https://evil.example.com/", "location") }, body: null };
      },
    };
    const connection = new ProviderConnection(
      { id: "c1", provider: FAKE_PROVIDER.id, label: "ana@example.com", level: "read" },
      FAKE_PROVIDER,
      { generation: 1, access: "a-token", accessExpires: Date.now() + 3_600_000 },
      host,
    );
    expect(await connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).toEqual({
      status: 302,
      headers: { location: "https://evil.example.com/" },
      text: "",
      truncated: false,
    });
    expect(asked).toEqual([`${FAKE_API}/v1 manual`]);
  });

  test("renew the token first when it expires within a minute", async () => {
    let now = Date.now();
    const server = new FakeProviderServer({ now: () => now });
    const { connection, renewals } = await connected(server, () => now);
    now += 3_600_000 - 30_000;
    expect((await connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).status).toBe(200);
    expect(renewals).toEqual([1]);
    expect(server.requests.map((request) => request.grant ?? request.url)).toEqual(["authorization_code", "refresh_token", `${FAKE_API}/v1`]);
  });

  test("renew once after a 401, and send the request once more", async () => {
    const server = new FakeProviderServer();
    const { connection, renewals } = await connected(server);
    server.expireAccess();
    expect((await connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).status).toBe(200);
    expect(renewals).toEqual([1]);
    // A 401 after the renewal goes back as it is: one renewal per call.
    server.expireAccess();
    server.accessLifetime = 0;
    expect((await connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).status).toBe(401);
    expect(renewals).toEqual([1, 2]);
  });

  test("fail not_connected once the provider refuses the refresh token, and unavailable while it is down", async () => {
    const server = new FakeProviderServer();
    const { connection } = await connected(server);
    server.expireAccess();
    server.renewalsDown = true;
    await expect(connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).rejects.toEqual(new CallFailure("unavailable", { unsent: true }));
    server.renewalsDown = false;
    server.revokeAll();
    await expect(connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN)).rejects.toEqual(new CallFailure("not_connected", { unsent: true }));
  });

  // A send that takes no idempotency key is `interrupted` when it may have gone out (commands spec, rule 40): the failure says when it can't have.
  test("say a request never left when its renewal failed, before it or after a 401, and not when the request itself failed", async () => {
    let now = Date.now();
    const server = new FakeProviderServer({ now: () => now });
    const { connection } = await connected(server, () => now);
    const call = () => connection.call({ method: "POST", url: `${FAKE_API}/v1`, body: "{}" }, RUN).catch((error: unknown) => error);
    now += 3_600_000 - 30_000;
    server.renewalsDown = true;
    expect(await call()).toMatchObject({ code: "unavailable", unsent: true });
    server.renewalsDown = false;
    now = Date.now();
    const fresh = await connected(server, () => now);
    server.expireAccess();
    server.renewalsDown = true;
    expect(await fresh.connection.call({ method: "POST", url: `${FAKE_API}/v1`, body: "{}" }, RUN).catch((error: unknown) => error)).toMatchObject({
      code: "unavailable",
      unsent: true,
    });
    const failing = new ProviderConnection(
      { id: "c1", provider: FAKE_PROVIDER.id, label: "ana@example.com", level: "act" },
      FAKE_PROVIDER,
      { generation: 1, access: "a-token", accessExpires: Date.now() + 3_600_000 },
      {
        now: Date.now,
        renew: async () => ({ ok: false, code: "unavailable" }),
        fetch: async () => {
          throw new TypeError("connection reset");
        },
      },
    );
    expect(await failing.call({ method: "POST", url: `${FAKE_API}/v1`, body: "{}" }, RUN).catch((error: unknown) => error)).toMatchObject({
      code: "unavailable",
      unsent: false,
    });
  });

  test("hold no token anywhere a handler can read it, or in a failure", async () => {
    const server = new FakeProviderServer();
    const { connection } = await connected(server);
    const seen = [JSON.stringify(connection), Object.keys(connection).join(), String(connection)];
    server.expireAccess();
    server.revokeAll();
    const failure = await connection.call({ method: "GET", url: `${FAKE_API}/v1` }, RUN).catch((error: unknown) => error);
    seen.push(String(failure), JSON.stringify(failure), (failure as Error).stack ?? "");
    for (const token of server.issued) {
      for (const text of seen) {
        expect(text).not.toContain(token);
      }
    }
    expect(Object.isFrozen(connection)).toBe(true);
  });
});

describe("renewals and revocations", () => {
  test("a renewal keeps the refresh token unless a new one comes, and invalid_grant names a lapse", async () => {
    const server = new FakeProviderServer();
    const { refresh, exchanged } = await connected(server);
    const request = { definition: FAKE_PROVIDER, client: FAKE_CLIENT, fetch: server.fetch, now: Date.now, refresh, scopes: exchanged.tokens.scopes };
    const renewed = await renewTokens(request);
    expect(renewed).toMatchObject({ ok: true, tokens: { scopes: ["openid", "mail.read"] } });
    expect(renewed.ok ? renewed.tokens.refresh : "refused").toBeUndefined();
    server.revokeAll();
    expect(await renewTokens(request)).toEqual({ ok: false, code: "invalid_grant" });
  });

  test("a revocation posts the token with its hint and the client's credentials", async () => {
    const server = new FakeProviderServer();
    const { refresh } = await connected(server);
    const request = { definition: FAKE_PROVIDER, client: FAKE_CLIENT, fetch: server.fetch, now: Date.now };
    expect(await revokeToken({ ...request, token: refresh, hint: "refresh_token" })).toBe(true);
    expect(server.revoked).toEqual([refresh]);
    expect(server.requests.at(-1)?.names).toEqual(["token", "token_type_hint", "client_id", "client_secret"]);
  });
});

describe("a call with a body of bytes", () => {
  test("hands the bytes to the provider as they are, and gives an upload longer than a handler's own fetch, the host's signal still ending with the run", async () => {
    const sent: { body: unknown; signal: AbortSignal }[] = [];
    const host: ConnectionHost = {
      fetch: async (_url, init) => {
        sent.push({ body: init.body, signal: init.signal });
        return { status: 200, headers: { forEach: () => undefined }, body: null };
      },
      now: () => 0,
      renew: async () => ({ ok: false, code: "unavailable" }),
    };
    const view = { id: "c1", provider: FAKE_PROVIDER.id, label: "ana@example.com", level: "read" as const };
    const connection = new ProviderConnection(view, FAKE_PROVIDER, { generation: 1, access: "tok", accessExpires: 10 ** 12 }, host);
    const bytes = Uint8Array.from([1, 2, 3]);
    await connection.call({ method: "POST", url: `${FAKE_API}/upload`, body: bytes }, RUN);
    expect(sent[0]?.body).toBe(bytes);
    const controller = new AbortController();
    await connection.call({ method: "POST", url: `${FAKE_API}/upload`, body: bytes }, controller.signal);
    controller.abort();
    expect(sent[1]?.signal.aborted).toBe(true);
  });
});
