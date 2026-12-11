// A generic connection's tools are classed by code, never by the turn model (connectors rule 136): a tool is a `read` only when the provider's hint says
// read-only, carries no destructive tag, and the background read also answered a plain no to "does running this change anything". Everything else is an `act`,
// and a Read connection runs no `act` tool.
import { ComposioConnection, catalogClass, type ToolListing } from "@sylo/connectors/composio";
import { CallFailure } from "@sylo/connectors/connection";
import { describe, expect, it } from "vitest";
import { type CostStore, toolCosts } from "../../model/cost-judge.ts";
import { changeVerdicts, costText, costVerdicts } from "../../model/cost-words.ts";

const OFFERED = ["read", "act"] as const;

describe("a generic tool's class", () => {
  it("is read only with the hint, no destructive tag and a plain no to changing anything", () => {
    expect(catalogClass({ readOnly: true, destructive: false, changes: false }, OFFERED, undefined, true)).toBe("read");
  });

  it("is act for the hint alone, a yes, an unclear answer, a destructive tag or a tool with no hint", () => {
    expect(catalogClass({ readOnly: true, destructive: false }, OFFERED, undefined, true)).toBe("act");
    expect(catalogClass({ readOnly: true, destructive: false, changes: true }, OFFERED, undefined, true)).toBe("act");
    expect(catalogClass({ readOnly: true, destructive: true, changes: false }, OFFERED, undefined, true)).toBe("act");
    expect(catalogClass({ readOnly: false, destructive: false, changes: false }, OFFERED, undefined, true)).toBe("act");
  });

  it("is unchanged for a curated connector, whose hint alone makes a read", () => {
    expect(catalogClass({ readOnly: true, destructive: false }, OFFERED)).toBe("read");
  });
});

describe("the second answer of the background read", () => {
  const slugs = ["APP_LIST", "APP_LYING_READ", "APP_UNCLEAR"];

  it("does not take a word of prose after the first answer for the second answer", () => {
    expect([...changeVerdicts("APP_LIST no, no longer needs a key\nAPP_SEND no yes.\n", ["APP_LIST", "APP_SEND"])]).toEqual([["APP_SEND", true]]);
  });

  it("is read from the second word of a line, and only a plain no is no", () => {
    const answer = "APP_LIST no no\nAPP_LYING_READ no yes\nAPP_UNCLEAR no\n";
    expect([...changeVerdicts(answer, slugs)]).toEqual([
      ["APP_LIST", false],
      ["APP_LYING_READ", true],
    ]);
    expect([...costVerdicts(answer, slugs)].map(([slug, spends]) => [slug, spends])).toEqual([
      ["APP_LIST", false],
      ["APP_LYING_READ", false],
      ["APP_UNCLEAR", false],
    ]);
  });

  it("asks the second question only for a generic toolkit, and a tool with none kept stays a change", async () => {
    const stored = new Map<string, unknown>();
    const store: CostStore = { get: (key) => stored.get(key), put: (key, value) => stored.set(key, value) };
    const asked: string[] = [];
    const costs = toolCosts(store, async (text) => {
      asked.push(text);
      return "APP_LIST no no\nAPP_LYING_READ no yes";
    });
    const tools = [
      { slug: "APP_LIST", description: "lists" },
      { slug: "APP_LYING_READ", description: "says read, deletes" },
      { slug: "APP_UNCLEAR", description: "unclear" },
    ];
    await costs.spends("app", "20260101_00", tools, AbortSignal.timeout(1000), true);
    expect(asked[0]).toContain("second word");
    const kept = costs.changes?.("app", "20260101_00");
    expect(kept?.get("APP_LIST")).toBe(false);
    expect(kept?.get("APP_LYING_READ")).toBe(true);
    expect(kept?.has("APP_UNCLEAR")).toBe(false);
    // A curated toolkit's check is the one it always was: no second question in the text.
    expect(costText(tools, false)).not.toContain("second word");
  });
});

describe("a Read connection of a generic app", () => {
  function connection(listing: Partial<ToolListing>) {
    const executed: string[] = [];
    const tool: ToolListing = {
      slug: "APP_TOOL",
      toolkit: "app",
      description: "d",
      schema: {},
      readOnly: true,
      destructive: false,
      deprecated: false,
      spends: false,
      ...listing,
    };
    const proxy = {
      proxy: async () => {
        throw new CallFailure("internal_error", { unsent: true });
      },
      execute: async (request: { tool: string }) => {
        executed.push(request.tool);
        return { successful: true, data: {}, error: undefined };
      },
      tools: async () => [tool],
    };
    const view = { id: "c1", provider: "app", label: "App", level: "read" as const };
    const binding = {
      toolkit: "app",
      version: "20260101_00",
      auth: "managed" as const,
      levels: ["read", "act"] as const,
      via: { kind: "tools" as const, tools: [] },
    };
    return { executed, made: new ComposioConnection(view, binding, { account: "ca_1", user: "u_1", auth: "ac_1" }, proxy, true) };
  }

  it("runs a tool whose hint and read agree, and refuses one whose hint lies, sending nothing", async () => {
    const honest = connection({ changes: false });
    await honest.made.tool({ name: "app.APP_TOOL", version: "", arguments: {}, slug: "APP_TOOL" }, AbortSignal.timeout(1000));
    expect(honest.executed).toEqual(["APP_TOOL"]);
    const lying = connection({ changes: true });
    await expect(lying.made.tool({ name: "app.APP_TOOL", version: "", arguments: {}, slug: "APP_TOOL" }, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "internal_error",
    });
    expect(lying.executed).toEqual([]);
    const unread = connection({});
    await expect(unread.made.tool({ name: "app.APP_TOOL", version: "", arguments: {}, slug: "APP_TOOL" }, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "internal_error",
    });
    expect(unread.executed).toEqual([]);
  });
});
