// The desktop downloads at /download (README.md, "Downloads"): the page, a stable address for each system's current installer, the
// updater's feed, every file of a release, the Linux key and every file of your Sylo's runtime component. Files come from the environment's bucket, which this Worker only reads: the
// store it's given has `get` and `head` and nothing else, and a request names a key only through release.ts's fixed layout. Without the
// bucket, or with nothing promoted in it, the page says the downloads are coming and everything else is 404.
import type { Answer, DownloadRoute } from "./answer.ts";
import { downloadPage } from "./download-page.ts";
import { PAGE_POLICY, respond, TEXT } from "./http.ts";
import {
  CURRENT_KEY,
  type Download,
  FEED_KEY,
  homeFileKey,
  isFeed,
  JSON_MAX_BYTES,
  parseRelease,
  type Release,
  releaseFileKey,
  releaseFilePath,
  SIGNED_SUMS,
} from "./release.ts";
import type { ReleaseKey } from "./release-key.ts";
import { systemOf } from "./systems.ts";

/** What the Worker may do with the bucket: read an object, or its metadata. */
export interface ReleaseStore {
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | R2Object | null>;
  head(key: string): Promise<R2Object | null>;
}

/** Where the downloads come from: the environment's bucket, when it has one, and the Linux key, when one is committed. */
export interface DownloadSources {
  readonly store: ReleaseStore | undefined;
  readonly key: ReleaseKey | undefined;
}

/** The bucket as the downloads see it: its two reads, bound, so no other method of the binding is reachable from here. */
export function readOnly(bucket: R2Bucket | undefined): ReleaseStore | undefined {
  if (bucket === undefined) {
    return undefined;
  }
  return { get: (key, options) => bucket.get(key, options), head: (key) => bucket.head(key) };
}

export const DOWNLOAD_PATH = "/download";

export function isDownloadPath(pathname: string): boolean {
  return pathname === DOWNLOAD_PATH || pathname.startsWith(`${DOWNLOAD_PATH}/`);
}

/** The stable addresses of each download, which redirect to the current release's file. */
const CURRENT: ReadonlyMap<string, Download> = new Map([
  ["/download/mac", "mac"],
  ["/download/windows", "windows"],
  ["/download/linux", "linux-appimage"],
  ["/download/linux/appimage", "linux-appimage"],
  ["/download/linux/deb", "linux-deb"],
]);
const FEED_PATH = "/download/desktop/latest.json";
const KEY_PATH = "/download/keys/sylo-release.asc";
const RELEASE_FILE = /^\/download\/desktop\/releases\/([^/]+)\/([^/]+)$/;
const HOME_FILE = /^\/download\/home\/([^/]+)\/([^/]+)$/;

// The page and the feed change when a release is promoted: the page is checked each time, the updater's next look sees a new feed within
// a minute. A release's files never change at their address. A redirect follows the current release, so nothing keeps it.
const PAGE_CACHE = "no-cache";
const FEED_CACHE = "public, max-age=60, must-revalidate";
const RELEASE_CACHE = "public, max-age=31536000, immutable";
const KEY_CACHE = "public, max-age=3600";
// The page differs by the computer asking: Chrome and Edge say it in a client hint, every browser in its User-Agent.
const PAGE_VARY = "user-agent, sec-ch-ua-platform";
// Only the public site's copy of the page is for search engines; staging's isn't.
const INDEXED_HOST = "sylo.im";

/** Each file's type by its ending: never the bucket's own metadata, which this Worker doesn't trust to be right. */
const TYPES: readonly (readonly [string, string, boolean])[] = [
  [".dmg", "application/x-apple-diskimage", true],
  [".exe", "application/vnd.microsoft.portable-executable", true],
  [".AppImage", "application/vnd.appimage", true],
  [".deb", "application/vnd.debian.binary-package", true],
  [".tar.gz", "application/gzip", true],
  [".gz", "application/gzip", true],
  [".sig", "text/plain; charset=utf-8", true],
  [".asc", "application/pgp-signature", true],
  [".json", "application/json", false],
];

