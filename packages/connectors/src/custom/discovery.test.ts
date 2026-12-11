// Finding out what a custom address is (connectors spec, rule 121) against hostile documents: the fake fetch records every URL, so a test can say that nothing was sent to a refused origin.
import { describe, expect, test } from "vitest";
import { probe } from "./discovery.ts";
import { fakeFetch, mcpRoute, type Reply, reply, type Seen } from "./testing.ts";

const RUN = new AbortController().signal;
const OWN = ["sylo.im"];
const ENDPOINT = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";

interface World {
  resource?: unknown;
  meta?: unknown;
  metaStatus?: number;
  header?: string;
  big?: boolean;
  redirect?: boolean;
}

const META = {
  issuer: AUTH,
  authorization_endpoint: `${AUTH}/authorize`,
  token_endpoint: `${AUTH}/token`,
  revocation_endpoint: `${AUTH}/revoke`,
  registration_endpoint: `${AUTH}/register`,
  code_challenge_methods_supported: ["S256"],
};
const RESOURCE = { resource: ENDPOINT, authorization_servers: [AUTH], scopes_supported: ["mcp", "offline"] };

function resourceReply(w: World): Reply {
  return w.redirect === true ? { status: 302, headers: { location: "https://169.254.169.254/" } } : reply(200, w.resource ?? RESOURCE);
}

function metaReply(w: World): Reply {
  return w.big === true ? reply(200, `{"issuer":"${AUTH}","pad":"${"x".repeat(65_600)}"}`) : reply(w.metaStatus ?? 200, w.meta ?? META);
}

function world(w: World = {}): (seen: Seen) => Reply | undefined {
  const mcp = mcpRoute({ pages: [{ tools: [{ name: "a", inputSchema: { type: "object" } }] }] });
  const header = w.header ?? 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"';
  return (seen) => {
    if (seen.url === ENDPOINT) {
      return reply(401, {}, { "www-authenticate": header });
    }
    if (seen.url.includes("oauth-protected-resource")) {
      return resourceReply(w);
    }
    return seen.url.startsWith(`${AUTH}/.well-known/oauth-authorization-server`) ? metaReply(w) : mcp(seen);
  };
}

async function run(w: World = {}, url = ENDPOINT) {
  const server = fakeFetch(world(w));
  const result = await probe(url, { fetch: server.fetch, own: OWN }, RUN);
  return { result, urls: server.seen.map((each) => each.url) };
}

