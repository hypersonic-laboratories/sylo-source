import { describe, expect, it } from "vitest";
import { accountReader } from "./account-facts.ts";
import type { SessionTokenSource } from "./session-tokens.ts";
import { type FetchFn, SignInClient } from "./sign-in-client.ts";

const ORIGIN = "https://api.example.com";
const VERIFIED = 1_760_000_000_000;
const sessions = { backendToken: async () => "backend-token" } as unknown as SessionTokenSource;

function backend(
  status: number,
  answer: unknown,
): { readonly fetch: FetchFn; readonly sent: { method: string | undefined; url: string; auth: string | undefined }[] } {
  const sent: { method: string | undefined; url: string; auth: string | undefined }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    sent.push({ method: init.method, url, auth: (init.headers as Record<string, string>).authorization });
    return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch: fetchFn, sent };
}

describe("SignInClient.account", () => {
  it("asks /auth/account with the backend token and reads the address and the phone time", async () => {
    const answered = backend(200, { email: "person@mail.example", phoneVerified: VERIFIED });
    expect(await new SignInClient(ORIGIN, answered.fetch).account("backend-token")).toEqual({
      ok: true,
      value: { email: "person@mail.example", phoneVerified: VERIFIED },
    });
    expect(answered.sent).toEqual([{ method: "GET", url: `${ORIGIN}/auth/account`, auth: "Bearer backend-token" }]);
  });

  it("reads a null address and a phone never verified", async () => {
    const dev = backend(200, { email: null, phoneVerified: null });
    expect(await new SignInClient(ORIGIN, dev.fetch).account("t")).toEqual({ ok: true, value: { email: null, phoneVerified: null } });
  });

  it("maps a refusal and an answer of another shape", async () => {
    expect(await new SignInClient(ORIGIN, backend(401, { error: "unauthenticated" }).fetch).account("t")).toEqual({ ok: false, problem: "unauthenticated" });
    expect(await new SignInClient(ORIGIN, backend(200, { phoneVerified: VERIFIED }).fetch).account("t")).toEqual({ ok: false, problem: "unexpected" });
  });
});

async function read(client: SignInClient) {
  const reader = accountReader(sessions, client);
  if (reader === undefined) {
    throw new Error("no reader");
  }
  return reader();
}

describe("accountReader", () => {
  it("has nothing to read without a session or a backend", () => {
    expect(accountReader(undefined, new SignInClient(ORIGIN))).toBeUndefined();
    expect(accountReader(sessions, undefined)).toBeUndefined();
  });

  it("gives the facts, and undefined when the backend can't say", async () => {
    const good = backend(200, { email: "person@mail.example", phoneVerified: VERIFIED });
    expect(await read(new SignInClient(ORIGIN, good.fetch))).toEqual({ email: "person@mail.example", phoneVerified: VERIFIED });
    const refused = backend(401, { error: "unauthenticated" });
    expect(await read(new SignInClient(ORIGIN, refused.fetch))).toBeUndefined();
    const offline: FetchFn = async () => {
      throw new Error("offline");
    };
    expect(await read(new SignInClient(ORIGIN, offline))).toBeUndefined();
  });
});
