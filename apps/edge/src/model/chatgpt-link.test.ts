// The person's ChatGPT sign-in on your Sylo's side (client protocol, rules 941 to 943), in workerd against a mock of OpenAI's sign-in host: a sign-in
// handed over is checked for plan use and against OpenAI before it is kept, a refresh runs once for many callers and is sealed before the new token is
// used, one refresh that fails for good signs Sylo out, a network failure keeps the tokens, and a device code is waited on until it is approved, said
// no to or runs out. No token here is real, and no call leaves the test.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { NewsPool } from "../news-pool.ts";
import { SealedStoreLocked } from "../sealed-store.ts";
import { ChatGptLink, type LinkEnd } from "./chatgpt-link.ts";
import { ModelCallError } from "./errors.ts";
import type { FetchFn } from "./request.ts";

const NOW = Date.UTC(2026, 9, 27, 12);
const PLAN_SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

/** The tests' object namespace: any object's storage does, and this one's class opens no keys. */
const namespace = (env as unknown as { NEWS_POOL: DurableObjectNamespace<NewsPool> }).NEWS_POOL;

function base64url(value: object): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A made-up JWT: its claims are read, its signature never is. */
function jwt(claims: object): string {
  return `${base64url({ alg: "none" })}.${base64url(claims)}.bWFkZS11cA`;
}

const ID_TOKEN = jwt({ email: "jack@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "acct-1" } });

/** Sealing that tests can see through: a prefix, so a test can tell sealed bytes from plain and read the version a row was sealed at. */
function fakeKeys(gone: { value: boolean } = { value: false }): {
  holds(scope: string): boolean;
  seal(ctx: { version: number }, plain: Uint8Array): Uint8Array;
  open(ctx: { version: number }, sealed: Uint8Array): Uint8Array;
} {
  return {
    holds: () => !gone.value,
    seal: (ctx, plain) => {
      if (gone.value) {
        throw new SealedStoreLocked();
      }
      return new TextEncoder().encode(`sealed:${ctx.version}:${new TextDecoder().decode(plain)}`);
    },
    open: (ctx, sealed) => {
      const text = new TextDecoder().decode(sealed);
      const prefix = `sealed:${ctx.version}:`;
      if (!text.startsWith(prefix)) {
        throw new Error("not sealed at this version");
      }
      return new TextEncoder().encode(text.slice(prefix.length));
    },
  };
}

interface Call {
  readonly url: string;
  readonly body: string;
}

async function inObject(use: (state: DurableObjectState) => Promise<void>): Promise<void> {
  const stub = namespace.get(namespace.newUniqueId());
  await runInDurableObject(stub, async (_instance, state) => use(state));
}

function linkOn(state: DurableObjectState, fetch: FetchFn, clock = { now: NOW }, gone?: { value: boolean }): ChatGptLink {
  return new ChatGptLink({ storage: state.storage, keys: fakeKeys(gone) as never, fetch, now: () => clock.now });
}

function okModels(): Response {
  return Response.json({ models: [{ slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list" }] });
}

describe("a ChatGPT sign-in handed over by a device", () => {
  it("is kept sealed, with the account masked and the plan named, once OpenAI takes its token", async () => {
    await inObject(async (state) => {
      const calls: Call[] = [];
      const link = linkOn(state, async (url, init) => {
        calls.push({ url, body: String(init.body ?? "") });
        return okModels();
      });
      const access = jwt({ exp: NOW / 1000 + 3600 });
      const end = await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "refresh-token-one", idToken: ID_TOKEN, scope: PLAN_SCOPE });
      expect(end).toEqual({ ok: true });
      expect(calls.map((call) => call.url)).toEqual(["https://api.openai.com/v1/models"]);
      expect(link.view()).toEqual({ account: "j•••@example.com", plan: "Plus", signedOut: false });
      expect(link.holds()).toBe(true);
      const rows = state.storage.sql.exec("SELECT * FROM own_link").toArray();
      expect(rows).toHaveLength(1);
      const sealed = new TextDecoder().decode(new Uint8Array(rows[0]?.sealed as ArrayBuffer));
      // Only sealed bytes hold a token; the clear columns are a version, a time and a flag.
      expect(sealed.startsWith("sealed:1:")).toBe(true);
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["at", "provider", "sealed", "signed_out", "version"]);
      expect(await link.token()).toBe(access);
    });
  });

  it("is refused with no plan use when the person did not allow it, and as not eligible when OpenAI says the plan doesn't include it", async () => {
    await inObject(async (state) => {
      let status = 403;
      const link = linkOn(state, async () => new Response(JSON.stringify({ error: { code: "subscription_sharing_user_not_eligible" } }), { status }));
      const access = jwt({ exp: NOW / 1000 + 3600 });
      expect(await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "r-refresh-token", scope: "openid profile email" })).toEqual({
        ok: false,
        reason: "no_plan_use",
      });
      expect(await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "r-refresh-token", scope: PLAN_SCOPE })).toEqual({
        ok: false,
        reason: "not_eligible",
      });
      status = 401;
      expect(await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "r-refresh-token", scope: PLAN_SCOPE })).toEqual({
        ok: false,
        reason: "bad_sign_in",
      });
      const free = jwt({ email: "a@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "free" } });
      expect(await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "r-refresh-token", idToken: free, scope: PLAN_SCOPE })).toEqual({
        ok: false,
        reason: "not_eligible",
      });
      expect(link.holds()).toBe(false);
      expect(state.storage.sql.exec("SELECT * FROM own_link").toArray()).toHaveLength(0);
    });
  });
});

