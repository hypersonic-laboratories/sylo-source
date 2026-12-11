// Two people's objects in one isolate (the connectors spec, section 5; AGENTS.md "One Durable Object per user"): each holds its own proposals, records and tools, so
// one person's proposal id connects nothing for another and one's tools are not the other's. The classes keep no module-scope state to share.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { syloStub } from "../../sylo.ts";
import { harness, json, mcpServer, type Reply, type Seen } from "./testing.ts";

const ENDPOINT = "https://mcp.example.com/mcp";
const SOCKET = {} as WebSocket;
const TOOLS = [{ name: "lookup", description: "Reads a page", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }];
const AUTH = "https://auth.example.com";
// a signal belongs to the object that made it, so each object makes its own
const run = (): AbortSignal => new AbortController().signal;

const results = (sent: readonly ServerFrame[]) => sent.filter((frame) => frame.type === "account_result");

const person = (label: string): string => `custom-iso-${label}-${crypto.randomUUID()}`;

/** A server behind OAuth whose registration hands out a new client each time. */
function oauthRoute(clients: { made: number }): (seen: Seen) => Reply | undefined {
  const mcp = mcpServer({
    tools: TOOLS,
    auth: () => json(401, {}, { "www-authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' }),
  });
  return (seen) => {
    if (seen.url.includes("oauth-protected-resource")) {
      return json(200, { resource: ENDPOINT, authorization_servers: [AUTH] });
    }
    if (seen.url.startsWith(`${AUTH}/.well-known/oauth-authorization-server`)) {
      return json(200, {
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (seen.url === `${AUTH}/register`) {
      clients.made += 1;
      return json(201, { client_id: `client-${clients.made}`, token_endpoint_auth_method: "none" });
    }
    return seen.url.startsWith("https://mcp.example.com/") ? mcp(seen) : undefined;
  };
}

describe("two people in one isolate", () => {
  it("do not share a proposal, a record or a tool", async () => {
    // A's proposal is made and connected in A's object; B's object then gets A's proposal id, as another person's frame could carry it.
    const idA = await runInDurableObject(syloStub(env, person("a")), async (_a, state) => {
      const a = harness(state.storage, mcpServer({ tools: TOOLS, call: () => "for a" }));
      const proposed = await a.custom.port().propose({ url: ENDPOINT, by: "person" }, run());
      const id = proposed.ok ? proposed.proposal.proposalId : "";
      await a.custom.connect(SOCKET, { type: "custom_connect", connectId: "a1", return: "web", proposalId: id });
      expect(a.records.connections()).toHaveLength(1);
      expect(await a.custom.port().call("x-demo-server.lookup", {}, run())).toMatchObject({ ok: true, text: "for a" });
      return id;
    });
    expect(idA).not.toBe("");
    await runInDurableObject(syloStub(env, person("b")), async (_b, state) => {
      const b = harness(state.storage, mcpServer({ tools: TOOLS, call: () => "for b" }));
      await b.custom.connect(SOCKET, { type: "custom_connect", connectId: "x1", return: "web", proposalId: idA });
      expect(b.records.connections()).toEqual([]);
      expect(results(b.sent).at(-1)).toMatchObject({ outcome: "failed", code: "not_found" });
      expect(b.custom.port().servers()).toEqual([]);
      // B cannot call the tool A connected: its snapshot has none, so nothing is sent.
      expect(await b.custom.port().call("x-demo-server.lookup", {}, run())).toMatchObject({ ok: false });
      expect(b.seen.filter((each) => each.body?.includes("tools/call"))).toEqual([]);
      const proposed = await b.custom.port().propose({ url: ENDPOINT, by: "person" }, run());
      expect(proposed.ok ? proposed.proposal.proposalId : idA).not.toBe(idA);
    });
  });

  it("get a client of their own at the same authorization server", async () => {
    const clients = { made: 0 };
    const clientOf = (label: string): Promise<string | null> =>
      runInDurableObject(syloStub(env, person(label)), async (_object, state) => {
        const h = harness(state.storage, oauthRoute(clients));
        const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, run());
        await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
        const consent = h.sent.find((frame) => frame.type === "custom_consent");
        return consent?.type === "custom_consent" ? new URL(consent.url).searchParams.get("client_id") : null;
      });
    expect(await clientOf("c")).toBe("client-1");
    expect(await clientOf("d")).toBe("client-2");
  });
});
