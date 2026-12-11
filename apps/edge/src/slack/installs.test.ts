// The install flow and the per-workspace token boundary: a token sealed for one workspace does not open as another, `slackApi` takes only a `TeamBot`
// and a post for one workspace never carries another's token, the callback names the workspace from Slack's answer and not its query, a state works
// once, an enterprise install and a foreign app are refused, an uninstall deletes the install, and no token, code or state reaches a log line.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlackInbound } from "./events.ts";
import { slackRoute } from "./ingress.ts";
import { type InstallRow, type InstallStore, type SlackFetch, sealToken, slackApi, teamBot } from "./installs.ts";

const SECRET = "slack-test-signing-secret-0000";
const APP = "A0SYLO0001";
const KEY = encodeBase64url(new Uint8Array(32).fill(7));
const TOKEN_KEY = new Uint8Array(32).fill(7);
const TEAM_A = "T0TEAMAAAA";
const TEAM_B = "T0TEAMBBBB";
const NOW = 1_800_000_000_000;
const TOKEN_A = "xoxb-1111-aaaa-secretA";
const TOKEN_B = "xoxb-2222-bbbb-secretB";
const env = {
  SLACK_SIGNING_SECRET: SECRET,
  SLACK_APP_ID: APP,
  SLACK_CLIENT_ID: "1234567890.1234567890",
  SLACK_CLIENT_SECRET: "client-secret-value-0000",
  SLACK_TOKEN_KEY: KEY,
};

class MemoryStore implements InstallStore {
  readonly rows = new Map<string, InstallRow>();
  readonly states = new Map<string, number>();
  get(teamId: string): Promise<InstallRow | undefined> {
    return Promise.resolve(this.rows.get(teamId));
  }
  put(row: InstallRow): Promise<void> {
    this.rows.set(row.teamId, row);
    return Promise.resolve();
  }
  remove(teamId: string): Promise<void> {
    this.rows.delete(teamId);
    return Promise.resolve();
  }
  issueState(hash: string, expiresAt: number): Promise<void> {
    this.states.set(hash, expiresAt);
    return Promise.resolve();
  }
  takeState(hash: string, now: number): Promise<boolean> {
    const expires = this.states.get(hash);
    this.states.delete(hash);
    return Promise.resolve(expires !== undefined && expires > now);
  }
}

function installRow(teamId: string, ct: string): InstallRow {
  return { teamId, teamName: "Acme", appId: APP, botUserId: "U0BOT0001", botTokenCt: ct, scopes: ["chat:write"], installedAt: NOW };
}

afterEach(() => vi.restoreAllMocks());

// @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
const SOURCES: Readonly<Record<string, string>> = import.meta.glob("./*.ts", { query: "?raw", import: "default", eager: true });
const sourcesOfTheDoor = () => SOURCES;

describe("sealed tokens", () => {
  it("opens for the team it was sealed for and not for another, even with the row copied under another team id", async () => {
    const store = new MemoryStore();
    const ct = await sealToken(TOKEN_KEY, TEAM_A, TOKEN_A);
    expect(ct).not.toContain("xoxb");
    store.rows.set(TEAM_A, installRow(TEAM_A, ct));
    store.rows.set(TEAM_B, installRow(TEAM_B, ct));
    expect(await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_A)).toBeDefined();
    expect(await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_B)).toBeUndefined();
    // A row that names another team than the one asked for is not opened either.
    store.rows.set(TEAM_B, installRow(TEAM_A, ct));
    expect(await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_B)).toBeUndefined();
    expect(await teamBot({ store, tokenKey: new Uint8Array(32).fill(8) }, TEAM_A)).toBeUndefined();
    expect(await teamBot({ store, tokenKey: TOKEN_KEY }, "T0NOROW001")).toBeUndefined();
  });

  it("gives a bot that shows its team and no token", async () => {
    const store = new MemoryStore();
    store.rows.set(TEAM_A, installRow(TEAM_A, await sealToken(TOKEN_KEY, TEAM_A, TOKEN_A)));
    const bot = await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_A);
    expect(JSON.stringify(bot)).toBe(`{"teamId":"${TEAM_A}"}`);
    expect(JSON.stringify({ ...bot })).not.toContain("xoxb");
  });
});