function typeOf(file: string): { readonly type: string; readonly attachment: boolean } {
  const known = TYPES.find(([ending]) => file.endsWith(ending));
  return known === undefined ? { type: "text/plain; charset=utf-8", attachment: false } : { type: known[1], attachment: known[2] };
}

/** Whether the bucket gave the object itself, or only its metadata because a condition the request set wasn't met. */
function hasBody(object: R2Object | R2ObjectBody): object is R2ObjectBody {
  return "body" in object;
}

class Unreadable extends Error {
  override readonly name = "Unreadable";
}

function text(request: Request, route: DownloadRoute, status: number, body: string, headers: Readonly<Record<string, string>> = {}): Answer {
  return { route, redirected: false, response: respond(request, status, { ...TEXT, ...headers }, body) };
}

function notFound(request: Request, route: DownloadRoute): Answer {
  return text(request, route, 404, "Not found\n");
}

/** A small JSON object from the bucket, whole, or null when there's none. Bigger than any manifest is a broken one. */
async function readSmall(store: ReleaseStore, key: string, options?: R2GetOptions): Promise<R2ObjectBody | R2Object | null> {
  const object = await store.get(key, options);
  if (object !== null && object.size > JSON_MAX_BYTES) {
    if (hasBody(object)) {
      await object.body.cancel();
    }
    throw new Unreadable(`${key} is over ${JSON_MAX_BYTES} bytes`);
  }
  return object;
}

/** The release on offer: none until one is promoted; a manifest that can't be read is an error, never a page with wrong sums. */
async function current(store: ReleaseStore | undefined): Promise<Release | undefined> {
  if (store === undefined) {
    return undefined;
  }
  const object = await readSmall(store, CURRENT_KEY);
  if (object === null || !hasBody(object)) {
    return undefined;
  }
  const release = parseRelease(await object.text());
  if (release === undefined) {
    throw new Unreadable("the current release's manifest");
  }
  return release;
}

async function page(request: Request, { store, key }: DownloadSources): Promise<Answer> {
  const release = await current(store);
  // The verify line only beside sums this key signed: staging's releases carry no GPG signatures.
  const sumsKey = release === undefined ? undefined : releaseFileKey(release.version, SIGNED_SUMS);
  const signedSums = key !== undefined && store !== undefined && sumsKey !== undefined && (await store.head(sumsKey)) !== null;
  const html = downloadPage({ release, system: systemOf(request.headers), key, signedSums });
  const headers: Record<string, string> = {
    "cache-control": PAGE_CACHE,
    vary: PAGE_VARY,
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": PAGE_POLICY,
  };
  if (new URL(request.url).hostname !== INDEXED_HOST) {
    headers["x-robots-tag"] = "noindex";
  }
  return { route: "download-page", redirected: false, response: respond(request, 200, headers, html) };
}

// Whether a system's installer is on offer is public, and the site's download page asks it from another origin (its staging copy, a preview)
// with no credentials: any page may read the answer, the redirect or the 404, or the browser refuses it and the page offers nothing.
const ASKED_BY_ANY_PAGE = { "access-control-allow-origin": "*" } as const;

async function currentFile(request: Request, store: ReleaseStore | undefined, download: Download): Promise<Answer> {
  const release = await current(store);
  const file = release?.files.find((each) => each.download === download);
  if (release === undefined || file === undefined) {
    return text(request, "download-current", 404, "Not found\n", ASKED_BY_ANY_PAGE);
  }
  const location = releaseFilePath(release.version, file.name);
  const headers = { "cache-control": "no-store", location, ...ASKED_BY_ANY_PAGE };
  return { route: "download-current", redirected: true, response: respond(request, 302, headers, null) };
}

