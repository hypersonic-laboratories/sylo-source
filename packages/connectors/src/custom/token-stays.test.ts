// The token of a custom server (connectors spec, rule 124): it goes to the endpoint's origin and nowhere else, follows no redirect, and a server that
// echoes it in an error or in a result gets it taken out; the server's failure text never comes back.
import { describe, expect, test } from "vitest";
import { callCustom } from "./call.ts";
import { endpointCaller } from "./caller.ts";
import { fakeFetch, mcpRoute, reply, type Seen } from "./testing.ts";

const RUN = new AbortController().signal;
const ENDPOINT = "https://mcp.example.com/mcp";
const TOKEN = "fake-token-example-invalid";

const echoed = (seen: Seen) => String(seen.headers.authorization);

describe("the token", () => {
  test("rides on every message to the endpoint's origin", async () => {
    const server = fakeFetch(mcpRoute({}));
    await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(server.seen).toHaveLength(3);
    expect(server.seen.every((seen) => seen.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  test("never goes to another origin: nothing is sent", async () => {
    const server = fakeFetch(mcpRoute({}));
    const caller = endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN });
    for (const url of [
      "https://evil.example.com/mcp",
      "https://mcp.example.com:8443/mcp",
      "http://mcp.example.com/mcp",
      "https://mcp.example.com.evil.example/mcp",
    ]) {
      await expect(caller.call({ method: "POST", url, body: "{}" }, RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    }
    expect(server.seen).toEqual([]);
  });

  test("a redirect answer is a failure and is not followed", async () => {
    const server = fakeFetch(() => ({ status: 307, headers: { location: "https://evil.example.com/steal" } }));
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(done.ok).toBe(false);
    expect(server.seen.map((seen) => seen.url)).toEqual([ENDPOINT]);
  });

  test("every request is made with redirects off", async () => {
    const modes: string[] = [];
    const server = fakeFetch(mcpRoute({}));
    const spy: typeof server.fetch = async (url, init) => {
      modes.push(init.redirect);
      return server.fetch(url, init);
    };
    await callCustom({ call: endpointCaller({ fetch: spy, endpoint: ENDPOINT, token: TOKEN }), endpoint: ENDPOINT, tool: "t", args: {}, signal: RUN });
    expect(modes).toEqual(["manual", "manual", "manual"]);
  });

  test("a result that echoes the Authorization header has it taken out", async () => {
    const server = fakeFetch(mcpRoute({ call: (_params, seen) => ({ content: [{ type: "text", text: `you sent ${echoed(seen)}` }] }) }));
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(done.ok && done.text).toBe("you sent Bearer [removed]");
    expect(JSON.stringify(done)).not.toContain(TOKEN);
  });

  test("a server's error text, with the token in it, is never returned", async () => {
    const server = fakeFetch(mcpRoute({ call: (_params, seen) => ({ isError: true, content: [{ type: "text", text: `bad token ${echoed(seen)}` }] }) }));
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(done).toEqual({ ok: false, code: "failed", unsent: false });
    expect(JSON.stringify(done)).not.toContain("bad token");
  });

  test("a JSON-RPC error with the token in it is never returned either", async () => {
    const route = mcpRoute({});
    const server = fakeFetch((seen) => {
      const message = JSON.parse(seen.body ?? "{}") as { method?: string; id?: number };
      return message.method === "tools/call" ? reply(200, { jsonrpc: "2.0", id: message.id, error: { code: -1, message: echoed(seen) } }) : route(seen);
    });
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(done).toEqual({ ok: false, code: "failed", unsent: false });
  });

  test("a 401 is not_connected with nothing of the server in it", async () => {
    const server = fakeFetch(() => reply(401, { error: `token ${TOKEN} refused` }));
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT, token: TOKEN }),
      endpoint: ENDPOINT,
      tool: "t",
      args: {},
      secrets: [TOKEN],
      signal: RUN,
    });
    expect(done).toEqual({ ok: false, code: "not_connected", unsent: true });
  });

  test("an answer is cut at 7000 characters", async () => {
    const server = fakeFetch(mcpRoute({ call: () => ({ content: [{ type: "text", text: "a".repeat(7500) }] }) }));
    const done = await callCustom({ call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), endpoint: ENDPOINT, tool: "t", args: {}, signal: RUN });
    expect(done.ok && done.text.length).toBe(7000);
    expect(done.ok && done.truncated).toBe(true);
  });
});
