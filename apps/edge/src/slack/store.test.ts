// The install store over the backend's Slack routes: each call is the route the backend lists for the Slack class, a row is read back under the team
// id the edge asked with, a refusal throws without the body, and the store is not there until the backend and the gateway's own key are set.

import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendClient } from "../backend.ts";
import { testServer } from "../test-server.ts";
import { backendInstallStore, SlackBackend, slackBackend } from "./store.ts";

interface Sent {
  method: string;
  target: string;
  body: unknown;
}

function backendReturning(answers: (sent: Sent) => Response): { backend: SlackBackend; sent: Sent[] } {
  const sent: Sent[] = [];
  const client = {
    send(method: string, target: string, init: { body?: Uint8Array } = {}) {
      const one = { method, target, body: init.body === undefined ? undefined : JSON.parse(new TextDecoder().decode(init.body)) };
      sent.push(one);
      return Promise.resolve(answers(one));
    },
  } as unknown as BackendClient;
  return { backend: new SlackBackend(client), sent };
}

const CT = "x".repeat(48);

describe("the install store", () => {
  it("calls the Slack routes with the fields the backend takes, and reads a row back under the team asked for", async () => {
    const installed = { team_name: "Acme", app_id: "A0SYLO0001", bot_user_id: "U0BOT0001", bot_token_ct: CT, scopes: ["chat:write"], installed_at: 5 };
    const answers: Record<string, unknown> = { GET: { install: installed }, POST: { taken: true } };
    const { backend, sent } = backendReturning(({ method }) => Response.json(answers[method] ?? {}));
    const store = backendInstallStore(backend);
    await store.put({
      teamId: "T0TEAMAAAA",
      teamName: "Acme",
      appId: "A0SYLO0001",
      botUserId: "U0BOT0001",
      botTokenCt: CT,
      scopes: ["chat:write"],
      installedAt: 5,
    });
    expect(await store.get("T0TEAMAAAA")).toEqual({
      teamId: "T0TEAMAAAA",
      teamName: "Acme",
      appId: "A0SYLO0001",
      botUserId: "U0BOT0001",
      botTokenCt: CT,
      scopes: ["chat:write"],
      installedAt: 5,
    });
    await store.remove("T0TEAMAAAA");
    await store.issueState("h".repeat(43), 99);
    expect(await store.takeState("h".repeat(43), 1)).toBe(true);
    expect(sent).toEqual([
      {
        method: "PUT",
        target: "/v1/slack/installs/T0TEAMAAAA",
        body: { team_name: "Acme", app_id: "A0SYLO0001", bot_user_id: "U0BOT0001", bot_token_ct: CT, scopes: ["chat:write"] },
      },
      { method: "GET", target: "/v1/slack/installs/T0TEAMAAAA", body: undefined },
      { method: "DELETE", target: "/v1/slack/installs/T0TEAMAAAA", body: undefined },
      { method: "PUT", target: `/v1/slack/states/${"h".repeat(43)}`, body: { expires_at: 99 } },
      { method: "POST", target: `/v1/slack/states/${"h".repeat(43)}/take`, body: undefined },
    ]);
  });

  it("finds no row when the backend has none, and throws on a refusal without its body", async () => {
    const none = backendInstallStore(backendReturning(() => Response.json({})).backend);
    expect(await none.get("T0TEAMAAAA")).toBeUndefined();
    const refused = backendInstallStore(backendReturning(() => new Response("secret detail", { status: 403 })).backend);
    await expect(refused.get("T0TEAMAAAA")).rejects.toThrow(/403/u);
    await expect(refused.get("T0TEAMAAAA")).rejects.not.toThrow(/secret detail/u);
  });
});

describe("the gateway's backend client", () => {
  const module = {} as WebAssembly.Module;
  it("is not there without the backend, the environment or its own key", () => {
    const base = { SYLO_ENV: "staging", BACKEND_URL: "https://api.example.invalid", SLACK_SERVICE_KEY: `slack:${"A".repeat(43)}` };
    expect(slackBackend({ ...base, SLACK_SERVICE_KEY: undefined }, module)).toBeUndefined();
    expect(slackBackend({ ...base, SLACK_SERVICE_KEY: "slack:short" }, module)).toBeUndefined();
    expect(slackBackend({ ...base, BACKEND_URL: undefined }, module)).toBeUndefined();
    expect(slackBackend({ ...base, SYLO_ENV: "nowhere" }, module)).toBeUndefined();
    expect(slackBackend({ ...base, SYLO_ENV: "home" }, module)).toBeUndefined();
    // The edge's own key does not stand in for it.
    expect(slackBackend({ SYLO_ENV: "staging", BACKEND_URL: base.BACKEND_URL }, module)).toBeUndefined();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reaches a standalone server's backend through the binding its configuration makes, as an account's client does", async () => {
    const seen: string[] = [];
    const Backend = {
      fetch: async (input: RequestInfo | URL) => {
        seen.push(String(input));
        return Response.json({});
      },
    };
    const global = vi.spyOn(globalThis, "fetch");
    const env = {
      SYLO_ENV: "standalone",
      BACKEND_URL: "https://sylo.example.com",
      SLACK_SERVICE_KEY: `slack:${"A".repeat(43)}`,
      BACKEND: Backend,
      ...testServer().variables,
    };
    const backend = slackBackend(env, cryptoModule);
    if (backend === undefined) {
      throw new Error("a standalone server with the gateway's key has the client");
    }
    expect(await backendInstallStore(backend).get("T0TEAMAAAA")).toBeUndefined();
    expect(seen).toEqual(["https://sylo.example.com/v1/slack/installs/T0TEAMAAAA"]);
    expect(global).not.toHaveBeenCalled();
  });
});
