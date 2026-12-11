// A native record of a connector with an MCP binding is served by that server's tools (connectors spec, rule 112), from the record alone: the
// token is attached to the server's origin and no other, the handler's account runs the tool and has no raw call, and a record of the same
// connector through Composio, or of one without a binding, is served as it was.
import { syloNamespaces } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { Connectors, SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { NO_COMPOSIO } from "@sylo/connectors/composio";
import type { ApiFetch, ApiResponse } from "@sylo/connectors/connection";
import { levelAllows } from "@sylo/connectors/definition";
import { McpConnection } from "@sylo/connectors/mcp";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { describe, expect, it } from "vitest";
import { backendConnection, handlerAccount } from "./connectors.ts";

const COMMAND_LINE = CommandLine.build(syloNamespaces({ testActions: false }));
const ACCESS = "notion-access-canary-4471";
const RUN = new AbortController().signal;
const record: ConnectionRecord = {
  v: 1,
  provider: "notion",
  connection: "notion-mcp-00000001",
  label: "Home",
  subject: "workspace-1:person-1",
  level: "read",
  scopes: ["default"],
  connectedAt: 1,
  generation: 1,
  access: ACCESS,
  accessExpires: Date.now() + 3_600_000,
  refresh: "refresh-canary-8812",
};

function reply(status: number, body: string): ApiResponse {
  const bytes = new TextEncoder().encode(body);
  return {
    status,
    headers: { forEach: (callback) => callback("application/json", "content-type") },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) {
              return { done: true as const, value: undefined };
            }
            sent = true;
            return { done: false as const, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
  };
}

function deps(seen: { url: string; authorization: string | undefined; method: string | undefined }[]) {
  const fetch: ApiFetch = async (url, init) => {
    const body = JSON.parse(String(init.body)) as { method: string; id?: number };
    seen.push({ url, authorization: init.headers.authorization, method: body.method });
    if (body.method === "initialize") {
      return reply(200, JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }));
    }
    if (body.method === "notifications/initialized") {
      return reply(202, "");
    }
    return reply(
      200,
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify({ results: [{ title: "Travel" }] }) }] } }),
    );
  };
  return { composio: NO_COMPOSIO, host: { fetch, now: Date.now, renew: async () => ({ ok: false as const, code: "not_connected" as const }) } };
}