describe("a refresh", () => {
  async function kept(state: DurableObjectState, fetch: FetchFn, clock: { now: number }): Promise<ChatGptLink> {
    let first = true;
    const link = linkOn(
      state,
      async (url, init) => {
        if (first && url.endsWith("/models")) {
          first = false;
          return okModels();
        }
        return fetch(url, init);
      },
      clock,
    );
    await link.give({ clientId: "oaiapp_1", accessToken: jwt({ exp: NOW / 1000 + 3600 }), refreshToken: "refresh-token-one", scope: PLAN_SCOPE });
    return link;
  }

  it("runs once for every caller near the token's end, and seals the rotated refresh token before the new access token is handed out", async () => {
    await inObject(async (state) => {
      const clock = { now: NOW };
      const bodies: string[] = [];
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fresh = jwt({ exp: NOW / 1000 + 7200 });
      const link = await kept(
        state,
        async (url, init) => {
          bodies.push(`${url} ${String(init.body)}`);
          await gate;
          return Response.json({ access_token: fresh, refresh_token: "refresh-token-two", expires_in: 3600, scope: PLAN_SCOPE });
        },
        clock,
      );
      clock.now = NOW + 58 * 60_000;
      const asked = [link.token(), link.token(), link.token()];
      release();
      expect(await Promise.all(asked)).toEqual([fresh, fresh, fresh]);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain("https://auth.openai.com/api/accounts/oauth/token");
      expect(bodies[0]).toContain("grant_type=refresh_token");
      expect(bodies[0]).toContain("refresh_token=refresh-token-one");
      expect(bodies[0]).toContain("client_id=oaiapp_1");
      // The rotated token is in the sealed row, at the next version, before anyone used the new access token.
      const row = state.storage.sql.exec("SELECT version, sealed FROM own_link").toArray()[0];
      expect(Number(row?.version)).toBe(2);
      expect(new TextDecoder().decode(new Uint8Array(row?.sealed as ArrayBuffer))).toContain("refresh-token-two");
      // A forced refresh after a 401 uses the rotated token.
      await link.token(true);
      expect(bodies[1]).toContain("refresh_token=refresh-token-two");
    });
  });

  it("that fails for good signs Sylo out, keeping the client id; a network failure keeps the tokens", async () => {
    await inObject(async (state) => {
      const clock = { now: NOW + 59 * 60_000 };
      let answer: () => Promise<Response> = () => Promise.reject(new TypeError("network down"));
      const link = await kept(state, () => answer(), { now: NOW });
      const unlink = linkOn(state, () => answer(), clock);
      await expect(unlink.token()).rejects.toMatchObject({ problem: "down" });
      expect(unlink.holds()).toBe(true);
      answer = async () => new Response(JSON.stringify({ error: "refresh_token_reused" }), { status: 400 });
      const failed = await unlink.token().catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(ModelCallError);
      expect((failed as ModelCallError).problem).toBe("signed_out");
      expect(unlink.signedOut()).toBe(true);
      expect(unlink.holds()).toBe(false);
      expect(unlink.view()).toEqual({ signedOut: true });
      const sealed = new TextDecoder().decode(new Uint8Array(state.storage.sql.exec("SELECT sealed FROM own_link").toArray()[0]?.sealed as ArrayBuffer));
      expect(sealed).toContain("oaiapp_1");
      expect(sealed).not.toContain("refresh-token-one");
      // Once signed out, no call reaches OpenAI: the token is refused here.
      answer = () => Promise.reject(new Error("must not be called"));
      await expect(unlink.token()).rejects.toMatchObject({ problem: "signed_out" });
      expect(link).toBeDefined();
    });
  });
});

