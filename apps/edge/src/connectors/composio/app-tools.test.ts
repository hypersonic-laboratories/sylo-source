// `sylo app` over a Composio connection, through the adapter and the fake Composio: a tool runs by its slug at the toolkit version the entry
// pins, naming the record's account and user; what it answers reaches the model in our words, stripped, and neither the key, an id of
// Composio's nor the tool's own error text reaches the model or a log.
import { syloNamespaces } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { ConnectionLevel, Connectors, SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { levelAllows } from "@sylo/connectors/definition";
import { TODOIST_CONNECTOR } from "@sylo/connectors/providers";
import { FAKE_COMPOSIO_KEY, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../../log.ts";
import { backendConnection, handlerAccount } from "../connectors.ts";
import { composioFromEnv } from "./client.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0);
const COMMAND_LINE = CommandLine.build(syloNamespaces({ testActions: false }));
const CONNECTION = "conn-todoist-00000001";
const USER = "user-me-000000000001";
const VERSION = TODOIST_CONNECTOR.composio?.version ?? "";

interface Person {
  readonly composio: FakeComposio;
  readonly logged: LogFields[];
  readonly ctx: SyloContext;
  readonly run: (line: string) => Promise<{ readonly text: string; readonly error: string | undefined }>;
}

/** A person with one Todoist account at `level`, connected through Composio, and the fake Composio's Todoist tools behind it. */
function person(level: ConnectionLevel = "draft"): Person {
  const composio = new FakeComposio({
    upstream: new FakeProviderServer(),
    toolkits: [{ slug: "todoist", api: ["https://api.todoist.com"], managed: true }],
    now: () => NOW,
  });
  const auth = composio.authConfig("todoist");
  const account = composio.connect({ user: USER, authConfig: auth, subject: "ana@example.com", scopes: [] });
  composio.tool("TODOIST_GET_ALL_TASKS", {
    toolkit: "todoist",
    version: VERSION,
    run: () => ({
      data: {
        tasks: [{ id: "task00000001", content: "Bank login", description: "Your verification code is 482913", project_id: "proj00000001", priority: 1 }],
      },
    }),
  });
  composio.tool("TODOIST_CREATE_TASK", {
    toolkit: "todoist",
    version: VERSION,
    run: (args) =>
      args.content === "fail" ? { error: `Task rejected for ${USER} with key ${FAKE_COMPOSIO_KEY}` } : { data: { id: "task00000003", content: args.content } },
  });
  const record: ConnectionRecord = {
    v: 2,
    backend: "composio",
    provider: "todoist",
    connection: CONNECTION,
    label: "ana@example.com",
    subject: "ana@example.com",
    level,
    connectedAt: NOW,
    generation: 1,
    composio: { account, user: USER, auth },
  };
  const logged: LogFields[] = [];
  const store = new Map<string, unknown>();
  const client = composioFromEnv(
    { COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY },
    {
      log: (_event, fields) => logged.push(fields),
      kv: { get: (key) => store.get(key), put: (key, value) => store.set(key, value) },
      now: () => NOW,
      fetch: composio.fetch,
    },
    { allows: () => true, record: () => undefined },
  );
  if (client === undefined) {
    throw new Error("no adapter");
  }
  const connection = backendConnection(record, {
    host: { fetch: async () => new Response("", { status: 500 }), now: () => NOW, renew: async () => ({ ok: false, code: "unavailable" }) },
    composio: client,
  });
  if (connection === undefined) {
    throw new Error("no connection");
  }
  const connectors: Connectors = {
    connected: async () => [{ provider: "todoist", level }],
    connection: async (wanted) => {
      if (wanted.provider !== undefined && wanted.provider !== "todoist") {
        throw new CommandError({ code: "not_connected", message: "No connected account serves this." });
      }
      if (!levelAllows(level, wanted.level)) {
        throw new CommandError({ code: "level_too_low", message: "The account's access is too low for this." });
      }
      return handlerAccount(connection);
    },
  };
  // The work is the person's own words, as a turn that has read nothing is: a draft tool asks the host, and a host that cannot say refuses it.
  const ctx: SyloContext = { ...fakeContext({ now: NOW }).ctx, connectors };
  const manuals = new ManualsRead();
  const run = async (line: string) => {
    const answered = await executeTool(COMMAND_LINE, { command: line }, { manuals, ctx, signal: new AbortController().signal });
    return { text: answered.text, error: answered.error };
  };
  return { composio, logged, ctx, run };
}

function leaked(found: Person, texts: readonly string[]): string[] {
  const all = JSON.stringify([texts, found.logged]);
  return [FAKE_COMPOSIO_KEY, USER, ...found.composio.accounts.keys()].filter((canary) => all.includes(canary));
}

describe("sylo app through Composio", () => {
  it("runs a tool by its slug at the pinned version for the record's account, its answer in our words", async () => {
    const found = person();
    const listed = await found.run("sylo app run --tool todoist.tasks");
    expect(listed).toEqual({
      text: ["1. Bank login", "   Id task00000001, project proj00000001", "   Your verification code is 482913"].join("\n"),
      error: undefined,
    });
    const [request] = found.composio.requests;
    expect(found.composio.requests).toHaveLength(1);
    expect(request).toMatchObject({
      op: "execute",
      key: true,
      path: "/api/v3.1/tools/execute/TODOIST_GET_ALL_TASKS",
      body: { version: VERSION, user_id: USER, connected_account_id: [...found.composio.accounts.keys()][0], arguments: { limit: 20 } },
    });
    expect(found.logged).toEqual([
      expect.objectContaining({ op: "execute", toolkit: "todoist", tool: "TODOIST_GET_ALL_TASKS", connection: CONNECTION, code: "ok" }),
    ]);
    expect(leaked(found, [listed.text])).toEqual([]);
  });

  it("adds a task as a draft, and tells of a tool's failure in our words alone", async () => {
    const found = person();
    expect((await found.run('sylo app draft --tool todoist.add-task --arg "task=Buy milk"')).text).toBe(
      "Added the task Buy milk to Todoist (task task00000003). The person can change or remove it there.",
    );
    const failed = await found.run("sylo app draft --tool todoist.add-task --arg task=fail");
    expect(failed).toEqual({
      text: "error unavailable: The app couldn't do that.\nhint: Check the arguments against the tool's manual.",
      error: "unavailable",
    });
    expect(leaked(found, [failed.text])).toEqual([]);
  });

  it("finds the connected app's tools, and runs nothing above the connection's level", async () => {
    const found = person("read");
    expect((await found.run('sylo app search --query "add a task"')).text.split("\n")[0]).toMatch(/^todoist\.add-task \[draft\]: /);
    expect(await found.run('sylo app draft --tool todoist.add-task --arg "task=Buy milk"')).toMatchObject({ error: "level_too_low" });
    // The search read the toolkit's own catalogue (connectors spec, rule 117), a listing of its tools; no tool ran.
    expect(found.composio.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /api/v3.1/tools"]);
  });

  it("refuses at the connection a tool call at another version than its binding's, sending nothing", async () => {
    const found = person();
    const account = await found.ctx.connectors.connection({ namespace: "app", provider: "todoist", level: "read" }, new AbortController().signal);
    await expect(account.tool?.({ name: "todoist.tasks", version: "20260101_00", arguments: {} }, new AbortController().signal)).rejects.toThrow();
    expect(found.composio.requests).toEqual([]);
  });
});
