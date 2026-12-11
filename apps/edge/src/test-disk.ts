// A writable disk service as workerd answers it (checked against the real one in apps/home), for the tests of what is built on one: PUT writes a
// file and makes its folders (204), GET answers a file whole (200) or a `Range` of it (206 with Content-Range, 416 past its end), a folder (with or
// without a closing slash) as a JSON list of its entries, HEAD a file's length, DELETE removes a file (204, or 404 for none).
//
// What a test can turn on: `foldsCase`, a computer's case-insensitive disk (a name that differs only in case is the file already there); `links`,
// symlinks (a folder's entry for one says `symlink`, and every call through one lands on its target); `foldersFail`, Windows' workerd, which cannot read a folder; `before`, something awaited before a call is
// answered, to hold one back or to never answer it.
import type { DiskService } from "./at-home/disk-volume.ts";

/** A path as its folder and its last part. */
function splitLast(path: string): [string, string] {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? ["", path] : [path.slice(0, slash), path.slice(slash + 1)];
}

export class FakeDisk implements DiskService {
  readonly files = new Map<string, Uint8Array>();
  away: boolean = false;
  /** Answers a range with the whole file and a 200, as a disk service that ignores `Range` does. */
  ignoresRange: boolean = false;
  /** A disk whose names are the same when they differ only in case, as the default disk of macOS and Windows. */
  foldsCase: boolean = false;
  /** Symlinks: the path of each, and the path it leads to, which may be outside what the volume holds. */
  readonly links = new Map<string, string>();
  /** Awaited before a call is answered (with its method and path); a promise that never settles is a disk service that never answers. */
  before: ((method: string, path: string) => Promise<void> | undefined) | undefined;
  /** As Windows' workerd: a read of a folder that's there answers 500. */
  foldersFail: boolean = false;
  readonly seen: string[] = [];

  async fetch(input: string, init?: RequestInit): Promise<Response> {
    if (this.away) {
      throw new TypeError("the disk service is not there");
    }
    const request = new Request(input, init);
    const asked = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, "");
    this.seen.push(`${request.method} ${asked}`);
    await this.before?.(request.method, asked);
    const path = this.#followed(asked);
    if (request.method === "PUT") {
      this.files.set(this.#held(path) ?? path, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 204 });
    }
    if (request.method === "DELETE") {
      const held = this.#held(path);
      return new Response(null, { status: held !== undefined && this.files.delete(held) ? 204 : 404 });
    }
    const held = this.#held(path);
    const file = held === undefined ? undefined : this.files.get(held);
    if (file === undefined) {
      return this.#folder(path);
    }
    const headers = { "content-type": "application/octet-stream", "content-length": String(file.length) };
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return this.#read(file, headers, request.headers.get("range"));
  }

  /** A file whole, or the `Range` of it asked for. */
  #read(file: Uint8Array, headers: Record<string, string>, range: string | null): Response {
    if (range === null || this.ignoresRange) {
      return new Response(file, { status: 200, headers });
    }
    const [from = "", to = ""] = range.slice("bytes=".length).split("-");
    const first = Number(from);
    const last = to === "" ? file.length - 1 : Math.min(Number(to), file.length - 1);
    if (first >= file.length || last < first) {
      return new Response("Range Not Satisfiable", { status: 416 });
    }
    return new Response(file.subarray(first, last + 1), {
      status: 206,
      headers: { ...headers, "content-length": String(last - first + 1), "content-range": `bytes ${first}-${last}/${file.length}` },
    });
  }

  /** The key a file of this name is held under, or undefined for none. */
  #held(path: string): string | undefined {
    if (this.files.has(path)) {
      return path;
    }
    return this.foldsCase ? [...this.files.keys()].find((key) => key.toLowerCase() === path.toLowerCase()) : undefined;
  }

  /** A path as the disk reaches it: through any symlink on it. */
  #followed(path: string): string {
    const bare = path.replace(/\/$/, "");
    for (const [link, target] of this.links) {
      if (bare === link || bare.startsWith(`${link}/`)) {
        return `${target}${bare.slice(link.length)}`;
      }
    }
    return bare;
  }

  /** The entries of a folder by name and type, as the disk lists them: files, folders made by files under them, and symlinks. */
  #entries(dir: string): Map<string, string> {
    const inside = dir === "" ? "" : `${dir}/`;
    const names = new Map<string, string>();
    for (const file of this.files.keys()) {
      if (file.startsWith(inside)) {
        const rest = file.slice(inside.length);
        const slash = rest.indexOf("/");
        names.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? "file" : "directory");
      }
    }
    for (const link of this.links.keys()) {
      const [parent, name] = splitLast(link);
      if (parent === dir) {
        names.set(name, "symlink");
      }
    }
    return names;
  }

  #folder(dir: string): Response {
    const names = this.#entries(dir);
    if (names.size === 0 && dir !== "") {
      return new Response("Not Found", { status: 404 });
    }
    if (this.foldersFail) {
      return new Response("Internal Server Error", { status: 500 });
    }
    return Response.json([...names].map(([name, type]) => ({ name, type })));
  }
}
