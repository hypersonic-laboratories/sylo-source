// A Composio connection: it sends the handler's request, untouched, through the proxy for exactly the account its record names, at the
// binding's pinned version; it refuses what a native connection refuses; it runs a binding's tools by our own names, at that version and
// within its level; and without an adapter nothing leaves.
import { describe, expect, test } from "vitest";
import {
  type ComposioAccount,
  ComposioConnection,
  type ComposioService,
  catalogClass,
  NO_COMPOSIO,
  type ProxyRequest,
  type ToolListing,
  type ToolListRequest,
  type ToolRequest,
} from "./composio.ts";
import { CallFailure, type ProviderRequest } from "./connection.ts";
import type { ComposioBinding } from "./entry.ts";
import { GITHUB_CONNECTOR, GMAIL_CONNECTOR, GOOGLE_DRIVE_CONNECTOR, SLACK_CONNECTOR, TODOIST_CONNECTOR } from "./providers.ts";

const RUN = new AbortController().signal;
const VIEW = { id: "composio-gmail-000001", provider: "gmail", label: "ana@example.com", level: "read" as const };
const ACCOUNT: ComposioAccount = { account: "ca_example1", user: "user-example-0001", auth: "ac_example1" };
const BINDING = GMAIL_CONNECTOR.composio as ComposioBinding;
const PROFILE = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

function recording(): { readonly proxy: ComposioService; readonly sent: ProxyRequest[]; readonly ran: ToolRequest[] } {
  const sent: ProxyRequest[] = [];
  const ran: ToolRequest[] = [];
  return {
    sent,
    ran,
    proxy: {
      proxy: async (request) => {
        sent.push(request);
        return { status: 200, headers: { "content-type": "application/json" }, text: '{"emailAddress":"ana@example.com"}', truncated: false };
      },
      execute: async (request) => {
        ran.push(request);
        return { successful: true, data: { tasks: [] }, error: undefined };
      },
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<CallFailure> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof CallFailure)) {
    throw new Error("the call didn't fail as a CallFailure");
  }
  return error;
}