describe("probe", () => {
  test("a server with no sign-in is read with its tools", async () => {
    const server = fakeFetch(
      mcpRoute({ pages: [{ tools: [{ name: "a", inputSchema: { type: "object" } }] }], info: { name: "demo", title: "Demo\u0000 server" } }),
    );
    const result = await probe(ENDPOINT, { fetch: server.fetch, own: OWN }, RUN);
    expect(result).toMatchObject({ ok: true, endpoint: ENDPOINT, auth: { kind: "none" }, serverInfo: { name: "demo", title: "Demo server" } });
    expect(result.ok && result.tools?.tools.map((tool) => tool.tool)).toEqual(["a"]);
  });

  test("a 401 reads the protected resource and the authorization server and finds the sign-in", async () => {
    const { result, urls } = await run();
    expect(result).toMatchObject({
      ok: true,
      auth: {
        kind: "oauth",
        issuer: AUTH,
        authorize: `${AUTH}/authorize`,
        token: `${AUTH}/token`,
        revoke: `${AUTH}/revoke`,
        registration: `${AUTH}/register`,
        clientIdMetadata: false,
        scopes: ["mcp", "offline"],
        resource: ENDPOINT,
      },
    });
    expect(urls).toEqual([ENDPOINT, "https://mcp.example.com/.well-known/oauth-protected-resource/mcp", `${AUTH}/.well-known/oauth-authorization-server`]);
  });

  test("a client-metadata server says so", async () => {
    const { result } = await run({
      meta: {
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/a`,
        token_endpoint: `${AUTH}/t`,
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
      },
    });
    expect(result).toMatchObject({ ok: true, auth: { kind: "oauth", clientIdMetadata: true } });
  });

  test("with no header the well-known addresses are tried, the path's first", async () => {
    const { result, urls } = await run({ header: 'Bearer realm="x"' });
    expect(result.ok).toBe(true);
    expect(urls[1]).toBe("https://mcp.example.com/.well-known/oauth-protected-resource/mcp");
  });

  test("an address that fails the origin check sends nothing and ends nothing but itself", async () => {
    const { result, urls } = await run({}, "http://mcp.example.com/mcp");
    expect(result).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(urls).toEqual([]);
  });

  test("a header naming a private address ends the probe with no request to it", async () => {
    const { result, urls } = await run({ header: 'Bearer resource_metadata="https://10.0.0.1/meta"' });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
    expect(urls).toEqual([ENDPOINT]);
  });

  test("a token endpoint at a refused origin ends the probe", async () => {
    for (const bad of ["https://127.0.0.1/token", "http://auth.example.com/token", "https://auth.internal/token"]) {
      const { result, urls } = await run({
        meta: { issuer: AUTH, authorization_endpoint: `${AUTH}/a`, token_endpoint: bad, code_challenge_methods_supported: ["S256"] },
      });
      expect(result).toEqual({ ok: false, code: "not_mcp" });
      expect(urls.some((url) => url === bad)).toBe(false);
    }
  });

  test("an authorization server at a refused origin is never fetched", async () => {
    const { result, urls } = await run({ resource: { resource: ENDPOINT, authorization_servers: ["https://192.168.0.1"] } });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
    expect(urls.some((url) => url.includes("192.168.0.1"))).toBe(false);
  });

  test("a resource of another origin ends the probe before the authorization server is read", async () => {
    const { result, urls } = await run({ resource: { resource: "https://other.example.com/mcp", authorization_servers: [AUTH] } });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
    expect(urls.some((url) => url.startsWith(AUTH))).toBe(false);
  });

  test("an issuer that is not the one asked ends the probe", async () => {
    const { result } = await run({
      meta: {
        issuer: "https://evil.example.com",
        authorization_endpoint: `${AUTH}/a`,
        token_endpoint: `${AUTH}/t`,
        code_challenge_methods_supported: ["S256"],
      },
    });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
  });

  test.for([
    ["plain only", ["plain"]],
    ["none", undefined],
    ["empty", []],
  ] as const)("without S256 (%s) the probe ends", async ([, methods]) => {
    const { result } = await run({
      meta: { issuer: AUTH, authorization_endpoint: `${AUTH}/a`, token_endpoint: `${AUTH}/t`, code_challenge_methods_supported: methods },
    });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
  });

  test("a document over 65536 bytes ends the probe", async () => {
    expect(await run({ big: true })).toMatchObject({ result: { ok: false, code: "not_mcp" } });
  });

  test("a redirect is not followed", async () => {
    const { result, urls } = await run({ redirect: true });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
    expect(urls.some((url) => url.includes("169.254"))).toBe(false);
  });

  test("a document that is not JSON ends the probe", async () => {
    expect(await run({ resource: "<html>" })).toMatchObject({ result: { ok: false, code: "not_mcp" } });
  });

  test("an authorization server with no metadata at either address ends the probe", async () => {
    const { result, urls } = await run({ metaStatus: 404 });
    expect(result).toEqual({ ok: false, code: "not_mcp" });
    expect(urls.at(-1)).toBe(`${AUTH}/.well-known/openid-configuration`);
  });

  test("an answer that is not MCP is not kept", async () => {
    const server = fakeFetch(() => reply(200, "<html>hello</html>", { "content-type": "text/html" }));
    expect(await probe(ENDPOINT, { fetch: server.fetch, own: OWN }, RUN)).toEqual({ ok: false, code: "not_mcp" });
    const gone = fakeFetch(() => reply(404, {}));
    expect(await probe(ENDPOINT, { fetch: gone.fetch, own: OWN }, RUN)).toEqual({ ok: false, code: "not_mcp" });
  });

  test("a server that cannot be reached is unavailable", async () => {
    const down = fakeFetch(() => reply(503, {}));
    expect(await probe(ENDPOINT, { fetch: down.fetch, own: OWN }, RUN)).toEqual({ ok: false, code: "unavailable" });
  });
});
