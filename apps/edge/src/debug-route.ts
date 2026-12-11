// The Sylo team's read of debug traces (client protocol, rule 649): `GET /debug/traces/<account>?after=<ms>[&afterId=<id>]` answers that person's traces as
// sealed envelopes, which only the team trace key opens, off the edge. A bearer read token guards it, of which the edge holds only the SHA-256
// (`DEBUG_READ_HASH`, a var, or a Worker secret on production); without it the route doesn't exist. It logs how many traces it answered, never whose.
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { SealedTrace } from "./debug-traces.ts";
import { type Log, logEvent } from "./log.ts";

export const DEBUG_TRACES_PREFIX = "/debug/traces/";

const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{16,128})$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;

export interface DebugRouteEnv {
  /** The read token's SHA-256 in base64url, a var (a Worker secret on production): the token itself is in the team key file only. */
  readonly DEBUG_READ_HASH?: string;
}

/** What a person's Sylo answers the read: its sealed traces, or a refusal for a name that isn't its own. */
export type TraceReader = (
  name: string,
  after: number,
  afterId?: string,
) => Promise<{ readonly traces: readonly SealedTrace[]; readonly more: boolean } | "refused">;

export function isDebugTracesRoute(pathname: string): boolean {
  return pathname.startsWith(DEBUG_TRACES_PREFIX);
}

function plain(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`${body}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });
}

/** Whether `token` hashes to `expected`, compared in constant time. */
async function tokenMatches(token: string, expected: Uint8Array): Promise<boolean> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return hash.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(hash, expected);
}

export async function debugTracesRoute(request: Request, env: DebugRouteEnv, read: TraceReader, log: Log = logEvent): Promise<Response> {
  const text = env.DEBUG_READ_HASH?.trim() ?? "";
  const expected = HASH.test(text) ? decodeBase64url(text) : undefined;
  if (expected === undefined) {
    return plain(404, "Not found");
  }
  if (request.method !== "GET") {
    return plain(405, "Method not allowed", { allow: "GET" });
  }
  const [, token] = (request.headers.get("authorization") ?? "").match(BEARER) ?? [];
  if (token === undefined || !(await tokenMatches(token, expected))) {
    return plain(401, "Unauthorized");
  }
  const url = new URL(request.url);
  const name = url.pathname.slice(DEBUG_TRACES_PREFIX.length);
  const after = Number(url.searchParams.get("after") ?? "0");
  // With `afterId`, the read goes on after that trace, so two that ended in the same millisecond are not skipped at a page's end.
  const afterId = url.searchParams.get("afterId") ?? undefined;
  if (!ACCOUNT.test(name) || !Number.isSafeInteger(after) || after < 0 || (afterId !== undefined && !ACCOUNT.test(afterId))) {
    return plain(404, "Not found");
  }
  const answer = await read(name, after, afterId);
  if (answer === "refused") {
    return plain(404, "Not found");
  }
  log("debug.read", { traces: answer.traces.length, more: answer.more });
  return Response.json(answer, { headers: { "cache-control": "no-store" } });
}