describe("slackApi", () => {
  it("does not type-check without a TeamBot", async () => {
    const send: SlackFetch = () => Promise.resolve(new Response("{}"));
    // @ts-expect-error a token string is not a TeamBot
    await expect(slackApi(TOKEN_A, "chat.postMessage", {}, send)).rejects.toThrow();
    // @ts-expect-error a look-alike object is not a TeamBot, and carries no token
    await expect(slackApi({ teamId: TEAM_A }, "chat.postMessage", {}, send)).rejects.toThrow();
  });

  it("posts for each workspace with that workspace's token alone, to the fixed base", async () => {
    const store = new MemoryStore();
    store.rows.set(TEAM_A, installRow(TEAM_A, await sealToken(TOKEN_KEY, TEAM_A, TOKEN_A)));
    store.rows.set(TEAM_B, installRow(TEAM_B, await sealToken(TOKEN_KEY, TEAM_B, TOKEN_B)));
    const calls: { url: string; auth: string | undefined }[] = [];
    const send: SlackFetch = (url, init) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization") ?? undefined });
      return Promise.resolve(Response.json({ ok: true, ts: "1.1" }));
    };
    const a = await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_A);
    const b = await teamBot({ store, tokenKey: TOKEN_KEY }, TEAM_B);
    if (a === undefined || b === undefined) {
      throw new Error("no bots");
    }
    await slackApi(a, "chat.postMessage", { channel: "C0CHAN0001", text: "hi" }, send);
    await slackApi(b, "chat.postMessage", { channel: "C0CHAN0002", text: "hi" }, send);
    expect(calls).toEqual([
      { url: "https://slack.com/api/chat.postMessage", auth: `Bearer ${TOKEN_A}` },
      { url: "https://slack.com/api/chat.postMessage", auth: `Bearer ${TOKEN_B}` },
    ]);
    await expect(slackApi(a, "../evil", {}, send)).rejects.toThrow(RangeError);
  });

  it("has one opener of a sealed token and one reader of an opened one", () => {
    const sources = sourcesOfTheDoor();
    const live = Object.entries(sources).filter(([name]) => !name.endsWith(".test.ts"));
    const count = (needle: string) => live.reduce((sum, [, text]) => sum + text.split(needle).length - 1, 0);
    expect(count("TeamBot.issue(")).toBe(1);
    expect(count("TeamBot.tokenOf(")).toBe(1);
    expect(count("crypto.subtle.decrypt(")).toBe(1);
  });

  it("is the only code that calls slack.com's API", () => {
    const sources = sourcesOfTheDoor();
    const holders = Object.entries(sources)
      .filter(([name, text]) => !name.endsWith(".test.ts") && text.includes("slack.com/api"))
      .map(([name]) => name);
    expect(holders).toEqual(["./installs.ts"]);
  });
});

interface Flow {
  readonly store: MemoryStore;
  readonly sent: { url: string; auth: string | undefined; body: string }[];
  readonly removed: string[];
}

function oauthAnswer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    app_id: APP,
    access_token: TOKEN_A,
    token_type: "bot",
    bot_user_id: "U0BOT0001",
    scope: "chat:write,im:history",
    team: { id: TEAM_A, name: "Acme" },
    enterprise: null,
    is_enterprise_install: false,
    ...overrides,
  };
}

function flow(answer: Record<string, unknown>, store = new MemoryStore()): { flow: Flow; go: (request: Request) => Promise<Response> } {
  const state: Flow = { store, sent: [], removed: [] };
  const send: SlackFetch = (url, init) => {
    state.sent.push({ url, auth: new Headers(init.headers).get("authorization") ?? undefined, body: String(init.body) });
    return Promise.resolve(Response.json(answer));
  };
  const go = (request: Request) =>
    slackRoute(
      request,
      env,
      () => Promise.resolve(),
      () => undefined,
      NOW,
      {
        store,
        send,
        onRemoved: (teamId) => {
          state.removed.push(teamId);
          return Promise.resolve();
        },
      },
    );
  return { flow: state, go };
}

async function begin(go: (request: Request) => Promise<Response>): Promise<{ state: string; cookie: string }> {
  const response = await go(new Request("https://edge.example.invalid/slack/install"));
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe("https://slack.com/oauth/v2/authorize");
  expect(location.searchParams.get("redirect_uri")).toBe("https://edge.example.invalid/slack/oauth/callback");
  expect(location.searchParams.get("scope")).toContain("chat:write");
  const state = location.searchParams.get("state") ?? "";
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toBe(`__Host-slack_install=${state}`);
  expect(response.headers.get("set-cookie")).toMatch(/Secure.*HttpOnly|HttpOnly.*Secure/u);
  return { state, cookie };
}

