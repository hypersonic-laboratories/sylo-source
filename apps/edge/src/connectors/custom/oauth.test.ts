// Signing in at a custom server (the connectors spec, rules 121 to 125): discovery, a client registered for this person, the consent page the device checks, the
// callback taken once with its `iss` held to the issuer, the code exchanged with `resource`, and a token that never leaves its own origin or reaches a log or a frame.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { checkCustomConsent } from "@sylo/connectors/custom/consent";
import { describe, expect, it } from "vitest";
import { syloStub } from "../../sylo.ts";
import { harness, json, mcpServer, type Reply, type Seen } from "./testing.ts";

const ENDPOINT = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";
const CALLBACK = "https://edge.example.net/oauth/callback";
const TOKEN = "access-canary-7731";
const REFRESH = "refresh-canary-9921";
const SOCKET = {} as WebSocket;
const META = {
  issuer: AUTH,
  authorization_endpoint: `${AUTH}/authorize`,
  token_endpoint: `${AUTH}/token`,
  revocation_endpoint: `${AUTH}/revoke`,
  registration_endpoint: `${AUTH}/register`,
  code_challenge_methods_supported: ["S256"],
};

function world() {
  const mcp = mcpServer({
    tools: [{ name: "lookup", description: "Reads", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
    auth: (seen) =>
      seen.headers.authorization === `Bearer ${TOKEN}`
        ? undefined
        : json(401, {}, { "www-authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' }),
    call: (seen) => `echo ${seen.headers.authorization}`,
  });
  return (seen: Seen): Reply | undefined => {
    if (seen.url.includes("oauth-protected-resource")) {
      return json(200, { resource: ENDPOINT, authorization_servers: [AUTH], scopes_supported: ["mcp"] });
    }
    if (seen.url.startsWith(`${AUTH}/.well-known/oauth-authorization-server`)) {
      return json(200, META);
    }
    if (seen.url === `${AUTH}/register`) {
      return json(201, { client_id: "client-for-this-person", token_endpoint_auth_method: "none" });
    }
    if (seen.url === `${AUTH}/token`) {
      return json(200, { access_token: TOKEN, token_type: "Bearer", expires_in: 3600, refresh_token: REFRESH });
    }
    return seen.url.startsWith("https://mcp.example.com/") ? mcp(seen) : undefined;
  };
}

describe("a server behind OAuth", () => {
  it("connects through the consent page, the callback and the exchange, with the token in the sealed record alone", async () => {
    await runInDurableObject(syloStub(env, `custom-oauth-${crypto.randomUUID()}`), async (_instance, state) => {
      const run = new AbortController().signal;
      const h = harness(state.storage, world());
      const port = h.custom.port();
      const proposed = await port.propose({ url: ENDPOINT, by: "person" }, run);
      expect(proposed).toMatchObject({ ok: true, proposal: { endpointHost: "mcp.example.com", authHost: "auth.example.com", tools: 0 } });

      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const consent = h.sent.find((frame) => frame.type === "custom_consent");
      expect(consent).toBeDefined();
      const url = consent?.type === "custom_consent" ? consent.url : "";
      // What the device runs before it opens anything accepts it, and the page names the callback and the resource.
      expect(checkCustomConsent(url, { authOrigin: AUTH, callback: CALLBACK })).toEqual({ ok: true });
      const query = new URL(url).searchParams;
      expect(query.get("client_id")).toBe("client-for-this-person");
      expect(query.get("resource")).toBe(ENDPOINT);
      expect(query.get("code_challenge_method")).toBe("S256");
      expect(h.records.connections()).toEqual([]);
      const nonce = (query.get("state") ?? "").split(".")[1] ?? "";

      // A callback naming another issuer connects nothing, and the nonce is spent.
      expect(h.custom.callback({ nonce, code: "the-code", iss: "https://evil.example.org" })).toMatchObject({ ok: true });
      await h.settled();
      expect(h.records.connections()).toEqual([]);
      expect(h.sent.at(-1)).toMatchObject({ type: "account_result", connectId: "c1", outcome: "failed", code: "consent_failed" });
      // The flow is over, so the nonce is no longer this object's: the edge hands it to the connectors, which refuse it too.
      expect(h.custom.callback({ nonce, code: "the-code", iss: AUTH })).toBeUndefined();
      expect(h.seen.some((each) => each.url === `${AUTH}/token`)).toBe(false);
    });
  });

  it("exchanges once for the right issuer, calls with the token on the endpoint's origin alone and keeps it out of results, frames and logs", async () => {
    await runInDurableObject(syloStub(env, `custom-oauth-${crypto.randomUUID()}`), async (_instance, state) => {
      const run = new AbortController().signal;
      const h = harness(state.storage, world());
      const port = h.custom.port();
      const proposed = await port.propose({ url: ENDPOINT, by: "person" }, run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const consent = h.sent.find((frame) => frame.type === "custom_consent");
      const nonce = (new URL(consent?.type === "custom_consent" ? consent.url : "https://x.example").searchParams.get("state") ?? "").split(".")[1] ?? "";
      expect(h.custom.callback({ nonce, code: "the-code", iss: AUTH })).toMatchObject({ ok: true, returnKind: "web", connectId: "c1" });
      await h.settled();

      const exchange = h.seen.find((each) => each.url === `${AUTH}/token`);
      expect(exchange?.body).toContain("grant_type=authorization_code");
      expect(exchange?.body).toContain(`resource=${encodeURIComponent(ENDPOINT)}`);
      expect(exchange?.body).toContain("code_verifier=");
      expect(h.sent.at(-1)).toMatchObject({ type: "account_result", outcome: "connected", level: "act" });
      expect(h.records.connections()[0]?.level).toBe("act");
      expect(h.records.connections()).toMatchObject([
        { server: "x-mcp-example-com", auth: { kind: "oauth", issuer: AUTH, clientId: "client-for-this-person" }, access: TOKEN, refresh: REFRESH },
      ]);
      expect(h.records.snapshots()[0]?.record.tools.map((tool) => tool.tool)).toEqual(["lookup"]);

      // The server echoes the token it was given in its answer: the result has it taken out.
      const called = await port.call("x-mcp-example-com.lookup", {}, run);
      expect(called).toMatchObject({ ok: true });
      expect(JSON.stringify(called)).not.toContain(TOKEN);
      // The token went to the endpoint's origin and no other, and to nothing logged, framed or written in the clear.
      for (const each of h.seen.filter((one) => one.headers.authorization !== undefined)) {
        expect(new URL(each.url).origin).toBe("https://mcp.example.com");
      }
      expect(JSON.stringify(h.sent)).not.toContain(TOKEN);
      expect(JSON.stringify(h.sent)).not.toContain(REFRESH);
      expect(h.logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${REFRESH}|example\\.com`));
      for (const change of h.changes) {
        expect(change).not.toContain(TOKEN);
      }
    });
  });

  it("refuses a server that offers no way to register a client", async () => {
    await runInDurableObject(syloStub(env, `custom-oauth-${crypto.randomUUID()}`), async (_instance, state) => {
      const run = new AbortController().signal;
      const route = world();
      const h = harness(state.storage, (seen) =>
        seen.url.startsWith(`${AUTH}/.well-known/oauth-authorization-server`) ? json(200, { ...META, registration_endpoint: undefined }) : route(seen),
      );
      const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      expect(h.sent.at(-1)).toEqual({ type: "account_result", connectId: "c1", outcome: "failed", code: "registration_unavailable" });
      expect(h.sent.some((frame) => frame.type === "custom_consent")).toBe(false);
    });
  });
});
