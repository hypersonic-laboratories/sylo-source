// The custom servers the device lists: the records of one server come together, accounts in the order they were connected, and nothing secret leaves.
import type { CustomRecord, CustomToolsRecord } from "@sylo/protocol/connectors/custom-record";
import { describe, expect, it } from "vitest";
import { serversOf } from "./custom-accounts.ts";

const record = (connection: string, connectedAt: number, more: Partial<CustomRecord> = {}): CustomRecord =>
  ({
    v: 1,
    connection,
    server: "x-quoll",
    title: "QUOLL",
    kind: "remote",
    runs: "sylo",
    endpoint: "https://mcp.quoll.example.com/mcp",
    auth: {
      kind: "oauth",
      issuer: "https://accounts.quoll.example.com",
      authorize: "https://accounts.quoll.example.com/authorize",
      token: "https://accounts.quoll.example.com/token",
      clientId: "c",
      registration: "dynamic",
      scopes: [],
      resource: "https://mcp.quoll.example.com/mcp",
    },
    label: "QUOLL",
    connectedAt,
    generation: 1,
    level: "read",
    added: { by: "sylo", at: connectedAt, source: "https://quoll.example.com/docs" },
    access: "SECRET-ACCESS",
    accessExpires: 99,
    refresh: "SECRET-REFRESH",
    ...more,
  }) as CustomRecord;

describe("serversOf", () => {
  it("joins a server's records and its tool snapshot, hosts only, and carries no token", () => {
    const tools = {
      v: 1,
      server: "x-quoll",
      listedAt: 1,
      hash: "h",
      tools: [{ tool: "publish_world", description: "Publishes.", schema: {}, class: "act", spends: false }],
    } as unknown as CustomToolsRecord;
    const [one, ...rest] = serversOf([record("b", 5), record("a", 2)], new Map([["x-quoll", tools]]));
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ server: "x-quoll", host: "mcp.quoll.example.com", authHost: "accounts.quoll.example.com" });
    expect(one?.accounts.map((a) => a.id)).toEqual(["a", "b"]);
    expect(one?.tools).toEqual([{ name: "publish_world", description: "Publishes.", class: "act" }]);
    expect(JSON.stringify(one)).not.toContain("SECRET");
  });

  it("reads a lapsed record as lapsed, and a server with no sign-in as having no sign-in host", () => {
    const { access: _a, accessExpires: _e, refresh: _r, ...bare } = record("a", 1);
    const lapsed = { ...bare, lapsed: true } as CustomRecord;
    expect(serversOf([lapsed], new Map())[0]?.accounts[0]?.lapsed).toBe(true);
    const open = { ...bare, auth: { kind: "none" } } as CustomRecord;
    expect(serversOf([open], new Map())[0]?.authHost).toBeUndefined();
  });
});
