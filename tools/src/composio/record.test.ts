import { APP_TOOLS } from "@sylo/cli/app";
import { CONNECTORS } from "@sylo/connectors/providers";
import { describe, expect, test } from "vitest";
import { type ComposioApi, ComposioApiError, type ConnectedAccount } from "./api.ts";
import { runHealth } from "./health.ts";
import { firstMember, plannedReads } from "./plan.ts";
import { FIXTURE_HEAD, fixtureText, type RealAnswer, recordAnswers, recordedArgs } from "./record.ts";
import { Sanitiser } from "./sanitise.ts";

const ENTRIES = [...CONNECTORS.values()];
const PAGE = "3f2a9c41-7b1d-4e8a-9c3f-0d4e5f6a7b8c";

const account = (toolkit: string, status = "ACTIVE", user = "u_1"): ConnectedAccount => ({
  id: `ca_${toolkit}_${status.toLowerCase()}_${user}`,
  user,
  toolkit,
  status,
  authConfig: `ac_${toolkit}`,
});

interface Call {
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly version: string;
}

/** A Composio project in memory: its accounts, and each tool's or proxied URL's answer. */
function project(accounts: ConnectedAccount[], tools: Readonly<Record<string, unknown>>, proxied: Readonly<Record<string, number>> = {}) {
  const calls: Call[] = [];
  const deleted: string[] = [];
  const api: ComposioApi = {
    authConfigs: async () => [],
    count: async () => ({ readable: true, count: 0 }),
    accounts: async (filter) =>
      accounts.filter(
        (each) => (filter.user === undefined || each.user === filter.user) && (filter.statuses === undefined || filter.statuses.includes(each.status)),
      ),
    execute: async (tool, request) => {
      calls.push({ tool, arguments: request.arguments, version: request.version });
      const data = tools[tool];
      if (data instanceof ComposioApiError) {
        throw data;
      }
      return data === undefined ? { successful: false, data: null } : { successful: true, data };
    },
    proxyGet: async (_, url) => ({ status: proxied[url] ?? 404, data: { emailAddress: "ana@example.invalid" } }),
    deleteAccount: async (each) => {
      deleted.push(each.id);
    },
  };
  return { api, calls, deleted };
}

const NOTION_ANSWERS = {
  NOTION_SEARCH_NOTION_PAGE: { results: [{ object: "page", id: PAGE, last_edited_time: "2026-10-20T09:15:00.000Z", url: "https://www.notion.so/x" }] },
  NOTION_GET_PAGE_MARKDOWN: { object: "page_markdown", id: PAGE, markdown: "# Lisbon\n\nFlights booked.", truncated: false },
};

describe("the read calls", () => {
  test("cover every read tool of every app, each listed by its connector's entry at the app's version", () => {
    const reads = plannedReads();
    const readTools = APP_TOOLS.flatMap((set) => set.tools.filter((tool) => tool.class === "read").map((tool) => tool.name));
    expect(reads.map((read) => read.tool.name).sort()).toEqual(readTools.sort());
    for (const read of reads) {
      const binding = CONNECTORS.get(read.app.app)?.composio;
      expect(binding?.version, read.tool.name).toBe(read.app.version);
      expect(binding?.via.kind === "tools" && binding.via.tools.some((tool) => tool.name === read.tool.name && tool.class === "read"), read.tool.name).toBe(
        true,
      );
    }
  });

  test("take an item to read from what the tool before found", () => {
    const issue = plannedReads().find((read) => read.tool.name === "github.read-issue");
    const found = new Map([["github.search", { items: [{ number: 7, repository_url: "https://api.github.com/repos/example/garden" }] }]]);
    expect(issue?.pairs(found, "x")).toEqual(["owner=example", "repo=garden", "number=7"]);
    expect(issue?.pairs(new Map(), "x")).toBeUndefined();
    expect(
      firstMember(
        {
          results: [
            { object: "database", id: "d" },
            { object: "page", id: "p" },
          ],
        },
        "id",
        (item) => item.object === "page",
      ),
    ).toBe("p");
  });
});

