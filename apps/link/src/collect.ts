// The page-view collector: `/c.js`, the snippet the public site includes, and `/c`, the beacon it posts to (views.ts says what is counted).
// The beacon always answers 204 and sets no cookie; whether it counted is nobody's business but the dataset's.
import type { Answer } from "./answer.ts";
import { PAGE_VIEW_SCRIPT } from "./collect-script.ts";
import { respond } from "./http.ts";
import { countedOrigin, readView, recordView, type View, type ViewsEnv } from "./views.ts";

export const SCRIPT_PATH = "/c.js";
export const BEACON_PATH = "/c";

const BODY_MAX = 2048;

export function isCollectPath(pathname: string): boolean {
  return pathname === SCRIPT_PATH || pathname === BEACON_PATH;
}

function script(request: Request): Answer {
  const readable = request.method === "GET" || request.method === "HEAD";
  const headers = { "cache-control": "public, max-age=86400", "content-type": "text/javascript; charset=utf-8" };
  return { route: "views-script", redirected: false, response: respond(request, readable ? 200 : 405, headers, PAGE_VIEW_SCRIPT) };
}

function beacon(request: Request, status: number, headers: Readonly<Record<string, string>>): Answer {
  return { route: "views-beacon", redirected: false, response: respond(request, status, headers, null) };
}

/**
 * `defer` runs the counting after the answer, as `ctx.waitUntil` does; a failure of it never reaches the page. The body is read before the answer: a request's
 * body cannot be read once its response has gone, which is what a read left to `defer` would be.
 */
export async function answerCollect(request: Request, env: ViewsEnv, defer: (work: Promise<unknown>) => void, now = new Date()): Promise<Answer> {
  if (new URL(request.url).pathname === SCRIPT_PATH) {
    return script(request);
  }
  const origin = countedOrigin(request);
  const cors = origin === undefined ? {} : { "access-control-allow-origin": origin, vary: "origin" };
  if (request.method === "OPTIONS") {
    return beacon(request, 204, { ...cors, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" });
  }
  if (request.method !== "POST") {
    return beacon(request, 405, { ...cors, allow: "POST, OPTIONS" });
  }
  if (origin !== undefined) {
    const view = await bodyView(request);
    if (view !== undefined) {
      defer(recordView(request, env, view, now).catch(failed));
    }
  }
  return beacon(request, 204, cors);
}

/** A count that could not be written says so in the log, by a fixed word alone: nothing of the visitor, the page or the error. */
function failed(): false {
  // biome-ignore lint/suspicious/noConsole: Workers Logs collect console output, and this is a fixed content-free word.
  console.log(JSON.stringify({ event: "link", route: "views-beacon", failure: "write_failed" }));
  return false;
}

async function bodyView(request: Request): Promise<View | undefined> {
  try {
    const text = await request.text();
    return text.length > BODY_MAX ? undefined : readView(JSON.parse(text));
  } catch {
    return undefined;
  }
}