describe("a device-code sign-in", () => {
  it("shows OpenAI's code, waits while it is pending, and keeps the sign-in once the person approved it", async () => {
    await inObject(async (state) => {
      const urls: string[] = [];
      let polls = 0;
      const access = jwt({ exp: NOW / 1000 + 3600 });
      const link = linkOn(state, async (url) => {
        urls.push(url);
        if (url.endsWith("/deviceauth/usercode")) {
          return Response.json({ device_auth_id: "dev-auth-1", user_code: "B4KQ-7PXM2", interval: "1" });
        }
        if (url.endsWith("/deviceauth/token")) {
          polls += 1;
          return polls < 2
            ? new Response(JSON.stringify({ error: { code: "deviceauth_authorization_pending" } }), { status: 403 })
            : Response.json({ authorization_code: "auth-code", code_verifier: "verifier" });
        }
        return Response.json({ access_token: access, refresh_token: "refresh-token-one", id_token: ID_TOKEN, expires_in: 3600 });
      });
      const ended = new Promise<LinkEnd>((resolve) => {
        void link.startCode("op-1", resolve).then((started) => {
          expect(started).toEqual({ code: "B4KQ-7PXM2", expiresAt: NOW + 15 * 60_000 });
        });
      });
      expect(await ended).toEqual({ ok: true });
      expect(urls).toEqual([
        "https://auth.openai.com/api/accounts/deviceauth/usercode",
        "https://auth.openai.com/api/accounts/deviceauth/token",
        "https://auth.openai.com/api/accounts/deviceauth/token",
        "https://auth.openai.com/oauth/token",
      ]);
      expect(link.route()).toBe("code");
      expect(link.view()).toEqual({ account: "j•••@example.com", plan: "Plus", signedOut: false });
      expect(link.extraHeaders()).toEqual([["chatgpt-account-id", "acct-1"]]);
    });
  });

  it("ends as not eligible for a plan that doesn't include this, and as cancelled when the device stops it", async () => {
    await inObject(async (state) => {
      const freeToken = jwt({ email: "a@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "go" } });
      const link = linkOn(state, async (url) => {
        if (url.endsWith("/deviceauth/usercode")) {
          return Response.json({ device_auth_id: "dev-auth-1", user_code: "A9AA-9AAA9", interval: "1" });
        }
        if (url.endsWith("/deviceauth/token")) {
          return Response.json({ authorization_code: "auth-code", code_verifier: "verifier" });
        }
        return Response.json({ access_token: jwt({ exp: NOW / 1000 + 3600 }), refresh_token: "r-refresh-token", id_token: freeToken });
      });
      const ended = await new Promise<LinkEnd>((resolve) => void link.startCode("op-1", resolve));
      expect(ended).toEqual({ ok: false, reason: "not_eligible" });
      expect(link.holds()).toBe(false);
      const pending = linkOn(state, async (url) =>
        url.endsWith("/usercode") ? Response.json({ device_auth_id: "d", user_code: "A9AA-9AAA9", interval: "5" }) : new Response("{}", { status: 403 }),
      );
      const cancelled = new Promise<LinkEnd>((resolve) => void pending.startCode("op-2", resolve));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(pending.cancel("op-2")).toBe(true);
      expect(await cancelled).toEqual({ ok: false, reason: "cancelled" });
    });
  });
});

/** What revokes at OpenAI carried, read from the mock's calls: the token each named (a form on the sign-in host's own route, JSON on the code route). */
function revoked(calls: readonly Call[]): string[] {
  return calls
    .filter((call) => call.url.endsWith("/oauth/revoke"))
    .map((call) =>
      call.body.startsWith("{") ? String((JSON.parse(call.body) as { token?: string }).token) : (new URLSearchParams(call.body).get("token") ?? ""),
    );
}

/** Runs the microtasks and timers that are due, so a revoke sent without waiting has gone out. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** A ChatGPT sign-in made by a device (refresh token `refresh-one`, good for an hour), a clock to move on, and a gate the refresh waits at. */
async function signedIn(
  state: DurableObjectState,
  answerRefresh: (call: Call) => Promise<Response> | Response,
  gone?: { value: boolean },
): Promise<{ link: ChatGptLink; clock: { now: number }; calls: Call[]; release: () => void; access: string }> {
  const clock = { now: NOW };
  const calls: Call[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const link = linkOn(
    state,
    async (url, init) => {
      const call = { url, body: String(init.body ?? "") };
      calls.push(call);
      if (url.endsWith("/models")) {
        return okModels();
      }
      if (url.endsWith("/oauth/revoke")) {
        return new Response("{}");
      }
      await gate;
      return answerRefresh(call);
    },
    clock,
    gone,
  );
  const access = jwt({ exp: NOW / 1000 + 3600 });
  await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "refresh-one", idToken: ID_TOKEN, scope: PLAN_SCOPE });
  clock.now = NOW + 58 * 60_000;
  return { link, clock, calls, release, access };
}

const rotated = (refresh: string): Response => Response.json({ access_token: jwt({ exp: NOW / 1000 + 7200 }), refresh_token: refresh, expires_in: 3600 });
const rowCount = (state: DurableObjectState): number => state.storage.sql.exec("SELECT provider FROM own_link").toArray().length;

describe("a refresh that finishes after the person changed the sign-in", () => {
  it("does not bring a removed sign-in back, and revokes the tokens it made and the one it replaced", async () => {
    await inObject(async (state) => {
      const { link, release, calls } = await signedIn(state, () => rotated("refresh-two"));
      const asked = link.token().catch((error: unknown) => error);
      link.forget();
      release();
      expect(await asked).toMatchObject({ problem: "signed_out" });
      await settle();
      expect({ rows: rowCount(state), holds: link.holds(), view: link.view() }).toEqual({ rows: 0, holds: false, view: undefined });
      expect(revoked(calls).sort()).toEqual(["refresh-one", "refresh-two"]);
    });
  });

  it("keeps a sign-in given meanwhile, answers the waiting call with it, and revokes the refresh it made for the old one", async () => {
    await inObject(async (state) => {
      const { link, release, calls } = await signedIn(state, () => rotated("old-refresh-two"));
      const asked = link.token();
      const newAccess = jwt({ exp: NOW / 1000 + 9600 });
      const newId = jwt({ email: "new@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } });
      expect(await link.give({ clientId: "oaiapp_1", accessToken: newAccess, refreshToken: "new-one", idToken: newId, scope: PLAN_SCOPE })).toEqual({
        ok: true,
      });
      release();
      expect(await asked).toBe(newAccess);
      await settle();
      expect(link.view()).toEqual({ account: "n•••@example.com", plan: "Pro", signedOut: false });
      const sealed = new TextDecoder().decode(new Uint8Array(state.storage.sql.exec("SELECT sealed FROM own_link").toArray()[0]?.sealed as ArrayBuffer));
      expect(sealed).toContain("new-one");
      expect(sealed).not.toContain("old-refresh-two");
      // The old sign-in's refresh token went when the new one replaced it, and the one the refresh made went when its answer was dropped.
      expect(revoked(calls).sort()).toEqual(["old-refresh-two", "refresh-one"]);
    });
  });

  it("is dropped too when the sign-in was removed and made again, which puts the row's version back where the refresh began", async () => {
    await inObject(async (state) => {
      const { link, release } = await signedIn(state, () => rotated("old-refresh-two"));
      const asked = link.token();
      expect(Number(state.storage.sql.exec("SELECT version FROM own_link").toArray()[0]?.version)).toBe(1);
      link.forget();
      const newAccess = jwt({ exp: NOW / 1000 + 9600 });
      await link.give({ clientId: "oaiapp_1", accessToken: newAccess, refreshToken: "new-one", scope: PLAN_SCOPE });
      expect(Number(state.storage.sql.exec("SELECT version FROM own_link").toArray()[0]?.version)).toBe(1);
      release();
      expect(await asked).toBe(newAccess);
      const sealed = new TextDecoder().decode(new Uint8Array(state.storage.sql.exec("SELECT sealed FROM own_link").toArray()[0]?.sealed as ArrayBuffer));
      expect(sealed).toContain("new-one");
      expect(sealed).not.toContain("old-refresh-two");
    });
  });

  it("does not sign out a sign-in made meanwhile when OpenAI refuses the old refresh token, and signs out the one it began with", async () => {
    await inObject(async (state) => {
      const { link, release } = await signedIn(state, () => new Response(JSON.stringify({ error: "refresh_token_reused" }), { status: 400 }));
      const asked = link.token();
      const newAccess = jwt({ exp: NOW / 1000 + 9600 });
      await link.give({ clientId: "oaiapp_1", accessToken: newAccess, refreshToken: "new-one", scope: PLAN_SCOPE });
      release();
      expect(await asked).toBe(newAccess);
      expect({ signedOut: link.signedOut(), holds: link.holds() }).toEqual({ signedOut: false, holds: true });
    });
    await inObject(async (state) => {
      const { link, release } = await signedIn(state, () => new Response(JSON.stringify({ error: "refresh_token_reused" }), { status: 400 }));
      const asked = link.token().catch((error: unknown) => error);
      release();
      expect(await asked).toMatchObject({ problem: "signed_out" });
      expect(link.signedOut()).toBe(true);
    });
  });
});

describe("a refresh when the keys go", () => {
  it("hands out no token that was not sealed first, and fails as down", async () => {
    await inObject(async (state) => {
      const gone = { value: false };
      const { link, release } = await signedIn(state, () => rotated("refresh-two"), gone);
      const asked = link.token().catch((error: unknown) => error);
      // The keys go while OpenAI is answering.
      gone.value = true;
      release();
      const failed = await asked;
      expect(failed).toBeInstanceOf(ModelCallError);
      expect(failed).toMatchObject({ problem: "down", retryable: true });
      // The row is as it was: version 1, still the first sign-in.
      expect(Number(state.storage.sql.exec("SELECT version FROM own_link").toArray()[0]?.version)).toBe(1);
    });
  });

  it("is not lost: the rotated refresh token is sealed when the keys are back, with no second call to OpenAI on the spent one", async () => {
    await inObject(async (state) => {
      const gone = { value: false };
      const { link, release, calls } = await signedIn(state, () => rotated("refresh-two"), gone);
      const asked = link.token().catch((error: unknown) => error);
      // The keys go while OpenAI is answering.
      gone.value = true;
      release();
      await asked;
      // Still without keys: it fails as down again, and does not send the spent token to OpenAI.
      await expect(link.token()).rejects.toMatchObject({ problem: "down" });
      gone.value = false;
      const access = await link.token();
      const refreshes = calls.filter((call) => call.url.endsWith("/oauth/token"));
      expect(refreshes).toHaveLength(1);
      expect(access).not.toBe("");
      const sealed = new TextDecoder().decode(new Uint8Array(state.storage.sql.exec("SELECT sealed FROM own_link").toArray()[0]?.sealed as ArrayBuffer));
      expect(sealed).toContain("refresh-two");
      expect(sealed).not.toContain("refresh-one");
      expect(link.holds()).toBe(true);
    });
  });

  it("is dropped, and its token revoked, when the person removed the sign-in before the keys were back", async () => {
    await inObject(async (state) => {
      const gone = { value: false };
      const { link, release, calls } = await signedIn(state, () => rotated("refresh-two"), gone);
      const asked = link.token().catch((error: unknown) => error);
      // The keys go while OpenAI is answering.
      gone.value = true;
      release();
      await asked;
      link.forget();
      gone.value = false;
      await settle();
      await expect(link.token()).rejects.toMatchObject({ problem: "signed_out" });
      expect(rowCount(state)).toBe(0);
      expect(revoked(calls)).toContain("refresh-two");
    });
  });
});

describe("a refresh token at OpenAI when the sign-in goes", () => {
  it("is revoked on removal, to the route's own endpoint, without holding the removal up or failing it", async () => {
    await inObject(async (state) => {
      const calls: Call[] = [];
      let revokes: () => Promise<Response> = () => new Promise<Response>(() => {});
      const link = linkOn(state, async (url, init) => {
        calls.push({ url, body: String(init.body ?? "") });
        return url.endsWith("/revoke") ? revokes() : okModels();
      });
      await link.give({ clientId: "oaiapp_1", accessToken: jwt({ exp: NOW / 1000 + 3600 }), refreshToken: "refresh-one", scope: PLAN_SCOPE });
      // A revoke that never answers does not hold the removal up.
      link.forget();
      expect(rowCount(state)).toBe(0);
      expect(calls.at(-1)?.url).toBe("https://auth.openai.com/api/accounts/oauth/revoke");
      expect(new URLSearchParams(calls.at(-1)?.body).get("token")).toBe("refresh-one");
      expect(new URLSearchParams(calls.at(-1)?.body).get("client_id")).toBe("oaiapp_1");
      // A revoke that fails, in the network or at once, is not told to anyone.
      await link.give({ clientId: "oaiapp_1", accessToken: jwt({ exp: NOW / 1000 + 3600 }), refreshToken: "refresh-two", scope: PLAN_SCOPE });
      revokes = () => Promise.reject(new TypeError("network down"));
      link.forget();
      await settle();
      expect(rowCount(state)).toBe(0);
      expect(calls.filter((call) => call.url.endsWith("/revoke"))).toHaveLength(2);
      const throwing = linkOn(state, () => {
        throw new TypeError("at once");
      });
      expect(() => throwing.forget()).not.toThrow();
    });
  });

  it("is revoked when a sign-in replaces it, but not when the same tokens are handed over again", async () => {
    await inObject(async (state) => {
      const calls: Call[] = [];
      const link = linkOn(state, async (url, init) => {
        calls.push({ url, body: String(init.body ?? "") });
        return url.endsWith("/revoke") ? new Response("{}") : okModels();
      });
      const access = jwt({ exp: NOW / 1000 + 3600 });
      await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "refresh-one", scope: PLAN_SCOPE });
      await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "refresh-one", scope: PLAN_SCOPE });
      await settle();
      expect(revoked(calls)).toEqual([]);
      await link.give({ clientId: "oaiapp_1", accessToken: access, refreshToken: "refresh-two", scope: PLAN_SCOPE });
      await settle();
      expect(revoked(calls)).toEqual(["refresh-one"]);
    });
  });

  it("is not revoked when nothing is kept, and a removal with no keys held revokes nothing it can't open", async () => {
    await inObject(async (state) => {
      const calls: Call[] = [];
      const gone = { value: false };
      const link = linkOn(
        state,
        async (url, init) => {
          calls.push({ url, body: String(init.body ?? "") });
          return okModels();
        },
        { now: NOW },
        gone,
      );
      link.forget();
      await link.give({ clientId: "oaiapp_1", accessToken: jwt({ exp: NOW / 1000 + 3600 }), refreshToken: "refresh-one", scope: PLAN_SCOPE });
      gone.value = true;
      link.forget();
      await settle();
      expect(calls.filter((call) => call.url.endsWith("/revoke"))).toEqual([]);
      expect(rowCount(state)).toBe(0);
    });
  });
});

