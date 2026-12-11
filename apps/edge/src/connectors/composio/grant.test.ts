// The grant of a Slack connection read from Slack itself before an account is sealed (connectors rule 71, 1.31): a level's config is the operator's claim,
// and what Slack granted is the fact. A token whose scopes are outside the level's table, or a bot's, never becomes a connection.
import { CallFailure, type ProviderResponse } from "@sylo/connectors/connection";
import { connectorFor } from "@sylo/connectors/providers";
import { levelScopes } from "@sylo/connectors/scopes";
import { describe, expect, it } from "vitest";
import { type ComposioAccounts, checkGrant, verifyAccount, wasAsked } from "./accounts.ts";
import type { ComposioAccountState } from "./client.ts";

const USER = "user-grant-test";
const ACCOUNT = "ca_grant_test";
const AUTH = "ac_slack_read";
const RUN = new AbortController().signal;

const SLACK = connectorFor("slack");
const GMAIL = connectorFor("gmail");
if (SLACK?.composio === undefined || GMAIL?.composio === undefined) {
  throw new Error("no slack or gmail binding");
}
const SLACK_BINDING = SLACK.composio;

function listed(toolkit: string): ComposioAccountState {
  return { id: ACCOUNT, status: "ACTIVE", toolkit, authConfig: AUTH, managed: true, configDisabled: false, disabled: false };
}

/** A client that lists the one account and answers every proxy request with `answer`, keeping what it was asked. */
function client(toolkit: string, answer: ProviderResponse | CallFailure): ComposioAccounts & { readonly asked: string[] } {
  const asked: string[] = [];
  const fake = {
    asked,
    list: () => Promise.resolve([listed(toolkit)]),
    identify: (request: { readonly url: string }) => {
      asked.push(request.url);
      return answer instanceof CallFailure ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return fake as unknown as ComposioAccounts & { readonly asked: string[] };
}

const slackAnswer = (scopes: readonly string[] | undefined, body: Record<string, unknown> = { ok: true, user_id: "U1" }): ProviderResponse => ({
  status: 200,
  headers: scopes === undefined ? {} : { "x-oauth-scopes": scopes.join(",") },
  text: JSON.stringify(body),
  truncated: false,
});

const verify = (answer: ProviderResponse | CallFailure, level: "read" | "act") =>
  verifyAccount(
    client("slack", answer),
    {
      user: USER,
      account: ACCOUNT,
      returned: ACCOUNT,
      status: undefined,
      auth: AUTH,
      binding: SLACK_BINDING,
      name: "Slack",
      connection: "conn-grant-0000001",
      connector: "slack",
      level,
    },
    RUN,
  );

describe("the grant of a connection of a connector whose levels are held to a table", () => {
  const read = [...(levelScopes("slack", "read") ?? [])];
  const act = [...(levelScopes("slack", "act") ?? [])];

  it("seals a grant within its level's table, after one request to Slack's auth.test through the proxy", async () => {
    const asked = client("slack", slackAnswer(read));
    const verified = await verifyAccount(
      asked,
      {
        user: USER,
        account: ACCOUNT,
        returned: ACCOUNT,
        status: undefined,
        auth: AUTH,
        binding: SLACK_BINDING,
        name: "Slack",
        connection: "conn-grant-0000001",
        connector: "slack",
        level: "read",
      },
      RUN,
    );
    expect(verified).toEqual({ ok: true, subject: ACCOUNT, label: "Slack" });
    expect(asked.asked).toEqual(["https://slack.com/api/auth.test"]);
  });

  it("keeps a Read grant that carries a write scope, and says it is wider than the level", async () => {
    // a grant wider than the level is the normal state of Composio's shared app: it is sealed, never refused, and the verdict says only that the provider showed more
    expect(await verify(slackAnswer([...read, "chat:write"]), "read")).toEqual({ ok: true, subject: ACCOUNT, label: "Slack", wider: true });
    // the whole of Act's table is wider than Read's
    expect(await verify(slackAnswer(act), "read")).toEqual({ ok: true, subject: ACCOUNT, label: "Slack", wider: true });
    // a scope no table holds is kept the same way
    expect(await verify(slackAnswer([...read, "admin"]), "read")).toEqual({ ok: true, subject: ACCOUNT, label: "Slack", wider: true });
  });

  it("holds Act to Act's table: the full set is within it, and a scope outside it is wider", async () => {
    expect(await verify(slackAnswer(act), "act")).toEqual({ ok: true, subject: ACCOUNT, label: "Slack" });
    expect(await verify(slackAnswer([...act, "admin"]), "act")).toMatchObject({ ok: true, wider: true });
  });

  it("refuses a bot's token, whatever scopes it lists: it is no person's grant, which no tool of the connector can use", async () => {
    expect(await verify(slackAnswer(read, { ok: true, user_id: "U1", bot_id: "B1" }), "read")).toEqual({ ok: false, code: "grant_beyond", held: true });
    expect(await verify(slackAnswer(read, { ok: true, user_id: "U1", team_id: "T1", bot_id: "B1" }), "read")).toEqual({
      ok: false,
      code: "grant_beyond",
      held: true,
      subject: "T1:U1",
    });
  });

  it("does not take what it cannot read for within: no scopes header, an error from Slack, or a truncated answer fails the connect, and is not called wide", async () => {
    expect(await verify(slackAnswer(undefined), "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    expect(await verify(slackAnswer(read, { ok: false, error: "invalid_auth" }), "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    // an empty list of scopes is no evidence of a narrow grant
    expect(await verify(slackAnswer([]), "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    expect(await verify({ ...slackAnswer(read), headers: { "x-oauth-scopes": " , ," } }, "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    expect(await verify({ ...slackAnswer(read), truncated: true }, "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    expect(await verify({ ...slackAnswer(read), status: 500 }, "read")).toEqual({ ok: false, code: "account_unknown", held: true });
    expect(await verify(new CallFailure("unavailable"), "read")).toEqual({ ok: false, code: "unavailable", held: true });
  });

  it("names the account by who Slack says the grant is of, so the same person at another level is the same account", async () => {
    const who = { ok: true, user_id: "U1", team_id: "T1" };
    expect(await verify(slackAnswer(read, who), "read")).toEqual({ ok: true, subject: "T1:U1", label: "Slack" });
    expect(await verify(slackAnswer(act, who), "act")).toEqual({ ok: true, subject: "T1:U1", label: "Slack" });
    // without both members it is Composio's account id, as before
    expect(await verify(slackAnswer(read, { ok: true, user_id: "U1" }), "read")).toMatchObject({ ok: true, subject: ACCOUNT });
  });

  it("reads nothing for a connector that has no table of scopes", async () => {
    const asked = client("gmail", slackAnswer(["anything"]));
    expect(
      await checkGrant(
        asked,
        { connector: "gmail", level: "read", account: { account: ACCOUNT, user: USER, auth: AUTH }, binding: GMAIL.composio as never, connection: "c" },
        RUN,
      ),
    ).toBeUndefined();
    expect(asked.asked).toEqual([]);
  });
});

describe("whether a grant check that threw asked anything", () => {
  it("counts a request the provider or Composio failed to answer, and not one Sylo's own cap kept from leaving", () => {
    expect(wasAsked(new CallFailure("unavailable"))).toBe(true);
    expect(wasAsked(new CallFailure("limit_reached"))).toBe(true);
    expect(wasAsked(new CallFailure("limit_reached", { unsent: true, limit: "minute" }))).toBe(false);
    expect(wasAsked(new CallFailure("limit_reached", { unsent: true, limit: "account" }))).toBe(false);
  });
});