/** An answer to a request whose conditions the object didn't meet: unchanged for If-None-Match or If-Modified-Since, else failed. */
function unmet(request: Request, route: DownloadRoute, object: R2Object, cache: string): Answer {
  const unchanged = request.headers.has("if-none-match") || request.headers.has("if-modified-since");
  const headers = { "cache-control": cache, etag: object.httpEtag };
  return { route, redirected: false, response: respond(request, unchanged ? 304 : 412, headers, null) };
}

async function feed(request: Request, store: ReleaseStore | undefined): Promise<Answer> {
  const object = store === undefined ? null : await readSmall(store, FEED_KEY, { onlyIf: request.headers });
  if (object === null) {
    return notFound(request, "download-feed");
  }
  if (!hasBody(object)) {
    return unmet(request, "download-feed", object, FEED_CACHE);
  }
  const body = await object.text();
  if (!isFeed(body)) {
    throw new Unreadable("the feed");
  }
  const headers = { "cache-control": FEED_CACHE, "content-type": "application/json", etag: object.httpEtag };
  return { route: "download-feed", redirected: false, response: respond(request, 200, headers, body) };
}

/** One byte range, `bytes=a-b`, `bytes=a-` or `bytes=-n`, resolved against the size; anything else is no range, served whole. */
function byteRange(header: string | null, size: number): { readonly offset: number; readonly length: number } | "unsatisfiable" | undefined {
  const match = header === null ? null : /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim());
  if (match === null || (match[1] === "" && match[2] === "")) {
    return undefined;
  }
  const [first, last] = [match[1] ?? "", match[2] ?? ""];
  if (first === "") {
    const suffix = Number(last);
    return suffix === 0 || size === 0 ? "unsatisfiable" : { offset: Math.max(size - suffix, 0), length: Math.min(suffix, size) };
  }
  const offset = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return offset >= size || end < offset ? "unsatisfiable" : { offset, length: end - offset + 1 };
}

function fileHeaders(file: string, object: R2Object): Record<string, string> {
  const { type, attachment } = typeOf(file);
  const headers: Record<string, string> = {
    "cache-control": RELEASE_CACHE,
    "content-type": type,
    etag: object.httpEtag,
    "last-modified": object.uploaded.toUTCString(),
    "accept-ranges": "bytes",
  };
  if (attachment) {
    headers["content-disposition"] = `attachment; filename="${file}"`;
  }
  return headers;
}

/** The part of a file a Range header asks for, as a resumed download does; undefined to serve it whole instead. */
/** A file of a release or of a runtime component: the two are served the same way, each under its own route's name. */
type FileRoute = "download-file" | "download-home";

async function part(request: Request, store: ReleaseStore, route: FileRoute, key: string, file: string, range: string): Promise<Answer | undefined> {
  const object = await store.head(key);
  if (object === null) {
    return notFound(request, route);
  }
  const wanted = byteRange(range, object.size);
  // If-Range: a range of a file that changed since would splice two files. Release files never change, but the rule costs nothing.
  const ifRange = request.headers.get("if-range");
  if (wanted === undefined || (ifRange !== null && ifRange !== object.httpEtag)) {
    return undefined;
  }
  if (wanted === "unsatisfiable") {
    return text(request, route, 416, "Range not satisfiable\n", { "content-range": `bytes */${object.size}` });
  }
  const piece = await store.get(key, { range: wanted, onlyIf: { etagMatches: object.etag } });
  if (piece === null || !hasBody(piece)) {
    return text(request, route, 412, "The file changed\n");
  }
  const headers = {
    ...fileHeaders(file, object),
    "content-range": `bytes ${wanted.offset}-${wanted.offset + wanted.length - 1}/${object.size}`,
    "content-length": `${wanted.length}`,
  };
  return { route, redirected: false, response: respond(request, 206, headers, piece.body) };
}

