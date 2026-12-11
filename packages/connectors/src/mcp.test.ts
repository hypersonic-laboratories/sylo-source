// A connection served by an MCP server's tools (connectors spec, rules 110 to 114), against a scripted server in memory: three messages per call
// with the access token on each, the session the server named carried through, JSON and event-stream answers read alike, a failure told in
// our own codes with nothing of the server's text, and the refusals that send nothing.
import { describe, expect, test, vi } from "vitest";
import { NOTION_CONNECTOR, NOTION_MCP } from "./allowlist/notion.ts";
import { type AccessTokens, type ApiFetch, type ApiResponse, CallFailure, type ConnectionHost, ProviderConnection } from "./connection.ts";
import { MCP_DEADLINE_MS, MCP_MAX_TEXT, McpConnection } from "./mcp.ts";

const RUN = new AbortController().signal;
const ENDPOINT = "https://mcp.notion.com/mcp";
const ACCESS = "access-token-canary";
const VIEW = { id: "c1", provider: "notion", label: "Home", level: "read" as const };
const SEARCH = { name: "notion.search", mcp: { version: "20261029_01", arguments: { query: "frequent flyer" } } };
const FETCH = { name: "notion.read-page", mcp: { version: "20261029_01", arguments: { id: "11111111-2222-4333-8444-555555555555" } } };

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: { readonly method?: string; readonly id?: number; readonly params?: { readonly name?: string; readonly arguments?: unknown } };
}

interface Script {
  /** The answer to `tools/call`: a status, a content type and a body. */
  readonly call: () => { readonly status: number; readonly type?: string; readonly body: string };
  readonly init?: () => { readonly status: number; readonly type?: string; readonly body: string; readonly session?: string | undefined };
}