const callback = (query: string, cookie?: string) =>
  new Request(`https://edge.example.invalid/slack/oauth/callback?${query}`, { headers: cookie === undefined ? {} : { cookie } });

describe("the install flow", () => {
  it("is not there until every secret and a store exist", async () => {
    const request = () => new Request("https://edge.example.invalid/slack/install");
    const without = { ...env, SLACK_TOKEN_KEY: undefined } as unknown as Record<string, string>;
    expect(
      (
        await slackRoute(
          request(),
          without,
          () => Promise.resolve(),
          () => undefined,
          NOW,
          { store: new MemoryStore() },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await slackRoute(
          request(),
          env,
          () => Promise.resolve(),
          () => undefined,
          NOW,
        )
      ).status,
    ).toBe(404);
    const callbackRequest = new Request("https://edge.example.invalid/slack/oauth/callback?code=abc&state=x");
    expect(
      (
        await slackRoute(
          callbackRequest,
          env,
          () => Promise.resolve(),
          () => undefined,
          NOW,
        )
      ).status,
    ).toBe(404);
  });

  it("stores the token sealed under the team Slack returned, and ignores a team in the query", async () => {
    const { flow: seen, go } = flow(oauthAnswer());
    const { state, cookie } = await begin(go);
    const response = await go(callback(`code=abc.def&state=${state}&team=${TEAM_B}`, cookie));
    expect(response.status).toBe(200);
    expect([...seen.store.rows.keys()]).toEqual([TEAM_A]);
    const stored = seen.store.rows.get(TEAM_A);
    expect(stored?.botTokenCt).not.toContain("xoxb");
    expect(stored?.botUserId).toBe("U0BOT0001");
    expect(await teamBot({ store: seen.store, tokenKey: TOKEN_KEY }, TEAM_A)).toBeDefined();
    expect(await teamBot({ store: seen.store, tokenKey: TOKEN_KEY }, TEAM_B)).toBeUndefined();
    expect(seen.sent).toHaveLength(1);
    expect(seen.sent[0]?.url).toBe("https://slack.com/api/oauth.v2.access");
    expect(seen.sent[0]?.body).not.toContain(TEAM_B);
  });

  it("takes a state once, and only with its own cookie, and never an expired one", async () => {
    const { flow: seen, go } = flow(oauthAnswer());
    const { state, cookie } = await begin(go);
    expect((await go(callback(`code=abc&state=${state}`))).status).toBe(400);
    expect((await go(callback(`code=abc&state=${state}`, "__Host-slack_install=other"))).status).toBe(400);
    // The failed tries did not spend it: the cookie-less ones never reached the store.
    expect((await go(callback(`code=abc&state=${state}`, cookie))).status).toBe(200);
    expect((await go(callback(`code=abc&state=${state}`, cookie))).status).toBe(400);
    expect(seen.sent).toHaveLength(1);
    const late = await begin(go);
    for (const [hash] of seen.store.states) {
      seen.store.states.set(hash, NOW - 1);
    }
    expect((await go(callback(`code=abc&state=${late.state}`, late.cookie))).status).toBe(400);
  });

  it("refuses an enterprise install, a foreign app, a failed exchange and a refused consent, storing nothing", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [oauthAnswer({ is_enterprise_install: true, enterprise: { id: "E0ENT0001" } }), "code=abc"],
      [oauthAnswer({ enterprise: { id: "E0ENT0001" } }), "code=abc"],
      [oauthAnswer({ app_id: "A0OTHER001" }), "code=abc"],
      [{ ok: false, error: "invalid_code" }, "code=abc"],
      [oauthAnswer({ team: { id: "not-a-team" } }), "code=abc"],
      [oauthAnswer({ access_token: "xoxp-user" }), "code=abc"],
      [oauthAnswer(), "error=access_denied"],
    ];
    for (const [answer, query] of cases) {
      const { flow: seen, go } = flow(answer);
      const { state, cookie } = await begin(go);
      expect((await go(callback(`${query}&state=${state}`, cookie))).status).toBe(400);
      expect(seen.store.rows.size).toBe(0);
    }
  });

  it("replaces only its own workspace's row on a reinstall", async () => {
    const store = new MemoryStore();
    store.rows.set(TEAM_B, installRow(TEAM_B, await sealToken(TOKEN_KEY, TEAM_B, TOKEN_B)));
    const before = store.rows.get(TEAM_B);
    const first = flow(oauthAnswer(), store);
    let begun = await begin(first.go);
    await first.go(callback(`code=abc&state=${begun.state}`, begun.cookie));
    const firstCt = store.rows.get(TEAM_A)?.botTokenCt;
    const second = flow(oauthAnswer({ access_token: "xoxb-3333-cccc-secretC" }), store);
    begun = await begin(second.go);
    await second.go(callback(`code=abc&state=${begun.state}`, begun.cookie));
    expect(store.rows.get(TEAM_A)?.botTokenCt).not.toBe(firstCt);
    expect(store.rows.get(TEAM_B)).toBe(before);
  });

  it("writes no token, code, state or secret to any log line", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const { go } = flow(oauthAnswer());
    const { state, cookie } = await begin(go);
    await go(callback(`code=abc.def&state=${state}`, cookie));
    await go(callback(`code=abc.def&state=${state}`, cookie));
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [TOKEN_A, "abc.def", state, env.SLACK_CLIENT_SECRET, KEY, SECRET]) {
      expect(lines.join("\n")).not.toContain(secret);
    }
  });
});