/** A file under `key` (undefined for a name the layout doesn't have): whole, a range of it, or its headers alone. It never changes. */
async function storedFile(request: Request, store: ReleaseStore | undefined, route: FileRoute, key: string | undefined, file: string): Promise<Answer> {
  if (key === undefined || store === undefined) {
    return notFound(request, route);
  }
  if (request.method === "HEAD") {
    const object = await store.head(key);
    if (object === null) {
      return notFound(request, route);
    }
    return { route, redirected: false, response: respond(request, 200, { ...fileHeaders(file, object), "content-length": `${object.size}` }, null) };
  }
  const range = request.headers.get("range");
  const partial = range === null ? undefined : await part(request, store, route, key, file, range);
  if (partial !== undefined) {
    return partial;
  }
  const object = await store.get(key, { onlyIf: request.headers });
  if (object === null) {
    return notFound(request, route);
  }
  if (!hasBody(object)) {
    return unmet(request, route, object, RELEASE_CACHE);
  }
  return { route, redirected: false, response: respond(request, 200, { ...fileHeaders(file, object), "content-length": `${object.size}` }, object.body) };
}

function linuxKey(request: Request, key: ReleaseKey | undefined): Answer {
  if (key === undefined) {
    return notFound(request, "download-key");
  }
  const headers = { "cache-control": KEY_CACHE, "content-type": "application/pgp-keys", "content-disposition": 'attachment; filename="sylo-release.asc"' };
  return { route: "download-key", redirected: false, response: respond(request, 200, headers, key.armored) };
}

type Found = { readonly route: Exclude<DownloadRoute, FileRoute> } | { readonly route: FileRoute; readonly version: string; readonly file: string };

/** Which route a /download path is, with a release file's version and name; undefined for no route at all. */
function routeOf(pathname: string): Found | undefined {
  if (pathname === DOWNLOAD_PATH || pathname === `${DOWNLOAD_PATH}/`) {
    return { route: "download-page" };
  }
  if (CURRENT.has(pathname)) {
    return { route: "download-current" };
  }
  if (pathname === FEED_PATH) {
    return { route: "download-feed" };
  }
  if (pathname === KEY_PATH) {
    return { route: "download-key" };
  }
  const [, version, file] = pathname.match(RELEASE_FILE) ?? [];
  if (version !== undefined && file !== undefined) {
    return { route: "download-file", version, file };
  }
  const [, homeVersion, homeFile] = pathname.match(HOME_FILE) ?? [];
  return homeVersion === undefined || homeFile === undefined ? undefined : { route: "download-home", version: homeVersion, file: homeFile };
}

async function serve(request: Request, sources: DownloadSources, pathname: string, found: Found): Promise<Answer> {
  switch (found.route) {
    case "download-page":
      if (pathname !== DOWNLOAD_PATH) {
        const headers = { "cache-control": "public, max-age=86400", location: DOWNLOAD_PATH };
        return { route: "download-page", redirected: true, response: respond(request, 301, headers, null) };
      }
      return await page(request, sources);
    case "download-current":
      return await currentFile(request, sources.store, CURRENT.get(pathname) ?? "mac");
    case "download-feed":
      return await feed(request, sources.store);
    case "download-key":
      return linuxKey(request, sources.key);
    case "download-file":
      return await storedFile(request, sources.store, found.route, releaseFileKey(found.version, found.file), found.file);
    case "download-home":
      return await storedFile(request, sources.store, found.route, homeFileKey(found.version, found.file), found.file);
  }
}

/** The answer to a request under /download, or undefined when its path is none of the downloads' (the caller's 404). */
export async function answerDownload(request: Request, sources: DownloadSources): Promise<Answer | undefined> {
  const { pathname } = new URL(request.url);
  const found = routeOf(pathname);
  if (found === undefined) {
    return undefined;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text(request, found.route, 405, "Method not allowed\n", { allow: "GET, HEAD" });
  }
  try {
    return await serve(request, sources, pathname, found);
  } catch (error) {
    // The bucket failed, or holds something its layout can't read: the log line says which, and the route; nothing of the request.
    const failure = error instanceof Unreadable ? "unreadable" : "store";
    return { ...text(request, found.route, 503, "Downloads are unavailable right now. Try again in a minute.\n", { "retry-after": "60" }), failure };
  }
}
