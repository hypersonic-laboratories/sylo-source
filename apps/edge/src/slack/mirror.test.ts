// The poster and the thread reader (spec 3.4, 3.6): a reply goes only to the binding's channel and thread with that workspace's own bot, pings are
// neutralised, a credential shape and an unfurl never leave, nothing is posted after an unlink or an uninstall, and `conversations.replies` has one
// caller, which reads the principal's own binding within the caps.

import { SLACK_LIMITS, type SlackBinding } from "@sylo/slack/contract";
import { describe, expect, it } from "vitest";
import { type InstallRow, type InstallStore, type SlackFetch, sealToken } from "./installs.ts";
import type { LinkedAccount, LinkStore } from "./links.ts";
import { fetchContext, neutralisePings, outgoingText, postReply } from "./mirror.ts";
import { resolvePrincipal } from "./principal.ts";

const TEAM_A = "T0TEAMAAAA";
const TEAM_B = "T0TEAMBBBB";
const TOKEN_KEY = new Uint8Array(32).fill(7);
const BOT = "U0BOT0001";
const ACCOUNT = "A".repeat(43);
const binding: SlackBinding = { teamId: TEAM_A, channel: "C0CHAN0001", threadRoot: "1800000000.000100", slackUser: "U0JACK0001" };

class Links implements LinkStore {
  readonly rows = new Map<string, LinkedAccount>([[`${TEAM_A}/U0JACK0001`, { account: "A".repeat(43), slackName: "jack" }]]);
  find(teamId: string, slackUser: string): Promise<LinkedAccount | undefined> {
    return Promise.resolve(this.rows.get(`${teamId}/${slackUser}`));
  }
  label(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  verify(): Promise<"gone"> {
    return Promise.resolve("gone");
  }
  putHalf(): Promise<boolean> {
    return Promise.resolve(false);
  }
  removeTeam(): Promise<void> {
    return Promise.resolve();
  }
}

interface Call {
  readonly method: string;
  readonly auth: string;
  readonly body: Record<string, unknown>;
}

async function world(replies: unknown[] = []) {
  const rows = new Map<string, InstallRow>();
  for (const team of [TEAM_A, TEAM_B]) {
    rows.set(team, {
      teamId: team,
      teamName: "x",
      appId: "A0SYLO0001",
      botUserId: BOT,
      botTokenCt: await sealToken(TOKEN_KEY, team, `xoxb-${team}-tokenvalue`),
      scopes: [],
      installedAt: 1,
    });
  }
  const store: InstallStore = {
    get: (team) => Promise.resolve(rows.get(team)),
    put: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    issueState: () => Promise.resolve(),
    takeState: () => Promise.resolve(false),
  };
  const calls: Call[] = [];
  const send: SlackFetch = (url, init) => {
    const method = url.split("/api/")[1] ?? url;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ method, auth: new Headers(init.headers).get("authorization") ?? "", body });
    if (method === "users.info") {
      return Promise.resolve(
        Response.json({ ok: true, user: { profile: { display_name: body.user === "U0JACK0001" ? "Jack Kim" : `Person ${String(body.user)}` } } }),
      );
    }
    if (method === "conversations.replies") {
      return Promise.resolve(Response.json({ ok: true, messages: replies }));
    }
    return Promise.resolve(Response.json({ ok: true, ts: "1800000009.000100" }));
  };
  const links = new Links();
  return { deps: { links, installs: { store, tokenKey: TOKEN_KEY }, send }, calls, rows, links };
}