const encoder = new TextEncoder();
async function signedEvent(event: Record<string, unknown>, eventTime: number | null = NOW / 1000): Promise<Request> {
  const body = JSON.stringify({ type: "event_callback", api_app_id: APP, team_id: TEAM_A, event_id: "Ev0EVENT001", event_time: eventTime ?? undefined, event });
  const key = await crypto.subtle.importKey("raw", encoder.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`v0:${NOW / 1000}:${body}`)));
  return new Request("https://edge.example.invalid/slack/events", {
    method: "POST",
    headers: {
      "x-slack-signature": `v0=${[...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
      "x-slack-request-timestamp": String(NOW / 1000),
    },
    body,
  });
}

describe("uninstalling", () => {
  it("deletes that workspace's install, and its links through the hook, on app_uninstalled and tokens_revoked", async () => {
    for (const type of ["app_uninstalled", "tokens_revoked"]) {
      const store = new MemoryStore();
      store.rows.set(TEAM_A, installRow(TEAM_A, await sealToken(TOKEN_KEY, TEAM_A, TOKEN_A)));
      store.rows.set(TEAM_B, installRow(TEAM_B, await sealToken(TOKEN_KEY, TEAM_B, TOKEN_B)));
      const removed: string[] = [];
      const taken: SlackInbound[] = [];
      const work: Promise<unknown>[] = [];
      const response = await slackRoute(
        await signedEvent({ type }),
        env,
        (inbound) => {
          taken.push(inbound);
          return Promise.resolve();
        },
        (promise) => work.push(promise),
        NOW,
        { store, onRemoved: (teamId) => void removed.push(teamId) as unknown as Promise<void> },
      );
      await Promise.all(work);
      expect(response.status).toBe(200);
      expect([...store.rows.keys()]).toEqual([TEAM_B]);
      expect(removed).toEqual([TEAM_A]);
      expect(taken).toEqual([]);
    }
  });

  it("ignores a removal older than the install it would delete, and one with no time: a replay cannot delete a fresh reinstall", async () => {
    for (const eventTime of [NOW / 1000 - 3600, null]) {
      const store = new MemoryStore();
      store.rows.set(TEAM_A, installRow(TEAM_A, await sealToken(TOKEN_KEY, TEAM_A, TOKEN_A)));
      const removed: string[] = [];
      const work: Promise<unknown>[] = [];
      await slackRoute(
        await signedEvent({ type: "app_uninstalled" }, eventTime),
        env,
        () => Promise.resolve(),
        (promise) => work.push(promise),
        NOW,
        { store, onRemoved: (teamId) => void removed.push(teamId) as unknown as Promise<void> },
      );
      await Promise.all(work);
      expect([...store.rows.keys()], String(eventTime)).toEqual([TEAM_A]);
      expect(removed).toEqual([]);
    }
  });

  it("refuses to delete on an unsigned event", async () => {
    const store = new MemoryStore();
    store.rows.set(TEAM_A, installRow(TEAM_A, "x".repeat(48)));
    const forged = await signedEvent({ type: "app_uninstalled" });
    const bad = new Request(forged.url, {
      method: "POST",
      headers: { "x-slack-signature": `v0=${"0".repeat(64)}`, "x-slack-request-timestamp": String(NOW / 1000) },
      body: await forged.text(),
    });
    expect(
      (
        await slackRoute(
          bad,
          env,
          () => Promise.resolve(),
          () => undefined,
          NOW,
          { store },
        )
      ).status,
    ).toBe(401);
    expect(store.rows.size).toBe(1);
  });
});
