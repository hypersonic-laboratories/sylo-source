// What the key page's service worker keeps (backend API rule 147): the release it runs, every file of it checked against a manifest that a
// pinned release key signed, held in the origin's Cache Storage. The page, its script and the crypto core's module are served from that
// release and nowhere else.
//
// - A release is taken only when its manifest verifies, its `seq` is higher than the one held (and not a leap past it), and every file matches
//   its hash. It is stored with its signature and the signature's generation.
// - A release held is checked against the keys this service worker pins *every time it is chosen or served*, not only when it was taken: what
//   anything else wrote into Cache Storage, or what a key no longer pinned signed, is dropped and never served.
// - Every request to the service worker's own origin is answered from the release held, or refused. None reaches the network, except the
//   fetches the service worker itself makes for the manifest, its signature and the release's files (those do not pass through its own
//   fetch handler).
// - With no release held, the service worker asks for one before it answers; if it can't have one, it answers 503. It never passes a request
//   through to the network. The service worker's own script is the browser's to update; what it can't refuse is said in SIGNING.md.

import { type Deployment, MAX_SEQ_JUMP, type Manifest, type PinnedKey, readManifest, readSignature, sha256Hex, verifyRelease } from "../release/manifest.ts";

/** The build's choice, written into the service worker's script (build.mjs). */
export interface KeeperConfig {
  readonly deployment: Deployment;
  readonly keys: readonly PinnedKey[];
  /** The page's own response headers (src/headers.ts), which every answer of the service worker carries. */
  readonly headers: Readonly<Record<string, string>>;
}

/** What the keeper takes from the service worker's global scope. */
export interface KeeperScope {
  fetch(input: string, init: RequestInit): Promise<Response>;
  readonly caches: CacheStorage;
  readonly subtle: SubtleCrypto;
}

/** How an update ended: a new release taken, the same one, one refused, or no manifest to be had. */
export type Update = "adopted" | "same" | "refused" | "unreachable";

/** A release held and checked against the pinned keys just now. */
export interface Held {
  readonly manifest: Manifest;
  readonly cache: Cache;
}

const PREFIX = "release-";
/** The entry that marks a release complete, holding its manifest: a release without it was never finished and is never served. */
const MARK = "/.release";
/** The manifest's signature file, kept beside the mark so the release can be checked again whenever it is chosen. */
const SIGNATURE = "/.signature";
const NAME = /^release-[1-9][0-9]*$/;

function typeOf(path: string): string {
  if (path === "/") {
    return "text/html; charset=utf-8";
  }
  return path.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8";
}

/** Whether `path` is one of the files a release stores in Cache Storage: the page and its two built files, never the service worker's own
 * script or the manifest. */
export function kept(path: string): boolean {
  return path === "/" || /^\/page\.[0-9a-f]{16}\.js$/.test(path) || /^\/core\.[0-9a-f]{16}\.wasm$/.test(path);
}

export class Keeper {
  readonly #scope: KeeperScope;
  readonly #config: KeeperConfig;
  /** The update in flight, which every caller shares: the page's own load and a request that finds nothing held ask at the same moment. */
  #updating: Promise<Update> | undefined;

  constructor(scope: KeeperScope, config: KeeperConfig) {
    this.#scope = scope;
    this.#config = config;
  }