describe("postReply", () => {
  it("posts only into the binding's channel and thread, as that workspace's own bot, with unfurling off", async () => {
    const { deps, calls } = await world();
    expect(await postReply(deps, ACCOUNT, binding, { seq: 4, text: "All **done**." })).toEqual({ ts: "1800000009.000100" });
    const post = calls.find((call) => call.method === "chat.postMessage");
    expect(post?.auth).toBe(`Bearer xoxb-${TEAM_A}-tokenvalue`);
    expect(post?.body).toMatchObject({
      channel: "C0CHAN0001",
      thread_ts: "1800000000.000100",
      text: "All *done*.",
      unfurl_links: false,
      unfurl_media: false,
      username: "Jack's Sylo",
    });
    // No call of the post carries another workspace's token.
    expect(calls.filter((call) => call.auth.includes(TEAM_B))).toEqual([]);
  });

  it("is plain Sylo in a DM, and takes status and fixed lines from the contract, never other words", async () => {
    const { deps, calls } = await world();
    await postReply(deps, ACCOUNT, { ...binding, channel: "D0DM000001" }, { fixed: "needs_app" });
    await postReply(deps, ACCOUNT, binding, { status: "reading <!channel>" });
    const posts = calls.filter((call) => call.method === "chat.postMessage");
    expect(posts[0]?.body.text).toBe("This needs you in the Sylo app.");
    expect(posts[0]?.body.username).toBeUndefined();
    expect(String(posts[1]?.body.text)).toContain("Working on it");
    expect(String(posts[1]?.body.text)).not.toContain("<!channel>");
  });

  it("neutralises channel, here, everyone and user-group pings, and replaces anything shaped like a credential", async () => {
    const pings = ["<!channel>", "<!here|here>", "<!everyone>", `<!subteam^${"S0123ABC"}|@team>`, "@channel", "@here"];
    expect(neutralisePings(pings.join(" and "))).not.toMatch(/<!|(?<!\u200b)@(channel|here|everyone)/u);
    const out = outgoingText(`<!channel> token xoxb-123456789012-abcdefghij and ghp_${"a".repeat(30)} <@U0JACK0001>`);
    expect(out).not.toContain("<!channel>");
    expect(out).not.toMatch(/xoxb|ghp_/u);
    expect(out).toContain("<@U0JACK0001>");
    const { deps, calls } = await world();
    await postReply(deps, ACCOUNT, binding, { seq: 1, text: "<!everyone> hi" });
    expect(String(calls.find((call) => call.method === "chat.postMessage")?.body.text)).not.toContain("<!everyone>");
    expect(outgoingText("x".repeat(10_000)).length).toBeLessThanOrEqual(SLACK_LIMITS.messageChars);
  });

  it("posts nothing after an unlink or an uninstall, and for a malformed binding", async () => {
    const { deps, calls, links, rows } = await world();
    links.rows.delete(`${TEAM_A}/U0JACK0001`);
    expect(await postReply(deps, ACCOUNT, binding, { seq: 1, text: "hi" })).toBe("dropped");
    links.rows.set(`${TEAM_A}/U0JACK0001`, { account: "A".repeat(43), slackName: "jack" });
    rows.delete(TEAM_A);
    expect(await postReply(deps, ACCOUNT, binding, { seq: 1, text: "hi" })).toBe("dropped");
    expect(await postReply(deps, ACCOUNT, { ...binding, channel: "../x" }, { seq: 1, text: "hi" })).toBe("dropped");
    expect(await postReply(deps, ACCOUNT, { ...binding, teamId: TEAM_B }, { seq: 1, text: "hi" })).toBe("dropped");
    expect(calls).toEqual([]);
  });

  it("posts nothing when the Slack user's link now belongs to another account", async () => {
    const { deps, calls, links } = await world();
    links.rows.set(`${TEAM_A}/U0JACK0001`, { account: "B".repeat(43), slackName: "someone else" });
    expect(await postReply(deps, ACCOUNT, binding, { seq: 1, text: "hi" })).toBe("dropped");
    expect(calls).toEqual([]);
  });

  it("drops a post to a thread that is gone and throws on a failure to retry", async () => {
    const { deps } = await world();
    const gone = {
      ...deps,
      send: ((url: string, init: RequestInit) =>
        url.endsWith("chat.postMessage") ? Promise.resolve(Response.json({ ok: false, error: "channel_not_found" })) : deps.send(url, init)) as SlackFetch,
    };
    expect(await postReply(gone, ACCOUNT, binding, { seq: 1, text: "hi" })).toBe("dropped");
    const failing = {
      ...deps,
      send: ((url: string, init: RequestInit) =>
        url.endsWith("chat.postMessage") ? Promise.resolve(Response.json({ ok: false, error: "ratelimited" })) : deps.send(url, init)) as SlackFetch,
    };
    await expect(postReply(failing, ACCOUNT, binding, { seq: 1, text: "hi" })).rejects.toThrow();
  });
});

