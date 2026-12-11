// The browser half of the link (spec 2.6): the start binds a state and a nonce to this browser, and the callback stores the Slack half only from an ID
// token Slack signed for this app and this browser's nonce, with the workspace and person the token's own claims name. It writes no link and resolves
// no account, and a query's `team` or `user` is never read.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { slackRoute } from "./ingress.ts";
import type { SlackFetch } from "./installs.ts";
import type { LinkStore, SlackHalf } from "./links.ts";

const SECRET = "slack-test-signing-secret-0000";
const APP = "A0SYLO0001";
const CLIENT = "1234567890.1234567890";
const NOW = 1_800_000_000_000;
const env = {
  SLACK_SIGNING_SECRET: SECRET,
  SLACK_APP_ID: APP,
  SLACK_CLIENT_ID: CLIENT,
  SLACK_CLIENT_SECRET: "client-secret-value-0000",
  SLACK_TOKEN_KEY: encodeBase64url(new Uint8Array(32).fill(7)),
};
const encoder = new TextEncoder();

let signer: CryptoKeyPair;
let rogue: CryptoKeyPair;
let jwk: JsonWebKey;
beforeAll(async () => {
  const make = () =>
    crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, [
      "sign",
      "verify",
    ]) as Promise<CryptoKeyPair>;
  signer = await make();
  rogue = await make();
  jwk = (await crypto.subtle.exportKey("jwk", signer.publicKey)) as JsonWebKey;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const b64 = (value: unknown) => encodeBase64url(encoder.encode(JSON.stringify(value)));

async function idToken(claims: Record<string, unknown>, key: CryptoKey = signer.privateKey): Promise<string> {
  const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
  const body = b64({
    iss: "https://slack.com",
    aud: CLIENT,
    exp: NOW / 1000 + 600,
    sub: "U0JACK0001",
    "https://slack.com/team_id": "T0TEAMAAAA",
    "https://slack.com/user_id": "U0JACK0001",
    "https://slack.com/team_name": "Acme",
    name: "Jack Kim",
    ...claims,
  });
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(`${head}.${body}`)));
  return `${head}.${body}.${encodeBase64url(signature)}`;
}

const CODE = "12345678";

class Halves implements LinkStore {
  readonly halves = new Map<string, SlackHalf>();
  readonly tries = new Map<string, number>();
  readonly burned = new Set<string>();
  shown: string | undefined = "j***@example.com";
  label(): Promise<string | undefined> {
    return Promise.resolve(this.shown);
  }
  verify(hash: string, code: string): Promise<"ok" | "wrong" | "gone"> {
    const tried = (this.tries.get(hash) ?? 0) + 1;
    if (this.burned.has(hash)) {
      return Promise.resolve("gone");
    }
    this.tries.set(hash, tried);
    if (code === CODE) {
      return Promise.resolve("ok");
    }
    if (tried >= 5) {
      this.burned.add(hash);
      return Promise.resolve("gone");
    }
    return Promise.resolve("wrong");
  }
  find(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  putHalf(hash: string, half: SlackHalf): Promise<boolean> {
    if (this.halves.has(hash)) {
      return Promise.resolve(false);
    }
    this.halves.set(hash, half);
    return Promise.resolve(true);
  }
  removeTeam(): Promise<void> {
    return Promise.resolve();
  }
}

function setup(token: (nonce: string) => Promise<string>, answer: Record<string, unknown> = {}) {
  const links = new Halves();
  const sent: { url: string; body: string; auth: string }[] = [];
  let nonce = "";
  const send: SlackFetch = async (url, init) => {
    sent.push({ url, body: String(init.body ?? ""), auth: new Headers(init.headers).get("authorization") ?? "" });
    if (url.endsWith("/openid/connect/keys")) {
      return Response.json({ keys: [{ ...jwk, kid: "k1", kty: "RSA" }] });
    }
    return Response.json({ ok: true, id_token: await token(nonce), ...answer });
  };
  const go = (request: Request) =>
    slackRoute(
      request,
      env,
      () => Promise.resolve(),
      () => undefined,
      NOW,
      {
        store: {
          get: () => Promise.resolve(undefined),
          put: () => Promise.resolve(),
          remove: () => Promise.resolve(),
          issueState: () => Promise.resolve(),
          takeState: () => Promise.resolve(false),
        },
        links,
        send,
      },
    );
  const post = (state: string, code: string, extra: { csrf?: string | null; cookie?: string | null; headers?: Record<string, string> } = {}) => {
    const csrf = extra.csrf === undefined ? "t".repeat(32) : extra.csrf;
    const cookie = extra.cookie === undefined ? `__Host-slack_link_csrf=${"t".repeat(32)}` : extra.cookie;
    return go(
      new Request("https://edge.example.invalid/slack/link/start", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie === null ? {} : { cookie }), ...extra.headers },
        body: new URLSearchParams({ state, code, ...(csrf === null ? {} : { csrf }) }).toString(),
      }),
    );
  };
  const start = async (state: string, code = CODE) => {
    const response = await post(state, code);
    const location = new URL(response.headers.get("location") ?? "https://none.invalid");
    nonce = location.searchParams.get("nonce") ?? "";
    return { response, location, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
  };
  const callback = (query: string, cookie?: string) =>
    go(new Request(`https://edge.example.invalid/slack/link/callback?${query}`, { headers: cookie === undefined ? {} : { cookie } }));
  return { links, sent, start, callback, go, post };
}

