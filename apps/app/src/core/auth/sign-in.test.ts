import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n/index.ts";
import { NoCredentials } from "../chat/connection.ts";
import { memoryStore } from "../platform/device-store.ts";
import { edgeTokens, loadCredential, saveCredential, sessionTokens, tokenSource } from "./credentials.ts";
import { accountOf, TokensUnavailable } from "./session-tokens.ts";
import { type FetchFn, isEmailAddress, isEmailCode, SignInClient } from "./sign-in-client.ts";

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);
const ORIGIN = "https://api.example.com";
const SESSION = encodeBase64url(new Uint8Array(32).fill(7));
const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(9));

/** A session token in the backend's format; its signature is filler, since the app never checks one. */
function token(aud: "edge" | "backend", options: { readonly account?: boolean; readonly exp?: number } = {}): string {
  const claims = {
    sid: encodeBase64url(new Uint8Array(16).fill(1)),
    sub: "user-1",
    ...(options.account === false ? {} : { acct: ACCOUNT, slot: "main" as const }),
    aud,
    env: "staging",
    iat: NOW,
    exp: options.exp ?? NOW + 15 * 60_000,
  };
  return joinSessionToken("k1", encodeSessionClaims(claims), new Uint8Array(64).fill(3));
}

interface Call {
  readonly url: string;
  readonly body: unknown;
}

/** A backend that answers each path with what the test says, and records what it was sent. */
function backend(answers: Record<string, () => Response>): { readonly fetch: FetchFn; readonly calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const answer = answers[new URL(url).pathname];
    if (answer === undefined) {
      throw new TypeError("no route");
    }
    return answer();
  };
  return { fetch: fetchFn, calls };
}

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("SignInClient", () => {
  it("starts and verifies email sign-in, sending only what the routes take", async () => {
    const challenge = encodeBase64url(new Uint8Array(16).fill(2));
    const signedIn = { session: SESSION, backendToken: token("backend"), edgeToken: token("edge"), expires: NOW + 1, user: "user-1" };
    const { fetch, calls } = backend({ "/auth/email/start": json(200, { challenge }), "/auth/email/verify": json(200, signedIn) });
    const client = new SignInClient(ORIGIN, fetch);
    expect(await client.startEmail(" Someone@Example.com ")).toEqual({ ok: true, value: challenge });
    expect(await client.verifyEmail(challenge, "123456\n")).toEqual({ ok: true, value: signedIn });
    expect(calls).toEqual([
      { url: `${ORIGIN}/auth/email/start`, body: { email: "Someone@Example.com" } },
      { url: `${ORIGIN}/auth/email/verify`, body: { challenge, code: "123456" } },
    ]);
  });

  it("sends the app's language with the start of an email sign-in and with no other call", async () => {
    const headers: Record<string, string | undefined> = {};
    const client = new SignInClient(ORIGIN, async (url, init) => {
      headers[url] = (init.headers as Record<string, string>)["accept-language"];
      return new Response("{}", { status: 500 });
    });
    setLocale("ko");
    try {
      await client.startEmail("someone@example.com");
      await client.verifyEmail("c", "000000");
    } finally {
      setLocale("en");
    }
    expect(headers).toEqual({ [`${ORIGIN}/auth/email/start`]: "ko", [`${ORIGIN}/auth/email/verify`]: undefined });
  });

  it("says why the backend refused, and tells an unreachable backend from an odd answer", async () => {
    const client = new SignInClient(
      ORIGIN,
      backend({ "/auth/email/verify": json(401, { error: "wrong_code" }), "/auth/email/start": json(200, { nothing: true }) }).fetch,
    );
    expect(await client.verifyEmail("c", "000000")).toEqual({ ok: false, problem: "wrong_code" });
    expect(await client.startEmail("someone@example.com")).toEqual({ ok: false, problem: "unexpected" });
    expect(await client.renew(SESSION)).toEqual({ ok: false, problem: "network" });
    const odd = new SignInClient(ORIGIN, backend({ "/auth/token": json(500, { error: "toString" }) }).fetch);
    expect(await odd.renew(SESSION)).toEqual({ ok: false, problem: "unexpected" });
  });
});

