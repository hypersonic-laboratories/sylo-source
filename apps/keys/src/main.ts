// The key page's Worker (crypto objects rules 247 to 259; backend API rule 147): a small Worker of its own on its own origin, apart from the
// app, which frames it. It serves the page and its two files, the script and the crypto core's module, from the build (build.mjs) through its
// assets binding, each with the page's headers, and the service worker and the signed release manifest it checks (SIGNING.md), and nothing
// else. It holds nothing and logs one content-free line a request.

import { type KeysEnv, readOrigins } from "./config.ts";
import { securityHeaders } from "./headers.ts";

/** A built file's name: the page's script or the crypto core's module, named by the start of its SHA-256 (build.mjs). */
const BUILT = /^\/(?:page\.[0-9a-f]{16}\.js|core\.[0-9a-f]{16}\.wasm)$/;

/** A built file's content never changes under its name, so it may be kept; the page itself is always asked for again. */
const KEPT = "public, max-age=31536000, immutable";

/** What the Worker serves: the route's name for the log, the file in the assets binding, its type and how long it may be kept. */
interface Served {
  readonly route: "page" | "script" | "core" | "sw" | "manifest";
  readonly file: string;
  readonly type: string;
  readonly cache: string;
}

/** What a path serves, or undefined: nothing but the page, the two files a build names, the service worker and the signed manifest. */
function served(pathname: string): Served | undefined {
  // The page, and the same page at /ceremony: the top-level window that runs one passkey ceremony for the frame (src/page/ceremony.ts).
  if (pathname === "/" || pathname === "/ceremony") {
    return { route: "page", file: "index.html", type: "text/html; charset=utf-8", cache: "no-store" };
  }
  if (pathname === "/sw.js") {
    // The browser asks for the service worker's script again at each update check: never kept.
    return { route: "sw", file: "sw.js", type: "text/javascript; charset=utf-8", cache: "no-store" };
  }
  if (pathname === "/manifest.json" || pathname === "/manifest.sig") {
    return { route: "manifest", file: pathname.slice(1), type: "application/json", cache: "no-store" };
  }
  if (!BUILT.test(pathname)) {
    return undefined;
  }
  const name = pathname.slice(1);
  return name.endsWith(".js")
    ? { route: "script", file: name, type: "text/javascript; charset=utf-8", cache: KEPT }
    : { route: "core", file: name, type: "application/wasm", cache: KEPT };
}

/** The answer to one request, and the fixed name of its route for the log. */
export async function answer(request: Request, env: KeysEnv): Promise<{ readonly response: Response; readonly route: string }> {
  const origins = readOrigins(env);
  if (origins === undefined || env.ASSETS === undefined) {
    return { response: new Response("Not configured\n", { status: 503, headers: { "Cache-Control": "no-store" } }), route: "unconfigured" };
  }
  const headers = securityHeaders(origins);
  const what = served(new URL(request.url).pathname);
  if (what === undefined) {
    return { response: new Response("Not found\n", { status: 404, headers }), route: "other" };
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return { response: new Response("Method not allowed\n", { status: 405, headers: { ...headers, allow: "GET, HEAD" } }), route: what.route };
  }
  const stored = await env.ASSETS.fetch(new Request(new URL(`/${what.file}`, request.url), { method: "GET" }));
  if (stored.status !== 200) {
    await stored.body?.cancel();
    // The page missing is a build that wasn't deployed whole; a file missing is a name no build of this deployment made.
    return what.route === "page"
      ? { response: new Response("Not built\n", { status: 503, headers }), route: "unbuilt" }
      : { response: new Response("Not found\n", { status: 404, headers }), route: "other" };
  }
  if (request.method === "HEAD") {
    await stored.body?.cancel();
  }
  const body = request.method === "HEAD" ? null : stored.body;
  return { response: new Response(body, { status: 200, headers: { ...headers, "Content-Type": what.type, "Cache-Control": what.cache } }), route: what.route };
}

export default {
  async fetch(request: Request, env: KeysEnv): Promise<Response> {
    const { response, route } = await answer(request, env);
    // biome-ignore lint/suspicious/noConsole: Workers Logs collect console output, and this is the Worker's one line per request, content-free.
    console.log(JSON.stringify({ event: "keys", route, status: response.status }));
    return response;
  },
};
