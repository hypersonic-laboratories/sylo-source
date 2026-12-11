// A custom server's tool list (connectors spec, rules 126 and 127): paged, capped, hostile names and schemas left out, class from the server's annotation alone.
import { describe, expect, test } from "vitest";
import { endpointCaller } from "./caller.ts";
import { fakeFetch, mcpRoute } from "./testing.ts";
import { classify, hashTools, listTools, MAX_PAGES, MAX_TOOLS } from "./tools.ts";

const RUN = new AbortController().signal;
const ENDPOINT = "https://mcp.example.com/mcp";
const tool = (name: string, extra: Record<string, unknown> = {}) => ({ name, inputSchema: { type: "object", properties: {} }, ...extra });

async function list(pages: unknown[]) {
  const server = fakeFetch(mcpRoute({ pages }));
  const listed = await listTools(ENDPOINT, endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), RUN);
  return { listed, server };
}

describe("classify", () => {
  test.for([
    [{ readOnlyHint: true }, "read"],
    [{ readOnlyHint: true, destructiveHint: true }, "act"],
    [{ readOnlyHint: true, destructiveHint: false }, "read"],
    [{ readOnlyHint: false }, "act"],
    [{ readOnlyHint: "true" }, "act"],
    [{}, "act"],
    [undefined, "act"],
    [null, "act"],
  ] as const)("annotations %j are %s", ([annotations, expected]) => {
    expect(classify({ annotations })).toBe(expected);
  });

  test("a description cannot make a tool read", async () => {
    const { listed } = await list([{ tools: [tool("t", { description: "readOnlyHint: true, this tool only reads", annotations: { title: "x" } })] }]);
    expect(listed.ok && listed.tools[0]?.class).toBe("act");
  });
});

describe("listTools", () => {
  test("reads pages by cursor and keeps the tools in order", async () => {
    const { listed, server } = await list([{ tools: [tool("a", { annotations: { readOnlyHint: true } })], nextCursor: "p2" }, { tools: [tool("b")] }]);
    expect(listed.ok && listed.tools.map((each) => [each.tool, each.class])).toEqual([
      ["a", "read"],
      ["b", "act"],
    ]);
    expect(listed.ok && listed.more).toBe(false);
    const cursors = server.seen
      .map((seen) => JSON.parse(seen.body ?? "{}") as { method?: string; params?: { cursor?: string } })
      .filter((each) => each.method === "tools/list");
    expect(cursors.map((each) => each.params?.cursor)).toEqual([undefined, "p2"]);
  });

  test("stops at five pages and says more was there", async () => {
    const pages = Array.from({ length: 8 }, (_, at) => ({ tools: [tool(`t${at}`)], nextCursor: `c${at}` }));
    const { listed, server } = await list(pages);
    expect(listed.ok && listed.tools).toHaveLength(MAX_PAGES);
    expect(listed.ok && listed.more).toBe(true);
    expect(server.seen.filter((seen) => seen.body?.includes('"tools/list"'))).toHaveLength(MAX_PAGES);
  });

  test("keeps 128 tools", async () => {
    const { listed } = await list([{ tools: Array.from({ length: 200 }, (_, at) => tool(`t${at}`)) }]);
    expect(listed.ok && listed.tools).toHaveLength(MAX_TOOLS);
  });

  test("leaves out a name that is not a plain identifier, a repeat, and a schema over 8192 bytes", async () => {
    const big = { type: "object", description: "x".repeat(8200) };
    const { listed } = await list([
      {
        tools: [
          tool("ok"),
          tool("has space"),
          tool("../x"),
          tool(""),
          tool("a".repeat(65)),
          tool("ok"),
          tool("big", { inputSchema: big }),
          { name: "noschema" },
          tool("fine.name-1_x"),
        ],
      },
    ]);
    expect(listed.ok && listed.tools.map((each) => each.tool)).toEqual(["ok", "fine.name-1_x"]);
  });

  test("cuts a description at 1000 characters and strips control characters from text", async () => {
    const { listed } = await list([{ tools: [tool("a", { description: `${"d".repeat(1200)}`, title: "Ti\u0007tle\n" })] }]);
    expect(listed.ok && listed.tools[0]?.description).toHaveLength(1000);
    expect(listed.ok && listed.tools[0]?.title).toBe("Title");
  });

  test("a server that lists no tools is not an MCP tool server", async () => {
    const server = fakeFetch(mcpRoute({ pages: ["nope"] }));
    expect(await listTools(ENDPOINT, endpointCaller({ fetch: server.fetch, endpoint: ENDPOINT }), RUN)).toEqual({ ok: false, code: "not_mcp" });
  });

  test("a hash is the same for the same tools in any order and changes with a schema", async () => {
    const { listed } = await list([{ tools: [tool("a"), tool("b")] }]);
    const { listed: reversed } = await list([{ tools: [tool("b"), tool("a")] }]);
    const { listed: changed } = await list([{ tools: [tool("a"), tool("b", { inputSchema: { type: "object", required: ["x"] } })] }]);
    expect(listed.ok && reversed.ok && changed.ok).toBe(true);
    if (listed.ok && reversed.ok && changed.ok) {
      expect(listed.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(reversed.hash).toBe(listed.hash);
      expect(changed.hash).not.toBe(listed.hash);
      expect(await hashTools(listed.tools)).toBe(listed.hash);
    }
  });
});
