// The two custom connector records (connectors spec, rules 119 and 120): what is read, and what is refused rather than guessed at.
import { describe, expect, test } from "vitest";
import { decodeCustomRecord, decodeCustomToolsRecord, MAX_CUSTOM_TOOLS, NEW_CUSTOM_LEVEL } from "./custom-record.ts";

const OAUTH = {
  kind: "oauth",
  issuer: "https://auth.example.com",
  authorize: "https://auth.example.com/authorize",
  token: "https://auth.example.com/token",
  clientId: "client-1",
  registration: "dynamic",
  scopes: ["mcp"],
  resource: "https://mcp.example.com/mcp",
};
const base = {
  v: 1,
  connection: `connection${"-".repeat(10)}id`.slice(0, 22),
  server: "x-demo",
  title: "Demo",
  kind: "remote",
  runs: "sylo",
  endpoint: "https://mcp.example.com/mcp",
  label: "Demo",
  connectedAt: 1791288000000,
  generation: 1,
  level: "read",
  added: { by: "person", at: 1791288000000 },
};
const none = { ...base, auth: { kind: "none" } };
const oauth = { ...base, auth: OAUTH, access: "at-1", accessExpires: 1791291600000, refresh: "rt-1" };
const text = (value: unknown) => JSON.stringify(value);
const at = base.connection;

describe("decodeCustomRecord", () => {
  test("a new connection is made at act, and a record at either level is read", () => {
    expect(NEW_CUSTOM_LEVEL).toBe("act");
    expect(decodeCustomRecord(text({ ...none, level: NEW_CUSTOM_LEVEL }), at).ok).toBe(true);
    expect(decodeCustomRecord(text({ ...none, level: "read" }), at).ok).toBe(true);
  });

  test("reads a server with no sign-in and one with OAuth", () => {
    expect(decodeCustomRecord(text(none), at)).toEqual({ ok: true, record: none });
    expect(decodeCustomRecord(text(oauth), at)).toEqual({ ok: true, record: oauth });
  });

  test("a lapsed OAuth connection holds no token", () => {
    const lapsed = { ...oauth, lapsed: true, access: undefined, accessExpires: undefined, refresh: undefined };
    expect(decodeCustomRecord(text(lapsed), at).ok).toBe(true);
    expect(decodeCustomRecord(text({ ...oauth, lapsed: true }), at)).toEqual({ ok: false, code: "invalid_record" });
  });

  test.for([
    ["an OAuth record with no access token", { ...oauth, access: undefined }],
    ["a no-sign-in record with a token", { ...none, access: "x", accessExpires: 1 }],
    ["a no-sign-in record that lapsed", { ...none, lapsed: true }],
    ["a server name without x-", { ...none, server: "demo" }],
    ["a server name of 30 characters after x-", { ...none, server: `x-${"a".repeat(30)}` }],
    ["an http endpoint", { ...none, endpoint: "http://mcp.example.com/mcp" }],
    ["a title with a control character", { ...none, title: "a\u0007b" }],
    ["a title over 64 code points", { ...none, title: "a".repeat(65) }],
    ["a level of draft", { ...none, level: "draft" }],
    ["a package kind", { ...none, kind: "package" }],
    ["a place other than sylo", { ...none, runs: "computer" }],
    ["a member it does not know", { ...none, more: 1 }],
    ["a connection id of the wrong length", { ...none, connection: "short" }],
    ["a source that is not https", { ...none, added: { by: "sylo", at: 1, source: "http://x.example.com" } }],
    ["a who it does not know", { ...none, added: { by: "server", at: 1 } }],
  ] as const)("refuses %s", ([, record]) => {
    const connection = (record as { connection?: string }).connection ?? at;
    expect(decodeCustomRecord(text(record), connection)).toEqual({ ok: false, code: "invalid_record" });
  });

  test("refuses a version it does not know, bad JSON, and a record read at another id", () => {
    expect(decodeCustomRecord(text({ ...none, v: 2 }), at)).toEqual({ ok: false, code: "unsupported_version" });
    expect(decodeCustomRecord("{", at)).toEqual({ ok: false, code: "malformed" });
    expect(decodeCustomRecord("[]", at)).toEqual({ ok: false, code: "malformed" });
    expect(decodeCustomRecord(`{"v":1,"v":1}`, at)).toEqual({ ok: false, code: "malformed" });
    expect(decodeCustomRecord(text(none), "other-connection-id-xy")).toEqual({ ok: false, code: "wrong_connection" });
  });
});

const tool = {
  tool: "publish",
  description: "d",
  schema: { type: "object", properties: { n: { type: "number", minimum: 0.5 } } },
  class: "act",
  spends: false,
};
const tools = { v: 1, server: "x-demo", listedAt: 1791288000000, hash: "a".repeat(64), tools: [tool] };

describe("decodeCustomToolsRecord", () => {
  test("reads a snapshot, fractions in a schema included", () => {
    expect(decodeCustomToolsRecord(text(tools))).toEqual({ ok: true, record: tools });
  });

  test.for([
    ["a tool name with a space", { ...tools, tools: [{ ...tool, tool: "a b" }] }],
    ["a repeated tool", { ...tools, tools: [tool, tool] }],
    ["129 tools", { ...tools, tools: Array.from({ length: MAX_CUSTOM_TOOLS + 1 }, (_, n) => ({ ...tool, tool: `t${n}` })) }],
    ["a schema over 8192 bytes", { ...tools, tools: [{ ...tool, schema: { x: "a".repeat(8200) } }] }],
    ["a description over 1000 characters", { ...tools, tools: [{ ...tool, description: "d".repeat(1001) }] }],
    ["a class of draft", { ...tools, tools: [{ ...tool, class: "draft" }] }],
    ["a bad hash", { ...tools, hash: "xyz" }],
  ] as const)("refuses %s", ([, record]) => {
    expect(decodeCustomToolsRecord(text(record))).toEqual({ ok: false, code: "invalid_record" });
  });

  test("128 tools are read", () => {
    const full = { ...tools, tools: Array.from({ length: MAX_CUSTOM_TOOLS }, (_, n) => ({ ...tool, tool: `t${n}` })) };
    expect(decodeCustomToolsRecord(text(full)).ok).toBe(true);
  });

  test("an unknown version is refused", () => {
    expect(decodeCustomToolsRecord(text({ ...tools, v: 2 }))).toEqual({ ok: false, code: "unsupported_version" });
  });
});