describe("a native record of a connector with an MCP binding", () => {
  it("is an MCP connection, and a handler's account runs its tools with the token on the server's origin alone and has no raw call", async () => {
    const seen: { url: string; authorization: string | undefined; method: string | undefined }[] = [];
    const connection = backendConnection(record, deps(seen));
    expect(connection).toBeInstanceOf(McpConnection);
    const account = handlerAccount(connection as NonNullable<typeof connection>);
    const answer = await account.tool?.(
      { name: "notion.search", version: "20261018_00", arguments: {}, mcp: { version: "20261029_01", arguments: { query: "x" } } },
      RUN,
    );
    expect(answer).toMatchObject({ successful: true, data: { mcp: { json: { results: [{ title: "Travel" }] } } } });
    expect(seen.map((each) => each.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(seen.every((each) => each.url === "https://mcp.notion.com/mcp" && each.authorization === `Bearer ${ACCESS}`)).toBe(true);
    await expect(account.call({ method: "GET", url: "https://mcp.notion.com/mcp" }, RUN)).rejects.toMatchObject({ code: "internal_error" });
    expect(seen).toHaveLength(3);
  });

  it("is told apart by the record: a record without tokens has none, and one through Composio is Composio's, not MCP's", () => {
    const { access: _a, accessExpires: _e, ...bare } = record;
    expect(backendConnection(bare as ConnectionRecord, deps([]))).toBeUndefined();
    const composio: ConnectionRecord = {
      v: 2,
      backend: "composio",
      provider: "notion",
      connection: "notion-composio-0001",
      label: "Notion",
      subject: "ca_1",
      level: "read",
      connectedAt: 1,
      generation: 1,
      composio: { account: "ca_1", user: "user-1", auth: "ac_1" },
    };
    expect(backendConnection(composio, deps([]))).not.toBeInstanceOf(McpConnection);
  });
});

describe("sylo app over a native Notion record, through the real connection", () => {
  /** A person whose one Notion connection is the record above, served by its own MCP server (scripted), and every request that left. */
  function person() {
    const seen: { url: string; authorization: string | undefined; method: string | undefined }[] = [];
    const connection = backendConnection(record, deps(seen));
    if (connection === undefined) {
      throw new Error("no connection");
    }
    const connectors: Connectors = {
      connected: async () => [{ provider: "notion", level: "read", backend: "native" }],
      connection: async () => handlerAccount(connection),
    };
    const ctx: SyloContext = { ...fakeContext({ now: Date.now() }).ctx, connectors };
    const manuals = new ManualsRead();
    const run = async (line: string) => {
      const answered = await executeTool(COMMAND_LINE, { command: line }, { manuals, ctx, signal: new AbortController().signal });
      return { text: answered.text, error: answered.error };
    };
    return { seen, run };
  }

  it("says a tool Notion's server has no form of can't be done yet, sending nothing", async () => {
    const { seen, run } = person();
    const answered = await run("sylo app run --tool notion.query-database --arg database=66666666-7777-4888-8999-aaaaaaaaaaaa");
    expect(answered.error).toBe("unavailable");
    expect(answered.text).toContain("This connection can't do that yet.");
    expect(seen).toEqual([]);
  });

  it("searches once for kind=all: the three messages of one call and no more", async () => {
    const { seen, run } = person();
    const answered = await run("sylo app run --tool notion.search --arg query=travel --arg kind=all");
    expect(answered.error).toBeUndefined();
    expect(answered.text).toContain("1 result found, by title and by the words inside pages.");
    expect(seen.map((each) => each.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
  });

  it("words the manual for the server's own reach, and the same tool's manual for Composio's as it always was", async () => {
    const { run } = person();
    const manual = (await run("sylo app help --tool notion.search")).text;
    expect(manual).toContain("It searches the words inside every page the person can open, and needs query.");
    expect(manual).not.toContain("Only shared pages are found");
  });
});

describe("sylo app writing to a native Notion record (rule 116)", () => {
  const Page = "11111111-2222-4333-8444-555555555555";
  const Made = "99999999-aaaa-4bbb-8ccc-dddddddddddd";

  /**
   * A person whose one Notion connection is the record above at `level`, served by its scripted server, which answers a write with a page
   * of id `MADE`, and every message that left. `own` is the work's `ownWords`, undefined for a host that cannot say. `gate`: whether the fake
   * `connection` keeps to the level as the real handlers do (`permitted`); off, the connection itself is what is tested.
   */
  function writer(level: "read" | "draft", own: (() => boolean) | undefined, gate = true) {
    const sent: { method: string | undefined; params: { name?: string; arguments?: unknown } | undefined }[] = [];
    const held = { ...record, level };
    const fetch: ApiFetch = async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { method: string; params?: { name?: string; arguments?: unknown } };
      sent.push({ method: body.method, params: body.params });
      if (body.method === "initialize") {
        return reply(200, JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }));
      }
      if (body.method === "notifications/initialized") {
        return reply(202, "");
      }
      return reply(200, JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify({ pages: [{ id: Made }] }) }] } }));
    };
    const connection = backendConnection(held, {
      composio: NO_COMPOSIO,
      host: { fetch, now: Date.now, renew: async () => ({ ok: false as const, code: "not_connected" as const }) },
    });
    if (connection === undefined) {
      throw new Error("no connection");
    }
    const connectors: Connectors = {
      connected: async () => [{ provider: "notion", level, backend: "native" }],
      connection: async (wanted) => {
        if (gate && !levelAllows(level, wanted.level)) {
          throw new CommandError({ code: "level_too_low", message: "Notion doesn't allow writing, so nothing was changed." });
        }
        return handlerAccount(connection);
      },
    };
    const base = fakeContext({ now: Date.now() }).ctx;
    const ctx: SyloContext = { ...base, connectors, ...(own === undefined ? {} : { ownWords: own }) };
    const manuals = new ManualsRead();
    const run = async (line: string) => {
      const answered = await executeTool(COMMAND_LINE, { command: line }, { manuals, ctx, signal: new AbortController().signal });
      return { text: answered.text, error: answered.error };
    };
    const writes = () => sent.filter((each) => each.method === "tools/call");
    return { sent, run, writes };
  }

  const Add = `sylo app draft --tool notion.add-page --arg "title=Packing list" --arg parent=${Page}`;

  it("lets an account made to read and write add a page, in one call of the server's notion-create-pages", async () => {
    const { run, writes, sent } = writer("draft", () => true);
    const answered = await run(Add);
    expect(answered.error).toBeUndefined();
    expect(answered.text).toBe(`Added the page Packing list in Notion (page ${Made}). The person can change or remove it there.`);
    expect(sent.map((each) => each.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(writes().map((each) => each.params)).toEqual([
      { name: "notion-create-pages", arguments: { parent: { page_id: Page }, pages: [{ properties: { title: "Packing list" } }], allow_async: false } },
    ]);
  });

  it.each([
    [
      "notion.append",
      `--arg page=${Page} --arg "text=- milk\\n- eggs"`,
      "notion-update-page",
      { page_id: Page, command: "insert_content", content: "- milk\n- eggs", position: { type: "end" }, allow_async: false },
    ],
    [
      "notion.update-page",
      `--arg page=${Page} --arg "find=milk" --arg "replace=oat milk"`,
      "notion-update-page",
      {
        page_id: Page,
        command: "update_content",
        content_updates: [{ old_str: "milk", new_str: "oat milk" }],
        allow_deleting_content: false,
        allow_async: false,
      },
    ],
    ["notion.comment", `--arg page=${Page} --arg "text=Checked <today>."`, "notion-create-comment", { page_id: Page, markdown: "Checked \\<today>." }],
  ])("lets an account made to read and write run %s as the server's %s", async (tool, args, server, sent) => {
    const { run, writes } = writer("draft", () => true);
    const answered = await run(`sylo app draft --tool ${tool} ${args}`);
    expect(answered.error).toBeUndefined();
    expect(writes().map((each) => each.params)).toEqual([{ name: server, arguments: sent }]);
  });

  it("refuses every write to an account made to read, before anything is sent", async () => {
    const { run, sent } = writer("read", () => true);
    for (const line of [
      Add,
      `sylo app draft --tool notion.append --arg page=${Page} --arg "text=a"`,
      `sylo app draft --tool notion.update-page --arg page=${Page} --arg "find=a" --arg "replace=b"`,
      `sylo app draft --tool notion.add-row --arg database=${Page} --arg "title=Row"`,
      `sylo app draft --tool notion.comment --arg page=${Page} --arg "text=a"`,
    ]) {
      expect((await run(line)).error).toBe("level_too_low");
    }
    expect(sent).toEqual([]);
  });

  it("holds even if the level check upstream were skipped: the connection itself of a read account sends nothing for a write", async () => {
    const { run, sent } = writer("read", () => true, false);
    const answered = await run(Add);
    expect(answered.error).toBe("internal_error");
    expect(sent).toEqual([]);
  });

  it("does not hold a read: reading Notion, and its manuals, need no say", async () => {
    const { run } = writer("draft", () => false);
    expect((await run("sylo app run --tool notion.search --arg query=travel")).error).toBeUndefined();
  });
});
