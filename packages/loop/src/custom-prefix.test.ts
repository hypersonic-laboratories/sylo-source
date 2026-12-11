import { ADDABLE, ALL_COMMAND_CAPS, syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool, SYLO_TOOL } from "@sylo/cli/tool";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { PREFIX_LIMIT, promptParts } from "./prompt.ts";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

type CustomPort = NonNullable<SyloContext["custom"]>;
type CustomServerView = ReturnType<CustomPort["servers"]>[number];

// Nothing of a custom connector is in the prompt prefix: the index is made from the command definitions alone, so one server or twenty measure the same. The one
// working line lab adds is at most 30 tokens.
const LAB_LINE = "- No connected app has it: sylo app add --url <the product's own MCP server>.";
const WITHOUT = new Set([...ALL_COMMAND_CAPS].filter((cap) => cap !== "custom-connectors"));

function prefix(caps: ReadonlySet<string>): number {
  const line = syloCommandLine(
    { testActions: true, hands: true, sandbox: true, ledger: true, bundles: true, chats: true, coreMemory: true, caps: caps as typeof ALL_COMMAND_CAPS },
    ADDABLE,
  );
  const parts = promptParts({ index: line.index(), now: 0 });
  return estimateTokens(parts.map((part) => part.text).join("\n\n")) + estimateTokens(JSON.stringify(SYLO_TOOL));
}

/** `servers` custom servers of 128 tools each, as the edge's port lists them. */
function fullPort(servers: number): CustomPort {
  const views: CustomServerView[] = Array.from({ length: servers }, (_, at) => ({
    server: `x-server-${at}`,
    title: `Server ${at}`,
    host: `mcp${at}.example.com`,
    tools: 128,
    accounts: [{ connection: `conn-${at}`, label: `Server ${at}`, level: "act", lapsed: false }],
  }));
  const tools = views.flatMap((view) =>
    Array.from({ length: 128 }, (_, tool) => ({ name: `${view.server}.tool_${tool}`, class: "read" as const, summary: "Does a thing." })),
  );
  return {
    propose: async () => ({ ok: false, code: "not_available" }),
    servers: () => views,
    search: async () => ({ ok: true, tools }),
    help: async () => ({ ok: false, code: "not_found" }),
    call: async () => ({ ok: false, code: "not_found" }),
    remove: async () => ({ ok: true }),
  };
}

describe("the lab prefix with custom connectors", () => {
  test("the working line is at most 30 tokens and is the only text lab's prompt adds", () => {
    expect(CONVERSATION_TEXT).toContain(LAB_LINE);
    expect(estimateTokens(`\n${LAB_LINE}`)).toBeLessThanOrEqual(30);
    const without = CONVERSATION_TEXT.replace(`${LAB_LINE}\n`, "");
    expect(estimateTokens(CONVERSATION_TEXT) - estimateTokens(without)).toBeLessThanOrEqual(30);
  });

  test("the capability adds no token to the index: add and remove are named by the working line, and the lab prefix stays within its limit", () => {
    expect(prefix(ALL_COMMAND_CAPS)).toBe(prefix(WITHOUT));
    expect(prefix(ALL_COMMAND_CAPS)).toBeLessThan(PREFIX_LIMIT);
  });

  test("twenty servers of 128 tools change nothing in the prefix, whatever the model asks of them", async () => {
    const line = syloCommandLine({ testActions: true, caps: ALL_COMMAND_CAPS }, ADDABLE);
    const before = line.index();
    const ctx = { ...fakeContext().ctx, custom: fullPort(20), outsideRead: () => undefined };
    const manuals = new ManualsRead();
    const signal = new AbortController().signal;
    const searched = await executeTool(line, { command: "sylo app search" }, { manuals, ctx, signal, onInternalError: () => undefined });
    await executeTool(line, { command: 'sylo app search --query "tool"' }, { manuals, ctx, signal, onInternalError: () => undefined });
    expect(searched.text).toContain("x-server-19: Server 19, 128 tools");
    expect(line.index()).toBe(before);
    expect(before).not.toContain("Server 19");
    expect(before).not.toContain("x-server");
  });
});
