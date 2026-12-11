// The door's events route in workerd: the signature and its window, the replay window, the app id, the challenge answered only after a good
// signature, 404 while the secrets are unset, and what is dropped or read as addressed to someone else.

import { describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import type { SlackInbound } from "./events.ts";
import { slackRoute, verifySlack } from "./ingress.ts";

const SECRET = "slack-test-signing-secret-0000";
const APP = "A0SYLO0001";
const TEAM = "T0TEAM0001";
const BOT = "U0BOT0001";
const NOW = 1_800_000_000_000;
const encoder = new TextEncoder();

async function signed(body: string, at = NOW / 1000, secret = SECRET): Promise<Request> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`v0:${at}:${body}`)));
  const signature = `v0=${[...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return new Request("https://edge.example.invalid/slack/events", {
    method: "POST",
    headers: { "x-slack-signature": signature, "x-slack-request-timestamp": String(at), "content-type": "application/json" },
    body,
  });
}

function callback(event: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "event_callback",
    api_app_id: APP,
    team_id: TEAM,
    event_id: "Ev0EVENT001",
    authorizations: [{ team_id: TEAM, user_id: BOT, is_bot: true, is_enterprise_install: false }],
    event,
    ...extra,
  });
}

const dm = { type: "message", channel_type: "im", channel: "D0DM000001", user: "U0USER0001", team: TEAM, user_team: TEAM, ts: "1800000000.000100", text: "hi" };
const mention = {
  type: "app_mention",
  channel: "C0CHAN0001",
  user: "U0USER0001",
  team: TEAM,
  user_team: TEAM,
  ts: "1800000000.000200",
  text: `<@${BOT}> hello`,
};

const env = { SLACK_SIGNING_SECRET: SECRET, SLACK_APP_ID: APP };

async function run(request: Request, config: Record<string, string> = env, now = NOW): Promise<{ response: Response; taken: SlackInbound[] }> {
  const taken: SlackInbound[] = [];
  const work: Promise<unknown>[] = [];
  const response = await slackRoute(
    request,
    config,
    (inbound) => {
      taken.push(inbound);
      return Promise.resolve();
    },
    (promise) => work.push(promise),
    now,
  );
  await Promise.all(work);
  return { response, taken };
}

describe("the signature", () => {
  it("refuses a missing, malformed, wrong-secret and tampered signature with 401, and a stale or future timestamp", async () => {
    const body = callback(dm);
    const bare = new Request("https://edge.example.invalid/slack/events", { method: "POST", body });
    expect((await run(bare)).response.status).toBe(401);
    const badMac = await signed(body, NOW / 1000, "a-different-signing-secret-1");
    expect((await run(badMac)).response.status).toBe(401);
    const good = await signed(body);
    const tampered = new Request(good.url, { method: "POST", headers: good.headers, body: body.replace("hi", "ho") });
    expect((await run(tampered)).response.status).toBe(401);
    expect((await run(await signed(body, NOW / 1000 - 301))).response.status).toBe(401);
    expect((await run(await signed(body, NOW / 1000 + 301))).response.status).toBe(401);
    const sloppy = new Request(good.url, { method: "POST", headers: { ...Object.fromEntries(good.headers), "x-slack-signature": "v0=zz" }, body });
    expect((await run(sloppy)).response.status).toBe(401);
    expect((await run(await signed(body, NOW / 1000 - 299))).response.status).toBe(200);
  });
  it("reports which check failed only to the caller of verifySlack, in the order signature then time", async () => {
    const request = await signed("{}", NOW / 1000 - 1000);
    expect(await verifySlack(SECRET, request.headers, "{}", NOW)).toBe("stale");
    expect(await verifySlack("a-different-signing-secret-1", request.headers, "{}", NOW)).toBe("forged");
  });
  it("answers url_verification with the challenge only after the signature passes", async () => {
    const body = JSON.stringify({ type: "url_verification", challenge: "challenge-value-for-the-test", token: "x" });
    const forged = await run(await signed(body, NOW / 1000, "a-different-signing-secret-1"));
    expect(forged.response.status).toBe(401);
    expect(await forged.response.text()).not.toContain("challenge-value");
    const ok = await run(await signed(body));
    expect(ok.response.status).toBe(200);
    expect(await ok.response.text()).toBe("challenge-value-for-the-test");
  });
});

describe("the route", () => {
  it("is not there while a secret is unset or malformed, signed or not", async () => {
    const request = await signed(JSON.stringify({ type: "url_verification", challenge: "c" }));
    for (const config of [
      {},
      { SLACK_SIGNING_SECRET: SECRET },
      { SLACK_APP_ID: APP },
      { SLACK_SIGNING_SECRET: "short", SLACK_APP_ID: APP },
      { SLACK_SIGNING_SECRET: SECRET, SLACK_APP_ID: "x" },
    ]) {
      expect((await run(request.clone(), config)).response.status).toBe(404);
    }
  });
  it("is the Worker's own route: 404 with no secrets in the environment", async () => {
    const answer = await worker.fetch(await signed("{}"), {} as EdgeEnv);
    expect(answer.status).toBe(404);
  });
  it("takes only POST on the events path and 404s every other slack path", async () => {
    expect((await run(new Request("https://edge.example.invalid/slack/events"))).response.status).toBe(405);
    expect((await run(new Request("https://edge.example.invalid/slack/nothing", { method: "POST", body: "{}" }))).response.status).toBe(404);
  });
  it("refuses an event for another app, and a body over the cap", async () => {
    const other = await run(await signed(callback(dm, { api_app_id: "A0OTHER001" })));
    expect(other.response.status).toBe(401);
    expect(other.taken).toEqual([]);
    const big = await run(await signed(callback({ ...dm, text: "x".repeat(300_000) })));
    expect(big.response.status).toBe(401);
  });
});

describe("what is taken", () => {
  it("takes a DM and an @mention with the workspace and sender from the signed body, and the mention taken out of the text", async () => {
    expect((await run(await signed(callback(dm)))).taken).toEqual([
      {
        kind: "message",
        eventId: "Ev0EVENT001",
        teamId: TEAM,
        channel: "D0DM000001",
        where: "dm",
        user: "U0USER0001",
        senderTeam: TEAM,
        ts: "1800000000.000100",
        text: "hi",
      },
    ]);
    expect((await run(await signed(callback({ ...mention, thread_ts: "1800000000.000100" })))).taken).toEqual([
      {
        kind: "message",
        eventId: "Ev0EVENT001",
        teamId: TEAM,
        channel: "C0CHAN0001",
        where: "channel",
        user: "U0USER0001",
        senderTeam: TEAM,
        ts: "1800000000.000200",
        threadTs: "1800000000.000100",
        text: "hello",
      },
    ]);
  });
  it("reads the bot's mention followed by another person's as another's Sylo, with no text kept; a mention elsewhere stays text", async () => {
    const other = await run(await signed(callback({ ...mention, text: `<@${BOT}> ask <@U0OTHER001> what are you on` })));
    expect(other.taken).toEqual([
      { kind: "other", eventId: "Ev0EVENT001", teamId: TEAM, channel: "C0CHAN0001", user: "U0USER0001", senderTeam: TEAM, ts: "1800000000.000200" },
    ]);
    const text = await run(await signed(callback({ ...mention, text: `<@${BOT}> summarise what <@U0OTHER001> said` })));
    expect(text.taken[0]).toMatchObject({ kind: "message", text: "summarise what <@U0OTHER001> said" });
  });
  it("drops bots, edits, deletes, other subtypes, a Slack Connect sender, a sender with no team, and enterprise installs", async () => {
    const dropped = [
      { ...dm, bot_id: "B0BOT00001" },
      { ...dm, subtype: "bot_message" },
      { ...dm, subtype: "message_changed" },
      { ...dm, subtype: "message_deleted" },
      { ...dm, edited: { user: "U0USER0001", ts: "1800000001.000000" } },
      { ...dm, user_team: "T0OTHER001" },
      { ...dm, team: "T0OTHER001" },
      { ...dm, user_team: undefined, team: undefined },
    ];
    for (const event of dropped) {
      const result = await run(await signed(callback(event)));
      expect(result.response.status).toBe(200);
      expect(result.taken).toEqual([]);
    }
    expect((await run(await signed(callback(dm, { is_enterprise_install: true })))).taken).toEqual([]);
  });
  it("ignores events the app does not take, and answers 200 to a body it cannot read", async () => {
    for (const event of [
      { type: "message", channel_type: "channel", channel: "C0CHAN0001", user: "U0USER0001", ts: "1800000000.000300", text: "no" },
      { type: "reaction_added" },
    ]) {
      const result = await run(await signed(callback(event)));
      expect([result.response.status, result.taken]).toEqual([200, []]);
    }
    expect((await run(await signed("not json"))).response.status).toBe(200);
  });
  it("takes an uninstall and a revoked token as the workspace's own event", async () => {
    expect((await run(await signed(callback({ type: "app_uninstalled" }, { event_time: 1_800_000_000 })))).taken).toEqual([
      { kind: "uninstalled", eventId: "Ev0EVENT001", teamId: TEAM, eventTime: 1_800_000_000_000 },
    ]);
    expect((await run(await signed(callback({ type: "tokens_revoked", tokens: { bot: ["U0BOT0001"] } }, { event_time: 1_800_000_000 })))).taken).toEqual([
      { kind: "revoked", eventId: "Ev0EVENT001", teamId: TEAM, eventTime: 1_800_000_000_000 },
    ]);
  });
  it("acknowledges before the handler finishes and survives a handler that throws", async () => {
    const work: Promise<unknown>[] = [];
    const response = await slackRoute(
      await signed(callback(dm)),
      env,
      () => Promise.reject(new Error("boom")),
      (promise) => work.push(promise),
      NOW,
    );
    expect(response.status).toBe(200);
    await expect(Promise.all(work)).resolves.toBeDefined();
  });
});