describe("fetchContext", () => {
  const reply = (ts: string, user: string, text: string, more: Record<string, unknown> = {}) => ({ ts, user, text, ...more });

  it("reads the principal's own binding, marks a Sylo's post, leaves out the message being answered, and names people by display name", async () => {
    const { deps, calls } = await world([
      reply("1800000000.000100", "U0JACK0001", "root"),
      reply("1800000000.000150", BOT, "I did it", { username: "Hamed's Sylo", bot_id: "B0BOT00001" }),
      reply("1800000000.000200", "U0HAMED001", "ok"),
      reply("1800000000.000300", "U0JACK0001", "the current message"),
    ]);
    const principal = await resolvePrincipal({ teamId: TEAM_A, user: "U0JACK0001", senderTeam: TEAM_A }, deps.links);
    if (principal === undefined) {
      throw new Error("linked");
    }
    const items = await fetchContext(deps, principal, binding, "1800000000.000300");
    expect(items.map((item) => [item.name, item.text, item.sylo])).toEqual([
      ["Jack Kim", "root", undefined],
      ["Hamed's Sylo", "I did it", true],
      ["Person U0HAMED001", "ok", undefined],
    ]);
    expect(items[2]?.source).toBe(`slack:${TEAM_A}:U0HAMED001`);
    const read = calls.find((call) => call.method === "conversations.replies");
    expect(read?.body).toMatchObject({ channel: "C0CHAN0001", ts: "1800000000.000100" });
    expect(read?.auth).toBe(`Bearer xoxb-${TEAM_A}-tokenvalue`);
  });

  it("returns at most 30 messages and 8,000 characters, the newest ones", async () => {
    const many = Array.from({ length: 50 }, (_, i) => reply(`18000000${String(i).padStart(2, "0")}.000100`, "U0HAMED001", `m${i}`));
    const { deps } = await world(many);
    const principal = await resolvePrincipal({ teamId: TEAM_A, user: "U0JACK0001", senderTeam: TEAM_A }, deps.links);
    if (principal === undefined) {
      throw new Error("linked");
    }
    const items = await fetchContext(deps, principal, binding);
    expect(items).toHaveLength(SLACK_LIMITS.contextMessages);
    expect(items.at(-1)?.text).toBe("m49");
    const long = await world([reply("1800000001.000100", "U0HAMED001", "y".repeat(6000)), reply("1800000002.000100", "U0HAMED001", "z".repeat(6000))]);
    const again = await fetchContext(long.deps, principal, binding);
    expect(again.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(SLACK_LIMITS.contextChars);
  });

  it("refuses a binding that is not the principal's", async () => {
    const { deps } = await world();
    const principal = await resolvePrincipal({ teamId: TEAM_A, user: "U0JACK0001", senderTeam: TEAM_A }, deps.links);
    if (principal === undefined) {
      throw new Error("linked");
    }
    await expect(fetchContext(deps, principal, { ...binding, teamId: TEAM_B })).rejects.toThrow(RangeError);
    await expect(fetchContext(deps, principal, { ...binding, slackUser: "U0HAMED001" })).rejects.toThrow(RangeError);
  });

  it("is the only caller of conversations.replies", () => {
    // @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
    const sources: Record<string, string> = import.meta.glob("./*.ts", { query: "?raw", import: "default", eager: true });
    const holders = Object.entries(sources)
      .filter(([name, text]) => !name.endsWith(".test.ts") && text.includes('"conversations.replies"'))
      .map(([name]) => name);
    expect(holders).toEqual(["./mirror.ts"]);
    const posters = Object.entries(sources)
      .filter(([name, text]) => !name.endsWith(".test.ts") && text.includes('"chat.postMessage"'))
      .map(([name]) => name);
    expect(posters).toEqual(["./mirror.ts"]);
  });
});
