// The web build's site icons: the page's content policy loads no picture from another origin, so the Sources pill asks this route, on the edge's own
// origin, for a site's `/favicon.ico`, or, when there is none, for the icon the site's page declares in a `<link rel>`. Public data for everyone: no
// credential, no account and no cookie goes out or comes back, and a site's icon is kept in the colo's cache by host. Every address it fetches (the
// favicon, the page, the declared icon wherever it lives, and each redirect of any of them) is a public host name over https (never an address literal,
// a name of a local network or a port); it follows at most three redirects per fetch, reads at most 64 KB of anything, and answers only a raster
// picture, whatever the site says it is.

export const FAVICON_PATH = "/v1/favicon";

const TYPES = ["image/png", "image/x-icon", "image/vnd.microsoft.icon", "image/jpeg", "image/gif", "image/webp"] as const;
const BYTES_MAX = 64 * 1024;
const REDIRECTS_MAX = 3;
const TIMEOUT_MS = 5_000;
const HIT_SECONDS = 24 * 60 * 60;
const MISS_SECONDS = 60 * 60;
const USER_AGENT = "Mozilla/5.0 (compatible; SyloIcon/1.0)";

/** Names of a local network, as suffixes: never fetched, whatever they resolve to. */
const LOCAL = [
  ".local",
  ".lan",
  ".internal",
  ".intranet",
  ".home",
  ".home.arpa",
  ".localhost",
  ".localdomain",
  ".corp",
  ".test",
  ".invalid",
  ".example",
  ".onion",
] as const;

export type Send = (url: string, init: RequestInit) => Promise<Response>;

/** The place a picture is kept: the Workers cache in the Worker, a map in a test. */
export interface IconCache {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, value: Response): Promise<void>;
}

/** A public host name to fetch, or none: a dotted name of letters, digits and hyphens with a top level of two letters or more, no address literal, no local name. */
export function publicHost(input: string | null): string | undefined {
  if (input === null || input.length > 253) {
    return undefined;
  }
  const host = input.trim().toLowerCase().replace(/\.$/u, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u.test(host)) {
    return undefined;
  }
  // A URL parser reads a host whose last label is a number (decimal, or hex after `0x`) as an IPv4 address: `0x7f.0x1` is 127.0.0.1.
  const top = host.slice(host.lastIndexOf(".") + 1);
  if (top.length < 2 || /^(?:\d+|0x[0-9a-f]*)$/u.test(top) || LOCAL.some((suffix) => host.endsWith(suffix))) {
    return undefined;
  }
  return host;
}

function reply(status: number, headers: Readonly<Record<string, string>> = {}, body: BodyInit | null = null): Response {
  return new Response(body, {
    status,
    headers: {
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
      "content-security-policy": "default-src 'none'; sandbox",
      ...headers,
    },
  });
}

/** The first bytes of a picture, to hold a site to the type it claims: a page of HTML sent as `image/png` is not one. */
function looksLike(type: string, bytes: Uint8Array): boolean {
  const at = (...head: number[]) => head.every((byte, i) => bytes[i] === byte);
  if (type === "image/png") {
    return at(0x89, 0x50, 0x4e, 0x47);
  }
  if (type === "image/jpeg") {
    return at(0xff, 0xd8, 0xff);
  }
  if (type === "image/gif") {
    return at(0x47, 0x49, 0x46, 0x38);
  }
  if (type === "image/webp") {
    return at(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45;
  }
  return at(0, 0, 1, 0) || at(0, 0, 2, 0) || at(0x89, 0x50, 0x4e, 0x47) || at(0x42, 0x4d);
}

async function readCapped(response: Response): Promise<Uint8Array | undefined> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > BYTES_MAX || response.body === null) {
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > BYTES_MAX) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

type Picture = { readonly type: string; readonly bytes: Uint8Array };

