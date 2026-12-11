// `sylo-mcp` and `sylo-secret`, the image's programs for a computer's MCP servers and kept keys (the browser-box spec, rules 193 and 194), run for real
// against a small server of this test's own that speaks the protocol over standard input and output. POSIX alone, as the box is.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeptStore } from "./kept.ts";

const POSIX = process.platform !== "win32";
const MCP = fileURLToPath(new URL("../../image/sylo-mcp.mjs", import.meta.url));
const KEPT_VALUE = "kept-key-0123456789abcdef-test";

/** A server: one tool, `echo`, which answers its arguments and whether a variable it was started with holds the key; `slow` never answers. */
const SERVER = `
const readline = require("node:readline");
const lines = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
  } else if (message.method === "tools/list") {
    send({ id: message.id, result: { tools: [
      { name: "echo", description: "Answers what it was given.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
      { name: "slow", description: "Never answers.", inputSchema: { type: "object" } },
      { name: "broken", description: "Reports an error.", inputSchema: { type: "object" } },
    ] } });
  } else if (message.method === "tools/call" && message.params.name === "echo") {
    send({ id: message.id, result: { content: [{ type: "text", text: "echo:" + message.params.arguments.text + " key:" + (process.env.VALUE_FROM === ${JSON.stringify(KEPT_VALUE)} ? "ok" : String(process.env.VALUE_FROM)) + " plain:" + process.env.PLAIN }] } });
  } else if (message.method === "tools/call" && message.params.name === "broken") {
    send({ id: message.id, result: { isError: true, content: [{ type: "text", text: "it broke" }] } });
  } else if (message.method === "tools/call") {
    // slow: say nothing
  }
});
`;

let root: string;
let home: string;

function mcp(args: string[], input = ""): { code: number | null; out: string; err: string } {
  const ran = spawnSync(process.execPath, [MCP, ...args], {
    input,
    encoding: "utf8",
    env: { HOME: home, PATH: "/usr/bin:/bin", SYLO_MCP_SECONDS: "3" },
    timeout: 30_000,
  });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-mcp-test-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, "server.cjs"), SERVER);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("sylo-mcp (rule 194)", () => {
  const command = () => `${process.execPath} ${join(root, "server.cjs")}`;

  it("registers a server, lists it, lists its tools and one tool's schema, calls a tool with JSON arguments and forgets it", async () => {
    expect(mcp(["list"]).out).toBe("No MCP server is registered.\n");
    const added = mcp(["add", "fake", command(), "PLAIN=visible"]);
    expect(added.code).toBe(0);
    expect(statSync(join(home, ".config", "sylo", "mcp.json")).mode & 0o777).toBe(0o600);
    expect(mcp(["list"]).out).toContain("fake: ");
    const tools = mcp(["tools", "fake"]);
    expect(tools.code).toBe(0);
    expect(tools.out).toContain("echo(text*:string): Answers what it was given.");
    expect(JSON.parse(mcp(["tools", "fake", "echo"]).out)).toMatchObject({ name: "echo", inputSchema: { required: ["text"] } });
    const called = mcp(["call", "fake", "echo"], JSON.stringify({ text: "hello 'quoted' \"world\"" }));
    expect(called.code).toBe(0);
    expect(called.out).toBe("echo:hello 'quoted' \"world\" key:undefined plain:visible\n");
    expect(mcp(["remove", "fake"]).out).toBe("Removed fake.\n");
    expect(mcp(["call", "fake", "echo"], "{}").code).toBe(1);
  });

  it("hands a server a kept key as the variable it was registered with, by the key's name, and refuses a name that has none", async () => {
    await new KeptStore(join(home, ".config", "sylo", "secrets")).keep("stripe", KEPT_VALUE, "https://dashboard.stripe.com");
    expect(mcp(["add", "fake", command(), "--secret", "VALUE_FROM=stripe"]).code).toBe(0);
    const called = mcp(["call", "fake", "echo"], JSON.stringify({ text: "x" }));
    expect(called.out).toContain("key:ok");
    expect(called.out).not.toContain(KEPT_VALUE);
    expect(mcp(["list"]).out).toContain("stripe");
    expect(mcp(["list"]).out).not.toContain(KEPT_VALUE);
    expect(readFileSync(join(home, ".config", "sylo", "mcp.json"), "utf8")).not.toContain(KEPT_VALUE);
    expect(mcp(["add", "other", command(), "--secret", "VALUE_FROM=absent"]).code).toBe(0);
    const missing = mcp(["tools", "other"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("no key is kept as absent");
  });

  // The server that never answers is waited on for the 3 s the call is given, for real: the test's own timeout is generous for a loaded runner, and
  // that the call ends at all (with the program's own answer, not the 30 s `spawnSync` would kill it at) is what says it was ended.
  it("ends a call that gets no answer, with the server stopped, and says when a tool reports an error", { timeout: 90_000 }, () => {
    mcp(["add", "fake", command()]);
    const slow = mcp(["call", "fake", "slow"], "{}");
    expect(slow.code).toBe(1);
    expect(slow.err).toContain("no answer within 3 s");
    const broken = mcp(["call", "fake", "broken"], "{}");
    expect(broken.code).toBe(1);
    expect(broken.out).toBe("The tool reported an error:\nit broke\n");
  });

  it("refuses names, arguments and commands that are not of its form", () => {
    expect(mcp(["add", "Bad Name", "x"]).code).toBe(2);
    expect(mcp(["add", "fake", "a\nb"]).code).toBe(2);
    expect(mcp(["add", "fake", "x", "1BAD=x"]).code).toBe(2);
    expect(mcp(["add", "fake", "x", "--secret", "K=Bad Name"]).code).toBe(2);
    mcp(["add", "fake", command()]);
    expect(mcp(["call", "fake", "echo"], "[1]").code).toBe(2);
    expect(mcp(["call", "fake", "echo"], "not json").code).toBe(2);
    expect(mcp(["nonsense"]).code).toBe(2);
  });
});