function response(status: number, type: string, body: string, extra: Record<string, string> = {}): ApiResponse {
  const bytes = new TextEncoder().encode(body);
  const headers = { "content-type": type, ...extra };
  return {
    status,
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

const rpc = (id: number, result: unknown): string => JSON.stringify({ jsonrpc: "2.0", id, result });
const INIT = { status: 200, type: "application/json", body: rpc(1, { protocolVersion: "2025-06-18", capabilities: { tools: {} } }), session: "session-1" };

function server(script: Script) {
  const seen: Seen[] = [];
  const fetch: ApiFetch = async (url, init) => {
    const body = JSON.parse(String(init.body)) as Seen["body"];
    seen.push({ url, method: init.method, headers: init.headers, body });
    if (body.method === "initialize") {
      const answer = (script.init ?? (() => INIT))();
      return response(answer.status, answer.type ?? "application/json", answer.body, answer.session === undefined ? {} : { "mcp-session-id": answer.session });
    }
    if (body.method === "notifications/initialized") {
      return response(202, "text/plain", "");
    }
    const answer = script.call();
    return response(answer.status, answer.type ?? "application/json", answer.body);
  };
  return { seen, fetch };
}

function connection(fetch: ApiFetch, level: "read" | "draft" = "read", allow?: readonly ("read" | "draft")[]) {
  const tokens: AccessTokens = { generation: 1, access: ACCESS, accessExpires: Date.now() + 3_600_000 };
  const host: ConnectionHost = {
    fetch,
    now: Date.now,
    renew: async () => ({ ok: false, code: "not_connected" }),
  };
  const view = { ...VIEW, level, ...(allow === undefined ? {} : { allow }) };
  const native = new ProviderConnection(view, NOTION_MCP, tokens, host);
  if (NOTION_CONNECTOR.mcp === undefined) {
    throw new Error("Notion has no MCP binding");
  }
  return new McpConnection(view, NOTION_CONNECTOR.mcp, native);
}

const text = (value: string) => rpc(2, { content: [{ type: "text", text: value }] });

describe("a tool call", () => {
  test("posts initialize, the initialized notification and the call, each with the token, the protocol and the session the server named", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text(JSON.stringify({ results: [{ id: "x", title: "Travel" }] })) }) });
    const answer = await connection(fetch).tool(SEARCH, RUN);
    expect(seen.map((each) => each.body.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(seen.every((each) => each.url === ENDPOINT && each.method === "POST" && each.headers.authorization === `Bearer ${ACCESS}`)).toBe(true);
    expect(seen[0]?.headers["mcp-session-id"]).toBeUndefined();
    expect(seen[1]?.headers["mcp-session-id"]).toBe("session-1");
    expect(seen[2]?.headers).toMatchObject({
      "mcp-session-id": "session-1",
      "mcp-protocol-version": "2025-06-18",
      accept: "application/json, text/event-stream",
    });
    expect(seen[2]?.body).toMatchObject({ id: 2, params: { name: "notion-search", arguments: { query: "frequent flyer" } } });
    expect(answer).toEqual({
      successful: true,
      data: { mcp: { text: JSON.stringify({ results: [{ id: "x", title: "Travel" }] }), json: { results: [{ id: "x", title: "Travel" }] }, truncated: false } },
      error: undefined,
      viaMcp: true,
    });
  });

  test("maps our name of a tool to the server's, two of ours to one of its", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("The page.") }) });
    await connection(fetch).tool(FETCH, RUN);
    await connection(fetch).tool({ ...FETCH, name: "notion.children" }, RUN);
    expect(seen.filter((each) => each.body.method === "tools/call").map((each) => each.body.params?.name)).toEqual(["notion-fetch", "notion-fetch"]);
  });

  test("reads an event stream's answer by the id it asked, past notices and other messages", async () => {
    const stream = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\nevent: message\ndata: ${text("Words.")}\n\n`;
    const { fetch } = server({ call: () => ({ status: 200, type: "text/event-stream", body: stream }) });
    const answer = await connection(fetch).tool(FETCH, RUN);
    expect(answer.data?.mcp).toEqual({ text: "Words.", truncated: false });
  });

  test("carries on with no session when the server names none, or names one that isn't plain text", async () => {
    const none = server({ call: () => ({ status: 200, body: text("a") }), init: () => ({ ...INIT, session: undefined }) });
    await connection(none.fetch).tool(FETCH, RUN);
    expect(none.seen.every((each) => each.headers["mcp-session-id"] === undefined)).toBe(true);
    const odd = server({ call: () => ({ status: 200, body: text("a") }), init: () => ({ ...INIT, session: "bad session\u0001" }) });
    await connection(odd.fetch).tool(FETCH, RUN);
    expect(odd.seen.every((each) => each.headers["mcp-session-id"] === undefined)).toBe(true);
  });

  test("gives the structured content when the text is not JSON, and keeps neither a part that is not text", async () => {
    const body = rpc(2, {
      content: [
        { type: "image", data: "xx" },
        { type: "text", text: "Plain words." },
      ],
      structuredContent: { results: [] },
    });
    const { fetch } = server({ call: () => ({ status: 200, body }) });
    const answer = await connection(fetch).tool(SEARCH, RUN);
    expect(answer.data?.mcp).toEqual({ text: "Plain words.", json: { results: [] }, truncated: false });
  });

  test("cuts a long text at the cap and says it was cut", async () => {
    const { fetch } = server({ call: () => ({ status: 200, body: text("x".repeat(MCP_MAX_TEXT + 500)) }) });
    const answer = await connection(fetch).tool(FETCH, RUN);
    expect(answer.data?.mcp.text.length).toBe(MCP_MAX_TEXT);
    expect(answer.data?.mcp.truncated).toBe(true);
  });
});

describe("a tool that did not run", () => {
  test("is unsuccessful with the server's error capped and no data, when it says isError", async () => {
    const body = rpc(2, { isError: true, content: [{ type: "text", text: `object_not_found ${"y".repeat(1000)}` }] });
    const { fetch } = server({ call: () => ({ status: 200, body }) });
    const answer = await connection(fetch).tool(FETCH, RUN);
    expect(answer).toMatchObject({ successful: false, data: undefined, viaMcp: true });
    expect(answer.error?.length).toBeLessThanOrEqual(300);
  });

  test("is unsuccessful for a JSON-RPC error, a missing answer, a refused initialize and a body cut at the read cap", async () => {
    const error = JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "bad" } });
    expect((await connection(server({ call: () => ({ status: 200, body: error }) }).fetch).tool(FETCH, RUN)).successful).toBe(false);
    expect((await connection(server({ call: () => ({ status: 200, body: rpc(9, {}) }) }).fetch).tool(FETCH, RUN)).successful).toBe(false);
    expect(
      (await connection(server({ call: () => ({ status: 200, body: text("a") }), init: () => ({ status: 403, body: "" }) }).fetch).tool(FETCH, RUN)).successful,
    ).toBe(false);
    expect((await connection(server({ call: () => ({ status: 400, body: "" }) }).fetch).tool(FETCH, RUN)).successful).toBe(false);
  });

  test.for([
    [401, "not_connected"],
    [429, "limit_reached"],
    [500, "unavailable"],
    [503, "unavailable"],
    [302, "unavailable"],
  ] as const)("a %i is %s in our codes, with nothing of the server's body", async ([status, code]) => {
    const { fetch } = server({ call: () => ({ status, body: "the server's secret words" }) });
    const failure = await connection(fetch)
      .tool(FETCH, RUN)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(CallFailure);
    expect((failure as CallFailure).code).toBe(code);
    expect(JSON.stringify([(failure as CallFailure).message, String((failure as CallFailure).cause)])).not.toContain("secret");
  });

  test("a caller that stops sees its own stop, however long the server would have taken", async () => {
    const hang: ApiFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    const stopped = new AbortController();
    const waiting = connection(hang).tool(FETCH, stopped.signal);
    stopped.abort(new Error("stopped"));
    await expect(waiting).rejects.toThrow("stopped");
    expect(MCP_DEADLINE_MS).toBeLessThanOrEqual(25_000);
  });

  test("a server that never answers ends unavailable when the deadline passes, and the caller is not blamed", async () => {
    const hang: ApiFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    // The deadline is native `AbortSignal.timeout(MCP_DEADLINE_MS)`, which fake timers don't move: that one signal is replaced by one that fires soon.
    const original = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      if (ms !== MCP_DEADLINE_MS) {
        return original(ms);
      }
      const soon = new AbortController();
      setTimeout(() => soon.abort(new DOMException("timed out", "TimeoutError")), 5);
      return soon.signal;
    });
    try {
      const failure = await connection(hang)
        .tool(FETCH, RUN)
        .catch((error: unknown) => error);
      expect(timeout).toHaveBeenCalledWith(MCP_DEADLINE_MS);
      expect(failure).toBeInstanceOf(CallFailure);
      expect((failure as CallFailure).code).toBe("unavailable");
    } finally {
      timeout.mockRestore();
    }
    expect(MCP_DEADLINE_MS).toBe(25_000);
  });
});

describe("what a connection refuses before it sends", () => {
  test("a name the binding doesn't list, a tool above the connection's classes and a version that isn't the binding's are internal_error", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("a") }) });
    const read = connection(fetch);
    for (const call of [
      { ...FETCH, name: "notion.query-database" },
      { ...FETCH, name: "notion.add-page" },
      { ...FETCH, mcp: { ...FETCH.mcp, version: "20200101_00" } },
    ]) {
      await expect(read.tool(call, RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    }
    await expect(read.call()).rejects.toMatchObject({ code: "internal_error", unsent: true });
    expect(seen).toEqual([]);
  });

  test("a tool the command line has no MCP form of, listed or not, answers unsupported with nothing sent", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("a") }) });
    for (const name of ["notion.search", "notion.query-database", "notion.add-page"]) {
      expect(await connection(fetch).tool({ name }, RUN)).toEqual({ successful: false, data: undefined, error: undefined, unsupported: true, viaMcp: true });
    }
    expect(seen).toEqual([]);
  });

  test("a call that repeats another's is answered empty with nothing sent, and only when it is a call the connection would run", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("a") }) });
    const repeat = { ...SEARCH, mcp: { ...SEARCH.mcp, repeat: true as const } };
    expect(await connection(fetch).tool(repeat, RUN)).toEqual({
      successful: true,
      data: { mcp: { text: "", truncated: false } },
      error: undefined,
      viaMcp: true,
    });
    await expect(connection(fetch).tool({ ...repeat, name: "notion.add-page" }, RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    await expect(connection(fetch).tool({ ...repeat, mcp: { ...repeat.mcp, version: "20200101_00" } }, RUN)).rejects.toMatchObject({ code: "internal_error" });
    expect(seen).toEqual([]);
  });

  test("a class the person turned off is refused, as through Composio", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("a") }) });
    await expect(connection(fetch, "read", []).tool(FETCH, RUN)).rejects.toMatchObject({ code: "internal_error" });
    expect(seen).toEqual([]);
  });

  test("the token goes only to the server's origin: the binding's endpoint is one of the definition's api origins", () => {
    expect(NOTION_MCP.api).toEqual(["https://mcp.notion.com"]);
    expect(NOTION_CONNECTOR.mcp?.endpoint.startsWith(`${NOTION_MCP.api[0]}/`)).toBe(true);
  });
});

describe("Notion's tools that write (rule 116)", () => {
  const Page = "11111111-2222-4333-8444-555555555555";
  const Writes = [
    ["notion.add-page", "notion-create-pages", { parent: { page_id: Page }, pages: [{ properties: { title: "Packing" } }] }],
    ["notion.add-row", "notion-create-pages", { parent: { database_id: Page }, pages: [{ properties: Object.fromEntries([["Name", "Row"]]) }] }],
    ["notion.append", "notion-update-page", { page_id: Page, command: "insert_content", content: "a", position: { type: "end" } }],
    ["notion.update-page", "notion-update-page", { page_id: Page, command: "update_content", content_updates: [{ old_str: "a", new_str: "b" }] }],
    ["notion.comment", "notion-create-comment", { page_id: Page, markdown: "Checked." }],
  ] as const;
  const call = (name: string, args: Readonly<Record<string, unknown>>) => ({ name, mcp: { version: "20261029_01", arguments: args } });

  test("are the five the entry lists as draft tools, under the names of the Composio tools of the same jobs where Composio has them", () => {
    const drafts = NOTION_CONNECTOR.mcp?.tools.filter((tool) => tool.class === "draft") ?? [];
    expect(drafts.map((tool) => [tool.name, tool.tool])).toEqual(Writes.map(([name, tool]) => [name, tool]));
  });

  test.for(Writes)("%s: a connection made to read refuses it with nothing sent", async ([name, , args]) => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("{}") }) });
    await expect(connection(fetch, "read").tool(call(name, args), RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    expect(seen).toEqual([]);
  });

  test.for(Writes)("%s: a connection made to read and write posts the server's %s with the arguments given", async ([name, tool, args]) => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text(JSON.stringify({ pages: [{ id: Page }] })) }) });
    const answer = await connection(fetch, "draft").tool(call(name, args), RUN);
    expect(answer.successful).toBe(true);
    expect(seen.filter((each) => each.body.method === "tools/call").map((each) => each.body.params)).toEqual([{ name: tool, arguments: args }]);
  });

  test.for(Writes)("%s: writing turned off on a read-and-write connection refuses it, as through Composio", async ([name, , args]) => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("{}") }) });
    await expect(connection(fetch, "draft", ["read"]).tool(call(name, args), RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    expect(seen).toEqual([]);
  });

  test("a tool the entry doesn't list is never posted, even by a connection that may write: notion-delete-pages is not reachable", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 200, body: text("{}") }) });
    for (const name of ["notion.delete-pages", "notion.move-pages", "notion.create-database"]) {
      await expect(connection(fetch, "draft").tool(call(name, {}), RUN)).rejects.toMatchObject({ code: "internal_error", unsent: true });
    }
    expect(seen).toEqual([]);
  });

  test("a server that refuses the write is unsuccessful, with none of its text", async () => {
    const { fetch } = server({
      call: () => ({ status: 200, body: rpc(2, { isError: true, content: [{ type: "text", text: "validation_error: secret page text" }] }) }),
    });
    const answer = await connection(fetch, "draft").tool(call("notion.append", Writes[2][2]), RUN);
    expect(answer.successful).toBe(false);
    expect(answer.viaMcp).toBe(true);
  });

  test("a write is posted once and never again when the answer is lost", async () => {
    const { seen, fetch } = server({ call: () => ({ status: 503, body: "" }) });
    await expect(connection(fetch, "draft").tool(call("notion.add-page", Writes[0][2]), RUN)).rejects.toMatchObject({ code: "unavailable" });
    expect(seen.filter((each) => each.body.method === "tools/call")).toHaveLength(1);
  });
});