/** A GET that follows redirects by hand, each hop held to the same rule as the first: the 200 answer and the address it came from, or none. */
async function fetchPublic(first: string, accept: string, send: Send): Promise<{ readonly url: string; readonly response: Response } | undefined> {
  let url = first;
  for (let hop = 0; hop <= REDIRECTS_MAX; hop += 1) {
    const response = await send(url, {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": USER_AGENT, accept },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const next = nextAddress(url, response.headers.get("location"));
      await response.body?.cancel();
      if (next === undefined) {
        return undefined;
      }
      url = next;
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return undefined;
    }
    return { url, response };
  }
  return undefined;
}

/** The site's `/favicon.ico`, else the icon its page declares: one page read and one icon fetch at most, each through the same guarded fetch. */
async function fetchIcon(host: string, send: Send): Promise<Picture | undefined> {
  const ico = await fetchPublic(`https://${host}/favicon.ico`, "image/*", send);
  const found = ico === undefined ? undefined : await picture(ico.response);
  if (found !== undefined) {
    return found;
  }
  const page = await fetchPublic(`https://${host}/`, "text/html", send);
  const declared = page === undefined ? undefined : await pageIcon(page.url, page.response);
  const icon = declared === undefined ? undefined : await fetchPublic(declared, "image/*", send);
  return icon === undefined ? undefined : await picture(icon.response);
}

/** The address of the icon an HTML page declares, read from its head only. */
async function pageIcon(url: string, response: Response): Promise<string | undefined> {
  const type = mediaType(response);
  if (type !== "text/html" && type !== "application/xhtml+xml") {
    await response.body?.cancel();
    return undefined;
  }
  return declaredIcon(url, await readHead(response));
}

/** A page's text up to its `</head>` or 64 KB, whichever comes first; the rest is never read. */
async function readHead(response: Response): Promise<string> {
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    const chunk = value.subarray(0, BYTES_MAX - total);
    total += chunk.byteLength;
    const from = Math.max(0, text.length - 8);
    text += decoder.decode(chunk, { stream: true });
    if (total >= BYTES_MAX || text.slice(from).toLowerCase().includes("</head")) {
      await reader.cancel();
      return text;
    }
  }
}

/**
 * The first icon a page declares (`<link rel="icon">`, `"shortcut icon"` or `"apple-touch-icon"`), resolved against the page's address and held to the
 * redirect rule (https, no port, a public host name), so a `data:` href, a plain one or one at an address literal is passed over. A link whose `type`
 * names a picture this route never answers (an SVG) is passed over too, as fetching it could only end in no picture.
 */
function declaredIcon(page: string, html: string): string | undefined {
  for (const tag of html.replace(/<!--[\s\S]*?(?:-->|$)/gu, "").matchAll(/<link\b([^<>]*)>/giu)) {
    const attributes = attributesOf(tag[1] ?? "");
    const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/u);
    const type = attributes.get("type")?.trim().toLowerCase() ?? "";
    const href = attributes.get("href");
    if (href === undefined || !(rel.includes("icon") || rel.includes("apple-touch-icon")) || (type !== "" && !(TYPES as readonly string[]).includes(type))) {
      continue;
    }
    const address = nextAddress(page, href.trim().replaceAll("&amp;", "&"));
    if (address !== undefined) {
      return address;
    }
  }
  return undefined;
}

/** A tag's attributes by lower-cased name, the first of a repeated name winning as in HTML; a bare attribute has the empty value. */
function attributesOf(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name = "", double, single, bare] of source.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
    const key = name.toLowerCase();
    if (!attributes.has(key)) {
      attributes.set(key, double ?? single ?? bare ?? "");
    }
  }
  return attributes;
}

function mediaType(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

async function picture(response: Response): Promise<Picture | undefined> {
  const type = mediaType(response);
  if (!(TYPES as readonly string[]).includes(type)) {
    await response.body?.cancel();
    return undefined;
  }
  const bytes = await readCapped(response);
  return bytes !== undefined && bytes.byteLength > 0 && looksLike(type, bytes) ? { type, bytes } : undefined;
}

/** A redirect's or a declared icon's target if it is https on the default port at a public host name, else none. */
function nextAddress(from: string, location: string | null): string | undefined {
  if (location === null) {
    return undefined;
  }
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return undefined;
  }
  if (target.protocol !== "https:" || target.port !== "" || target.username !== "" || target.password !== "") {
    return undefined;
  }
  return publicHost(target.hostname) === undefined ? undefined : target.href;
}

/** `GET /v1/favicon?host=example.com`: the picture, or 404 with a short cache so a site with none is asked once an hour; 400 for a host that is not a public name. */
export async function faviconRoute(request: Request, send: Send, cache: IconCache): Promise<Response> {
  if (request.method !== "GET") {
    return reply(405, { allow: "GET" });
  }
  const url = new URL(request.url);
  const host = publicHost(url.searchParams.get("host"));
  if (host === undefined || [...url.searchParams.keys()].some((name) => name !== "host")) {
    return reply(400, { "cache-control": "no-store" });
  }
  const key = new Request(`https://favicon.invalid/${host}`);
  const kept = await cache.match(key);
  if (kept !== undefined) {
    return kept;
  }
  let found: Awaited<ReturnType<typeof fetchIcon>>;
  try {
    found = await fetchIcon(host, send);
  } catch {
    return reply(404, { "cache-control": "no-store" });
  }
  const answer =
    found === undefined
      ? reply(404, { "cache-control": `public, max-age=${MISS_SECONDS}` })
      : reply(200, { "content-type": found.type, "cache-control": `public, max-age=${HIT_SECONDS}` }, found.bytes);
  await cache.put(key, answer.clone());
  return answer;
}