const STATE = "s".repeat(43);
const hashOf = async (state: string) => encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(state))));

describe("the link start", () => {
  it("sends the browser to Sign in with Slack with this browser's state and nonce, and bounds both to a cookie", async () => {
    const { start } = setup((nonce) => idToken({ nonce }));
    const { response, location, cookie } = await start(STATE);
    expect(response.status).toBe(303);
    expect(location.origin + location.pathname).toBe("https://slack.com/openid/connect/authorize");
    expect(location.searchParams.get("client_id")).toBe(CLIENT);
    expect(location.searchParams.get("scope")).toBe("openid profile");
    expect(location.searchParams.get("redirect_uri")).toBe("https://edge.example.invalid/slack/link/callback");
    expect(location.searchParams.get("state")).toBe(STATE);
    expect(cookie).toBe(`__Host-slack_link=${STATE}.${location.searchParams.get("nonce")}`);
    expect(response.headers.get("set-cookie")).toMatch(/Secure/u);
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly/u);
  });

  it("asks for the one-time code first: the form sets no cookie and goes nowhere, and a wrong code gets no redirect and no cookie", async () => {
    const { go, post, links } = setup((nonce) => idToken({ nonce }));
    const form = await go(new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}`));
    expect(form.status).toBe(200);
    expect(form.headers.get("location")).toBeNull();
    expect(form.headers.get("set-cookie")).not.toContain("__Host-slack_link=");
    expect(await form.text()).toContain('name="code"');
    const wrong = await post(STATE, "87654321");
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get("location")).toBeNull();
    expect(wrong.headers.get("set-cookie")).not.toContain("__Host-slack_link=");
    expect((await post(STATE, "abc")).status).toBe(400);
    expect(links.tries.size).toBe(1);
  });

  it("shows which account is being linked, from the state alone, escaped, and echoes nothing from the URL; no page can be framed", async () => {
    const { go, post, links } = setup((nonce) => idToken({ nonce }));
    links.shown = '<b onload="x">"j"</b>@example.com';
    const form = await go(new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}&label=evil&name=%3Cscript%3E`));
    const html = await form.text();
    expect(html).toContain("&#60;b onload=&#34;x&#34;&#62;&#34;j&#34;&#60;/b&#62;@example.com");
    expect(html).not.toContain("<b onload");
    expect(html).not.toContain("evil");
    expect(form.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(form.headers.get("x-frame-options")).toBe("DENY");
    // The same for a wrong code's page, a refusal page and the callback's pages.
    const wrong = await post(STATE, "87654321");
    expect(wrong.headers.get("x-frame-options")).toBe("DENY");
    expect(wrong.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    const bad = await go(new Request("https://edge.example.invalid/slack/link/start?state=%3Cscript%3E"));
    expect(bad.headers.get("x-frame-options")).toBe("DENY");
    expect(await bad.text()).not.toContain("<script>");
    const spent = await go(new Request("https://edge.example.invalid/slack/link/callback?state=x"));
    expect(spent.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    // A state that is gone has no label, and so no form.
    links.shown = undefined;
    expect((await go(new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}`))).status).toBe(400);
  });

  it("refuses a cross-site auto-submit and burns nothing: no token, a wrong token, a foreign origin or fetch site", async () => {
    const { post, links } = setup((nonce) => idToken({ nonce }));
    const forged = [
      post(STATE, CODE, { csrf: null, cookie: null }),
      post(STATE, CODE, { csrf: "a".repeat(32) }),
      post(STATE, CODE, { cookie: null }),
      post(STATE, CODE, { headers: { origin: "https://evil.example" } }),
      post(STATE, CODE, { headers: { "sec-fetch-site": "cross-site" } }),
      post(STATE, CODE, { headers: { "sec-fetch-site": "same-site" } }),
    ];
    for (const response of await Promise.all(forged)) {
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie") ?? "").not.toMatch(/__Host-slack_link=[A-Za-z0-9]/u);
    }
    // Nothing reached the backend's check, so no try was counted and no state burned.
    expect(links.tries.size).toBe(0);
    expect((await post(STATE, CODE, { headers: { origin: "https://edge.example.invalid", "sec-fetch-site": "same-origin" } })).status).toBe(303);
  });

  it("gives each rendered form its own token in a strict, http-only cookie, echoed in the form", async () => {
    const { go } = setup((nonce) => idToken({ nonce }));
    const seen = new Set<string>();
    for (let i = 0; i < 2; i += 1) {
      const form = await go(new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}`));
      const cookie = form.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/SameSite=Strict/u);
      expect(cookie).toMatch(/HttpOnly/u);
      const token = cookie.match(/__Host-slack_link_csrf=([^;]+)/u)?.[1] ?? "";
      expect(await form.text()).toContain(`name="csrf" value="${token}"`);
      seen.add(token);
    }
    expect(seen.size).toBe(2);
  });

  it("burns the state on the fifth wrong code, so even the right code no longer works", async () => {
    const { post } = setup((nonce) => idToken({ nonce }));
    for (let i = 0; i < 4; i += 1) {
      expect((await post(STATE, "00000000")).status).toBe(400);
    }
    expect((await post(STATE, "00000000")).status).toBe(400);
    const right = await post(STATE, CODE);
    expect(right.status).toBe(400);
    expect(right.headers.get("location")).toBeNull();
  });

  it("gives a forwarded link nothing: without the code a victim's browser reaches no Slack and the callback stores no half", async () => {
    const { links, callback, go } = setup((nonce) => idToken({ nonce }));
    const form = await go(new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}`));
    expect(form.headers.get("set-cookie")).not.toContain("__Host-slack_link=");
    // Even a callback that Slack answered with the victim's identity needs the cookie only the right code earns.
    expect((await callback(`code=abc&state=${STATE}`)).status).toBe(400);
    expect(links.halves.size).toBe(0);
  });

  it("refuses a state that is not a state, and is not there without the store's link routes", async () => {
    const { go } = setup((nonce) => idToken({ nonce }));
    expect((await go(new Request("https://edge.example.invalid/slack/link/start?state=short"))).status).toBe(400);
    const bare = await slackRoute(
      new Request(`https://edge.example.invalid/slack/link/start?state=${STATE}`),
      env,
      () => Promise.resolve(),
      () => undefined,
      NOW,
    );
    expect(bare.status).toBe(404);
  });
});

