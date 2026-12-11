import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runChat } from "./chat.ts";
import { parseChatArgs } from "./options.ts";
import { resetUrl } from "./reset.ts";
import { SeqStore, seqKey } from "./seq-store.ts";

const TOKEN = "r".repeat(43);

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
}

let server: Server;
let received: Received[];
let status: number;
let home: string;

beforeEach(async () => {
  received = [];
  status = 204;
  server = createServer((request, response) => {
    received.push({ method: request.method, url: request.url, headers: request.headers });
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  home = mkdtempSync(join(tmpdir(), "sylo-chat-reset-"));
  mkdirSync(join(home, ".sylo"));
  writeFileSync(join(home, ".sylo", "dev-tokens-local.json"), JSON.stringify({ [TOKEN]: "dev-test" }));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

function connectUrl(): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the test server isn't listening");
  }
  return `ws://127.0.0.1:${address.port}/connect`;
}

async function reset(url = connectUrl()): Promise<{ code: number; output: string }> {
  const command = parseChatArgs(["--url", url, "--user", "dev-test", "--timeout", "5", "--reset"]);
  if (command.kind !== "chat") {
    throw new Error("expected options");
  }
  let output = "";
  const sink = new Writable({
    write: (chunk: Buffer, _encoding, callback) => {
      output += chunk.toString("utf8");
      callback();
    },
  });
  const code = await runChat(command.options, { home, environ: {}, input: process.stdin, output: sink });
  return { code, output };
}

describe("sylo-chat --reset", () => {
  it("asks the edge beside /connect, over http for ws and https for wss", () => {
    expect(resetUrl("ws://127.0.0.1:8787/connect")).toBe("http://127.0.0.1:8787/dev/reset");
    expect(resetUrl("wss://edge.staging.example.com/connect")).toBe("https://edge.staging.example.com/dev/reset");
    expect(resetUrl("wss://branch.edge.preview.example.com/elsewhere?x=1#y")).toBe("https://branch.edge.preview.example.com/dev/reset");
  });

  it("posts the user's token, and starts this machine's place in the thread over", async () => {
    const store = new SeqStore(home);
    store.set(seqKey(connectUrl(), "dev-test"), 41);
    const { code, output } = await reset();
    expect(code).toBe(0);
    expect(received).toEqual([expect.objectContaining({ method: "POST", url: "/dev/reset" })]);
    expect(received[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(output).toContain("Cleared dev-test's Sylo on 127.0.0.1:");
    expect(store.get(seqKey(connectUrl(), "dev-test"))).toBe(0);
  });

  it("stops with exit code 2 when the token is refused, naming the user but never the token", async () => {
    status = 401;
    const store = new SeqStore(home);
    store.set(seqKey(connectUrl(), "dev-test"), 41);
    const { code, output } = await reset();
    expect(code).toBe(2);
    expect(output).toContain("refused the token for dev-test in");
    expect(output).not.toContain(TOKEN);
    expect(store.get(seqKey(connectUrl(), "dev-test"))).toBe(41);
  });

  it("fails with exit code 1 where the edge offers no reset, or can't be reached", async () => {
    status = 404;
    const refused = await reset();
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("offers no reset");
    const away = await reset("ws://127.0.0.1:9/connect");
    expect(away.code).toBe(1);
    expect(away.output).toContain("couldn't reach 127.0.0.1:9");
  });
});
