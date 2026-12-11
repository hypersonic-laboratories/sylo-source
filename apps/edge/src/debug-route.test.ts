// The team's read of debug traces (client protocol, rule 649): only with the read token whose hash the edge holds, and nothing without it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { debugTracesRoute, type TraceReader } from "./debug-route.ts";

// biome-ignore lint/security/noSecrets: a made-up read token, the test's own.
const TOKEN = "team-read-token-0123456789abcdef";

async function hashOf(token: string): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

const TRACE = { id: "t1", at: 5, kind: "turn" as const, bytes: 3, sealed: "AAAA" };

function reader(asked: unknown[]): TraceReader {
  return async (name, after, afterId) => {
    asked.push(afterId === undefined ? { name, after } : { name, after, afterId });
    return name === "someone-else" ? "refused" : { traces: [TRACE], more: false };
  };
}

function get(path: string, token?: string): Request {
  return new Request(`https://edge.example.invalid${path}`, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } });
}

describe("the debug traces route", () => {
  it("answers the sealed traces to the read token", async () => {
    const asked: unknown[] = [];
    const env = { DEBUG_READ_HASH: await hashOf(TOKEN) };
    const response = await debugTracesRoute(get("/debug/traces/acct-1?after=4", TOKEN), env, reader(asked), () => undefined);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ traces: [TRACE], more: false });
    expect(asked).toEqual([{ name: "acct-1", after: 4 }]);
  });

  it("goes on after a trace by its id, so two that ended in one millisecond are not skipped at a page's end", async () => {
    const asked: unknown[] = [];
    const env = { DEBUG_READ_HASH: await hashOf(TOKEN) };
    expect((await debugTracesRoute(get("/debug/traces/acct-1?after=4&afterId=t1", TOKEN), env, reader(asked), () => undefined)).status).toBe(200);
    // biome-ignore lint/security/noSecrets: a made-up query.
    expect((await debugTracesRoute(get("/debug/traces/acct-1?after=4&afterId=a%20b", TOKEN), env, reader(asked), () => undefined)).status).toBe(404);
    expect(asked).toEqual([{ name: "acct-1", after: 4, afterId: "t1" }]);
  });

  it("doesn't exist without the token's hash, and refuses any other token, name or method", async () => {
    const asked: unknown[] = [];
    const read = reader(asked);
    const quiet = () => undefined;
    expect((await debugTracesRoute(get("/debug/traces/acct-1", TOKEN), {}, read, quiet)).status).toBe(404);
    const env = { DEBUG_READ_HASH: await hashOf(TOKEN) };
    expect((await debugTracesRoute(get("/debug/traces/acct-1"), env, read, quiet)).status).toBe(401);
    expect((await debugTracesRoute(get("/debug/traces/acct-1", `${TOKEN}x`), env, read, quiet)).status).toBe(401);
    expect((await debugTracesRoute(get("/debug/traces/a/b", TOKEN), env, read, quiet)).status).toBe(404);
    expect((await debugTracesRoute(get("/debug/traces/acct-1?after=-1", TOKEN), env, read, quiet)).status).toBe(404);
    expect((await debugTracesRoute(get("/debug/traces/someone-else", TOKEN), env, read, quiet)).status).toBe(404);
    const post = new Request("https://edge.example.invalid/debug/traces/acct-1", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
    expect((await debugTracesRoute(post, env, read, quiet)).status).toBe(405);
    expect(asked).toEqual([{ name: "someone-else", after: 0 }]);
  });
});