describe("the recorder", () => {
  test("records each read once through the app's account, chained from search to read, sanitised, with stand-ins in its arguments", async () => {
    const { api, calls } = project([account("notion")], NOTION_ANSWERS);
    const { answers, lines } = await recordAnswers(api, ENTRIES, {
      query: "Sylo test",
      apps: ["notion"],
      on: "2026-10-22",
      sanitiser: new Sanitiser(Buffer.alloc(32, 1)),
    });
    expect(lines).toEqual([
      "  notion.search: recorded",
      "  notion.read-page: recorded",
      "  notion.children: failed (the tool answered unsuccessfully)",
      "  notion.query-database: skipped, the read before it found nothing to read (put an item named as --query in the test account)",
    ]);
    expect(calls.map((call) => [call.tool, call.version])).toEqual([
      ["NOTION_SEARCH_NOTION_PAGE", "20261018_00"],
      ["NOTION_GET_PAGE_MARKDOWN", "20261018_00"],
      ["NOTION_FETCH_BLOCK_CONTENTS", "20261018_00"],
    ]);
    expect(calls[1]?.arguments).toEqual({ page_id: PAGE });
    const [search, page] = answers;
    expect(search).toMatchObject({ tool: "notion.search", version: "20261018_00", recorded: "real", on: "2026-10-22", args: { query: "Sylo test" } });
    const standIn = (search?.data as { results: { id: string }[] } | undefined)?.results[0]?.id;
    expect(standIn).not.toBe(PAGE);
    expect(page?.args).toEqual({ page: standIn });
    expect(JSON.stringify(answers)).not.toMatch(/Lisbon|Flights|3f2a9c41/);
  });

  test("leaves out an answer it can't sanitise, and what reads after it, writing nothing of it", async () => {
    const { api } = project([account("notion")], {
      ...NOTION_ANSWERS,
      NOTION_SEARCH_NOTION_PAGE: { results: [{ object: "page", id: PAGE, nickname: "Nana" }] },
    });
    const { answers, lines } = await recordAnswers(api, ENTRIES, { query: "q", apps: ["notion"], on: "2026-10-22" });
    expect(lines[0]).toBe(
      "  notion.search: refused, can't sanitise $.results[0].nickname: a string under a member this sanitiser doesn't know: add its name to tools/src/composio/sanitise.ts",
    );
    expect(lines[1]).toBe("  notion.read-page: recorded");
    expect(answers.map((answer) => answer.tool)).toEqual(["notion.read-page"]);
  });

  test("skips an app with no account or several, a tool that failed, and a read with nothing found to read", async () => {
    const { api, calls } = project([account("todoist", "ACTIVE", "u_1"), account("todoist", "ACTIVE", "u_2"), account("github")], {
      GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER: new ComposioApiError("running it", { status: 429 }),
      GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS: { total_count: 0, items: [] },
    });
    const { answers, lines } = await recordAnswers(api, ENTRIES, { query: "q", apps: ["todoist", "github", "dropbox"], on: "2026-10-22" });
    expect(answers.map((answer) => answer.tool)).toEqual(["github.search"]);
    expect(lines).toEqual([
      "  dropbox.search: skipped, no ACTIVE account for dropbox",
      "  dropbox.item: skipped, no ACTIVE account for dropbox",
      "  github.repos: failed (Composio 429)",
      "  github.search: recorded",
      "  github.pulls: skipped, the read before it found nothing to read (put an item named as --query in the test account)",
      "  github.commits: skipped, the read before it found nothing to read (put an item named as --query in the test account)",
      "  github.read-issue: skipped, the read before it found nothing to read (put an item named as --query in the test account)",
      "  todoist.tasks: skipped, 2 ACTIVE accounts (name one user with --user) for todoist",
      "  todoist.projects: skipped, 2 ACTIVE accounts (name one user with --user) for todoist",
    ]);
    expect(calls.map((call) => call.tool)).toEqual(["GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER", "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS"]);
  });

  test("writes only the arguments it was given, refusing one it doesn't know how to keep", () => {
    const sanitiser = new Sanitiser(Buffer.alloc(32, 2));
    expect(recordedArgs(["sheet=1aBcD", "range=A1:F20"], { sheet: "1aBcD", range: "A1:F20", limit: 10 }, sanitiser)).toEqual({
      sheet: sanitiser.id("1aBcD"),
      range: "A1:F20",
    });
    expect(recordedArgs([], { limit: 10 }, sanitiser)).toBeUndefined();
    expect(() => recordedArgs(["secret=x"], { secret: "x" }, sanitiser)).toThrow(/an argument this recorder doesn't know/);
  });

  test("puts new answers over the ones recorded before, by tool, in the fixture's own form", () => {
    const answer = (tool: string, on: string): RealAnswer => ({ tool, version: "20261018_00", recorded: "real", on, data: { results: [] } });
    const text = fixtureText([answer("notion.search", "2026-10-01"), answer("dropbox.item", "2026-10-01")], [answer("notion.search", "2026-10-22")]);
    expect(text.startsWith(FIXTURE_HEAD)).toBe(true);
    const list = JSON.parse(text.slice(text.indexOf("= ") + 2, -2)) as RealAnswer[];
    expect(list.map((each) => [each.tool, each.on])).toEqual([
      ["dropbox.item", "2026-10-01"],
      ["notion.search", "2026-10-22"],
    ]);
  });
});

describe("the health check", () => {
  test("reads once through each account, reporting codes only, and deletes what it read only when asked", async () => {
    const gmail = CONNECTORS.get("gmail")?.composio;
    const outlook = CONNECTORS.get("outlook")?.composio;
    const proxied: Record<string, number> = {};
    if (gmail?.via.kind === "proxy" && outlook?.via.kind === "proxy") {
      proxied[gmail.via.identity.url] = 200;
      proxied[outlook.via.identity.url] = 401;
    }
    const accounts = [account("gmail"), account("outlook"), account("notion"), account("todoist", "EXPIRED")];
    const { api, calls, deleted } = project(accounts, { NOTION_SEARCH_NOTION_PAGE: { results: [] } }, proxied);
    const report = await runHealth(api, ENTRIES, { query: "Sylo test", disconnect: false });
    expect(report.failed).toBe(true);
    const lines = report.text.split("\n");
    expect(lines[0]).toBe("Connections (every user of the project): 4 accounts");
    expect(lines).toContain("  gmail            ca_gmail_active_u_1  user u_1  ACTIVE  read ok (proxy 200)");
    expect(lines).toContain("  outlook          ca_outlook_active_u_1  user u_1  ACTIVE  read failed (provider 401)");
    expect(lines).toContain("  notion           ca_notion_active_u_1  user u_1  ACTIVE  read ok (notion.search)");
    expect(lines).toContain("  todoist          ca_todoist_expired_u_1  user u_1  EXPIRED  read skipped (not ACTIVE)");
    expect(lines).toContain("  dropbox          not connected");
    expect(report.text).not.toContain("example.invalid");
    expect(calls).toEqual([
      { tool: "NOTION_SEARCH_NOTION_PAGE", arguments: { query: "Sylo test", filter_value: "page", page_size: 10 }, version: "20261018_00" },
    ]);
    expect(deleted).toEqual([]);
    const again = await runHealth(api, ENTRIES, { user: "u_1", query: "Sylo test", disconnect: true });
    expect(again.text).toContain("  gmail            ca_gmail_active_u_1  user u_1  ACTIVE  read ok (proxy 200), disconnected");
    expect(deleted).toHaveLength(4);
  });
});