describe("SignInClient for a server of the person's own", () => {
  const challenge = encodeBase64url(new Uint8Array(16).fill(2));

  it("makes no request for a code holding a digit, whatever is around it and in whatever script", async () => {
    const { fetch, calls } = backend({ "/auth/email/verify": json(200, {}) });
    const client = new SignInClient(ORIGIN, fetch, "letters");
    for (const code of ["123456", " 123456\n", "BC123456", "BCDFGHJ1", "BCDF-1234", "１２３４５６", "١٢٣٤٥٦", "BCDFGHJ٣", "BCDFGHJ²", "1"]) {
      expect(await client.verifyEmail(challenge, code), code).toEqual({ ok: false, problem: "digit_code" });
    }
    expect(calls).toEqual([]);
  });

  it("makes none for what is no letter code either, and sends a letter code as its eight capitals", async () => {
    const signedIn = { session: SESSION, backendToken: token("backend"), edgeToken: token("edge"), expires: NOW + 1, user: "user-1" };
    const { fetch, calls } = backend({ "/auth/email/verify": json(200, signedIn) });
    const client = new SignInClient(ORIGIN, fetch, "letters");
    for (const code of ["", "BCDFGHJ", "ABCDEFGH", "BCDF:GHJK", "BCDFGHJＫ"]) {
      expect(await client.verifyEmail(challenge, code), code).toEqual({ ok: false, problem: "invalid_request" });
    }
    expect(calls).toEqual([]);
    expect(await client.verifyEmail(challenge, " bcdf-ghjk ", "identity")).toEqual({ ok: true, value: signedIn });
    expect(calls).toEqual([{ url: `${ORIGIN}/auth/email/verify`, body: { challenge, code: "BCDFGHJK", identity: "identity" } }]);
  });

  it("is Sylo's own service's client unless told: its codes go as typed, trimmed, as they always did", async () => {
    const { fetch, calls } = backend({ "/auth/email/verify": json(400, { error: "invalid_request" }) });
    const client = new SignInClient(ORIGIN, fetch);
    expect(client.codes).toBe("digits");
    expect(await client.verifyEmail(challenge, " BCDFGHJK ")).toEqual({ ok: false, problem: "invalid_request" });
    expect(calls).toEqual([{ url: `${ORIGIN}/auth/email/verify`, body: { challenge, code: "BCDFGHJK" } }]);
  });
});

describe("addresses and codes", () => {
  it("takes what the backend takes", () => {
    expect(isEmailAddress("someone@example.com")).toBe(true);
    expect(isEmailAddress(" someone@example.com ")).toBe(true);
    expect(isEmailAddress("someone@localhost")).toBe(false);
    expect(isEmailAddress(`${"a".repeat(65)}@example.com`)).toBe(false);
    expect(isEmailCode("123456")).toBe(true);
    expect(isEmailCode("12345")).toBe(false);
    expect(isEmailCode("12345a")).toBe(false);
    expect(isEmailCode("BCDFGHJK")).toBe(false);
    expect([isEmailCode("bcdf-ghjk", "letters"), isEmailCode("123456", "letters"), isEmailCode("BCDFGHJ1", "letters")]).toEqual([true, false, false]);
  });
});