describe("a Composio connection", () => {
  test("sends the request through the proxy for its own account, at the binding's version, and gives the answer back as it came", async () => {
    const { proxy, sent } = recording();
    const connection = new ComposioConnection(VIEW, BINDING, ACCOUNT, proxy);
    const answer = await connection.call({ method: "POST", url: `${PROFILE}?x=1`, headers: { "content-type": "application/json" }, body: "{}" }, RUN);
    expect(answer).toEqual({ status: 200, headers: { "content-type": "application/json" }, text: '{"emailAddress":"ana@example.com"}', truncated: false });
    expect(sent).toEqual([
      {
        account: ACCOUNT,
        connection: VIEW.id,
        toolkit: "gmail",
        version: "20261018_00",
        method: "POST",
        url: `${PROFILE}?x=1`,
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    ]);
    expect({ ...connection }).toEqual(VIEW);
  });

  test.for([
    ["another origin", { method: "GET", url: "https://gmail.googleapis.com.example.com/x" }],
    ["the origin with no path", { method: "GET", url: "https://gmail.googleapis.com" }],
    // biome-ignore lint/style/useNamingConvention: a header as a handler might name it, which the connection must refuse whatever its case.
    ["its own Authorization", { method: "GET", url: PROFILE, headers: { Authorization: "Bearer x" } }],
    ["a method no API takes", { method: "TRACE", url: PROFILE }],
  ] as const)("refuses %s as the handler's bug, sending nothing", async ([, request]) => {
    const { proxy, sent } = recording();
    const failure = await refusal(new ComposioConnection(VIEW, BINDING, ACCOUNT, proxy).call(request as ProviderRequest, RUN));
    expect(failure).toMatchObject({ code: "internal_error", unsent: true });
    expect(sent).toEqual([]);
  });

  test("takes no raw request when its binding rides on Composio's tools", async () => {
    const { proxy, sent } = recording();
    const tools: ComposioBinding = {
      ...BINDING,
      via: { kind: "tools", tools: [{ name: "gmail.list", tool: "GMAIL_LIST", class: "read", output: "gmail.list@1" }] },
    };
    const failure = await refusal(new ComposioConnection(VIEW, tools, ACCOUNT, proxy).call({ method: "GET", url: PROFILE }, RUN));
    expect(failure.code).toBe("internal_error");
    expect(sent).toEqual([]);
  });

  test("sends nothing once the run is cancelled", async () => {
    const { proxy, sent } = recording();
    const cancelled = new AbortController();
    cancelled.abort(new Error("cancelled"));
    await expect(new ComposioConnection(VIEW, BINDING, ACCOUNT, proxy).call({ method: "GET", url: PROFILE }, cancelled.signal)).rejects.toThrow("cancelled");
    expect(sent).toEqual([]);
  });

  test("fails unavailable, before anything is sent, where no Composio adapter is configured", async () => {
    const failure = await refusal(new ComposioConnection(VIEW, BINDING, ACCOUNT, NO_COMPOSIO).call({ method: "GET", url: PROFILE }, RUN));
    expect(failure).toMatchObject({ code: "unavailable", unsent: true });
  });
});

describe("a Composio connection's tools", () => {
  const todoist = TODOIST_CONNECTOR.composio as ComposioBinding;
  const draft = { id: "composio-todoist-0001", provider: "todoist", label: "ana@example.com", level: "draft" as const };

  test("runs a tool by our name as its slug, at the binding's version, for its own account", async () => {
    const { proxy, ran, sent } = recording();
    const connection = new ComposioConnection(draft, todoist, ACCOUNT, proxy);
    const answer = await connection.tool({ name: "todoist.add-task", version: todoist.version, arguments: { content: "Buy milk" } }, RUN);
    expect(answer).toEqual({ successful: true, data: { tasks: [] }, error: undefined });
    expect(ran).toEqual([
      {
        account: ACCOUNT,
        connection: draft.id,
        toolkit: "todoist",
        version: todoist.version,
        tool: "TODOIST_CREATE_TASK",
        arguments: { content: "Buy milk" },
      },
    ]);
    expect(sent).toEqual([]);
  });

  test.for([
    ["a tool the binding doesn't list", { name: "todoist.purge", version: "20260731_00" }],
    ["another version than the binding's", { name: "todoist.tasks", version: "20260101_00" }],
    ["a tool above the connection's level", { name: "todoist.delete-task", version: "20260731_00" }],
  ] as const)("refuses %s as the handler's bug, running nothing", async ([, call]) => {
    const { proxy, ran } = recording();
    const failure = await refusal(new ComposioConnection(draft, todoist, ACCOUNT, proxy).tool({ ...call, arguments: {} }, RUN));
    expect(failure).toMatchObject({ code: "internal_error", unsent: true });
    expect(ran).toEqual([]);
  });

  test("runs no tool through a binding that rides on the proxy, or without an adapter", async () => {
    const { proxy, ran } = recording();
    const proxied = await refusal(
      new ComposioConnection(VIEW, BINDING, ACCOUNT, proxy).tool({ name: "gmail.list", version: BINDING.version, arguments: {} }, RUN),
    );
    expect(proxied.code).toBe("internal_error");
    expect(ran).toEqual([]);
    const none = await refusal(
      new ComposioConnection(draft, todoist, ACCOUNT, NO_COMPOSIO).tool({ name: "todoist.tasks", version: todoist.version, arguments: {} }, RUN),
    );
    expect(none).toMatchObject({ code: "unavailable", unsent: true });
  });
});

describe("a Composio connection's catalogue (rule 117)", () => {
  const GithubView = { id: "composio-github-000001", provider: "github", label: "ana-example", level: "act" as const };
  const Github = GITHUB_CONNECTOR.composio as ComposioBinding;
  const DriveView = { id: "composio-drive-0000001", provider: "google-drive", label: "ana@example.com", level: "draft" as const };
  const Drive = GOOGLE_DRIVE_CONNECTOR.composio as ComposioBinding;
  const tool = (slug: string, hints: Partial<ToolListing> = {}): ToolListing => ({
    slug,
    toolkit: slug.startsWith("GITHUB_") ? "github" : "googledrive",
    description: `${slug} words`,
    schema: { type: "object", properties: {} },
    readOnly: false,
    destructive: false,
    deprecated: false,
    spends: false,
    ...hints,
  });
  /** A listing no check of what it costs has seen. */
  const unchecked = ({ spends: _, ...rest }: ToolListing): ToolListing => rest;
  const Listed = [
    tool("GITHUB_LIST_BRANCHES", { readOnly: true }),
    tool("GITHUB_CREATE_A_REFERENCE"),
    tool("GITHUB_DELETE_A_REPOSITORY", { destructive: true }),
    tool("GITHUB_OLD_THING", { deprecated: true }),
    tool("GITHUB_CREATE_SPONSORSHIP", { spends: true }),
    unchecked(tool("GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER")),
    { ...tool("GITHUB_ELSEWHERE"), toolkit: "gitlab" },
    tool("GOOGLEDRIVE_CREATE_FILE"),
    tool("GOOGLEDRIVE_DELETE_FILE", { destructive: true }),
    tool("GOOGLEDRIVE_LIST_FILES", { readOnly: true }),
  ];
  function listing(listed: readonly ToolListing[] = Listed) {
    const { proxy, ran } = recording();
    const asked: ToolListRequest[] = [];
    const service: ComposioService = {
      ...proxy,
      tools: async (request) => {
        asked.push(request);
        return listed.filter(
          (each) =>
            (request.slugs === undefined || request.slugs.includes(each.slug)) && each.slug.startsWith(request.toolkit === "github" ? "GITHUB" : "GOOGLEDRIVE"),
        );
      },
    };
    return { service, ran, asked };
  }

  test("a class comes from the provider's hints and the classes the connector offers, never read without the hint", () => {
    expect(catalogClass({ readOnly: true, destructive: false }, ["read", "act"])).toBe("read");
    expect(catalogClass({ readOnly: false, destructive: false }, ["read", "act"])).toBe("act");
    expect(catalogClass({ readOnly: false, destructive: false }, ["read", "draft"])).toBe("draft");
    expect(catalogClass({ readOnly: false, destructive: true }, ["read", "draft"])).toBeUndefined();
    expect(catalogClass({ readOnly: true, destructive: true }, ["read", "draft", "act"])).toBe("act");
  });

  test("a read is a tool on a Sylo-owned list when the toolkit has one: the provider's hint alone makes no read, and an unlisted tool is an act", () => {
    const owned = new Set(["SLACK_FETCH_CONVERSATION_HISTORY"]);
    const hinted = { readOnly: true, destructive: false };
    expect(catalogClass({ ...hinted, slug: "SLACK_FETCH_CONVERSATION_HISTORY" }, ["read", "act"], owned)).toBe("read");
    expect(catalogClass({ ...hinted, slug: "SLACK_SEND_MESSAGE" }, ["read", "act"], owned)).toBe("act");
    expect(catalogClass({ ...hinted, slug: "SLACK_SEND_MESSAGE" }, ["read"], owned)).toBeUndefined();
    expect(catalogClass(hinted, ["read", "act"], owned)).toBe("act");
    // a listed slug the provider no longer tags read-only, or tags destructive, is no read either
    expect(catalogClass({ readOnly: false, destructive: false, slug: "SLACK_FETCH_CONVERSATION_HISTORY" }, ["read", "act"], owned)).toBe("act");
    expect(catalogClass({ readOnly: true, destructive: true, slug: "SLACK_FETCH_CONVERSATION_HISTORY" }, ["read", "act"], owned)).toBe("act");
    // a toolkit with no list is classed by the hints alone, as before
    expect(catalogClass({ ...hinted, slug: "ANYTHING" }, ["read", "act"], undefined)).toBe("read");
  });

  describe("a Slack connection, whose token can hold more than its level (the review of #2001)", () => {
    const view = (level: "read" | "act") => ({ id: "composio-slack-000001", provider: "slack", label: "Acme (Ana)", level });
    const slack = SLACK_CONNECTOR.composio as ComposioBinding;
    const slackTool = (slug: string, readOnly: boolean): ToolListing => ({
      slug,
      toolkit: "slack",
      description: `${slug} words`,
      schema: { type: "object", properties: {} },
      readOnly,
      destructive: false,
      deprecated: false,
      spends: false,
    });
    function slackService(listed: readonly ToolListing[]) {
      const { proxy, ran } = recording();
      const service: ComposioService = {
        ...proxy,
        tools: async (request) => listed.filter((each) => request.slugs === undefined || request.slugs.includes(each.slug)),
      };
      return { service, ran };
    }
    async function outcome(run: Promise<unknown>): Promise<string> {
      try {
        await run;
        return "ran";
      } catch (error) {
        return error instanceof CallFailure ? error.code : String(error);
      }
    }
    const send = { name: "slack.SLACK_SEND_MESSAGE", version: "catalog" as const, slug: "SLACK_SEND_MESSAGE", arguments: { channel: "C1", text: "hi" } };

    test("refuses a write the provider tags read-only at Read, sending nothing: the hint is not what bounds a read", async () => {
      const { service, ran } = slackService([slackTool("SLACK_SEND_MESSAGE", true)]);
      expect(await outcome(new ComposioConnection(view("read"), slack, ACCOUNT, service).tool(send, RUN))).toBe("internal_error");
      expect(ran).toEqual([]);
    });

    test("runs a listed read at Read, and lists only the listed reads as read", async () => {
      const { service, ran } = slackService([
        slackTool("SLACK_FETCH_CONVERSATION_HISTORY", true),
        slackTool("SLACK_SEND_MESSAGE", true),
        slackTool("SLACK_FIND_CHANNELS", false),
      ]);
      const read = new ComposioConnection(view("read"), slack, ACCOUNT, service);
      expect(await outcome(read.tool({ ...send, name: "slack.SLACK_FETCH_CONVERSATION_HISTORY", slug: "SLACK_FETCH_CONVERSATION_HISTORY" }, RUN))).toBe("ran");
      expect(ran.map((each) => each.tool)).toEqual(["SLACK_FETCH_CONVERSATION_HISTORY"]);
      const act = new ComposioConnection(view("act"), slack, ACCOUNT, service);
      expect((await act.catalog({ limit: 8 }, RUN)).map((each) => [each.slug, each.class])).toEqual([
        ["SLACK_FETCH_CONVERSATION_HISTORY", "read"],
        ["SLACK_SEND_MESSAGE", "act"],
        ["SLACK_FIND_CHANNELS", "act"],
      ]);
    });

    test("fails closed at a version its list was not recorded for: nothing is a read", async () => {
      const { service, ran } = slackService([slackTool("SLACK_FETCH_CONVERSATION_HISTORY", true)]);
      const moved: ComposioBinding = { ...slack, version: "20270101_00" };
      const read = new ComposioConnection(view("read"), moved, ACCOUNT, service);
      expect(await outcome(read.tool({ ...send, name: "slack.SLACK_FETCH_CONVERSATION_HISTORY", slug: "SLACK_FETCH_CONVERSATION_HISTORY" }, RUN))).toBe(
        "internal_error",
      );
      expect(ran).toEqual([]);
    });
  });

  test("lists the toolkit's tools at the binding's version, leaving out deprecated ones, other toolkits' and classes it doesn't offer", async () => {
    const { service, asked } = listing();
    const github = new ComposioConnection(GithubView, Github, ACCOUNT, service);
    expect((await github.catalog({ query: "branch", limit: 8 }, RUN)).map((each) => [each.slug, each.class])).toEqual([
      ["GITHUB_LIST_BRANCHES", "read"],
      ["GITHUB_CREATE_A_REFERENCE", "act"],
      ["GITHUB_DELETE_A_REPOSITORY", "act"],
      ["GITHUB_CREATE_SPONSORSHIP", "act"],
      ["GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER", "act"],
    ]);
    expect(asked[0]).toEqual({ toolkit: "github", version: Github.version, limit: 8, query: "branch" });
    const drive = new ComposioConnection(DriveView, Drive, ACCOUNT, listing().service);
    expect((await drive.catalog({ limit: 8 }, RUN)).map((each) => [each.slug, each.class])).toEqual([
      ["GOOGLEDRIVE_CREATE_FILE", "draft"],
      ["GOOGLEDRIVE_LIST_FILES", "read"],
    ]);
  });

  test("runs a catalogue tool by its slug at the binding's version, its class read from the catalogue", async () => {
    const { service, ran } = listing();
    const github = new ComposioConnection(GithubView, Github, ACCOUNT, service);
    await github.tool(
      { name: "github.GITHUB_CREATE_A_REFERENCE", version: "catalog", slug: "GITHUB_CREATE_A_REFERENCE", arguments: { ref: "refs/heads/x" } },
      RUN,
    );
    expect(ran).toEqual([
      {
        account: ACCOUNT,
        connection: GithubView.id,
        toolkit: "github",
        version: Github.version,
        tool: "GITHUB_CREATE_A_REFERENCE",
        arguments: { ref: "refs/heads/x" },
      },
    ]);
  });

  test("marks a tool that may spend money as the adapter's check said, and one no check cleared as spending", async () => {
    const github = new ComposioConnection(GithubView, Github, ACCOUNT, listing().service);
    const spends = Object.fromEntries((await github.catalog({ limit: 8 }, RUN)).map((each) => [each.slug, each.spends]));
    expect(spends).toMatchObject({
      GITHUB_LIST_BRANCHES: false,
      GITHUB_CREATE_A_REFERENCE: false,
      GITHUB_CREATE_SPONSORSHIP: true,
      GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER: true,
    });
  });

  test.for([
    ["a tool that may spend money", { ...GithubView }, "github.GITHUB_CREATE_SPONSORSHIP", "GITHUB_CREATE_SPONSORSHIP"],
    [
      "a tool no check cleared of spending",
      { ...GithubView },
      "github.GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
      "GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
    ],
    ["a name that isn't the connector's", { ...GithubView }, "gitlab.GITHUB_CREATE_A_REFERENCE", "GITHUB_CREATE_A_REFERENCE"],
    ["a slug the catalogue doesn't have", { ...GithubView }, "github.GITHUB_NOPE", "GITHUB_NOPE"],
    ["a deprecated tool", { ...GithubView }, "github.GITHUB_OLD_THING", "GITHUB_OLD_THING"],
    ["a class above the connection's level", { ...GithubView, level: "read" as const }, "github.GITHUB_CREATE_A_REFERENCE", "GITHUB_CREATE_A_REFERENCE"],
    [
      "a class the connection's permissions turn off",
      { ...GithubView, allow: ["read" as const] },
      "github.GITHUB_DELETE_A_REPOSITORY",
      "GITHUB_DELETE_A_REPOSITORY",
    ],
  ] as const)("refuses %s with internal_error, nothing sent", async ([, view, name, slug]) => {
    const { service, ran } = listing();
    const connection = new ComposioConnection(view, Github, ACCOUNT, service);
    expect((await refusal(connection.tool({ name, version: "catalog", slug, arguments: {} }, RUN))).code).toBe("internal_error");
    expect(ran).toEqual([]);
  });

  test("runs a tool that may spend money when the caller opens the wall for a mode with no gates, and refuses it otherwise", async () => {
    const call = { name: "github.GITHUB_CREATE_SPONSORSHIP", version: "catalog", slug: "GITHUB_CREATE_SPONSORSHIP", arguments: {} };
    const walled = listing();
    expect((await refusal(new ComposioConnection(GithubView, Github, ACCOUNT, walled.service).tool(call, RUN))).code).toBe("internal_error");
    expect(walled.ran).toEqual([]);
    const open = listing();
    await new ComposioConnection(GithubView, Github, ACCOUNT, open.service, false, true).tool(call, RUN);
    expect(open.ran).toHaveLength(1);
  });

  test("has none through a binding that rides on the proxy, and fails unavailable without a catalogue to read", async () => {
    expect(await new ComposioConnection(VIEW, BINDING, ACCOUNT, listing().service).catalog({ limit: 5 }, RUN)).toEqual([]);
    const bare = new ComposioConnection(GithubView, Github, ACCOUNT, recording().proxy);
    expect((await refusal(bare.catalog({ limit: 5 }, RUN))).code).toBe("unavailable");
  });
});
