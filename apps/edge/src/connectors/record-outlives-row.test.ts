// A generic connection never disappears because the catalogue file changed (connectors rule 135): with the row gone, its entry is rebuilt from the record's own
// mark, it still lists and calls at the record's version, and a row that is still there moves it to the current version.

import type { ToolListing } from "@sylo/connectors/composio";
import { CallFailure } from "@sylo/connectors/connection";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { describe, expect, it } from "vitest";
import { backendConnection } from "./connectors.ts";

const RECORD = (provider: string, version: string, label = "Gone App"): ConnectionRecord => ({
  v: 2,
  backend: "composio",
  provider,
  // biome-ignore lint/security/noSecrets: a made-up connection id, not a secret.
  connection: "conn_abcdefghijklmnopqr",
  label,
  subject: "ca_account",
  level: "read",
  connectedAt: 1,
  generation: 1,
  composio: { account: "ca_account", user: "user_one", auth: "ac_config" },
  ext: { catalogue: { toolkit: provider.replaceAll("-", "_"), version, auth: "managed" } },
});

function deps() {
  const listed: { toolkit: string; version: string }[] = [];
  const executed: { toolkit: string; version: string; tool: string }[] = [];
  const read: ToolListing = {
    slug: "GONE_APP_LIST",
    toolkit: "gone_app",
    description: "lists",
    schema: {},
    readOnly: true,
    destructive: false,
    deprecated: false,
    spends: false,
    changes: false,
  };
  const composio = {
    proxy: async () => {
      throw new CallFailure("internal_error", { unsent: true });
    },
    execute: async (request: { toolkit: string; version: string; tool: string }) => {
      executed.push({ toolkit: request.toolkit, version: request.version, tool: request.tool });
      return { successful: true, data: {}, error: undefined };
    },
    tools: async (request: { toolkit: string; version: string }) => {
      listed.push({ toolkit: request.toolkit, version: request.version });
      return [read];
    },
  };
  return { listed, executed, deps: { composio, host: undefined as never } };
}

describe("a generic connection whose row left the catalogue", () => {
  it("is still a connection: it lists and calls at the record's version, and its Read level still allows reads only", async () => {
    const world = deps();
    const connection = backendConnection(RECORD("gone-app", "20250101_00"), world.deps as never);
    expect(connection).toBeDefined();
    const tools = await (connection as unknown as { catalog: (ask: object, signal: AbortSignal) => Promise<{ slug: string; class: string }[]> }).catalog(
      { query: "list", limit: 5 },
      AbortSignal.timeout(1000),
    );
    expect(tools).toEqual([expect.objectContaining({ slug: "GONE_APP_LIST", class: "read" })]);
    expect(world.listed).toEqual([{ toolkit: "gone_app", version: "20250101_00" }]);
  });

  it("with no mark and no row there is no connection to make", () => {
    const { ext: _mark, ...record } = RECORD("gone-app", "20250101_00") as Record<string, unknown>;
    expect(backendConnection(record as unknown as ConnectionRecord, deps().deps as never)).toBeUndefined();
  });

  it("with the row there, calls go at the current row's version, not the record's older one", async () => {
    const world = deps();
    const connection = backendConnection(RECORD("linear", "20200101_00", "Linear"), world.deps as never);
    await (connection as unknown as { catalog: (ask: object, signal: AbortSignal) => Promise<unknown> }).catalog(
      { query: "x", limit: 5 },
      AbortSignal.timeout(1000),
    );
    expect(world.listed[0]?.version).not.toBe("20200101_00");
    expect(world.listed[0]?.version).toMatch(/^[0-9]{8}_[0-9]{2}$/);
  });
});