describe("session tokens", () => {
  it("renews from the session, keeps the token until a minute before it ends, and connects with the edge token", async () => {
    let now = NOW;
    vi.setSystemTime(now);
    const edge = token("edge");
    const { fetch, calls } = backend({ "/auth/token": json(200, { backendToken: token("backend"), edgeToken: edge, expires: NOW + 15 * 60_000 }) });
    const next = tokenSource({ kind: "session", session: SESSION, user: "user-1" }, new SignInClient(ORIGIN, fetch));
    expect(await next()).toBe(edge);
    now += 13 * 60_000;
    vi.setSystemTime(now);
    expect(await next()).toBe(edge);
    expect(calls).toHaveLength(1);
    now += 60_000;
    vi.setSystemTime(now);
    await next();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body).toEqual({ session: SESSION });
    vi.useRealTimers();
  });

  it("gives the backend token from the same renewal as the edge's, without needing an account", async () => {
    vi.setSystemTime(NOW);
    const backendToken = token("backend", { account: false });
    const { fetch, calls } = backend({ "/auth/token": json(200, { backendToken, edgeToken: token("edge"), expires: NOW + 15 * 60_000 }) });
    const credential = { kind: "session", session: SESSION, user: "user-1" } as const;
    const sessions = sessionTokens(credential, new SignInClient(ORIGIN, fetch));
    expect(await sessions?.backendToken()).toBe(backendToken);
    await edgeTokens(credential, sessions)();
    expect(calls).toHaveLength(1);
    vi.useRealTimers();
  });

  it("stops at a user with no account yet, and at a session the backend no longer takes", async () => {
    const noAccount = backend({ "/auth/token": json(200, { backendToken: "b", edgeToken: token("edge", { account: false }), expires: NOW + 1e9 }) });
    await expect(tokenSource({ kind: "session", session: SESSION, user: "u" }, new SignInClient(ORIGIN, noAccount.fetch))()).rejects.toEqual(
      new NoCredentials("no_account"),
    );
    const ended = backend({ "/auth/token": json(401, { error: "unauthenticated" }) });
    await expect(tokenSource({ kind: "session", session: SESSION, user: "u" }, new SignInClient(ORIGIN, ended.fetch))()).rejects.toEqual(
      new NoCredentials("signed_out"),
    );
    const down = backend({});
    await expect(tokenSource({ kind: "session", session: SESSION, user: "u" }, new SignInClient(ORIGIN, down.fetch))()).rejects.toBeInstanceOf(
      TokensUnavailable,
    );
  });

  it("enrolls this device when the user has no account yet, then connects with the token that names it", async () => {
    let renewals = 0;
    const { fetch } = backend({
      "/auth/token": () => {
        renewals += 1;
        const edge = token("edge", { account: renewals > 1 });
        return json(200, { backendToken: `backend-${renewals}`, edgeToken: edge, expires: Date.now() + 15 * 60_000 })();
      },
    });
    const enroll = vi.fn(async (_backendToken: string) => ({ ok: true }) as const);
    const next = tokenSource({ kind: "session", session: SESSION, user: "u" }, new SignInClient(ORIGIN, fetch), enroll);
    expect(accountOf(await next())).toBe(ACCOUNT);
    expect(enroll).toHaveBeenCalledWith("backend-1");
    expect(renewals).toBe(2);
  });

  it("stops where this device can't enroll, and asks for a new sign-in when it named another identity", async () => {
    const noAccount = () =>
      backend({ "/auth/token": json(200, { backendToken: "b", edgeToken: token("edge", { account: false }), expires: Date.now() + 1e9 }) }).fetch;
    const session = { kind: "session", session: SESSION, user: "u" } as const;
    await expect(tokenSource(session, new SignInClient(ORIGIN, noAccount()), async () => undefined)()).rejects.toEqual(new NoCredentials("no_account"));
    await expect(
      tokenSource(session, new SignInClient(ORIGIN, noAccount()), async () => ({ ok: false, problem: "identity_mismatch" }) as const)(),
    ).rejects.toEqual(new NoCredentials("sign_in_again"));
    await expect(
      tokenSource(session, new SignInClient(ORIGIN, noAccount()), async () => ({ ok: false, problem: "no_device", code: "no_check" }) as const)(),
    ).rejects.toEqual(new NoCredentials("no_screen_lock"));
    await expect(
      tokenSource(session, new SignInClient(ORIGIN, noAccount()), async () => ({ ok: false, problem: "network" }) as const)(),
    ).rejects.toBeInstanceOf(TokensUnavailable);
  });

  it("reads the account a token names", () => {
    expect(accountOf(token("edge"))).toBe(ACCOUNT);
    expect(accountOf(token("edge", { account: false }))).toBeUndefined();
    expect(accountOf("not a token")).toBeUndefined();
  });
});

describe("the stored session", () => {
  it("is kept and read back, and anything malformed is none", async () => {
    const store = memoryStore();
    await saveCredential(store, { kind: "session", session: SESSION, user: "user-1" });
    expect(await loadCredential(store)).toEqual({ kind: "session", session: SESSION, user: "user-1" });
    await store.set("sylo.credential", JSON.stringify({ kind: "session", session: "short", user: "user-1" }));
    expect(await loadCredential(store)).toBeUndefined();
    await store.set("sylo.credential", JSON.stringify({ kind: "session", session: SESSION, user: "not a name" }));
    expect(await loadCredential(store)).toBeUndefined();
  });
});
