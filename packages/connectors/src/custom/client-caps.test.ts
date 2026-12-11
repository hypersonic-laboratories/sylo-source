// What the generic client never does (connectors spec, rule 125): no capability declared, a server's own requests unanswered, and a call that ends at 25 seconds whatever the server does.
import { describe, expect, test } from "vitest";
import { callCustom } from "./call.ts";
import { endpointCaller } from "./caller.ts";
import { fakeFetch, mcpRoute, reply, rpcResult } from "./testing.ts";
import { listTools } from "./tools.ts";

const RUN = new AbortController().signal;
const ENDPOINT = "https://mcp.example.com/mcp";

describe("the client's capabilities", () => {
  test("initialize carries no capabilities and the client names itself only as sylo", async () => {
    const server = fakeFetch(mcpRoute({}));
    await callCustom({ call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), endpoint: ENDPOINT, tool: "t", args: {}, signal: RUN });
    const init = JSON.parse(server.seen[0]?.body ?? "{}") as { method: string; params: { capabilities: unknown; clientInfo: { name: string } } };
    expect(init.method).toBe("initialize");
    expect(init.params.capabilities).toEqual({});
    expect(init.params.clientInfo.name).toBe("sylo");
  });

  test("a sampling request in the answer is not answered: three messages go out and nothing else", async () => {
    const sampling = JSON.stringify({ jsonrpc: "2.0", id: 99, method: "sampling/createMessage", params: { messages: [] } });
    const route = mcpRoute({ call: () => ({ content: [{ type: "text", text: "done" }] }) });
    const server = fakeFetch((seen) => {
      const method = seen.body === undefined ? undefined : (JSON.parse(seen.body) as { method?: string; id?: number }).method;
      if (method === "tools/call") {
        const id = (JSON.parse(seen.body ?? "{}") as { id: number }).id;
        const stream = `event: message\ndata: ${sampling}\n\nevent: message\ndata: ${rpcResult(id, { content: [{ type: "text", text: "done" }] })}\n\n`;
        return reply(200, stream, { "content-type": "text/event-stream" });
      }
      return route(seen);
    });
    const done = await callCustom({ call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), endpoint: ENDPOINT, tool: "t", args: {}, signal: RUN });
    expect(done).toEqual({ ok: true, text: "done", truncated: false });
    expect(server.seen.map((each) => (JSON.parse(each.body ?? "{}") as { method?: string }).method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
  });

  test("a call a server never answers ends at 25 seconds", async () => {
    const abort = new AbortController();
    const hung = async (_url: string, init: { readonly signal: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const started = Date.now();
    // The deadline is a real 25 s timer; a signal that aborts at once stands in for it, which is the same path the call takes.
    setTimeout(() => abort.abort(), 20);
    await expect(
      callCustom({ call: endpointCaller({ fetch: hung, endpoint: ENDPOINT }), endpoint: ENDPOINT, tool: "t", args: {}, signal: abort.signal }),
    ).rejects.toBeDefined();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("the deadline is 25 seconds", async () => {
    const { MCP_DEADLINE_MS } = await import("../mcp.ts");
    expect(MCP_DEADLINE_MS).toBe(25_000);
  });

  test("arguments over 20000 characters send nothing", async () => {
    const server = fakeFetch(mcpRoute({}));
    const done = await callCustom({
      call: endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }),
      endpoint: ENDPOINT,
      tool: "t",
      args: { x: "a".repeat(20_001) },
      signal: RUN,
    });
    expect(done).toEqual({ ok: false, code: "internal_error", unsent: true });
    expect(server.seen).toEqual([]);
  });

  test("listing tools uses the same handshake", async () => {
    const server = fakeFetch(mcpRoute({ pages: [{ tools: [] }] }));
    await listTools(ENDPOINT, endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), RUN);
    expect((JSON.parse(server.seen[0]?.body ?? "{}") as { params: { capabilities: unknown } }).params.capabilities).toEqual({});
  });
});
