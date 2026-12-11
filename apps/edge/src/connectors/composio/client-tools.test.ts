// A toolkit's catalogue through the Composio adapter (connectors spec, rule 117): what the request names, how a page of tools and one tool are
// read (hints from tags, deprecated ones marked), and that a read is kept for a while, since it names nothing of the person's.
import { describe, expect, it } from "vitest";
import type { ToolCosts } from "../../model/cost-judge.ts";
import { COMPOSIO_API, ComposioClient } from "./client.ts";

const RUN = new AbortController().signal;

/** A check that clears every tool but those named, which spend, and says nothing of those it is told to skip. */
function costs(spending: readonly string[] = [], silent: readonly string[] = []): ToolCosts & { readonly asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    spends: async (_toolkit, _version, tools) => {
      asked.push(tools.map((tool) => tool.slug));
      return new Map(tools.filter((tool) => !silent.includes(tool.slug)).map((tool) => [tool.slug, spending.includes(tool.slug)]));
    },
  };
}

/** A client of the fake Composio; `check` null is a deployment with no check of what tools cost. */
function client(answer: (url: string) => unknown, check: ToolCosts | null = costs()) {
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    const bytes = new TextEncoder().encode(JSON.stringify(answer(url)));
    const chunks = [bytes];
    return {
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: {
        getReader: () => ({
          read: async () => {
            const value = chunks.shift();
            return value === undefined ? { done: true as const } : { done: false as const, value };
          },
          cancel: async () => undefined,
        }),
      },
    };
  };
  const made = new ComposioClient(
    "key-example",
    {
      log: () => undefined,
      kv: { get: () => undefined, put: () => undefined },
      now: () => Date.UTC(2026, 9, 30, 12),
      fetch,
      ...(check === null ? {} : { costs: check }),
    },
    { allows: () => true, record: () => undefined },
  );
  return { made, urls };
}

const item = (slug: string, tags: string[], extra: Record<string, unknown> = {}) => ({
  slug,
  name: slug,
  description: `${slug} does a thing`,
  toolkit: { slug: "github", name: "GitHub" },
  input_parameters: { type: "object", properties: { owner: { type: "string" } }, required: ["owner"] },
  tags,
  is_deprecated: false,
  ...extra,
});

describe("a toolkit's catalogue", () => {
  it("asks for the toolkit's tools at the pinned version with the words, and reads each tool's hints from its tags", async () => {
    const { made, urls } = client(() => ({
      items: [
        item("GITHUB_LIST_BRANCHES", ["readOnlyHint", "important"]),
        item("GITHUB_DELETE_A_REPOSITORY", ["destructiveHint"]),
        item("GITHUB_OLD", [], { is_deprecated: true }),
        { slug: "bad slug", toolkit: { slug: "github" } },
      ],
    }));
    const tools = await made.tools({ toolkit: "github", version: "20261023_00", query: "branch & tag", limit: 6 }, RUN);
    expect(urls).toEqual([`${COMPOSIO_API}/tools?toolkit_slug=github&toolkit_versions[github]=20261023_00&limit=6&query=branch%20%26%20tag`]);
    expect(tools.map((tool) => [tool.slug, tool.readOnly, tool.destructive, tool.deprecated])).toEqual([
      ["GITHUB_LIST_BRANCHES", true, false, false],
      ["GITHUB_DELETE_A_REPOSITORY", false, true, false],
      ["GITHUB_OLD", false, false, true],
    ]);
    expect(tools[0]?.schema).toEqual({ type: "object", properties: { owner: { type: "string" } }, required: ["owner"] });
  });

  it("reads one tool by its slug at the pinned version, and keeps what it read for the next ask", async () => {
    const { made, urls } = client(() => item("GITHUB_CREATE_A_REFERENCE", []));
    const first = await made.tools({ toolkit: "github", version: "20261023_00", slugs: ["GITHUB_CREATE_A_REFERENCE"], limit: 1 }, RUN);
    const again = await made.tools({ toolkit: "github", version: "20261023_00", slugs: ["GITHUB_CREATE_A_REFERENCE"], limit: 1 }, RUN);
    expect(urls).toEqual([`${COMPOSIO_API}/tools/GITHUB_CREATE_A_REFERENCE?version=20261023_00`]);
    expect(first.map((tool) => [tool.slug, tool.readOnly, tool.destructive])).toEqual([["GITHUB_CREATE_A_REFERENCE", false, false]]);
    expect(again).toBe(first);
  });

  it("sends nothing for a toolkit, version or slug that isn't one", async () => {
    const { made, urls } = client(() => ({ items: [] }));
    await expect(made.tools({ toolkit: "Git Hub", version: "20261023_00", limit: 1 }, RUN)).rejects.toThrow();
    await expect(made.tools({ toolkit: "github", version: "latest", limit: 1 }, RUN)).rejects.toThrow();
    await expect(made.tools({ toolkit: "github", version: "20261023_00", slugs: ["../x"], limit: 1 }, RUN)).rejects.toThrow();
    expect(urls).toEqual([]);
  });

  it("marks each tool as the check of what it costs said, its categories read and its hints not, and one it couldn't tell as spending", async () => {
    const check = costs(["GITHUB_CREATE_SPONSORSHIP"], ["GITHUB_RUN_GRAPH_QL_QUERY"]);
    const listed = {
      items: [
        item("GITHUB_LIST_BRANCHES", ["readOnlyHint", "repos"]),
        item("GITHUB_CREATE_SPONSORSHIP", ["Sponsors", "createHint"]),
        item("GITHUB_RUN_GRAPH_QL_QUERY", []),
      ],
    };
    const { made, urls } = client(() => listed, check);
    const ask = { toolkit: "github", version: "20261023_00", query: "sponsor", limit: 6 };
    const tools = await made.tools(ask, RUN);
    expect(tools.map((tool) => [tool.slug, tool.spends])).toEqual([
      ["GITHUB_LIST_BRANCHES", false],
      ["GITHUB_CREATE_SPONSORSHIP", true],
      ["GITHUB_RUN_GRAPH_QL_QUERY", true],
    ]);
    expect(tools.map((tool) => tool.tags)).toEqual([["repos"], ["Sponsors"], []]);
    // A listing the check couldn't answer whole isn't kept: it is read and checked again.
    await made.tools(ask, RUN);
    expect(urls).toHaveLength(2);
    expect(check.asked).toHaveLength(2);
  });

  it("lists every tool as spending where no check is configured", async () => {
    const { made } = client(() => ({ items: [item("GITHUB_LIST_BRANCHES", ["readOnlyHint"]), item("GITHUB_CREATE_A_REFERENCE", [])] }), null);
    const tools = await made.tools({ toolkit: "github", version: "20261023_00", query: "branch", limit: 6 }, RUN);
    expect(tools.map((tool) => tool.spends)).toEqual([true, true]);
  });
});