describe("the link callback", () => {
  it("stores the workspace and person the ID token names, ignoring a team or user in the query, once", async () => {
    const { links, start, callback, sent } = setup((nonce) => idToken({ nonce }));
    const { cookie } = await start(STATE);
    const response = await callback(`code=abc.def&state=${STATE}&team=T0TEAMBBBB&user=U0EVIL0001&team_id=T0TEAMBBBB`, cookie);
    expect(response.status).toBe(200);
    expect([...links.halves.values()]).toEqual([{ teamId: "T0TEAMAAAA", slackUser: "U0JACK0001", slackName: "Jack Kim", teamName: "Acme" }]);
    expect([...links.halves.keys()]).toEqual([await hashOf(STATE)]);
    const exchange = sent.find((one) => one.url.endsWith("openid.connect.token"));
    expect(exchange?.body).not.toContain("T0TEAMBBBB");
    expect(exchange?.auth).toMatch(/^Basic /u);
    // A second callback for the same state stores nothing more.
    const again = await callback(`code=abc.def&state=${STATE}`, cookie);
    expect(again.status).toBe(400);
    expect(links.halves.size).toBe(1);
  });

  it("needs the cookie this browser started with, and the state in the query to be its own", async () => {
    const { links, start, callback } = setup((nonce) => idToken({ nonce }));
    const { cookie } = await start(STATE);
    expect((await callback(`code=abc&state=${STATE}`)).status).toBe(400);
    expect((await callback(`code=abc&state=${"t".repeat(43)}`, cookie)).status).toBe(400);
    expect((await callback(`code=abc&state=${STATE}`, `__Host-slack_link=${"t".repeat(43)}.${cookie.split(".")[1]}`)).status).toBe(400);
    expect((await callback(`error=access_denied&state=${STATE}`, cookie)).status).toBe(400);
    expect(links.halves.size).toBe(0);
  });

  it.each([
    ["a token signed by another key", (nonce: string) => idToken({ nonce }, rogue.privateKey)],
    ["a token for another app", (nonce: string) => idToken({ nonce, aud: "999.999999" })],
    ["a token from another issuer", (nonce: string) => idToken({ nonce, iss: "https://evil.example" })],
    ["a token for another browser's nonce", () => idToken({ nonce: "n".repeat(22) })],
    ["an expired token", (nonce: string) => idToken({ nonce, exp: NOW / 1000 - 3600 })],
    ["a token with no workspace", (nonce: string) => idToken({ nonce, "https://slack.com/team_id": undefined })],
    ["a token whose person is not its subject", (nonce: string) => idToken({ nonce, sub: "U0OTHER001" })],
    ["a token with no signature", async (nonce: string) => `${(await idToken({ nonce })).split(".").slice(0, 2).join(".")}.`],
    ["an unsigned alg none token", async (nonce: string) => `${b64({ alg: "none" })}.${b64({ nonce })}.`],
  ])("stores nothing for %s", async (_name, token) => {
    const { links, start, callback } = setup(token);
    const { cookie } = await start(STATE);
    expect((await callback(`code=abc&state=${STATE}`, cookie)).status).toBe(400);
    expect(links.halves.size).toBe(0);
  });

  it("stores nothing when Slack refuses the code", async () => {
    const { links, start, callback } = setup((nonce) => idToken({ nonce }), { ok: false, error: "invalid_code" });
    const { cookie } = await start(STATE);
    expect((await callback(`code=abc&state=${STATE}`, cookie)).status).toBe(400);
    expect(links.halves.size).toBe(0);
  });

  it("is a GET only", async () => {
    const { go } = setup((nonce) => idToken({ nonce }));
    expect((await go(new Request("https://edge.example.invalid/slack/link/callback", { method: "POST" }))).status).toBe(405);
  });
});