  /** The release of cache `name`, checked now against the keys pinned now; "unfinished" when it has no mark yet, "bad" when it fails. */
  async #check(name: string): Promise<Held | "unfinished" | "bad"> {
    const cache = await this.#scope.caches.open(name);
    const [mark, stored] = await Promise.all([cache.match(MARK), cache.match(SIGNATURE)]);
    if (mark === undefined) {
      return "unfinished";
    }
    if (stored === undefined) {
      return "bad";
    }
    const bytes = new Uint8Array(await mark.arrayBuffer());
    const signature = readSignature(new Uint8Array(await stored.arrayBuffer()));
    if (signature === undefined || !(await verifyRelease(this.#scope.subtle, this.#config.keys, bytes, signature))) {
      return "bad";
    }
    const manifest = readManifest(bytes, this.#config.deployment);
    return manifest?.seq === Number(name.slice(PREFIX.length)) ? { manifest, cache } : "bad";
  }

  /** The releases held, newest first, each checked just now: the first that `stop` accepts, or none. A cache that fails its check is dropped. */
  async #walk(stop: (held: Held) => boolean): Promise<{ readonly newest: Held | undefined; readonly found: Held | undefined }> {
    const names = (await this.#scope.caches.keys())
      .filter((name) => NAME.test(name))
      .sort((a, b) => Number(b.slice(PREFIX.length)) - Number(a.slice(PREFIX.length)));
    let newest: Held | undefined;
    for (const name of names) {
      const checked = await this.#check(name);
      if (typeof checked === "string") {
        if (checked === "bad") {
          await this.#scope.caches.delete(name);
        }
        continue;
      }
      newest ??= checked;
      if (stop(checked)) {
        return { newest, found: checked };
      }
    }
    return { newest, found: undefined };
  }

  /** The newest release held that passes the pinned keys now, or undefined. */
  async current(): Promise<Held | undefined> {
    return (await this.#walk(() => true)).newest;
  }

  async #bytes(path: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    try {
      const response = await this.#scope.fetch(path, { cache: "no-store", credentials: "omit", redirect: "error" });
      return response.status === 200 ? new Uint8Array(await response.arrayBuffer()) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The manifest the network serves now with its bytes and its signature file, when a pinned key signed it for this deployment; else why not. */
  async #signed(): Promise<{ readonly manifest: Manifest; readonly bytes: Uint8Array<ArrayBuffer>; readonly signature: Uint8Array<ArrayBuffer> } | Update> {
    const [bytes, signatureBytes] = await Promise.all([this.#bytes("/manifest.json"), this.#bytes("/manifest.sig")]);
    if (bytes === undefined || signatureBytes === undefined) {
      return "unreachable";
    }
    const signature = readSignature(signatureBytes);
    if (signature === undefined || !(await verifyRelease(this.#scope.subtle, this.#config.keys, bytes, signature))) {
      return "refused";
    }
    const manifest = readManifest(bytes, this.#config.deployment);
    return manifest === undefined ? "refused" : { manifest, bytes, signature: signatureBytes };
  }

  /** Every file the service worker serves of `manifest`, each matching its hash; undefined if any is missing or doesn't. */
  async #files(manifest: Manifest): Promise<Map<string, Uint8Array<ArrayBuffer>> | undefined> {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const file of manifest.files.filter((candidate) => kept(candidate.path))) {
      const bytes = await this.#bytes(file.path);
      if (bytes === undefined || (await sha256Hex(this.#scope.subtle, bytes)) !== file.sha256) {
        return undefined;
      }
      files.set(file.path, bytes);
    }
    return files;
  }

  /** Asks the network for the release it serves now, and takes it only when it is signed, newer than the one held (by no more than a
   * leap), and whole. Callers that ask while an update is in flight get that update's answer. */
  update(): Promise<Update> {
    this.#updating ??= this.#update().finally(() => {
      this.#updating = undefined;
    });
    return this.#updating;
  }

  async #update(): Promise<Update> {
    const signed = await this.#signed();
    if (typeof signed === "string") {
      return signed;
    }
    const held = await this.current();
    const verdict = this.#against(signed.manifest, held);
    if (verdict !== "adopted") {
      return verdict;
    }
    const files = await this.#files(signed.manifest);
    if (files === undefined) {
      return "refused";
    }
    await this.#store(signed, files, held);
    return "adopted";
  }

  /** Whether a manifest signed and whole as far as its own bytes go may replace the release held: "adopted" if so, else why not. */
  #against(manifest: Manifest, held: Held | undefined): Update {
    if (held === undefined) {
      return "adopted";
    }
    if (manifest.seq <= held.manifest.seq) {
      // The same release, or an older one the network offers again: a rollback is never taken.
      return manifest.seq === held.manifest.seq ? "same" : "refused";
    }
    return manifest.seq > held.manifest.seq + MAX_SEQ_JUMP ? "refused" : "adopted";
  }

  /** Writes a release that has been checked whole, and drops what it supersedes. */
  async #store(
    signed: { readonly manifest: Manifest; readonly bytes: Uint8Array<ArrayBuffer>; readonly signature: Uint8Array<ArrayBuffer> },
    files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    held: Held | undefined,
  ): Promise<void> {
    const name = `${PREFIX}${signed.manifest.seq}`;
    // Written from the start again, so nothing a script left under this name before is kept: files, then the signature, then the mark.
    await this.#scope.caches.delete(name);
    const cache = await this.#scope.caches.open(name);
    for (const [path, bytes] of files) {
      await cache.put(path, new Response(bytes));
    }
    await cache.put(SIGNATURE, new Response(signed.signature));
    await cache.put(MARK, new Response(signed.bytes));
    // The release it replaces stays, so a page that was answered from it a moment ago can still load its own script; the next adoption
    // drops it. Everything older, and anything unfinished, goes now.
    const keep = new Set([name, held === undefined ? "" : `${PREFIX}${held.manifest.seq}`]);
    for (const other of await this.#scope.caches.keys()) {
      if (other.startsWith(PREFIX) && !keep.has(other)) {
        await this.#scope.caches.delete(other);
      }
    }
  }

  /** The answer for `path` from the releases held, with the page's headers; undefined only when no release passes the pinned keys.
   *
   * `/` is the newest release's page, and nothing else's. Any other path is a file of the newest release that names it, or of the one before
   * it: built files are named by their hash, so this serves a page that was answered from the earlier release a moment ago the script it asked
   * for, and no page ever gets a script it doesn't name. A path no held release names is 404, never the network's. */
  async respond(path: string): Promise<Response | undefined> {
    const { newest, found } = await this.#walk((held) => path === "/" || held.manifest.files.some((candidate) => candidate.path === path));
    if (newest === undefined) {
      return undefined;
    }
    const headers = { ...this.#config.headers, "Cache-Control": "no-store" };
    const file = found?.manifest.files.find((candidate) => candidate.path === path);
    const stored = file === undefined || found === undefined ? undefined : await found.cache.match(path);
    if (file === undefined || stored === undefined) {
      return new Response("Not found\n", { status: 404, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    }
    // Checked again at each answer, so what is served is what the manifest signed, whatever wrote to the cache since.
    const bytes = new Uint8Array(await stored.arrayBuffer());
    if ((await sha256Hex(this.#scope.subtle, bytes)) !== file.sha256) {
      return new Response("Damaged\n", { status: 500, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    }
    return new Response(bytes, { status: 200, headers: { ...headers, "Content-Type": typeOf(path) } });
  }

  /** The answer to any request to the service worker's own origin: from a release held, else after asking for one, else refused. It is never
   * the network's. */
  async answer(method: string, path: string): Promise<Response> {
    const headers = { ...this.#config.headers, "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" };
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method not allowed\n", { status: 405, headers: { ...headers, allow: "GET, HEAD" } });
    }
    let response = await this.respond(path);
    if (response === undefined) {
      // Nothing held that passes the keys pinned now (the browser dropped its storage, or this is a new key's service worker): ask once.
      await this.update();
      response = await this.respond(path);
    }
    if (response === undefined) {
      return new Response("No signed release\n", { status: 503, headers });
    }
    return method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;
  }
}
