// A scripted MCP server and its documents in memory, for the custom connector tests: every request is recorded with its URL, headers and body, so a
// test can say which origins were reached and what travelled with the token.
import type { ApiFetch, ApiResponse } from "../connection.ts";

export interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

export interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export function reply(status: number, body: unknown, headers: Record<string, string> = {}): Reply {
  return { status, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", ...headers } };
}

export function asResponse(answer: Reply): ApiResponse {
  const bytes = new TextEncoder().encode(answer.body ?? "");
  const headers = answer.headers ?? {};
  return {
    status: answer.status,
    headers: {
      forEach: (callback) => {
        for (const [name, value] of Object.entries(headers)) {
          callback(value, name);
        }
      },
    },
    body: {
      getReader: () => {
        let done = false;
        return {
          read: async () => {
            if (done) {
              return { done: true as const };
            }
            done = true;
            return { done: false as const, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
  };
}

/** A fetch that answers each request by `route` and keeps every one it was asked; an address `route` has no answer for is a 404. */
export function fakeFetch(route: (seen: Seen) => Reply | undefined): { readonly fetch: ApiFetch; readonly seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: ApiFetch = async (url, init) => {
    const one: Seen = { url, method: init.method, headers: init.headers, body: typeof init.body === "string" ? init.body : undefined };
    seen.push(one);
    return asResponse(route(one) ?? reply(404, {}));
  };
  return { fetch, seen };
}

export const rpcResult = (id: unknown, result: unknown): string => JSON.stringify({ jsonrpc: "2.0", id, result });

/** The MCP server at `/mcp` of `host`: `initialize`, the notification, `tools/list` (`pages` in order) and `tools/call` (`call`). */
export function mcpRoute(options: {
  readonly pages?: readonly unknown[];
  readonly call?: (params: unknown, seen: Seen) => unknown;
  readonly info?: unknown;
  readonly extra?: (message: { readonly method?: string; readonly id?: number }) => Reply | undefined;
}): (seen: Seen) => Reply | undefined {
  let page = 0;
  return (seen) => {
    const message = seen.body === undefined ? {} : (JSON.parse(seen.body) as { method?: string; id?: number; params?: unknown });
    const special = options.extra?.(message);
    if (special !== undefined) {
      return special;
    }
    switch (message.method) {
      case "initialize":
        return reply(
          200,
          rpcResult(message.id, {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: options.info ?? { name: "demo", title: "Demo server" },
          }),
          { "mcp-session-id": "s-1" },
        );
      case "notifications/initialized":
        return { status: 202 };
      case "tools/list": {
        const result = options.pages?.[page++] ?? { tools: [] };
        return reply(200, rpcResult(message.id, result));
      }
      case "tools/call":
        return reply(200, rpcResult(message.id, options.call?.(message.params, seen) ?? { content: [{ type: "text", text: "ok" }] }));
      default:
        return undefined;
    }
  };
}