describe("a device-code sign-in stopped while OpenAI answers", () => {
  /** A device code that OpenAI approves, with the polls and the exchange held until a test lets them through. */
  async function approving(state: DurableObjectState): Promise<{
    link: ChatGptLink;
    calls: Call[];
    end: Promise<LinkEnd>;
    holdPoll: () => void;
    holdExchange: () => void;
    polled: Promise<void>;
    exchanging: Promise<void>;
  }> {
    const calls: Call[] = [];
    let holdPoll: () => void = () => {};
    const pollGate = new Promise<void>((resolve) => {
      holdPoll = resolve;
    });
    let holdExchange: () => void = () => {};
    const exchangeGate = new Promise<void>((resolve) => {
      holdExchange = resolve;
    });
    let polledNow: () => void = () => {};
    const polled = new Promise<void>((resolve) => {
      polledNow = resolve;
    });
    let exchangingNow: () => void = () => {};
    const exchanging = new Promise<void>((resolve) => {
      exchangingNow = resolve;
    });
    const link = linkOn(state, async (url, init) => {
      calls.push({ url, body: String(init.body ?? "") });
      if (url.endsWith("/deviceauth/usercode")) {
        return Response.json({ device_auth_id: "dev-1", user_code: "ABCD-EFGH", interval: 1 });
      }
      if (url.endsWith("/deviceauth/token")) {
        polledNow();
        await pollGate;
        return Response.json({ authorization_code: "auth-code", code_verifier: "verifier" });
      }
      if (url.endsWith("/revoke")) {
        return new Response("{}");
      }
      if (url.endsWith("/models")) {
        return okModels();
      }
      exchangingNow();
      await exchangeGate;
      return Response.json({ access_token: jwt({ exp: NOW / 1000 + 3600 }), refresh_token: "minted-refresh", id_token: ID_TOKEN, expires_in: 3600 });
    });
    const end = new Promise<LinkEnd>((resolve) => void link.startCode("op-1", resolve));
    return { link, calls, end, holdPoll, holdExchange, polled, exchanging };
  }

  it("keeps nothing when the person removed ChatGPT during the poll that came back approved", async () => {
    await inObject(async (state) => {
      const { link, end, holdPoll, polled, calls } = await approving(state);
      await polled;
      link.forget();
      holdPoll();
      expect(await end).toEqual({ ok: false, reason: "cancelled" });
      expect(rowCount(state)).toBe(0);
      // OpenAI was never asked to exchange the approval.
      expect(calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(false);
    });
  });

  it("keeps nothing when the device cancelled during the poll, and nothing the person cancelled stays signed in", async () => {
    await inObject(async (state) => {
      const { link, end, holdPoll, polled } = await approving(state);
      await polled;
      expect(link.cancel("op-1")).toBe(true);
      holdPoll();
      expect(await end).toEqual({ ok: false, reason: "cancelled" });
      expect(rowCount(state)).toBe(0);
      expect(link.holds()).toBe(false);
    });
  });

  it("keeps nothing, and revokes what OpenAI made, when it was cancelled during the exchange", async () => {
    await inObject(async (state) => {
      const { link, end, holdPoll, holdExchange, polled, exchanging, calls } = await approving(state);
      await polled;
      holdPoll();
      await exchanging;
      expect(link.cancel("op-1")).toBe(true);
      holdExchange();
      expect(await end).toEqual({ ok: false, reason: "cancelled" });
      await settle();
      expect(rowCount(state)).toBe(0);
      expect(revoked(calls)).toEqual(["minted-refresh"]);
    });
  });

  it("leaves a sign-in a device handed over during the exchange as it is, and revokes what OpenAI made", async () => {
    await inObject(async (state) => {
      const { link, end, holdPoll, holdExchange, polled, exchanging, calls } = await approving(state);
      await polled;
      holdPoll();
      await exchanging;
      const given = jwt({ exp: NOW / 1000 + 9600 });
      expect(await link.give({ clientId: "oaiapp_1", accessToken: given, refreshToken: "given-refresh", scope: PLAN_SCOPE })).toEqual({ ok: true });
      holdExchange();
      expect(await end).toEqual({ ok: false, reason: "cancelled" });
      await settle();
      const sealed = new TextDecoder().decode(new Uint8Array(state.storage.sql.exec("SELECT sealed FROM own_link").toArray()[0]?.sealed as ArrayBuffer));
      expect(sealed).toContain("given-refresh");
      expect(sealed).not.toContain("minted-refresh");
      expect(revoked(calls)).toEqual(["minted-refresh"]);
    });
  });
});
